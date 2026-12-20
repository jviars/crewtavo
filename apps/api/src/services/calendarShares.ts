/**
 * Sharing the schedule with another business, and their calendar on ours (Settings → Calendars →
 * Shared with other businesses; the calendar_shares table).
 *
 * Out: a private calendar link for one business, cut down to what the office chose. "busy" sends
 * when we're busy, as blocks rounded out to the half hour and run together, so nothing says how
 * many visits there were, whose, where or what. "work" sends each visit's title and town at its
 * time. Neither sends a client, a street address, notes, prices, a crew's or a person's name, or a
 * link into Crewtavo; each event's ID is made from the share's own, so it can't be matched with
 * anything else, and a cancelled visit is left out rather than marked cancelled.
 *
 * In: the invite page (web /calendar-invite/<code>) shows them our link and, while it's open,
 * takes their calendar's link once. It goes on our schedule as busy times only, with its details
 * kept off (routes/calendar.ts won't turn them on), and is read every 15 minutes like any other
 * calendar link, from the public internet only (integrations/calendars.ts).
 */
import { msg, translator, type Translate } from "@crewtavo/core/i18n";
import { translateLine } from "@crewtavo/core/i18n/patterns";
import { addDays, localDate } from "@crewtavo/core/time";
import type { Env } from "../env";
import { CalendarError, clip, fetchIcs, fileApp, normalizeLink, syncSource } from "../integrations/calendars";
import { decryptJson, encryptJson, randomId } from "../lib/crypto";
import { noteFailedWrite } from "../lib/dbWrite";
import { companyFooter, renderEmail } from "../lib/email";
import { dbError, HttpError, savedLocale } from "../lib/http";
import type { IcsEvent } from "../lib/ics";
import { sendEmail } from "../lib/notify";
import type { Db } from "../lib/supabase";
import { logoImage } from "./logo";

/** How long an invite takes their calendar. */
export const INVITE_DAYS = 30;
/** What our link covers: the last week and the next six months. */
const BACK_DAYS = 7;
const AHEAD_DAYS = 183;
const MAX_EVENTS = 2000;
const PAGE = 1000;
const HALF_HOUR = 30 * 60_000;

export type Shows = "none" | "busy" | "work";

/** Off on the public demo, whose businesses are made up: it never sends invites or reads anyone's calendar. */
export const sharesOff = (env: Pick<Env, "CREWTAVO_DEMO">) => Boolean(env.CREWTAVO_DEMO && env.CREWTAVO_DEMO !== "0");

export async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A link's code: 43 characters, so a code can be checked for its shape before it's looked up. */
export const CODE = /^[A-Za-z0-9_-]{43}$/;
export const feedLink = (base: string, code: string) => `${base}/api/shared-calendar/${code}.ics`;
export const inviteLink = (base: string, code: string) => `${base}/calendar-invite/${code}`;

export const SHARE_FIELDS = "id, company_id, name, email, shows, crew_id, ask_theirs, invite_until, source_id, emailed_at, last_used_at, created_at, feed_token_sealed, invite_token_sealed";

export interface ShareRow {
  id: string;
  company_id: string;
  name: string;
  email: string | null;
  shows: Shows;
  crew_id: string | null;
  ask_theirs: boolean;
  invite_until: string;
  source_id: string | null;
  emailed_at: string | null;
  last_used_at: string | null;
  created_at: string;
  feed_token_sealed: string;
  invite_token_sealed: string;
}

interface Company {
  id: string;
  name: string;
  email: string | null;
  address: unknown;
  timezone: string | null;
  settings: unknown;
}

export async function companyOf(admin: Db, id: string): Promise<Company> {
  const { data, error } = await admin.from("companies").select("id, name, email, address, timezone, settings").eq("id", id).single();
  if (error) throw dbError(error);
  return data as Company;
}

/** The company's own language, which what it sends another business is written in. */
export const companyWords = (company: Pick<Company, "settings">): Translate =>
  translator(savedLocale(company.settings && typeof company.settings === "object" ? (company.settings as { locale?: unknown }).locale : null) ?? "en");

/** Whether the invite still takes their calendar. */
export const inviteOpen = (share: Pick<ShareRow, "ask_theirs" | "source_id" | "invite_until">, now = Date.now()) =>
  share.ask_theirs && !share.source_id && Date.parse(share.invite_until) > now;

/** A share as the office sees it: its two links, and their calendar once it's on the schedule. */
export async function shareView(env: Env, admin: Db, base: string, share: ShareRow) {
  const [{ token: feed }, { token: invite }] = await Promise.all([
    decryptJson<{ token: string }>(env, share.feed_token_sealed),
    decryptJson<{ token: string }>(env, share.invite_token_sealed),
  ]);
  const theirs = share.source_id
    ? (await admin.from("calendar_sources").select("id, name, enabled, event_count, last_synced_at, last_error").eq("id", share.source_id).maybeSingle()).data
    : null;
  return {
    id: share.id,
    name: share.name,
    email: share.email,
    shows: share.shows,
    crew_id: share.crew_id,
    ask_theirs: share.ask_theirs,
    invite_until: share.invite_until,
    invite_open: inviteOpen(share),
    emailed_at: share.emailed_at,
    last_used_at: share.last_used_at,
    created_at: share.created_at,
    feed_url: share.shows === "none" ? null : feedLink(base, feed),
    invite_url: inviteLink(base, invite),
    theirs,
  };
}

/** Two fresh codes, each looked up by its hash and kept sealed so the office can copy its link again. */
export async function newCodes(env: Env) {
  const feed = randomId(32);
  const invite = randomId(32);
  return {
    feed_token_hash: await sha256(feed),
    feed_token_sealed: await encryptJson(env, { token: feed }),
    invite_token_hash: await sha256(invite),
    invite_token_sealed: await encryptJson(env, { token: invite }),
  };
}

// ---- The calendar we send ------------------------------------------------------------------------

interface VisitRow {
  id: string;
  kind?: string;
  title?: string;
  scheduled_on: string;
  starts_at: string | null;
  ends_at: string | null;
  property?: { city: string | null; region: string | null } | null;
}

/** Busy times rounded out to the half hour and run together: when, never what or how many. */
export function busyBlocks(times: ReadonlyArray<{ start: number; end: number }>): Array<{ start: number; end: number }> {
  const rounded = times
    .map((b) => {
      const start = Math.floor(b.start / HALF_HOUR) * HALF_HOUR;
      return { start, end: Math.max(Math.ceil(b.end / HALF_HOUR) * HALF_HOUR, start + HALF_HOUR) };
    })
    .sort((a, b) => a.start - b.start);
  const out: Array<{ start: number; end: number }> = [];
  for (const b of rounded) {
    const last = out.at(-1);
    if (last && b.start <= last.end) last.end = Math.max(last.end, b.end);
    else out.push({ ...b });
  }
  return out;
}

/** An event's ID: from the share and what it stands for, so it says nothing outside this link. */
const eventId = async (shareId: string, key: string) => `${(await sha256(`${shareId}:${key}`)).slice(0, 32)}@crewtavo`;

/**
 * Our schedule as one share shows it, with the calendar's name, in the company's language. Visits
 * only, never another calendar's events (those are other people's): coming ones first, then the
 * week before with the room that's left.
 */
export async function shareEvents(admin: Db, share: Pick<ShareRow, "id" | "company_id" | "shows" | "crew_id">, company: Company): Promise<{ name: string; events: IcsEvent[]; language: string }> {
  const t = companyWords(company);
  const tz = company.timezone ?? "UTC";
  const today = localDate(new Date(), tz);
  const work = share.shows === "work";
  // Busy needs only when; the work adds its title and town.
  const fields = work ? "id, kind, title, scheduled_on, starts_at, ends_at, property:properties(city, region)" : "id, scheduled_on, starts_at, ends_at";
  const visits = (first: string, last: string, ascending: boolean, max: number) => async () => {
    const rows: VisitRow[] = [];
    while (rows.length < max) {
      let query = admin
        .from("visits")
        .select(fields)
        .eq("company_id", share.company_id)
        .gte("scheduled_on", first)
        .lte("scheduled_on", last)
        .not("status", "in", "(cancelled,unscheduled)");
      if (share.crew_id) query = query.eq("crew_id", share.crew_id);
      const { data, error } = await query.order("scheduled_on", { ascending }).order("id").range(rows.length, rows.length + PAGE - 1);
      if (error) throw dbError(error);
      const got = (data ?? []) as unknown as VisitRow[];
      rows.push(...got);
      if (got.length < PAGE) break;
    }
    return rows.slice(0, max);
  };
  const coming = await visits(today, addDays(today, AHEAD_DAYS), true, MAX_EVENTS)();
  const past = await visits(addDays(today, -BACK_DAYS), addDays(today, -1), false, MAX_EVENTS - coming.length)();
  const rows = [...past.reverse(), ...coming];

  const events: IcsEvent[] = [];
  if (work) {
    for (const v of rows) {
      // An entry of the office's own (a meeting booked from someone's booking link, a day off, a task
      // like "Call Mrs. Smith about her invoice") is only Busy: it isn't a visit, and its title can
      // name a person, or say what the office has to do about a client.
      const own = v.kind === "event" || v.kind === "task";
      const town = !own && v.property ? [v.property.city, v.property.region].filter(Boolean).join(", ") : "";
      events.push({
        uid: await eventId(share.id, v.id),
        title: (!own && translateLine(t.locale, v.title ?? "")) || t("Busy"),
        ...(v.starts_at && v.ends_at ? { start: new Date(v.starts_at), end: new Date(v.ends_at) } : { date: v.scheduled_on }),
        location: town || null,
      });
    }
  } else {
    const busy = t("Busy");
    const days = [...new Set(rows.filter((v) => !(v.starts_at && v.ends_at)).map((v) => v.scheduled_on))].sort();
    for (const date of days) events.push({ uid: await eventId(share.id, date), title: busy, date });
    const timed = rows.filter((v) => v.starts_at && v.ends_at).map((v) => ({ start: Date.parse(v.starts_at!), end: Date.parse(v.ends_at!) }));
    for (const b of busyBlocks(timed)) events.push({ uid: await eventId(share.id, `${b.start}-${b.end}`), title: busy, start: new Date(b.start), end: new Date(b.end) });
  }
  return { name: t("{company} schedule", { company: company.name }), events, language: t.locale };
}

// ---- Their calendar on ours ----------------------------------------------------------------------

/**
 * Their calendar's link, from the invite page: read once now (a wrong link is turned down here), then
 * kept sealed and read every 15 minutes, its events kept as busy times only. Once per invite.
 */
export async function addTheirCalendar(env: Env, admin: Db, share: ShareRow, company: Company, link: string): Promise<void> {
  const t = companyWords(company);
  if (share.source_id) throw new HttpError(409, t(msg("Your calendar is already on {company}'s schedule. To send a different one, ask them for a new invite."), { company: company.name }));
  if (!share.ask_theirs) throw new HttpError(400, t(msg("This invite doesn't ask for your calendar.")));
  if (!inviteOpen(share)) throw new HttpError(410, t(msg("This invite has run out. Ask {company} for a new one."), { company: company.name }));
  let url: URL;
  let text: string;
  try {
    url = normalizeLink(link);
    // Their own schedule, from this very page, is not theirs.
    if (env.APP_URL && url.host === new URL(env.APP_URL).host && url.pathname.startsWith("/api/")) {
      throw new CalendarError(t(msg("That's {company}'s own calendar link. Paste the link to your calendar instead."), { company: company.name }));
    }
    text = await fetchIcs(url);
  } catch (error) {
    if (error instanceof CalendarError) throw new HttpError(400, error.message);
    throw error;
  }
  const { data: source, error } = await admin
    .from("calendar_sources")
    .insert({
      company_id: share.company_id,
      kind: "ics",
      app: fileApp(text),
      name: clip(share.name, 80),
      crew_id: share.crew_id,
      show_details: false,
      blocks_time: false,
      url_sealed: await encryptJson(env, { url: url.toString() }),
      host: url.hostname,
    })
    .select("id")
    .single();
  if (error) throw dbError(error);
  // Taken once: a second try at the same moment finds it taken and its calendar goes again.
  const { data: claimed, error: claimError } = await admin.from("calendar_shares").update({ source_id: source.id }).eq("id", share.id).is("source_id", null).select("id");
  if (claimError || !claimed?.length) {
    await noteFailedWrite(admin.from("calendar_sources").delete().eq("id", source.id), "remove a shared calendar sent twice", { company_id: share.company_id, source_id: source.id });
    if (claimError) throw dbError(claimError);
    throw new HttpError(409, t(msg("Your calendar is already on {company}'s schedule. To send a different one, ask them for a new invite."), { company: company.name }));
  }
  await syncSource(env, admin, source.id).catch(() => null); // a problem shows on the calendar
  await tellAdmins(admin, share.company_id, {
    title: `${share.name} shared their calendar with you`,
    body: "Their busy times are on your schedule now. Only when they're busy shows, never what's on their calendar.",
    link: "/settings/calendars",
  });
}

/** Owners and admins hear about it in the bell, in English as written (es/notices.ts SERVER_NOTICES, kind calendar). */
async function tellAdmins(admin: Db, companyId: string, note: { title: string; body: string; link: string }) {
  const { data: people } = await admin.from("memberships").select("user_id").eq("company_id", companyId).in("role", ["owner", "admin"]).eq("active", true);
  if (!people?.length) return;
  await noteFailedWrite(
    admin.from("notifications").insert(people.map((p) => ({ company_id: companyId, user_id: p.user_id, kind: "calendar", title: clip(note.title, 300), body: note.body, link: note.link }))),
    "tell the office a business shared its calendar",
    { company_id: companyId },
  );
}

// ---- The invite email ----------------------------------------------------------------------------

/** The invite, from the company's own email: what we share, what we ask, and the page to open. */
export async function emailInvite(env: Env, base: string, share: ShareRow, company: Company, to: string) {
  const t = companyWords(company);
  const { token } = await decryptJson<{ token: string }>(env, share.invite_token_sealed);
  const ask = share.ask_theirs && !share.source_id;
  const subject =
    share.shows === "none" ? t(msg("{company} would like to see when you're busy"), { company: company.name }) : t(msg("{company} shared their schedule with you"), { company: company.name });
  const until = new Date(share.invite_until).toLocaleDateString(t.locale === "es" ? "es-US" : "en-US", { month: "long", day: "numeric", timeZone: company.timezone ?? "UTC" });
  const lines = [
    share.shows === "busy"
      ? t(msg("{company} shares when they're busy with you, so you can plan around each other. It shows only when they're busy, never what the work is."), { company: company.name })
      : share.shows === "work"
        ? t(msg("{company} shares their schedule with you, so you can plan around each other: when they're busy, with each job's title and its town."), { company: company.name })
        : t(msg("{company} would like to see when you're busy, so you can plan around each other."), { company: company.name }),
    ask && share.shows !== "none" ? t(msg("They'd like to see when you're busy too. You can share your calendar from the same page.")) : null,
    inviteLink(base, token),
    ask ? t(msg("You can share your calendar until {date}. They'll see only when you're busy, never what's on your calendar."), { date: until }) : null,
  ].filter(Boolean);
  const email = renderEmail({
    companyName: company.name,
    logo: logoImage(base, company.id, company.settings),
    text: lines.join("\n\n"),
    footer: companyFooter(company),
    button: t(msg("Open the invite")),
    base,
    locale: t.locale,
  });
  return sendEmail(env, { to, subject, text: email.text, html: email.html, replyTo: company.email ?? undefined, fromName: company.name }, company.id);
}

/** The date an invite opened now runs out. */
export const inviteUntil = (now = Date.now()) => new Date(now + INVITE_DAYS * 86_400_000).toISOString();
