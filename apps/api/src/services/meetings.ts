/**
 * A person's own booking link (routes/meetings.ts): anyone with it picks an open time with them.
 * The times offered are the link's days and hours around everything that makes that person busy
 * (public.person_busy_times: the visits they're on and calendars that block their time), and a time
 * booked is an entry on the schedule with them on it (a visit of kind 'event'), made by
 * public.book_meeting under the same lock booking forms take. Whoever booked gets an email with the
 * time, a calendar file and the link to their own page for it, where they can cancel; if the
 * business cancels or moves the entry, the meetings task tells them.
 *
 * What a stranger can make the business send is held down: nothing they typed is in the email, and
 * a link, a visitor and an email address can each book only a few times (routes/meetings.ts).
 */
import { DISPATCH } from "@crewtavo/core";
import { msg, type Translate } from "@crewtavo/core/i18n";
import { endWithStop } from "@crewtavo/core/regional";
import { openSlots, slotLabel, timeZoneLabel, type BusyTime, type OpenSlot } from "@crewtavo/core/slots";
import { addDays, localDate, zonedTimeToUtc } from "@crewtavo/core/time";
import type { Env } from "../env";
import { decryptJson, encryptJson, randomId } from "../lib/crypto";
import { companyFooter, renderEmail } from "../lib/email";
import { clientTranslator, dbError } from "../lib/http";
import { buildCalendar } from "../lib/ics";
import { emailReady, sendEmail } from "../lib/notify";
import type { Db } from "../lib/supabase";
import { sha256 } from "./calendarShares";
import { logoImage } from "./logo";

/** Who can have a booking link: the office, estimators and crew leads (not field crew or subcontractors). */
export const LINK_ROLES = DISPATCH;

/** Off on the public demo, as sharing calendars is: a stranger's booking would email whoever they typed. */
export const meetingsOff = (env: Pick<Env, "CREWTAVO_DEMO">) => Boolean(env.CREWTAVO_DEMO && env.CREWTAVO_DEMO !== "0");

/** A meeting page's key: 32 random bytes, as base64url. */
export const MEETING_CODE = /^[A-Za-z0-9_-]{43}$/;

export const LINK_FIELDS = "id, company_id, user_id, slug, active, title, minutes, days, day_start, day_end, notice_minutes, horizon_days, buffer_minutes, max_per_day, place, note, created_at, updated_at";

export interface LinkRow {
  id: string;
  company_id: string;
  user_id: string;
  slug: string;
  active: boolean;
  title: string;
  minutes: number;
  days: number[];
  /** "09:00:00", where the business is. */
  day_start: string;
  day_end: string;
  notice_minutes: number;
  horizon_days: number;
  buffer_minutes: number;
  max_per_day: number | null;
  place: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}

export const MEETING_FIELDS = "id, company_id, link_id, host_id, visit_id, title, place, guest_name, guest_email, guest_phone, guest_note, starts_at, ends_at, status, cancelled_by, cancelled_at, created_at";

export interface MeetingRow {
  id: string;
  company_id: string;
  link_id: string | null;
  host_id: string | null;
  visit_id: string | null;
  title: string;
  place: string | null;
  guest_name: string;
  guest_email: string;
  guest_phone: string | null;
  guest_note: string | null;
  starts_at: string;
  ends_at: string;
  status: "booked" | "cancelled";
  cancelled_by: "guest" | "business" | null;
  cancelled_at: string | null;
  created_at: string;
}

export interface MeetingCompany {
  id: string;
  name: string;
  slug: string;
  email: string | null;
  phone: string | null;
  address: unknown;
  timezone: string | null;
  country: string | null;
  settings: unknown;
}

export const COMPANY_FIELDS = "id, name, slug, email, phone, address, timezone, country, settings";

const hhmm = (time: string) => time.slice(0, 5);
const daysApart = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
/** The most days one look at a link's openings covers. */
export const MEETING_WEEK_DAYS = 7;

/** The first and last day a link offers, where the business is: from today, for its horizon. */
export function linkDays(now: Date, timeZone: string, link: Pick<LinkRow, "horizon_days">) {
  const first = localDate(now, timeZone);
  return { first, last: addDays(first, Math.max(1, link.horizon_days) - 1) };
}

/** Minutes between the starts offered: the meeting's length, up to half an hour (a 15-minute call every quarter hour). */
export const linkStep = (link: Pick<LinkRow, "minutes">) => Math.min(Math.max(link.minutes, 15), 30);

/**
 * The times a link offers on up to a week of days from `from`: its days and hours, from its notice
 * for its horizon, each as long as its meetings, with its free time kept clear around whatever the
 * person is busy with, and no day that already has its most bookings.
 */
export function linkOpenings(look: {
  now: Date;
  timeZone: string;
  link: Pick<LinkRow, "minutes" | "days" | "day_start" | "day_end" | "notice_minutes" | "horizon_days" | "buffer_minutes" | "max_per_day">;
  busy: BusyTime[];
  booked?: Record<string, number>;
  from?: string;
  days?: number;
}): OpenSlot[] {
  const { link } = look;
  const { first, last } = linkDays(look.now, look.timeZone, link);
  const from = look.from && look.from > first ? look.from : first;
  if (from > last) return [];
  const days = Math.max(0, Math.min(look.days ?? MEETING_WEEK_DAYS, MEETING_WEEK_DAYS, daysApart(from, last) + 1));
  const pad = link.buffer_minutes * 60_000;
  const soonest = look.now.getTime() + link.notice_minutes * 60_000;
  const seen = new Set<string>();
  return openSlots({
    now: look.now,
    timeZone: look.timeZone,
    hours: { start: hhmm(link.day_start), end: hhmm(link.day_end) },
    workdays: link.days,
    lengthMin: link.minutes,
    busy: look.busy.map((b) => ({ start: b.start - pad, end: b.end + pad })),
    stepMin: linkStep(link),
    windowMin: 0,
    leadDays: daysApart(localDate(look.now, look.timeZone), from),
    days,
  }).filter(
    (slot) =>
      Date.parse(slot.starts_at!) >= soonest &&
      !(link.max_per_day && (look.booked?.[slot.date] ?? 0) >= link.max_per_day) &&
      !seen.has(slot.starts_at!) &&
      Boolean(seen.add(slot.starts_at!)),
  );
}

/** When the person is busy, and how many from this link each day has, from `from` to `to`. */
async function linkSchedule(admin: Db, company: MeetingCompany, link: LinkRow, from: string, to: string) {
  const tz = company.timezone || "UTC";
  const pad = link.buffer_minutes * 60_000;
  const start = zonedTimeToUtc(from, "00:00", tz).getTime() - pad;
  const end = zonedTimeToUtc(addDays(to, 1), "00:00", tz).getTime() + pad;
  const [busy, booked] = await Promise.all([
    admin.rpc("person_busy_times", { p_company: company.id, p_user: link.user_id, p_from: new Date(start).toISOString(), p_to: new Date(end).toISOString() }),
    link.max_per_day
      ? admin.from("meetings").select("starts_at").eq("link_id", link.id).eq("status", "booked").gte("starts_at", new Date(start).toISOString()).lt("starts_at", new Date(end).toISOString())
      : Promise.resolve({ data: [] as Array<{ starts_at: string }>, error: null }),
  ]);
  if (busy.error) throw dbError(busy.error);
  if (booked.error) throw dbError(booked.error);
  const counts: Record<string, number> = {};
  for (const m of booked.data ?? []) {
    const day = localDate(new Date(m.starts_at), tz);
    counts[day] = (counts[day] ?? 0) + 1;
  }
  return { busy: (busy.data ?? []).map((b) => ({ start: Date.parse(b.starts_at), end: Date.parse(b.ends_at) })), booked: counts };
}

/** A week of a link's open times: from `from`, or its first day. Times only, never what fills the rest. */
export async function meetingOpenings(admin: Db, company: MeetingCompany, link: LinkRow, look: { from?: string; now?: Date } = {}) {
  const now = look.now ?? new Date();
  const tz = company.timezone || "UTC";
  const { first, last } = linkDays(now, tz, link);
  const from = look.from && look.from > first ? look.from : first;
  const to = addDays(from, MEETING_WEEK_DAYS - 1) > last ? last : addDays(from, MEETING_WEEK_DAYS - 1);
  if (from > last) return { from, to: last, first, last, slots: [] as OpenSlot[] };
  const { busy, booked } = await linkSchedule(admin, company, link, from, to);
  return { from, to, first, last, slots: linkOpenings({ now, timeZone: tz, link, busy, booked, from }) };
}

/** The first week that has an opening (the last week looked at when none does). */
export async function firstOpenMeetingWeek(admin: Db, company: MeetingCompany, link: LinkRow, now = new Date()) {
  let week = await meetingOpenings(admin, company, link, { now });
  while (!week.slots.length && week.to < week.last) week = await meetingOpenings(admin, company, link, { now, from: addDays(week.to, 1) });
  return week;
}

/** Whether a link still offers this start: it's one of that day's openings right now. */
export async function offersTime(admin: Db, company: MeetingCompany, link: LinkRow, startsAt: string, now = new Date()) {
  const tz = company.timezone || "UTC";
  const day = localDate(new Date(startsAt), tz);
  const { first, last } = linkDays(now, tz, link);
  if (day < first || day > last) return false;
  const { busy, booked } = await linkSchedule(admin, company, link, day, day);
  return linkOpenings({ now, timeZone: tz, link, busy, booked, from: day, days: 1 }).some((s) => Date.parse(s.starts_at!) === Date.parse(startsAt));
}

/** What the public page needs besides the times: the zone they're in, and how long a meeting is. */
export function meetingView(company: MeetingCompany, link: LinkRow, now = new Date()) {
  const tz = company.timezone || "UTC";
  return { timezone: tz, timezone_label: timeZoneLabel(tz, now), minutes: link.minutes, window_min: 0, needs_ok: false, needs_postal_code: false, ...linkDays(now, tz, link) };
}

/** A new meeting page key, the SHA-256 it's looked up by, and the key sealed for a later email. */
export async function newMeetingCode(env: Env) {
  const code = randomId(32);
  return { code, hash: await sha256(code), sealed: await encryptJson(env, { token: code }) };
}

/** A meeting's page key again, for an email about it. */
async function meetingCode(env: Env, admin: Db, meetingId: string): Promise<string | null> {
  const { data } = await admin.from("meetings").select("cancel_token_sealed").eq("id", meetingId).maybeSingle();
  if (!data?.cancel_token_sealed) return null;
  return (await decryptJson<{ token: string }>(env, data.cancel_token_sealed)).token;
}

export const meetingPage = (base: string, code: string) => `${base}/meeting/${code}`;

/** The person's name as a guest sees it (their profile's), or the company's when they have none. */
export async function hostName(admin: Db, userId: string | null, fallback: string) {
  if (!userId) return fallback;
  const { data } = await admin.from("profiles").select("full_name").eq("user_id", userId).maybeSingle();
  return (data?.full_name ?? "").trim() || fallback;
}

/** In the business's language, with usted: what the guest is sent and shown. */
export const guestWords = (company: Pick<MeetingCompany, "settings">): Translate => clientTranslator(null, company.settings);

/** "Tue, Dec 22 at 10:00 AM" where the business is, in the guest's words. */
export const meetingWhen = (t: Translate, company: MeetingCompany, startsAt: string) =>
  slotLabel({ date: localDate(new Date(startsAt), company.timezone || "UTC"), starts_at: startsAt }, company.timezone || "UTC", 0, company.country, t.locale);

/** The calendar file for a meeting: with whom, where, and the page to cancel it from. */
export function meetingCalendar(t: Translate, company: MeetingCompany, meeting: Pick<MeetingRow, "id" | "title" | "place" | "starts_at" | "ends_at" | "status">, host: string, page: string | null) {
  return buildCalendar(
    company.name,
    [
      {
        uid: `${meeting.id}@crewtavo`,
        title: t(msg("{title} with {name}"), { title: meeting.title, name: host }),
        start: new Date(meeting.starts_at),
        end: new Date(meeting.ends_at),
        location: meeting.place,
        description: page ? t(msg("To cancel: {link}"), { link: page }) : null,
        cancelled: meeting.status === "cancelled",
        updated: new Date(),
      },
    ],
    t.locale,
  );
}

type GuestEmail = "booked" | "cancelled" | "moved";

/** A guest email's subject and lines: the link's words, the person's name and the time, nothing the guest typed. */
export function guestEmailWords(t: Translate, company: MeetingCompany, meeting: Pick<MeetingRow, "title" | "place" | "starts_at">, host: string, kind: GuestEmail, page: string | null) {
  const when = meetingWhen(t, company, meeting.starts_at);
  const subject =
    kind === "booked"
      ? t(msg("Booked: {title} with {name}, {when}"), { title: meeting.title, name: host, when })
      : kind === "cancelled"
        ? t(msg("Cancelled: {title} with {name}"), { title: meeting.title, name: host })
        : t(msg("New time: {title} with {name}, {when}"), { title: meeting.title, name: host, when });
  const lines = [
    kind === "booked"
      ? endWithStop(t(msg("Your time with {name} at {company} is booked for {when}"), { name: host, company: company.name, when }))
      : kind === "cancelled"
        ? endWithStop(t(msg("{company} cancelled your time with {name} on {when}"), { company: company.name, name: host, when }))
        : endWithStop(t(msg("{company} moved your time with {name} to {when}"), { company: company.name, name: host, when })),
    kind !== "cancelled" && meeting.place ? t(msg("Where: {place}"), { place: meeting.place }) : null,
    kind !== "cancelled" && page ? t(msg("To cancel, open your booking:")) : null,
    kind !== "cancelled" ? page : null,
    company.phone ? t(msg("Questions? Reply to this email or call {phone}."), { phone: company.phone }) : t(msg("Questions? Reply to this email.")),
  ].filter((line): line is string => Boolean(line));
  return { subject, lines };
}

/**
 * Tells whoever booked: booked (with the calendar file and their page), cancelled by the business,
 * or moved by the business to a new time. Only the link's own words and the time, never anything
 * the guest typed, so the page can't be used to send a stranger words of someone else's choosing.
 */
export async function emailGuest(env: Env, admin: Db, base: string | null, company: MeetingCompany, meeting: MeetingRow, kind: GuestEmail, code: string | null) {
  if (!(await emailReady(env, company.id))) return { sent: false };
  const t = guestWords(company);
  const host = await hostName(admin, meeting.host_id, company.name);
  const page = base && code ? meetingPage(base, code) : null;
  const { subject, lines } = guestEmailWords(t, company, meeting, host, kind, page);
  const email = renderEmail({
    companyName: company.name,
    logo: base ? logoImage(base, company.id, company.settings) : null,
    text: lines.join("\n\n"),
    footer: companyFooter(company),
    ...(kind !== "cancelled" && page ? { button: t(msg("Open your booking")) } : {}),
    base: base ?? undefined,
    locale: t.locale,
  });
  const ics = kind === "cancelled" ? meetingCalendar(t, company, { ...meeting, status: "cancelled" }, host, null) : meetingCalendar(t, company, meeting, host, page);
  return sendEmail(
    env,
    {
      to: meeting.guest_email,
      subject,
      text: email.text,
      html: email.html,
      replyTo: company.email ?? undefined,
      fromName: company.name,
      attachments: [{ filename: "booking.ics", contentType: "text/calendar; charset=utf-8", content: new TextEncoder().encode(ics) }],
    },
    company.id,
  );
}

/** The schedule entry's words for the person whose link it is, in the business's own language. */
export function entryWords(t: Translate, link: Pick<LinkRow, "title" | "place">, guest: { name: string; email: string; phone?: string | null; note?: string | null }) {
  return {
    title: t(msg("{title} with {name}"), { title: link.title, name: guest.name }).slice(0, 200),
    notes: [
      t(msg("Booked from your booking link by {name}."), { name: guest.name }),
      [guest.email, guest.phone].filter(Boolean).join(" · "),
      link.place ? t(msg("Where: {place}"), { place: link.place }) : null,
      guest.note ? `${t(msg("Their note:"))}\n${guest.note}` : null,
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

type Followed = MeetingRow & { visit: { status: string; starts_at: string | null; ends_at: string | null } | null; company: MeetingCompany | null };
const FOLLOW_FIELDS = `${MEETING_FIELDS}, visit:visits(status, starts_at, ends_at), company:companies(${COMPANY_FIELDS})`;

/**
 * The business cancelled, deleted or moved a booked meeting's entry on the schedule: the meeting
 * follows it, and whoever booked is told. Each change is claimed with its own update first, so two
 * servers (or the task and a person's own press) never send the same email twice.
 */
async function followOne(env: Env, admin: Db, base: string | null, row: Followed): Promise<boolean> {
  const { visit, company, ...meeting } = row;
  if (!company) return false;
  // Cancelled, deleted, or taken off the calendar (unscheduled): the time isn't happening.
  if (!visit || visit.status === "cancelled" || visit.status === "unscheduled" || !visit.starts_at || !visit.ends_at) {
    const { data: claimed } = await admin
      .from("meetings")
      .update({ status: "cancelled", cancelled_by: "business", cancelled_at: new Date().toISOString() })
      .eq("id", meeting.id)
      .eq("status", "booked")
      .select("id");
    if (!claimed?.length || Date.parse(meeting.starts_at) <= Date.now()) return false;
    await emailGuest(env, admin, base, company, meeting, "cancelled", null).catch((e) => console.error("A cancelled meeting's email didn't go", e));
    return true;
  }
  if (Date.parse(visit.starts_at) === Date.parse(meeting.starts_at) && Date.parse(visit.ends_at) === Date.parse(meeting.ends_at)) return false;
  const { data: claimed } = await admin
    .from("meetings")
    .update({ starts_at: visit.starts_at, ends_at: visit.ends_at })
    .eq("id", meeting.id)
    .eq("status", "booked")
    .eq("starts_at", meeting.starts_at)
    .eq("ends_at", meeting.ends_at)
    .select("id");
  if (!claimed?.length || Date.parse(visit.starts_at) <= Date.now()) return false;
  const code = await meetingCode(env, admin, meeting.id);
  await emailGuest(env, admin, base, company, { ...meeting, starts_at: visit.starts_at, ends_at: visit.ends_at }, "moved", code).catch((e) => console.error("A moved meeting's email didn't go", e));
  return true;
}

/** Every booked meeting whose entry the business changed (the meetings task, every few minutes). */
export async function followScheduleChanges(env: Env, admin: Db, base: string | null) {
  const { data, error } = await admin.from("meetings").select(FOLLOW_FIELDS).eq("status", "booked").gt("ends_at", new Date().toISOString()).order("starts_at").limit(1000);
  if (error) throw dbError(error);
  let told = 0;
  for (const row of (data ?? []) as unknown as Followed[]) if (await followOne(env, admin, base, row)) told++;
  return told;
}
