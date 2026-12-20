/**
 * A person's own booking link (services/meetings.ts). Signed in, each person sets up their own
 * (Settings → Your booking link), sees what's booked from it and can cancel. Without signing in,
 * /public/meet/<company>/<link> shows its open times and books one, and /public/meetings/<key> is
 * the page of one time booked, where whoever booked it can cancel.
 *
 * The public side says nothing about the person's schedule beyond which times are open, and holds
 * down what a stranger can do with it: a visitor, a link and an email address can each book only a
 * few times, Turnstile is checked when it's set up, and the times are checked again under a lock.
 */
import { languageChoice, msg } from "@crewtavo/core/i18n";
import { brandColor } from "@crewtavo/core/social";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireCompany, requireUser } from "../lib/auth";
import { mustWrite } from "../lib/dbWrite";
import { appUrl, dbError, HttpError, isoDate, must, param, readJson, savedLocale } from "../lib/http";
import { allow } from "../lib/limit";
import { noAssistants } from "../lib/noAssistants";
import { adminClient, type Db } from "../lib/supabase";
import { clientIp } from "../lib/visitor";
import { companyWords, sha256 } from "../services/calendarShares";
import { logoImage } from "../services/logo";
import {
  COMPANY_FIELDS,
  emailGuest,
  entryWords,
  firstOpenMeetingWeek,
  guestWords,
  hostName,
  LINK_FIELDS,
  LINK_ROLES,
  MEETING_CODE,
  MEETING_FIELDS,
  meetingCalendar,
  meetingOpenings,
  meetingPage,
  meetingsOff,
  meetingView,
  newMeetingCode,
  offersTime,
  type LinkRow,
  type MeetingCompany,
  type MeetingRow,
} from "../services/meetings";
import { verifyTurnstile } from "./public";

export const bookingLinks = new Hono<AppEnv>();

const mine = [requireUser, noAssistants, requireCompany(LINK_ROLES)] as const;
const OFF = msg("Booking links are off on the demo.");
const LINK_GONE = msg("This booking link isn't taking bookings.");
const MEETING_GONE = msg("This booking isn't here any more.");
const TOO_MANY = msg("Too many tries. Wait a while and try again.");

const meetUrl = (base: string, companySlug: string, slug: string) => `${base}/meet/${companySlug}/${slug}`;

/** A name for a new link from the person's own: "Dana Hughes" → "dana-hughes". */
export function slugFrom(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug.length >= 3 ? slug : "meet";
}

// ---- The person's own link -----------------------------------------------------------------------

async function companyOf(admin: Db, id: string): Promise<MeetingCompany> {
  return must(await admin.from("companies").select(COMPANY_FIELDS).eq("id", id).maybeSingle()) as MeetingCompany;
}

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, msg("Use a time like 09:00."));
const linkBody = z
  .object({
    slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/, msg("Use 3 to 40 letters, numbers and dashes, starting and ending with a letter or number.")),
    active: z.boolean(),
    title: z.string().trim().min(1, msg("Give it a name.")).max(80),
    minutes: z.number().int().min(15).max(240),
    days: z.array(z.number().int().min(0).max(6)).min(1, msg("Pick at least one day.")).max(7),
    day_start: time,
    day_end: time,
    notice_minutes: z.number().int().min(0).max(20160),
    horizon_days: z.number().int().min(1).max(90),
    buffer_minutes: z.number().int().min(0).max(120),
    max_per_day: z.number().int().min(1).max(24).nullable(),
    place: z.string().trim().max(200).nullable(),
    note: z.string().trim().max(1000).nullable(),
  })
  .refine((b) => b.day_end > b.day_start, { message: msg("End the day after it starts."), path: ["day_end"] });

/** Your link, its address, and what's booked from it next. */
bookingLinks.get("/booking-link", ...mine, async (c) => {
  const admin = adminClient(c.env);
  const [company, found, profile] = await Promise.all([
    companyOf(admin, c.var.companyId),
    admin.from("booking_links").select(LINK_FIELDS).eq("company_id", c.var.companyId).eq("user_id", c.var.userId).maybeSingle(),
    admin.from("profiles").select("full_name").eq("user_id", c.var.userId).maybeSingle(),
  ]);
  if (found.error) throw dbError(found.error);
  const link = found.data as LinkRow | null;
  const coming = link
    ? must(
        await admin
          .from("meetings")
          .select(MEETING_FIELDS)
          .eq("company_id", c.var.companyId)
          .eq("host_id", c.var.userId)
          .eq("status", "booked")
          .gt("ends_at", new Date().toISOString())
          .order("starts_at")
          .limit(20),
      )
    : [];
  return c.json({
    off: meetingsOff(c.env),
    link,
    url: link ? meetUrl(appUrl(c), company.slug, link.slug) : null,
    base: `${appUrl(c)}/meet/${company.slug}/`,
    suggested_slug: slugFrom(profile.data?.full_name ?? ""),
    timezone: company.timezone || "UTC",
    coming: coming as MeetingRow[],
  });
});

/** Make or change your link. */
bookingLinks.put("/booking-link", ...mine, async (c) => {
  if (meetingsOff(c.env)) throw new HttpError(403, OFF);
  const body = await readJson(c, linkBody);
  const admin = adminClient(c.env);
  const { data, error } = await admin
    .from("booking_links")
    .upsert(
      { company_id: c.var.companyId, user_id: c.var.userId, ...body, days: [...new Set(body.days)].sort(), place: body.place || null, note: body.note || null, updated_at: new Date().toISOString() },
      { onConflict: "company_id,user_id" },
    )
    .select(LINK_FIELDS)
    .single();
  if (error) throw error.code === "23505" ? new HttpError(409, msg("Another link here already has that name. Try another.")) : dbError(error);
  const company = await companyOf(admin, c.var.companyId);
  return c.json({ link: data, url: meetUrl(appUrl(c), company.slug, (data as LinkRow).slug) });
});

/** Take your link down. What's booked from it stays on the schedule. */
bookingLinks.delete("/booking-link", ...mine, async (c) => {
  await mustWrite(adminClient(c.env).from("booking_links").delete().eq("company_id", c.var.companyId).eq("user_id", c.var.userId));
  return c.json({ ok: true });
});

/** Cancel a time booked from your link: its entry comes off the schedule, and whoever booked is told. */
bookingLinks.post("/booking-link/meetings/:id/cancel", ...mine, async (c) => {
  const id = param(c, "id");
  const admin = adminClient(c.env);
  const meeting = must(
    await admin.from("meetings").select(MEETING_FIELDS).eq("id", id).eq("company_id", c.var.companyId).eq("host_id", c.var.userId).maybeSingle(),
    MEETING_GONE,
  ) as MeetingRow;
  const { data: cancelled, error } = await admin.rpc("cancel_meeting", { p_meeting: meeting.id, p_by: "business", p_quiet: true });
  if (error) throw dbError(error);
  if (cancelled && Date.parse(meeting.starts_at) > Date.now()) {
    await emailGuest(c.env, admin, appUrl(c), await companyOf(admin, c.var.companyId), meeting, "cancelled", null).catch((e) => console.error("A cancelled meeting's email didn't go", e));
  }
  return c.json({ ok: true });
});

// ---- Without signing in --------------------------------------------------------------------------

/** The link at /meet/<company>/<link>, while it's on and its person is still on the team. */
async function findLink(c: { env: AppEnv["Bindings"]; req: { param: (name: string) => string | undefined } }) {
  const admin = adminClient(c.env);
  const company = must(await admin.from("companies").select(COMPANY_FIELDS).eq("slug", c.req.param("company") ?? "").maybeSingle(), LINK_GONE) as MeetingCompany;
  const link = must(
    await admin.from("booking_links").select(LINK_FIELDS).eq("company_id", company.id).eq("slug", (c.req.param("link") ?? "").toLowerCase()).eq("active", true).maybeSingle(),
    LINK_GONE,
  ) as LinkRow;
  const { data: member } = await admin.from("memberships").select("role").eq("company_id", company.id).eq("user_id", link.user_id).eq("active", true).maybeSingle();
  if (!member || !LINK_ROLES.includes(member.role as never)) throw new HttpError(404, LINK_GONE);
  return { admin, company, link };
}

bookingLinks.get("/public/meet/:company/:link", async (c) => {
  if (meetingsOff(c.env)) throw new HttpError(404, LINK_GONE);
  const { admin, company, link } = await findLink(c);
  const locale = languageChoice() ? savedLocale((company.settings as Record<string, unknown> | null)?.locale) : null;
  return c.json({
    ...(locale ? { locale } : {}),
    company: { name: company.name, logo: logoImage("", company.id, company.settings)?.src ?? null, color: brandColor(company.settings) },
    host: await hostName(admin, link.user_id, company.name),
    link: { title: link.title, minutes: link.minutes, place: link.place, note: link.note },
    booking: meetingView(company, link),
  });
});

/** A week of open times: from `from`, or with none, the first week that has one. */
bookingLinks.get("/public/meet/:company/:link/openings", async (c) => {
  if (meetingsOff(c.env)) throw new HttpError(404, LINK_GONE);
  if (!(await allow(c.env, `meet-openings:ip:${clientIp(c)}`, 120, 60 * 60))) throw new HttpError(429, TOO_MANY);
  const { admin, company, link } = await findLink(c);
  if (!(await allow(c.env, `meet-openings:link:${link.id}`, 3000, 60 * 60))) throw new HttpError(429, TOO_MANY);
  const from = isoDate.safeParse(c.req.query("from"));
  const week = from.success ? await meetingOpenings(admin, company, link, { from: from.data }) : await firstOpenMeetingWeek(admin, company, link);
  c.header("Cache-Control", "no-store");
  return c.json(week);
});

const bookBody = z.object({
  starts_at: z.iso.datetime({ offset: true }),
  name: z.string().trim().min(1, msg("Enter your name.")).max(120),
  email: z.email(msg("Enter your email.")).trim().max(254),
  phone: z.string().trim().max(40).optional(),
  note: z.string().trim().max(1000).optional(),
  turnstile_token: z.string().max(4000).optional(),
});

/**
 * The inbox an address reaches, for counting its bookings: ana+1@gmail.com and a.n.a@gmail.com both
 * reach ana@gmail.com, so they share its allowance. Only the count uses it; the address is kept and
 * emailed as typed.
 */
function inbox(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 0) return email.toLowerCase();
  const domain = email.slice(at + 1).toLowerCase();
  let local = email.slice(0, at).toLowerCase().split("+")[0]!;
  if (domain === "gmail.com" || domain === "googlemail.com") local = local.replaceAll(".", "");
  return `${local}@${domain}`;
}

/** Book a time. Answered with the page for it, which is also in the email. */
bookingLinks.post("/public/meet/:company/:link", async (c) => {
  if (meetingsOff(c.env)) throw new HttpError(403, OFF);
  if (!(await allow(c.env, `meet-book:ip:${clientIp(c)}`, 10, 60 * 60))) throw new HttpError(429, TOO_MANY);
  const body = await readJson(c, bookBody);
  const { admin, company, link } = await findLink(c);
  // A try that fails the check or asks for a time the link doesn't offer is turned away before it
  // counts against the link or the email: otherwise a few dozen empty tries would close the link to
  // every real guest for a day.
  await verifyTurnstile(c, body.turnstile_token);
  if (!(await offersTime(admin, company, link, body.starts_at))) throw new HttpError(409, msg("That time was just taken. Pick another."));
  const emailKey = await sha256(inbox(body.email));
  if (!(await allow(c.env, `meet-book:link:${link.id}`, 40, 24 * 60 * 60)) || !(await allow(c.env, `meet-book:email:${emailKey}`, 4, 24 * 60 * 60))) {
    throw new HttpError(429, TOO_MANY);
  }
  // The entry on their schedule is in the business's own words, as the team reads them.
  const words = entryWords(companyWords(company), link, { name: body.name, email: body.email, phone: body.phone, note: body.note });
  const { code, hash, sealed } = await newMeetingCode(c.env);
  const { data, error } = await admin.rpc("book_meeting", {
    p_link: link.id, p_starts_at: body.starts_at, p_title: words.title, p_notes: words.notes,
    p_name: body.name, p_email: body.email, p_phone: body.phone ?? "", p_note: body.note ?? "", p_cancel_hash: hash, p_cancel_sealed: sealed,
  });
  if (error) {
    if (error.code === "CBTKN") throw new HttpError(409, msg("That time was just taken. Pick another."));
    if (error.code === "CBONE") throw new HttpError(409, msg("You already have times booked from this link. To book another, cancel one from its email first."));
    if (error.code === "P0002") throw new HttpError(404, LINK_GONE);
    throw dbError(error);
  }
  const booked = data as { meeting_id: string; starts_at: string; ends_at: string };
  const meeting = must(await admin.from("meetings").select(MEETING_FIELDS).eq("id", booked.meeting_id).single()) as MeetingRow;
  const base = appUrl(c);
  const sent = await emailGuest(c.env, admin, base, company, meeting, "booked", code).catch((e) => {
    console.error("A booking's email didn't go", e);
    return { sent: false };
  });
  return c.json({ starts_at: meeting.starts_at, ends_at: meeting.ends_at, page: meetingPage(base, code), emailed: Boolean(sent.sent) });
});

async function byCode(env: AppEnv["Bindings"], code: string) {
  if (!MEETING_CODE.test(code)) return null;
  const admin = adminClient(env);
  const { data, error } = await admin.from("meetings").select(MEETING_FIELDS).eq("cancel_token_hash", await sha256(code)).maybeSingle();
  if (error) throw dbError(error);
  if (!data) return null;
  return { admin, meeting: data as MeetingRow, company: await companyOf(admin, (data as MeetingRow).company_id) };
}

/** One time booked, as whoever booked it sees it. */
bookingLinks.get("/public/meetings/:code", async (c) => {
  const found = await byCode(c.env, c.req.param("code") ?? "");
  if (!found) throw new HttpError(404, MEETING_GONE);
  const { admin, meeting, company } = found;
  const locale = languageChoice() ? savedLocale((company.settings as Record<string, unknown> | null)?.locale) : null;
  return c.json({
    ...(locale ? { locale } : {}),
    company: { name: company.name, logo: logoImage("", company.id, company.settings)?.src ?? null, color: brandColor(company.settings), phone: company.phone },
    host: await hostName(admin, meeting.host_id, company.name),
    title: meeting.title,
    place: meeting.place,
    starts_at: meeting.starts_at,
    ends_at: meeting.ends_at,
    timezone: company.timezone || "UTC",
    status: meeting.status,
    cancelled_by: meeting.cancelled_by,
    can_cancel: meeting.status === "booked" && Date.parse(meeting.starts_at) > Date.now(),
  });
});

/** Its calendar file, to add it to theirs. */
bookingLinks.get("/public/meetings/:code/calendar", async (c) => {
  const code = c.req.param("code") ?? "";
  const found = await byCode(c.env, code);
  if (!found) throw new HttpError(404, MEETING_GONE);
  const { admin, meeting, company } = found;
  const ics = meetingCalendar(guestWords(company), company, meeting, await hostName(admin, meeting.host_id, company.name), meetingPage(appUrl(c), code));
  return c.body(ics, 200, { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'attachment; filename="booking.ics"', "Cache-Control": "private, no-store" });
});

/** Whoever booked cancels: the entry comes off the person's schedule, and they're told by the schedule's own notice. */
bookingLinks.post("/public/meetings/:code/cancel", async (c) => {
  if (!(await allow(c.env, `meet-cancel:ip:${clientIp(c)}`, 20, 60 * 60))) throw new HttpError(429, TOO_MANY);
  const found = await byCode(c.env, c.req.param("code") ?? "");
  if (!found) throw new HttpError(404, MEETING_GONE);
  const { admin, meeting } = found;
  if (meeting.status !== "booked") return c.json({ ok: true });
  if (Date.parse(meeting.starts_at) <= Date.now()) throw new HttpError(409, msg("This time has passed, so it can't be cancelled here."));
  const { error } = await admin.rpc("cancel_meeting", { p_meeting: meeting.id, p_by: "guest" });
  if (error) throw dbError(error);
  return c.json({ ok: true });
});
