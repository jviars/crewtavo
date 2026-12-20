/**
 * Sharing the schedule with another business, and asking for theirs (services/calendarShares.ts).
 *
 * Owners and admins, never an AI assistant (the links outlast it, lib/noAssistants.ts):
 *   GET    /api/calendar-shares              the businesses it's shared with, with their links
 *   POST   /api/calendar-shares              share with one more, and email the invite if asked
 *   PATCH  /api/calendar-shares/:id          rename it, or change what it shows
 *   POST   /api/calendar-shares/:id/email    email the invite (again), opening it for 30 more days
 *   DELETE /api/calendar-shares/:id          stop: our link stops working and their calendar comes off ours
 *
 * Without signing in, by a link's own code:
 *   GET    /api/shared-calendar/<code>.ics          the calendar we send them
 *   GET    /api/public/calendar-invites/:code       the invite page
 *   POST   /api/public/calendar-invites/:code       their calendar's link, once
 */
import { ADMINS } from "@crewtavo/core";
import { msg } from "@crewtavo/core/i18n";
import { brandColor } from "@crewtavo/core/social";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireCompany, requireUser } from "../lib/auth";
import { decryptJson } from "../lib/crypto";
import { mustWrite, noteFailedWrite } from "../lib/dbWrite";
import { appUrl, dbError, HttpError, must, param, readJson, uuid } from "../lib/http";
import { buildCalendar } from "../lib/ics";
import { allow } from "../lib/limit";
import { noAssistants } from "../lib/noAssistants";
import { adminClient } from "../lib/supabase";
import { clientIp } from "../lib/visitor";
import {
  addTheirCalendar,
  CODE,
  companyOf,
  companyWords,
  emailInvite,
  feedLink,
  inviteOpen,
  inviteUntil,
  newCodes,
  SHARE_FIELDS,
  shareEvents,
  sharesOff,
  shareView,
  sha256,
  type ShareRow,
} from "../services/calendarShares";
import { logoImage } from "../services/logo";

export const calendarShares = new Hono<AppEnv>();

const manage = [requireUser, noAssistants, requireCompany(ADMINS, "apps")] as const;
const OFF = msg("Sharing calendars with other businesses is off on the demo.");
const NOT_FOUND = msg("That share isn't here any more.");

const shows = z.enum(["none", "busy", "work"]);
const email = z.email("Enter their email address.").max(254);

async function loadShare(c: { env: AppEnv["Bindings"]; var: AppEnv["Variables"] }, id: string): Promise<ShareRow> {
  return must(await adminClient(c.env).from("calendar_shares").select(SHARE_FIELDS).eq("id", id).eq("company_id", c.var.companyId).maybeSingle(), NOT_FOUND) as ShareRow;
}

calendarShares.get("/calendar-shares", ...manage, async (c) => {
  const admin = adminClient(c.env);
  const rows = must(await admin.from("calendar_shares").select(SHARE_FIELDS).eq("company_id", c.var.companyId).order("created_at")) as ShareRow[];
  const base = appUrl(c);
  return c.json({ shares: await Promise.all(rows.map((row) => shareView(c.env, admin, base, row))), off: sharesOff(c.env) });
});

calendarShares.post("/calendar-shares", ...manage, async (c) => {
  if (sharesOff(c.env)) throw new HttpError(403, OFF);
  const body = await readJson(
    c,
    z.object({
      name: z.string().trim().min(1, "Enter who it's for.").max(80),
      email: email.optional(),
      shows: shows.default("busy"),
      crew_id: uuid.nullable().optional(),
      ask_theirs: z.boolean().default(true),
      send: z.boolean().default(false),
    }),
  );
  if (body.shows === "none" && !body.ask_theirs) throw new HttpError(400, msg("Share your schedule, ask for theirs, or both."));
  if (body.send && !body.email) throw new HttpError(400, msg("Enter their email address."));
  const admin = adminClient(c.env);
  const { data: row, error } = await admin
    .from("calendar_shares")
    .insert({
      company_id: c.var.companyId,
      name: body.name,
      email: body.email ?? null,
      shows: body.shows,
      crew_id: body.crew_id ?? null,
      ask_theirs: body.ask_theirs,
      invite_until: inviteUntil(),
      created_by: c.var.userId,
      ...(await newCodes(c.env)),
    })
    .select(SHARE_FIELDS)
    .single();
  // A crew from another company, or one deleted meanwhile, is turned down by its key.
  if (error) throw error.code === "23503" ? new HttpError(400, msg("That crew isn't here any more.")) : dbError(error);
  const share = row as ShareRow;
  const base = appUrl(c);
  let emailed: { sent: boolean; reason?: string } | null = null;
  if (body.send && body.email) emailed = await sendInvite(c, share, body.email);
  return c.json({ share: await shareView(c.env, admin, base, emailed?.sent ? { ...share, emailed_at: new Date().toISOString() } : share), emailed }, 201);
});

/** Emails the invite and notes when it went. Not sent is said, not thrown: the share is made either way. */
async function sendInvite(c: Parameters<typeof appUrl>[0], share: ShareRow, to: string) {
  const admin = adminClient(c.env);
  const company = await companyOf(admin, c.var.companyId);
  const result = await emailInvite(c.env, appUrl(c), share, company, to);
  if (result.sent) {
    await noteFailedWrite(admin.from("calendar_shares").update({ emailed_at: new Date().toISOString(), email: to }).eq("id", share.id), "note an emailed calendar invite", { company_id: share.company_id });
  }
  return { sent: result.sent, reason: result.sent ? undefined : (result.reason ?? msg("The email didn't go. Copy the invite link and send it yourself.")) };
}

calendarShares.patch("/calendar-shares/:id", ...manage, async (c) => {
  const id = param(c, "id");
  const body = await readJson(c, z.object({ name: z.string().trim().min(1).max(80).optional(), shows: shows.optional() }));
  const before = await loadShare(c, id);
  if (body.shows === "none" && !before.ask_theirs) throw new HttpError(400, msg("Share your schedule, ask for theirs, or both."));
  const admin = adminClient(c.env);
  await mustWrite(admin.from("calendar_shares").update(body).eq("id", id).eq("company_id", c.var.companyId));
  return c.json(await shareView(c.env, admin, appUrl(c), await loadShare(c, id)));
});

calendarShares.post("/calendar-shares/:id/email", ...manage, async (c) => {
  if (sharesOff(c.env)) throw new HttpError(403, OFF);
  const id = param(c, "id");
  const body = await readJson(c, z.object({ email }));
  let share = await loadShare(c, id);
  const admin = adminClient(c.env);
  // Sending it again opens it again, while their calendar hasn't come.
  if (share.ask_theirs && !share.source_id && !inviteOpen(share)) {
    const until = inviteUntil();
    await mustWrite(admin.from("calendar_shares").update({ invite_until: until }).eq("id", id));
    share = { ...share, invite_until: until };
  }
  const emailed = await sendInvite(c, share, body.email);
  return c.json({ share: await shareView(c.env, admin, appUrl(c), await loadShare(c, id)), emailed });
});

calendarShares.delete("/calendar-shares/:id", ...manage, async (c) => {
  const id = param(c, "id");
  const share = await loadShare(c, id);
  const admin = adminClient(c.env);
  await mustWrite(admin.from("calendar_shares").delete().eq("id", id).eq("company_id", c.var.companyId));
  // Their calendar was sent for this share: it goes with it.
  if (share.source_id) await mustWrite(admin.from("calendar_sources").delete().eq("id", share.source_id).eq("company_id", c.var.companyId));
  return c.json({ ok: true });
});

// ---- Without signing in --------------------------------------------------------------------------

async function byCode(c: { env: AppEnv["Bindings"] }, column: "feed_token_hash" | "invite_token_hash", code: string): Promise<ShareRow | null> {
  if (!CODE.test(code)) return null;
  const { data, error } = await adminClient(c.env).from("calendar_shares").select(SHARE_FIELDS).eq(column, await sha256(code)).maybeSingle();
  if (error) throw dbError(error);
  return data as ShareRow | null;
}

calendarShares.get("/shared-calendar/:file", async (c) => {
  if (sharesOff(c.env)) throw new HttpError(404, msg("Calendar not found."));
  const share = await byCode(c, "feed_token_hash", (c.req.param("file") ?? "").replace(/\.ics$/i, ""));
  if (!share || share.shows === "none") throw new HttpError(404, msg("Calendar not found."));
  const admin = adminClient(c.env);
  const company = await companyOf(admin, share.company_id);
  const { name, events, language } = await shareEvents(admin, share, company);
  if (!share.last_used_at || Date.now() - Date.parse(share.last_used_at) > 3_600_000) {
    await noteFailedWrite(admin.from("calendar_shares").update({ last_used_at: new Date().toISOString() }).eq("id", share.id), "note a shared calendar's use", { company_id: share.company_id });
  }
  return c.body(buildCalendar(name, events, language), 200, {
    "Content-Type": "text/calendar; charset=utf-8",
    "Content-Disposition": 'inline; filename="schedule.ics"',
    "Cache-Control": "private, max-age=300",
  });
});

const INVITE_GONE = msg("This invite isn't here any more. Ask the business that sent it for a new one.");

calendarShares.get("/public/calendar-invites/:code", async (c) => {
  const share = await byCode(c, "invite_token_hash", c.req.param("code") ?? "");
  if (!share) throw new HttpError(404, INVITE_GONE);
  const admin = adminClient(c.env);
  const company = await companyOf(admin, share.company_id);
  const base = appUrl(c);
  let feed: string | null = null;
  if (share.shows !== "none") {
    feed = feedLink(base, (await decryptJson<{ token: string }>(c.env, share.feed_token_sealed)).token);
  }
  return c.json({
    locale: companyWords(company).locale,
    company: { name: company.name, logo: logoImage("", company.id, company.settings)?.src ?? null, color: brandColor(company.settings) },
    name: share.name,
    shows: share.shows,
    feed_url: feed,
    ask: share.ask_theirs,
    open: inviteOpen(share) && !sharesOff(c.env),
    sent: Boolean(share.source_id),
    until: share.invite_until,
  });
});

calendarShares.post("/public/calendar-invites/:code", async (c) => {
  if (sharesOff(c.env)) throw new HttpError(403, OFF);
  const { url } = await readJson(c, z.object({ url: z.string().trim().min(8, "Paste your calendar's link.").max(2000) }));
  const share = await byCode(c, "invite_token_hash", c.req.param("code") ?? "");
  if (!share) throw new HttpError(404, INVITE_GONE);
  // Each try reads a link from the internet: a few an hour, from one place and for one invite.
  if (!(await allow(c.env, `calendar-invite:ip:${clientIp(c)}`, 10, 60 * 60)) || !(await allow(c.env, `calendar-invite:${share.id}`, 6, 60 * 60))) {
    throw new HttpError(429, msg("Too many tries. Wait a while and try again."));
  }
  const admin = adminClient(c.env);
  await addTheirCalendar(c.env, admin, share, await companyOf(admin, share.company_id), url);
  return c.json({ ok: true });
});
