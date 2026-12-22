/**
 * The schedule: creating and changing visits, moving ones that are picked, a rain day, a crew's route,
 * open time, on-demand visits for many jobs, a recurring job's upcoming visits, and what to watch out
 * for with a visit being scheduled. The schedule screen reaches these through routes/schedule.ts, and
 * AI assistants through their tools (assistant-tools/schedule.ts, moveVisits.ts): both with the
 * person's own client, so the database decides which crews and people they may schedule
 * (private.schedules_crew).
 */
import { addDays, arrivalWindowMin, crewPeople, daysOff, DISPATCH, localDate, localTime, peopleAfterCrewChange, scheduleSettings, visitPeople, weekday, workdays, zonedTimeToUtc, type CrewPeople, type Permission, type Role } from "@crewtavo/core";
import { andList, orList } from "@crewtavo/core/andList";
import type { Condition } from "@crewtavo/core/automations";
import { crewFit, groupIds, visitHours, type Zone, type ZoneArea } from "@crewtavo/core/dispatch";
import { documentLabel } from "@crewtavo/core/equipment";
import { formatter } from "@crewtavo/core/format";
import { MOST_MOVED, rainDayHeard, type RainDayBusiness, type RainDayMiss, type RainDayWay } from "@crewtavo/core/rainDay";
import { contactMessages, type RecipientContact } from "@crewtavo/core/recipients";
import { z } from "zod";
import type { Env } from "../env";
import { dbError, HttpError, isoDate, must, uuid } from "../lib/http";
import { emailReady, smsReady } from "../lib/notify";
import { adminClient, type Db } from "../lib/supabase";
import { stoppedNumbers } from "./recipients";
import { materializeJob, recurringJob } from "../tasks";
import { arrivalTime, fitQuietly, NOT_AS_IT_WAS, STAYS, whyRefused } from "./routes";
import { settingsAs } from "../lib/companySettings";
import { msg, translator, type Translate } from "@crewtavo/core/i18n";

/** Who's asking, as requireCompany works it out. */
export interface Scope {
  db: Db;
  companyId: string;
  role: Role;
  permissions: readonly Permission[];
  /** Who's asking, for the record of who organized a route. */
  userId?: string;
}

/** The company's time zone. */
export async function companyTimeZone(s: Scope): Promise<string> {
  return must(await s.db.from("companies").select("timezone").eq("id", s.companyId).maybeSingle()).timezone;
}

/** The company's time zone, and its settings as the person reads them (settingsAs: the working days, the schedule's own settings and the time clock's are a crew's too). */
export async function companyZone(s: Scope): Promise<{ tz: string; settings: Record<string, any> }> {
  const [tz, settings] = await Promise.all([companyTimeZone(s), settingsAs(s.db, s.companyId)]);
  return { tz, settings };
}

export const VISIT_FIELDS =
  "id, title, kind, status, scheduled_on, starts_at, ends_at, route_order, time_fixed, hold_reason, crew_id, notes, address, series_id, series_day, series_total, job:jobs(id, number, title, visit_duration_min, client:clients(id, display_name)), property:properties(id, line1, line2, city, region, postal_code, lat, lng), assignees:visit_assignees(user_id), equipment:visit_equipment(equipment_id)";

/** Whether a date is one of the days in `off` (daysOff()). */
const isOff = (off: readonly number[], date: string) => off.includes(weekday(date));

/**
 * Change a visit's people or equipment to `wanted`, touching only what was added or removed. New
 * ones go on before old ones come off: a visit with nobody listed goes by its crew, so a list left
 * empty for a moment would tell the whole crew they're on it, and then that they're off again.
 */
async function syncLinks(s: Scope, table: "visit_assignees" | "visit_equipment", column: "user_id" | "equipment_id", visitId: string, wanted: string[], notYours: string) {
  const current = (must(await s.db.from(table).select(column).eq("visit_id", visitId)) as unknown as Array<Record<string, string>>).map((r) => r[column]!);
  const next = [...new Set(wanted)];
  const removed = current.filter((x) => !next.includes(x));
  const added = next.filter((x) => !current.includes(x));
  if (added.length) {
    const ins = await s.db.from(table).insert(added.map((id) => ({ company_id: s.companyId, visit_id: visitId, [column]: id })) as never);
    if (ins.error) throw ins.error.code === "42501" ? new HttpError(403, notYours) : dbError(ins.error);
  }
  if (removed.length) {
    const del = await s.db.from(table).delete().eq("visit_id", visitId).in(column, removed).select(column);
    if (del.error) throw dbError(del.error);
    if (del.data.length < removed.length) throw new HttpError(403, notYours);
  }
}

/** The days multi-day work is on: `days` of them from `first`, passing over the ones in `off` after it. */
export function workDates(first: string, days: number, off: readonly number[]): string[] {
  const dates = [first];
  for (let d = addDays(first, 1); dates.length < days; d = addDays(d, 1)) if (!isOff(off, d)) dates.push(d);
  return dates;
}

const STATUSES = ["unscheduled", "scheduled", "en_route", "in_progress", "completed", "cancelled"] as const;

export const newVisitInput = z.object({
  title: z.string().trim().min(1).max(200),
  kind: z.enum(["job", "assessment", "task", "event"]).default("job"),
  job_id: uuid.nullable().optional(),
  request_id: uuid.nullable().optional(),
  /** The estimate a site visit is for (Roofing → Book a time). */
  quote_id: uuid.nullable().optional(),
  property_id: uuid.nullable().optional(),
  /** Where it is when there's no client property (a task at the supply yard). */
  address: z.string().trim().max(300).nullable().optional(),
  crew_id: uuid.nullable().optional(),
  status: z.enum(STATUSES).default("scheduled"),
  notes: z.string().max(5000).nullable().optional(),
  scheduled_on: isoDate.nullable().optional(),
  starts_at: z.iso.datetime({ offset: true }).nullable().optional(),
  ends_at: z.iso.datetime({ offset: true }).nullable().optional(),
  /** Keep this start time when the route is organized. */
  time_fixed: z.boolean().optional(),
  days: z.number().int().min(1).max(30).default(1),
  skip_weekends: z.boolean().default(true),
  assignee_ids: z.array(uuid).max(20).default([]),
  equipment_ids: z.array(uuid).max(30).default([]),
});

/**
 * A request with an estimate visit is "Assessment booked", not New. Answers whether it's still New
 * after this: a crew lead may schedule the visit but not change the request. The visit is made by
 * now, so nothing here fails it.
 */
async function requestStaysNew(s: Scope, requestId: string): Promise<boolean> {
  const booked = await s.db.from("requests").update({ status: "assessment_scheduled" }).eq("id", requestId).eq("company_id", s.companyId).eq("status", "new").select("id");
  if (booked.data?.length) return false;
  if (booked.error) console.error("Couldn't mark a request's assessment booked", booked.error.message);
  const { data } = await s.db.from("requests").select("status").eq("id", requestId).eq("company_id", s.companyId).maybeSingle();
  return data?.status === "new";
}

/**
 * New visit, task or event. With days > 1 it's multi-day work: one linked visit per work day
 * (the days the business doesn't work skipped unless asked), each at the same local time, with the
 * same people and equipment. An estimate visit moves its request on from New (`request_still_new`
 * when the person may not change requests).
 */
export async function createVisits(s: Scope, body: z.infer<typeof newVisitInput>): Promise<{ ids: string[]; series_id: string | null; request_still_new?: true }> {
  if (!DISPATCH.includes(s.role)) throw new HttpError(403, "Your role can't schedule visits.");
  if (body.starts_at && body.ends_at && Date.parse(body.ends_at) <= Date.parse(body.starts_at)) throw new HttpError(400, "The visit has to end after it starts.");
  const company = await companyZone(s);
  const { tz } = company;
  const first = body.starts_at ? localDate(new Date(body.starts_at), tz) : body.scheduled_on ?? null;
  const days = first && body.status !== "unscheduled" ? body.days : 1;
  const off = body.skip_weekends ? daysOff(company.settings) : [];
  const dates: Array<string | null> = first ? workDates(first, days, off) : [null];
  const seriesId = days > 1 ? crypto.randomUUID() : null;
  const startTime = body.starts_at ? localTime(new Date(body.starts_at), tz) : null;
  const length = body.starts_at && body.ends_at ? Date.parse(body.ends_at) - Date.parse(body.starts_at) : null;
  const rows = dates.map((date, i) => {
    const start = date && startTime ? zonedTimeToUtc(date, startTime, tz) : null;
    return {
      company_id: s.companyId,
      title: body.title,
      kind: body.kind,
      job_id: body.job_id ?? null,
      request_id: body.request_id ?? null,
      ...(body.quote_id ? { quote_id: body.quote_id } : {}),
      property_id: body.property_id ?? null,
      address: body.address || null,
      crew_id: body.crew_id ?? null,
      status: body.status,
      notes: body.notes ?? null,
      scheduled_on: body.status === "unscheduled" ? null : date,
      starts_at: start?.toISOString() ?? null,
      ends_at: start && length ? new Date(start.getTime() + length).toISOString() : null,
      time_fixed: Boolean(start && body.time_fixed),
      series_id: seriesId,
      series_day: seriesId ? i + 1 : null,
      series_total: seriesId ? dates.length : null,
    };
  });
  const created = await s.db.from("visits").insert(rows).select("id");
  if (created.error) throw created.error.code === "42501" ? new HttpError(403, "You can schedule your own crew's work. Pick your crew.") : dbError(created.error);
  const stillNew = body.kind === "assessment" && body.request_id ? await requestStaysNew(s, body.request_id) : false;
  const notYours = "You can put people and equipment from your own crew on its visits.";
  for (const v of created.data) {
    if (body.assignee_ids.length) await syncLinks(s, "visit_assignees", "user_id", v.id, body.assignee_ids, notYours);
    if (body.equipment_ids.length) await syncLinks(s, "visit_equipment", "equipment_id", v.id, body.equipment_ids, notYours);
  }
  // An anytime visit on an organized day goes into the route (with automatic routes on).
  const ids = created.data.map((v) => v.id);
  if (body.status === "scheduled" && !startTime) {
    for (const date of dates) if (date) await fitQuietly(s, ids, body.crew_id ?? null, date, company);
  }
  return { ids, series_id: seriesId, ...(stillNew && { request_still_new: true as const }) };
}

export const visitChangeInput = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  starts_at: z.iso.datetime({ offset: true }).nullable().optional(),
  ends_at: z.iso.datetime({ offset: true }).nullable().optional(),
  scheduled_on: isoDate.nullable().optional(),
  crew_id: uuid.nullable().optional(),
  status: z.enum(STATUSES).optional(),
  notes: z.string().max(5000).nullable().optional(),
  /** The client's property it's at: an estimate visit booked before anyone said where, say. */
  property_id: uuid.nullable().optional(),
  address: z.string().trim().max(300).nullable().optional(),
  /** Keep this start time when the route is organized. */
  time_fixed: z.boolean().optional(),
  assignee_ids: z.array(uuid).max(20).optional(),
  equipment_ids: z.array(uuid).max(30).optional(),
  /** For multi-day work: when this day moves, move the days after it by as much. */
  shift_series: z.boolean().optional(),
  /** A crew's tap: never moves the visit back a step (see below). */
  forward_only: z.boolean().optional(),
  /**
   * When a Complete was tapped, sent with status "completed" (a tap that waited for signal is dated
   * when the work was done). One that can't be read is ignored, like one out of bounds (tapTime).
   */
  completed_at: z.iso.datetime({ offset: true }).optional().catch(undefined),
  /** Where the phone was when a crew tapped On my way, to time the drive for the client's text. Not kept. */
  from: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional().catch(undefined),
});

/** How far back a Complete tap's own time is believed: a phone that was offline for days, at most. */
const TAP_DAYS = 3;

/**
 * The time a Complete was tapped, when it's believable: only with status "completed", not in the
 * future and no more than TAP_DAYS back. Otherwise none, and the database dates it now
 * (private.visit_defaults). Autopay goes by this date (a visit finished before autopay started
 * waits for the office), so it can't be moved later than now or far back.
 */
export function tapTime(status: string | undefined, completedAt: string | undefined, now = Date.now()): string | null {
  if (status !== "completed" || !completedAt) return null;
  const at = Date.parse(completedAt);
  if (!Number.isFinite(at) || at > now || at < now - TAP_DAYS * 86_400_000) return null;
  return new Date(at).toISOString();
}

/** The steps a crew takes a visit through, in order. */
const CREW_STEPS: Record<string, number> = { unscheduled: 0, scheduled: 0, en_route: 1, in_progress: 2, completed: 3 };

/** The statuses a visit may have for a tap to `status` to go through: those of the steps up to it. */
const stepsUpTo = (status: string) => Object.keys(CREW_STEPS).filter((k) => CREW_STEPS[k]! <= (CREW_STEPS[status] ?? 0));

/**
 * What a sub or field crew change on their own visit: its status, forward through the steps after
 * scheduled and never back one, and its notes (the database holds them to it:
 * private.visit_sub_guard and private.visit_field_crew_guard).
 */
const SUB_FIELDS = ["status", "notes", "forward_only", "completed_at", "from"];
const SUB_STATUSES = ["en_route", "in_progress", "completed"];

export async function updateVisit(s: Scope, id: string, body: z.infer<typeof visitChangeInput>) {
  const crew = s.role === "subcontractor" || s.role === "field_crew";
  if (crew) {
    if (Object.keys(body).some((k) => !SUB_FIELDS.includes(k))) throw new HttpError(403, "You can change a visit's status and notes. Ask the office about anything else.");
    if (body.status && !SUB_STATUSES.includes(body.status)) throw new HttpError(403, "Ask the office to cancel or move this visit.");
  }
  const { assignee_ids, equipment_ids, shift_series, forward_only, completed_at, from, ...fields } = body;
  const tapped = tapTime(fields.status, completed_at);
  const current =
    (fields.status && (forward_only || crew)) || tapped
      ? must(await s.db.from("visits").select("status, completed_at").eq("id", id).eq("company_id", s.companyId).maybeSingle(), "Visit not found.")
      : null;
  if (fields.status && current && fields.status !== current.status) {
    const behind = current.status === "cancelled" || (CREW_STEPS[current.status] ?? 0) > (CREW_STEPS[fields.status] ?? 0);
    // A crew only moves a visit forward. A tap sent again later (the phone closed the app before it
    // heard back, say) can arrive after the taps that followed it, so it's skipped, not applied
    // backwards: a finished visit isn't reopened, and a cancelled one stays cancelled.
    if (forward_only && behind) return { ...must(await s.db.from("visits").select(VISIT_FIELDS).eq("id", id).maybeSingle()), skipped: true };
    // Asked outright, a sub or field crew are told who moves it back.
    if (crew && (current.status === "completed" || current.status === "cancelled")) throw new HttpError(403, "Ask the office to cancel, move or reopen this visit.");
    if (crew && behind) throw new HttpError(403, "Ask the office to move this visit back a step.");
  }
  // A Complete dated when it was tapped, with who tapped it, as the database would have dated it
  // (private.visit_defaults). Only for a visit not finished before: a finished visit's date stays,
  // so a Complete sent again can't move it.
  const stamp = tapped && current && !current.completed_at ? { completed_at: tapped, ...(s.userId && { completed_by: s.userId }) } : {};
  const reschedules = assignee_ids !== undefined || equipment_ids !== undefined || ["starts_at", "ends_at", "scheduled_on", "crew_id", "time_fixed", "property_id"].some((k) => k in fields);
  // Which visits and people: the database decides (every crew with the "schedule" area, a crew
  // lead's own crew without it). See private.schedules_crew().
  if (reschedules && !DISPATCH.includes(s.role)) throw new HttpError(403, "Your role can't reschedule or reassign visits.");
  if (fields.starts_at && fields.ends_at && Date.parse(fields.ends_at) <= Date.parse(fields.starts_at)) throw new HttpError(400, "The visit has to end after it starts.");
  const moves = ["starts_at", "scheduled_on", "crew_id", "property_id"].some((k) => k in fields);
  const before =
    shift_series || moves
      ? must(await s.db.from("visits").select("scheduled_on, starts_at, crew_id, property_id, series_id, series_day").eq("id", id).eq("company_id", s.companyId).maybeSingle(), "Visit not found.")
      : null;
  // A visit that moves (to another day, crew or place) leaves its place in the route; an anytime visit has no time to keep.
  const moved =
    before &&
    (("scheduled_on" in fields && fields.scheduled_on !== before.scheduled_on) ||
      ("crew_id" in fields && (fields.crew_id ?? null) !== before.crew_id) ||
      ("property_id" in fields && (fields.property_id ?? null) !== before.property_id) ||
      ("starts_at" in fields && (fields.starts_at ? !before.starts_at || Date.parse(fields.starts_at) !== Date.parse(before.starts_at) : before.starts_at !== null)));
  const routeFields = { ...(moved && { route_order: null }), ...("starts_at" in fields && !fields.starts_at && { time_fixed: false }) };
  // On the way: when they should get there, for the client's text ({{eta}}), worked out each time.
  const eta = fields.status === "en_route" ? { eta_at: await arrivalTime(s.db, s.companyId, id, from ?? null, s.userId) } : {};
  // Later days of multi-day work that couldn't follow this one, said once the rest of the change is saved.
  let daysStayed: HttpError | null = null;
  if (Object.keys(fields).length) {
    let change = s.db
      .from("visits")
      .update({ ...fields, ...routeFields, ...stamp, ...eta })
      .eq("id", id)
      .eq("company_id", s.companyId);
    // A forward-only tap goes through only while the visit is still at its step or before it, so a
    // crewmate's tap that moved it on since it was read above isn't undone. It's skipped instead.
    const forward = forward_only && fields.status ? stepsUpTo(fields.status) : null;
    if (forward) change = change.in("status", forward);
    const { data, error } = await change.select("id, scheduled_on, starts_at, crew_id, status");
    if (error) throw dbError(error);
    if (!data.length && forward) return { ...must(await s.db.from("visits").select(VISIT_FIELDS).eq("id", id).maybeSingle(), "Visit not found."), skipped: true };
    if (!data.length) throw new HttpError(404, "Visit not found.");
    const now = data[0]!;
    if (moved && now.status === "scheduled" && now.scheduled_on && !now.starts_at) await fitQuietly(s, [id], now.crew_id, now.scheduled_on);
    // Later days of the same multi-day job follow on the work days after it, keeping their own times
    // (and skipping the days the business doesn't work if the job didn't use them).
    const seriesMoved = shift_series && before?.series_id && before.scheduled_on && now.scheduled_on && before.scheduled_on !== now.scheduled_on;
    if (seriesMoved && before?.series_id) {
      const { tz, settings } = await companyZone(s);
      const all = must(await s.db.from("visits").select("id, series_day, scheduled_on, starts_at, ends_at, status").eq("series_id", before.series_id).order("series_day"));
      const off = daysOff(settings);
      const skipDaysOff = !all.some((v) => v.id !== id && v.scheduled_on && isOff(off, v.scheduled_on));
      let prev = now.scheduled_on!;
      const stayed: number[] = [];
      /** With the database out of reach the rest aren't tried, only named. */
      let stopped = false;
      let trouble: HttpError | null = null;
      for (const v of all.filter((x) => (x.series_day ?? 0) > (before.series_day ?? 0))) {
        let date = addDays(prev, 1);
        while (skipDaysOff && isOff(off, date)) date = addDays(date, 1);
        prev = date;
        if (["completed", "cancelled"].includes(v.status) || v.scheduled_on === date) continue;
        if (!stopped) {
          const start = v.starts_at ? zonedTimeToUtc(date, localTime(new Date(v.starts_at), tz), tz) : null;
          const length = v.starts_at && v.ends_at ? Date.parse(v.ends_at) - Date.parse(v.starts_at) : null;
          const { data: shifted, error: shiftError } = await s.db
            .from("visits")
            .update({ route_order: null, ...(start ? { starts_at: start.toISOString(), ends_at: length ? new Date(start.getTime() + length).toISOString() : null } : { scheduled_on: date }) })
            .eq("id", v.id)
            .select("id");
          if (shifted?.length) continue;
          trouble = shiftError ? dbError(shiftError) : new HttpError(409, NOT_AS_IT_WAS);
          stopped = Boolean(shiftError && !whyRefused(shiftError));
        }
        stayed.push(v.series_day!);
      }
      if (trouble) daysStayed = new HttpError(trouble.status, `This visit moved, but these later days of the same work didn't: ${stayed.join(", ")}. ${trouble.message}`);
    }
  }

  // Only who and what was added or removed changes, so a crew lead keeps people the office put on
  // their visit, and the people notified are the ones whose day actually changed.
  const notYours = "You can change who's on your own crew's visits, using people and equipment from your crew. Ask the office for this one.";
  if (assignee_ids) await syncLinks(s, "visit_assignees", "user_id", id, assignee_ids, notYours);
  if (equipment_ids) await syncLinks(s, "visit_equipment", "equipment_id", id, equipment_ids, notYours);
  if (daysStayed) throw daysStayed;
  return must(await s.db.from("visits").select(VISIT_FIELDS).eq("id", id).maybeSingle());
}

type CalendarEventRow = {
  id: string;
  title: string;
  location: string | null;
  description: string | null;
  url: string | null;
  all_day: boolean;
  starts_at: string | null;
  ends_at: string | null;
  starts_on: string;
  ends_on: string;
  busy: boolean;
  /** user_id: whose own calendar it is, when it's one person's (their row in the People view). */
  source: { id: string; name: string; color: string | null; crew_id: string | null; user_id: string | null; blocks_time: boolean } | null;
};

/**
 * Events from other calendars (Zoho, Outlook, Google...) on these days. Row-level security shows
 * them to people who see the whole schedule; for a crew, its own calendars and the whole team's.
 */
export async function calendarEvents(s: Scope, from: string, to: string, crew?: string) {
  const { data, error } = await s.db
    .from("calendar_events")
    .select("id, title, location, description, url, all_day, starts_at, ends_at, starts_on, ends_on, busy, source:calendar_sources(id, name, color, crew_id, user_id, blocks_time)")
    .eq("company_id", s.companyId)
    .lte("starts_on", to)
    .gte("ends_on", from)
    .order("starts_on")
    .limit(3000);
  if (error) throw dbError(error);
  return (data as unknown as CalendarEventRow[]).filter((e) => e.source && (!crew || !e.source.crew_id || e.source.crew_id === crew));
}

/** As many of the visits waiting for a date as one look gives. */
const WAITING_MOST = 200;

/**
 * Visits between two dates (inclusive, at most two months), the visits waiting for a date (the
 * longest waiting first, with how many there are in all), the crews and other calendars' events.
 * `crew` is whose visits to give; the waiting ones are everyone's, since the schedule's own list has
 * visits with no crew to drag onto one, unless `waitingCrew` says whose.
 */
export async function scheduleRange(s: Scope, from: string, to: string, crew?: string, waitingCrew?: string) {
  if (to < from || addDays(from, 62) < to) throw new HttpError(400, "Ask for at most two months at a time.");
  const page = (offset: number) => {
    let visits = s.db.from("visits").select(VISIT_FIELDS).eq("company_id", s.companyId).gte("scheduled_on", from).lte("scheduled_on", to);
    if (crew) visits = visits.eq("crew_id", crew);
    // id breaks ties, so pages don't overlap or skip visits.
    return visits.order("scheduled_on").order("starts_at", { nullsFirst: false }).order("route_order", { nullsFirst: false }).order("id").range(offset, offset + 999);
  };
  // Supabase returns at most 1,000 rows per request, and a busy month has more, so read a page at a time.
  const allScheduled = async () => {
    const rows = must(await page(0));
    for (let offset = 1000; rows.length === offset; offset += 1000) rows.push(...must(await page(offset)));
    return rows;
  };
  let waiting = s.db.from("visits").select(VISIT_FIELDS, { count: "exact" }).eq("company_id", s.companyId).eq("status", "unscheduled");
  if (waitingCrew) waiting = waiting.eq("crew_id", waitingCrew);
  const [scheduled, unscheduled, crews, events, members] = await Promise.all([
    allScheduled(),
    waiting.order("created_at").order("id").limit(WAITING_MOST),
    s.db.from("crews").select("id, name, color").eq("company_id", s.companyId).eq("active", true).order("name"),
    calendarEvents(s, from, to, crew),
    // Who's on each crew: a visit with nobody listed has its crew's members on it (visitPeople()).
    s.db.from("crew_members").select("crew_id, user_id").eq("company_id", s.companyId).order("crew_id").order("user_id").limit(1000),
  ]);
  const queue = must(unscheduled);
  return { visits: scheduled, unscheduled: queue, unscheduled_total: unscheduled.count ?? queue.length, crews: must(crews), events, crew_members: must(members) };
}

/** What a look over many visits needs of each: who and where it's for, when it is, and who's on it. */
const LOOK_FIELDS =
  "id, title, kind, status, scheduled_on, starts_at, ends_at, route_order, hold_reason, crew_id, job_id, property_id, series_id, series_day, series_total, job:jobs(client_id, kind, visit_duration_min, client:clients(display_name)), request:requests(client_id, client:clients(display_name)), quote:quotes!visits_quote_fkey(client_id, client:clients(display_name)), property:properties(client_id, line1, city, client:clients(display_name)), address, assignees:visit_assignees(user_id), equipment:visit_equipment(equipment_id)";

const lookQuery = (s: Scope) => s.db.from("visits").select(LOOK_FIELDS).eq("company_id", s.companyId);
type LookQuery = ReturnType<typeof lookQuery>;
export type LookedVisit = NonNullable<Awaited<LookQuery>["data"]>[number];

/** The visits `narrow` asks for, in the schedule's order, however many there are. */
export async function lookAtVisits(s: Scope, narrow: (query: LookQuery) => LookQuery): Promise<LookedVisit[]> {
  const page = async (offset: number) =>
    // id breaks ties, so pages don't overlap or skip visits.
    must(await narrow(lookQuery(s)).order("scheduled_on").order("starts_at", { nullsFirst: false }).order("route_order", { nullsFirst: false }).order("id").range(offset, offset + 999));
  const visits = await page(0);
  for (let offset = 1000; visits.length === offset; offset += 1000) visits.push(...(await page(offset)));
  return visits;
}

/** Whose visit it is, and their name: the job's client, else the request's, the quote's or the property's (the database's private.visit_client). */
export const clientOf = (v: LookedVisit) => v.job?.client_id ?? v.request?.client_id ?? v.quote?.client_id ?? v.property?.client_id ?? null;
export const clientNameOf = (v: LookedVisit) => (v.job ?? v.request ?? v.quote ?? v.property)?.client?.display_name ?? null;
/** Where it is, on one line. */
export const placeOf = (v: LookedVisit) => [v.property?.line1, v.property?.city].filter(Boolean).join(", ") || null;

export interface ShiftBody {
  from_date: string;
  to_date: string;
  crew_id?: string;
}

/**
 * The visits a rain day moves: every open one on `from_date`, one crew's or everyone's. Moving
 * them (shiftDay) and the list of whom to call first (previewShift) both ask here, so the list is
 * of the visits that move.
 */
async function rainDayVisits(s: Scope, body: ShiftBody) {
  if (!DISPATCH.includes(s.role)) throw new HttpError(403, "Your role can't move visits.");
  // Without "Schedule the whole team", a crew lead shifts their own crew (the database checks it's theirs).
  if (!s.permissions.includes("schedule") && !body.crew_id) throw new HttpError(400, "Pick your crew to move its visits.");
  let query = s.db
    .from("visits")
    .select(LOOK_FIELDS)
    .eq("company_id", s.companyId)
    .eq("scheduled_on", body.from_date)
    .not("status", "in", "(completed,cancelled)");
  if (body.crew_id) query = query.eq("crew_id", body.crew_id);
  return must(await query.order("starts_at", { nullsFirst: false }).order("title").order("id"));
}

/** A visit a rain day couldn't move. `why` is in English; the screen has it in the person's language (inMyLanguage). */
export interface NotMoved {
  client: string | null;
  title: string;
  why: string;
}

/**
 * Rain day: move every open visit from one date to another, keeping each visit's local time. One that
 * can't move doesn't hold up the rest: it's named in `not_moved`, with why.
 */
export async function shiftDay(s: Scope, body: ShiftBody): Promise<{ moved: number; not_moved?: NotMoved[] }> {
  const visits = await rainDayVisits(s, body);
  const tz = await companyTimeZone(s);
  const there = body.to_date === body.from_date ? [] : must(
    await s.db.from("visits").select("crew_id").eq("company_id", s.companyId).eq("scheduled_on", body.to_date).not("route_order", "is", null).neq("status", "cancelled"),
  );
  const mixes = new Set(there.map((v) => v.crew_id));

  const changeFor = (v: LookedVisit) => {
    // On a day its crew has a route already, its old stop number would mix with that route's. On one
    // without, the numbers it came with are still the order to drive.
    const place = { hold_reason: null, ...(mixes.has(v.crew_id) && { route_order: null }) };
    if (!v.starts_at) return { scheduled_on: body.to_date, ...place };
    const start = zonedTimeToUtc(body.to_date, localTime(new Date(v.starts_at), tz), tz);
    const duration = v.ends_at ? new Date(v.ends_at).getTime() - new Date(v.starts_at).getTime() : 60 * 60_000;
    return { starts_at: start.toISOString(), ends_at: new Date(start.getTime() + duration).toISOString(), ...place };
  };
  let moved = 0;
  const notMoved: NotMoved[] = [];
  for (const v of visits) {
    // Only while it's still one of the day's open visits: finished, called off, or moved by someone else meanwhile, it stays as it is now.
    let change = s.db.from("visits").update(changeFor(v)).eq("id", v.id).eq("company_id", s.companyId).eq("scheduled_on", body.from_date).not("status", "in", "(completed,cancelled)");
    if (body.crew_id) change = change.eq("crew_id", body.crew_id);
    const { data, error } = await change.select("id");
    const why = error ? whyRefused(error) : data?.length === 0 ? NOT_AS_IT_WAS : null;
    if (why) notMoved.push({ client: clientNameOf(v), title: v.title, why });
    else if (!error) moved++;
    else {
      const trouble = dbError(error);
      // The rest are still on the day, so moving it again moves only them.
      throw moved ? new HttpError(trouble.status, `${moved} of ${visits.length} visits moved, then something went wrong on our end. The rest are still on their day: move them again in a moment.`) : trouble;
    }
  }
  if (notMoved.length && !moved) {
    const reasons = [...new Set(notMoved.map((v) => v.why))];
    throw new HttpError(400, `No visits were moved. ${reasons.length === 1 ? reasons[0] : notMoved.slice(0, 5).map((v) => `${[v.client, v.title].filter(Boolean).join(": ")}: ${v.why}`).join(" ")}`);
  }
  return { moved, ...(notMoved.length && { not_moved: notMoved }) };
}

/** One visit a rain day would move, and whether its client hears about it (core rainDayHeard). */
export interface RainDayStop {
  id: string;
  title: string;
  starts_at: string | null;
  client: string | null;
  /** A number to call: the client's, or else a contact's. */
  phone: string | null;
  address: string | null;
  /** The property's access instructions ("ring the bell, gate's on the left"), when the person may read them. */
  note: string | null;
  heard: RainDayWay[] | null;
  miss: RainDayMiss | null;
}

/** As many of a client's contacts as a message looks at (services/recipients.ts). */
const CONTACTS_PER_CLIENT = 50;

/**
 * Rain day's list of whom to call before moving: the visits shiftDay would move, each with whether
 * its client hears from the "visit moved" message by itself, and how. Changes nothing. Read with the
 * server's client where a message is decided the same way (the rules, who texted STOP); the
 * instructions at each property with the person's own, as only the office and the crew on the day
 * may read them.
 */
export async function previewShift(s: Scope, env: Env, body: ShiftBody): Promise<{ visits: RainDayStop[] }> {
  return { visits: await whoHears(s, env, await rainDayVisits(s, body), () => body.to_date) };
}

/**
 * Whether each of these visits' clients hears by itself that it moved, and whom to call because they
 * won't. `to` is the day a visit goes to. It reads clients with the server's key: whoever calls it has
 * checked that the person may move these visits.
 */
async function whoHears(s: Scope, env: Env, visits: readonly LookedVisit[], to: (visit: LookedVisit) => string): Promise<RainDayStop[]> {
  if (!visits.length) return [];
  const admin = adminClient(env);
  const clientIds = [...new Set(visits.map(clientOf).filter((id): id is string => Boolean(id)))];
  const propertyIds = [...new Set(visits.map((v) => v.property_id).filter((id): id is string => Boolean(id)))];
  const none = { data: [], error: null };
  const [rules, company, clients, contacts, access, email, sms] = await Promise.all([
    admin.from("automation_rules").select("conditions, actions").eq("company_id", s.companyId).eq("trigger", "visit.rescheduled").eq("enabled", true),
    admin.from("companies").select("timezone, settings").eq("id", s.companyId).maybeSingle(),
    clientIds.length
      ? admin.from("clients").select("id, display_name, email, phone, sms_opt_out_at, status, tags, lead_source").eq("company_id", s.companyId).in("id", clientIds)
      : none,
    clientIds.length
      ? admin.from("client_contacts").select("id, client_id, name, email, phone, notify_email, notify_sms").eq("company_id", s.companyId).in("client_id", clientIds).order("is_primary", { ascending: false }).order("name")
      : none,
    propertyIds.length ? s.db.from("property_access").select("property_id, instructions").eq("company_id", s.companyId).in("property_id", propertyIds) : none,
    emailReady(env, s.companyId),
    smsReady(env, s.companyId),
  ]);
  const co = must(company);
  const byClient = new Map(must(clients).map((c) => [c.id, c]));
  const contactsOf = new Map<string, RecipientContact[]>();
  for (const c of must(contacts)) {
    const list = contactsOf.get(c.client_id) ?? [];
    if (list.length < CONTACTS_PER_CLIENT) list.push(c);
    contactsOf.set(c.client_id, list);
  }
  // What the crew on the day may read and the office always can; a crew lead planning ahead may not.
  const notes = new Map((access.error ? [] : access.data ?? []).map((a) => [a.property_id, a.instructions?.trim() || null]));
  const stopped = await stoppedNumbers(admin, s.companyId, [...byClient.values()].map((c) => c.phone).concat(must(contacts).map((c) => c.phone)));
  const business: Omit<RainDayBusiness, "to"> = {
    rules: must(rules).map((r) => ({ conditions: (r.conditions ?? []) as unknown as Condition[], actions: (Array.isArray(r.actions) ? r.actions : []) as Array<{ type: string }> })),
    ready: { email, sms },
    contactsOn: contactMessages(co.settings as Record<string, unknown> | null).enabled,
    stopped,
    today: localDate(new Date(), co.timezone || "UTC"),
  };

  return visits.map((v) => {
    const id = clientOf(v);
    const client = id ? byClient.get(id) ?? null : null;
    const people = id ? contactsOf.get(id) ?? [] : [];
    const heard = rainDayHeard({ kind: v.kind, status: v.status, job_kind: v.job?.kind ?? null, client: client && { ...client, tags: client.tags ?? [] }, contacts: people }, { ...business, to: to(v) });
    return {
      id: v.id,
      title: v.title,
      starts_at: v.starts_at,
      client: client?.display_name ?? null,
      phone: client?.phone?.trim() || people.find((p) => p.phone?.trim())?.phone?.trim() || null,
      address: placeOf(v),
      note: (v.property_id && notes.get(v.property_id)) || null,
      heard: heard.ways ?? null,
      miss: heard.miss ?? null,
    };
  });
}

/** A visit as it is, or is about to be: what visitWarnings goes by. */
export interface PlannedVisit {
  /** One not made yet has any id of its own. */
  id: string;
  title: string;
  client: string | null;
  status: string;
  scheduled_on: string | null;
  starts_at: string | null;
  ends_at: string | null;
  crew_id: string | null;
  job_id: string | null;
  property_id: string | null;
  job: { visit_duration_min?: number | null } | null;
  assignees: ReadonlyArray<{ user_id: string }>;
  equipment: ReadonlyArray<{ equipment_id: string }>;
}
export const asPlanned = (v: LookedVisit): PlannedVisit => ({ ...v, client: clientNameOf(v) });

/** When a timed visit still to do has its people busy: an hour when it has no end. Work that's done or called off can't clash. */
function busyFor(v: PlannedVisit): { start: number; end: number } | null {
  if (!v.starts_at || ["completed", "cancelled", "unscheduled"].includes(v.status)) return null;
  const start = Date.parse(v.starts_at);
  return { start, end: v.ends_at ? Date.parse(v.ends_at) : start + 3_600_000 };
}

/**
 * The visits of `mine` that overlap another of `all` on the same crew, or with one of the same people
 * on both: what the schedule marks as double-booked (apps/web features/schedule/TimeGrid.tsx place()
 * and people.ts doubleBookings()).
 */
function doubleBooked(mine: readonly PlannedVisit[], all: readonly PlannedVisit[], crews: CrewPeople) {
  const found = new Map<string, { a: PlannedVisit; b: PlannedVisit; crew: string | null; people: string[] }>();
  for (const a of mine) {
    const one = busyFor(a);
    if (!one) continue;
    for (const b of all) {
      const two = b.id !== a.id && b.scheduled_on === a.scheduled_on ? busyFor(b) : null;
      if (!two || two.start >= one.end || one.start >= two.end) continue;
      const crew = a.crew_id && a.crew_id === b.crew_id ? a.crew_id : null;
      const theirs = visitPeople(b, crews);
      const people = crew ? [] : visitPeople(a, crews).filter((id) => theirs.includes(id));
      if (crew || people.length) found.set([a.id, b.id].sort().join(), { a, b, crew, people });
    }
  }
  return found;
}

/** As many warnings as one answer lists; past it, how many more. */
const MOST_WARNINGS = 20;

/**
 * What to watch out for with visits as they're about to be, in plain words: a crew or a person on two
 * at once, a day the business is off, a crew over its day or outside its zone, a skill nobody on it
 * has, and equipment that's elsewhere or whose paperwork has run out by then. The visit form warns of
 * the same (features/schedule/VisitDialog.tsx, features/dispatch/CrewFit.tsx), and like it, this never
 * stops a visit: when it can't be worked out, it says so and nothing fails. `before` is the same visits
 * as they were, so two that already clashed with each other aren't news. `locale` is the language of
 * the person whose card these go on; an answer the AI reads has them in English.
 */
export async function visitWarnings(s: Scope, planned: readonly PlannedVisit[], before: readonly PlannedVisit[] = [], locale?: string | null): Promise<string[]> {
  const t = translator(locale);
  try {
    const found = await watchOutFor(s, planned.filter((v) => v.scheduled_on), before, t);
    return found.length > MOST_WARNINGS ? [...found.slice(0, MOST_WARNINGS), t.plural(found.length - MOST_WARNINGS, { one: "And {count} more like these.", other: "And {count} more like these." })] : found;
  } catch (error) {
    console.error("Couldn't check a visit for clashes", error instanceof Error ? error.message : error);
    return [t("Couldn't check for double bookings or a full day this time.")];
  }
}

async function watchOutFor(s: Scope, planned: readonly PlannedVisit[], before: readonly PlannedVisit[], t: Translate): Promise<string[]> {
  if (!planned.length) return [];
  const some = (ids: Array<string | null | undefined>) => [...new Set(ids.filter((id): id is string => Boolean(id)))];
  const days = some(planned.map((v) => v.scheduled_on)).sort();
  const crewIds = some(planned.map((v) => v.crew_id));
  const jobIds = some(planned.map((v) => v.job_id));
  const machines = some(planned.flatMap((v) => v.equipment.map((e) => e.equipment_id)));
  const none = { data: [], error: null };
  const [company, settings, there, crewRows, members, zones, crewZones, needs, crewSkills] = await Promise.all([
    s.db.from("companies").select("timezone, country").eq("id", s.companyId).maybeSingle(),
    settingsAs(s.db, s.companyId),
    lookAtVisits(s, (q) => q.in("scheduled_on", days).not("status", "in", "(cancelled,unscheduled)")),
    s.db.from("crews").select("id, name, capacity_hours, capacity_visits").eq("company_id", s.companyId).limit(500),
    s.db.from("crew_members").select("crew_id, user_id").eq("company_id", s.companyId).order("crew_id").order("user_id").limit(1000),
    crewIds.length ? s.db.from("zones").select("id, name, zips, area").eq("company_id", s.companyId).limit(500) : none,
    crewIds.length ? s.db.from("crew_zones").select("crew_id, zone_id").eq("company_id", s.companyId).in("crew_id", crewIds) : none,
    jobIds.length ? s.db.from("job_skill_needs").select("job_id, skill_id").eq("company_id", s.companyId).in("job_id", jobIds) : none,
    crewIds.length ? s.db.from("crew_skills").select("crew_id, skill_id").eq("company_id", s.companyId).in("crew_id", crewIds) : none,
  ]);
  const { timezone: tz, country } = must(company);
  const crews = crewPeople(must(members));
  const crewOf = new Map(must(crewRows).map((c) => [c.id, c]));
  const crewName = (id: string) => crewOf.get(id)?.name ?? t("That crew");
  const needsOf = groupIds(must(needs), (n) => n.job_id!, (n) => n.skill_id!);
  const zonesOf = groupIds(must(crewZones), (z) => z.crew_id, (z) => z.zone_id);
  const moving = new Set(planned.map((v) => v.id));
  const others = there.filter((v) => !moving.has(v.id)).map(asPlanned);
  const all = [...planned, ...others];
  const knownPairs = doubleBooked(before, before, crews);
  const pairs = [...doubleBooked(planned, all, crews)].filter(([key]) => !knownPairs.has(key)).map(([, pair]) => pair);

  // Only what this look needs: who has the skills, where the places are, names, and the equipment.
  const people = some(pairs.flatMap((p) => p.people));
  const skilled = needsOf.size ? some(planned.flatMap((v) => visitPeople(v, crews))) : [];
  const places = zonesOf.size ? some(planned.map((v) => v.property_id)) : [];
  const [profiles, skills, memberSkills, properties, papers, equipment, booked] = await Promise.all([
    people.length ? s.db.from("profiles").select("user_id, full_name").in("user_id", people) : none,
    needsOf.size ? s.db.from("skills").select("id, name").eq("company_id", s.companyId).limit(500) : none,
    skilled.length ? s.db.from("member_skills").select("user_id, skill_id").eq("company_id", s.companyId).in("user_id", skilled) : none,
    places.length ? s.db.from("properties").select("id, lat, lng, postal_code").eq("company_id", s.companyId).in("id", places) : none,
    machines.length ? s.db.from("equipment_paperwork").select("equipment_id, kind, name, expires_on, equipment_name").in("equipment_id", machines).lt("expires_on", days.at(-1)!) : none,
    machines.length ? s.db.from("equipment").select("id, name").eq("company_id", s.companyId).in("id", machines) : none,
    Promise.all(
      planned.filter((v) => v.equipment.length).map(async (v) => {
        // An anytime visit has no times: null means any time that day.
        const clashes = must(await s.db.rpc("equipment_conflicts", { p_company: s.companyId, p_equipment: v.equipment.map((e) => e.equipment_id), p_day: v.scheduled_on!, p_starts: v.starts_at as string, p_ends: v.ends_at as string }));
        return clashes.filter((c) => !moving.has(c.visit_id)).map((c) => ({ ...c, on: v }));
      }),
    ),
  ]);

  const words = formatter(t.locale, { country });
  const what = (v: Pick<PlannedVisit, "title" | "client">) => (v.client && !v.title.includes(v.client) ? t("{title} for {client}", { title: v.title, client: v.client }) : v.title);
  const span = (v: { starts_at: string | null; ends_at: string | null }) => {
    const [start, end] = [v.starts_at, v.ends_at].filter((at): at is string => Boolean(at)).map((at) => words.time(at, tz));
    return end ? t("{start} to {end}", { start, end }) : (start ?? "");
  };
  const zoneRows = must(zones).map((z) => ({ ...z, area: (z.area ?? null) as ZoneArea | null })) as Zone[];
  const crewHas = groupIds(must(crewSkills), (c) => c.crew_id, (c) => c.skill_id);
  const personHas = groupIds(must(memberSkills), (m) => m.user_id, (m) => m.skill_id);
  const out = new Set<string>();

  for (const day of days) if (!workdays(settings).includes(weekday(day))) out.add(t("{day} is a day the business is off.", { day: words.day(day) }));
  for (const { a, b, crew, people: both } of pairs) {
    const who = crew ? [crewName(crew)] : both.map((id) => must(profiles).find((p) => p.user_id === id)?.full_name || t("Someone"));
    out.add(t.plural(who.length, {
      one: "{who} is on two visits at once on {day}: {visit} ({time}) and {other} ({other_time}).",
      other: "{who} are on two visits at once on {day}: {visit} ({time}) and {other} ({other_time}).",
    }, { who: andList(who, t), day: words.day(a.scheduled_on!), visit: what(a), time: span(a), other: what(b), other_time: span(b) }));
  }
  for (const v of planned) {
    const crew = v.crew_id ? crewOf.get(v.crew_id) : null;
    if (!crew) continue;
    const fit = crewFit({
      crew,
      place: must(properties).find((p) => p.id === v.property_id) ?? null,
      zones: zoneRows,
      crewZones: zonesOf,
      needs: (v.job_id && needsOf.get(v.job_id)) || [],
      crewSkills: crewHas,
      people: visitPeople(v, crews),
      skillsOf: personHas,
      day: all.filter((o) => o.id !== v.id && o.crew_id === crew.id && o.scheduled_on === v.scheduled_on).map((o) => ({ id: o.id, hours: visitHours(o) })),
      hours: visitHours(v),
    });
    const day = words.day(v.scheduled_on!);
    if (fit.over_hours) out.add(t.plural(fit.hours, { one: "Over {crew}'s day on {day}: {count} hour of {most}.", other: "Over {crew}'s day on {day}: {count} hours of {most}." }, { crew: crew.name, day, most: fit.capacity_hours }));
    else if (fit.over_visits) out.add(t.plural(fit.visits, { one: "Over {crew}'s day on {day}: {count} visit of {most}.", other: "Over {crew}'s day on {day}: {count} visits of {most}." }, { crew: crew.name, day, most: fit.capacity_visits }));
    if (fit.in_zone === false) out.add(t.plural(fit.zones.length, { one: "{visit} is outside {crew}'s zone ({zones}).", other: "{visit} is outside {crew}'s zones ({zones})." }, { visit: what(v), crew: crew.name, zones: orList(fit.zones, t) }));
    if (fit.missing.length) out.add(t("Nobody on {visit} has {skills}.", { visit: what(v), skills: orList(fit.missing.map((id) => must(skills).find((k) => k.id === id)?.name ?? t("a skill it needs")), t) }));
  }
  for (const c of booked.flat()) {
    const clash = { equipment: must(equipment).find((e) => e.id === c.equipment_id)?.name ?? t("Its equipment"), visit: c.title, day: words.day(c.on.scheduled_on!) };
    out.add(c.starts_at ? t("{equipment} is also booked on {visit} on {day} ({time}).", { ...clash, time: span(c) }) : t("{equipment} is also booked on {visit} on {day}.", { ...clash }));
  }
  for (const p of must(papers)) {
    if (!planned.some((v) => p.expires_on! < v.scheduled_on! && v.equipment.some((e) => e.equipment_id === p.equipment_id))) continue;
    // What someone called their own paperwork stays as they typed it.
    const typed = p.kind === "other" && p.name?.trim();
    out.add(t("{equipment}: {document} is good only through {date}.", { equipment: p.equipment_name, document: typed || t(documentLabel(p.kind ?? "")), date: words.date(p.expires_on!) }));
  }
  return [...out];
}

/** Which visits to move, and where to. What's picked by has to match all together. */
export interface MoveBody {
  visit_ids?: string[];
  except_visit_ids?: string[];
  /** Every visit on this day, narrowed by the rest. */
  from_date?: string;
  crew_id?: string;
  user_id?: string;
  client_id?: string;
  /** Local HH:MM: only the visits with a set time from, or before, this. */
  starts_from?: string;
  starts_before?: string;
  to_date?: string;
  to_crew_id?: string;
  to_user_id?: string;
  /** Negative is earlier. */
  minutes_later?: number;
}

interface VisitMove {
  visit: LookedVisit;
  /** The visit as it will be. */
  after: LookedVisit;
  /** What's written to it, nothing when only its people change. */
  fields: { scheduled_on?: string; starts_at?: string; ends_at?: string | null; crew_id?: string; hold_reason?: null; route_order?: null };
  /** Who goes on it by name and who comes off, when that's more than its crew's change does by itself. */
  people: { on: string[]; off: string[] } | null;
}

export interface MovePlan {
  moves: VisitMove[];
  staying: Array<{ visit: LookedVisit; why: string }>;
  /** How many of the ids given aren't visits the person sees, or no longer match the rest. */
  unmatched: number;
  /** The moves a client would notice, each with whether they hear and whom to call. A new crew alone tells nobody. */
  stops: RainDayStop[];
  warnings: string[];
}

/** Whether a client was given another time: another day, or a start an hour or more away that isn't just later in the arrival window (the database's private.visit_moved). */
function clientSeesMove(was: LookedVisit, now: LookedVisit, windowMin: number): boolean {
  if (was.scheduled_on !== now.scheduled_on) return true;
  if (!was.starts_at || !now.starts_at) return false;
  const later = (Date.parse(now.starts_at) - Date.parse(was.starts_at)) / 60_000;
  return Math.abs(later) >= 60 && !(later >= 0 && later <= windowMin);
}

/**
 * What moving these visits would do, with everything checked and nothing changed: the ones that move,
 * the ones that stay and why, who hears about it by themselves and whom to call, and what to watch out
 * for (in `locale`, when it's for a person's card). Only visits still to be done move. One day of
 * multi-day work moves alone, as on a rain day.
 */
export async function planMove(s: Scope, env: Env, body: MoveBody, locale?: string | null): Promise<MovePlan> {
  const wholeTeam = s.permissions.includes("schedule");
  if (!DISPATCH.includes(s.role) || (!wholeTeam && s.role !== "crew_lead")) throw new HttpError(403, "Your role can't move visits.");
  if (!body.visit_ids?.length && !body.from_date) throw new HttpError(400, "Say which visits: visit_ids, or the day they're on (from_date).");
  if (!body.to_date && !body.to_crew_id && !body.to_user_id && !body.minutes_later) throw new HttpError(400, "Say where they go: another day, crew or person, or how many minutes later.");
  if (body.to_crew_id && body.to_user_id) throw new HttpError(400, "Move them to a crew or to a person, not both at once.");
  // Without "Schedule the whole team", a crew lead moves their own crew's visits, to their own crew (private.schedules_crew).
  const mine = wholeTeam ? null : (must(await s.db.rpc("my_crew_ids", { p_company: s.companyId })) as string[]);
  if (mine && !body.visit_ids?.length && !body.crew_id) throw new HttpError(400, "Pick your crew to move its visits.");
  if (mine && body.to_crew_id && !mine.includes(body.to_crew_id)) throw new HttpError(403, "You can schedule your own crew's work. The office moves visits to another crew.");

  const [{ tz, settings }, crewRows, members] = await Promise.all([
    companyZone(s),
    s.db.from("crews").select("id, lead_user_id, active").eq("company_id", s.companyId).limit(500),
    s.db.from("crew_members").select("crew_id, user_id").eq("company_id", s.companyId).order("crew_id").order("user_id").limit(1000),
  ]);
  const crews = crewPeople(must(members));
  if (body.to_crew_id && !must(crewRows).some((c) => c.id === body.to_crew_id && c.active)) throw new HttpError(404, "There's no crew like that working now. list_crews has them.");
  if (body.to_user_id) {
    const { data: person } = await s.db.from("memberships").select("role, active").eq("company_id", s.companyId).eq("user_id", body.to_user_id).maybeSingle();
    if (!person?.active) throw new HttpError(400, "That person isn't on the team.");
    const crewmates = mine && [s.userId, ...must(members).filter((m) => mine.includes(m.crew_id)).map((m) => m.user_id), ...must(crewRows).filter((c) => mine.includes(c.id)).map((c) => c.lead_user_id)];
    if (crewmates && !crewmates.includes(body.to_user_id)) throw new HttpError(403, "You can put people from your own crew on its visits. Ask the office for anyone else.");
    // The database lets sales change a visit's crew and time, but not who's listed on it.
    if (s.role === "estimator") throw new HttpError(403, "Your role can move visits to another crew, but not put a person on them. Ask the office.");
  }

  const startOf = (v: LookedVisit) => (v.starts_at ? localTime(new Date(v.starts_at), tz) : null);
  const skip = new Set(body.except_visit_ids);
  const picked = (
    await lookAtVisits(s, (query) => {
      let q = body.visit_ids?.length ? query.in("id", body.visit_ids) : query.neq("status", "cancelled");
      if (body.from_date) q = q.eq("scheduled_on", body.from_date);
      if (body.crew_id) q = q.eq("crew_id", body.crew_id);
      return q;
    })
  ).filter((v) => {
    const start = startOf(v);
    return !skip.has(v.id) && (!body.user_id || visitPeople(v, crews).includes(body.user_id)) && (!body.client_id || clientOf(v) === body.client_id)
      && (!body.starts_from || (start !== null && start >= body.starts_from)) && (!body.starts_before || (start !== null && start < body.starts_before));
  });
  if (!picked.length) throw new HttpError(404, "No visits match that. Look with get_schedule first.");

  const unmatched = body.visit_ids ? new Set(body.visit_ids.filter((id) => !skip.has(id))).size - picked.length : 0;
  const staying: MovePlan["staying"] = [];
  const moves: VisitMove[] = [];
  for (const visit of picked) {
    const planned = STAYS[visit.status] ?? (mine && !(visit.crew_id && mine.includes(visit.crew_id)) ? msg("it's another crew's, so the office moves it") : moveOf(s, body, visit, crews, tz));
    if (typeof planned === "string") staying.push({ visit, why: planned });
    else moves.push(planned);
  }
  if (!moves.length) throw new HttpError(400, `None of those can move. ${staying.slice(0, 10).map(({ visit, why }) => `${visit.title}: ${why}`).join("; ")}${staying.length > 10 ? `; and ${staying.length - 10} more` : ""}.`);
  if (moves.length > MOST_MOVED) throw new HttpError(400, `That's ${moves.length} visits, and one move takes ${MOST_MOVED} at most. Move one crew's at a time, or use rain_day for a whole day.`);
  await keepRoutes(s, moves);

  const told = moves.filter((m) => clientSeesMove(m.visit, m.after, arrivalWindowMin(settings)));
  const dayOf = new Map(moves.map((m) => [m.visit.id, m.after.scheduled_on!]));
  const [stops, warnings] = await Promise.all([
    whoHears(s, env, told.map((m) => m.visit), (v) => dayOf.get(v.id)!),
    visitWarnings(s, moves.map((m) => asPlanned(m.after)), moves.map((m) => asPlanned(m.visit)), locale),
  ]);
  const t = translator(locale);
  for (const { visit, after } of moves) {
    const together = moves.filter((m) => m.visit.series_id === visit.series_id).length;
    if (visit.series_id && visit.scheduled_on !== after.scheduled_on && together < (visit.series_total ?? 0)) warnings.push(t("{visit} is day {day} of {total}, and its other days stay where they are.", { visit: visit.title, day: visit.series_day, total: visit.series_total }));
  }
  return { moves, staying, unmatched, stops, warnings };
}

/** One visit moved as asked, or why it stays. */
function moveOf(s: Scope, body: MoveBody, visit: LookedVisit, crews: CrewPeople, tz: string): VisitMove | string {
  const fields: VisitMove["fields"] = {};
  const day = body.to_date ?? visit.scheduled_on;
  if (!day) return STAYS.unscheduled!;
  if (visit.starts_at) {
    const [hours, minutes] = localTime(new Date(visit.starts_at), tz).split(":").map(Number) as [number, number];
    const at = hours * 60 + minutes + (body.minutes_later ?? 0);
    if (at < 0 || at >= 24 * 60) return msg("it would start on another day");
    if (at !== hours * 60 + minutes || day !== visit.scheduled_on) {
      const start = zonedTimeToUtc(day, `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`, tz);
      const length = visit.ends_at ? Date.parse(visit.ends_at) - Date.parse(visit.starts_at) : null;
      Object.assign(fields, { scheduled_on: day, starts_at: start.toISOString(), ends_at: length === null ? null : new Date(start.getTime() + length).toISOString() });
    }
  } else if (day !== visit.scheduled_on) fields.scheduled_on = day;
  else if (body.minutes_later && !body.to_crew_id && !body.to_user_id) return msg("it has no set time");
  if (day !== visit.scheduled_on) fields.hold_reason = null;
  if (body.to_crew_id && body.to_crew_id !== visit.crew_id) fields.crew_id = body.to_crew_id;

  const listed = visit.assignees.map((a) => a.user_id);
  // A new crew takes the old one's people off and puts its own on (the database's private.visit_crew_people).
  const following = fields.crew_id && listed.length ? peopleAfterCrewChange(listed, visit.crew_id, fields.crew_id, crews) : listed;
  const crewId = fields.crew_id ?? visit.crew_id;
  const on = visitPeople({ crew_id: crewId, assignees: following.map((user_id) => ({ user_id })) }, crews);
  let people: string[] | null = null;
  // Someone's visits given to a crew: they come off, also where they were put on by hand.
  if (body.user_id && body.to_crew_id && on.includes(body.user_id)) {
    people = on.filter((id) => id !== body.user_id);
    if (!people.length && (crews.get(crewId ?? "") ?? []).includes(body.user_id)) return msg("nobody else is on that crew");
  }
  // Given to a person: in the place of the one whose visits these are, else of everyone on it.
  if (body.to_user_id) {
    const next = body.user_id ? [...on.filter((id) => id !== body.user_id && id !== body.to_user_id), body.to_user_id] : [body.to_user_id];
    if (next.length !== on.length || next.some((id) => !on.includes(id))) people = next;
  }
  if (people && s.role === "estimator") return msg("someone is on it by name, and your role can't change who");
  if (!people && !Object.keys(fields).length) return msg("it's already there");
  const change = people && { on: people, off: [...new Set([...listed, ...following])].filter((id) => !people.includes(id)) };
  return { visit, after: { ...visit, ...fields, scheduled_on: day, assignees: (people ?? following).map((user_id) => ({ user_id })) }, fields, people: change };
}

/**
 * A visit that moves leaves its place in the route, unless the whole route comes along: one crew's day
 * moved to a day or crew that has none, or run later as it stands. Then its stop numbers are still the
 * order to drive, as on a rain day.
 */
async function keepRoutes(s: Scope, moves: VisitMove[]) {
  const key = (v: LookedVisit) => `${v.crew_id}|${v.scheduled_on}`;
  const days = [...new Set(moves.map((m) => m.after.scheduled_on!))];
  const numbered = must(await s.db.from("visits").select("id, crew_id, scheduled_on, status").eq("company_id", s.companyId).in("scheduled_on", days).not("route_order", "is", null).neq("status", "cancelled"));
  const moving = new Set(moves.map((m) => m.visit.id));
  for (const m of moves) {
    if (!Object.keys(m.fields).length || m.visit.route_order === null) continue;
    const [from, to] = [key(m.visit), key(m.after)];
    const mixed = moves.some((o) => key(o.after) === to && key(o.visit) !== from)
      // On the same day, the stops already started or done stay ahead of the ones that move.
      || numbered.some((v) => !moving.has(v.id) && `${v.crew_id}|${v.scheduled_on}` === to && (from !== to || v.status === "scheduled"));
    if (mixed) Object.assign(m.fields, { route_order: null });
  }
}

/**
 * Move them (planMove), and which did and didn't. Visits whose change is the same are written in one
 * go; when that's refused, each is tried by itself, so one visit's problem is its own.
 */
export async function moveVisits(s: Scope, plan: MovePlan): Promise<{ moved: VisitMove[]; failed: Array<{ visit: LookedVisit; why: string }> }> {
  const failed = new Map<string, string>();
  const groups = new Map<string, VisitMove[]>();
  for (const m of plan.moves) if (Object.keys(m.fields).length) groups.set(JSON.stringify(m.fields), [...(groups.get(JSON.stringify(m.fields)) ?? []), m]);
  // The database out of reach, say: what's left isn't tried, and is named as not moved.
  let stopped: string | null = null;
  const write = async (ids: string[], fields: VisitMove["fields"]): Promise<void> => {
    const { data, error } = stopped ? { data: null, error: null } : await s.db.from("visits").update(fields).eq("company_id", s.companyId).in("id", ids).eq("status", "scheduled").select("id");
    const refused = error && whyRefused(error);
    if (error && !refused) stopped = dbError(error).message;
    if (refused && ids.length > 1) {
      for (const id of ids) await write([id], fields);
      return;
    }
    const done = new Set((data ?? []).map((v) => v.id));
    for (const id of ids) if (!done.has(id)) failed.set(id, stopped ?? refused ?? "it changed a moment ago");
  };
  for (const group of groups.values()) await write(group.map((m) => m.visit.id), group[0]!.fields);

  // New people go on before old ones come off, as in syncLinks: a list empty for a moment reads as the whole crew.
  const listing = plan.moves.filter((m) => m.people && !failed.has(m.visit.id));
  const added = listing.flatMap((m) => m.people!.on.map((user_id) => ({ company_id: s.companyId, visit_id: m.visit.id, user_id })));
  const put = added.length ? await s.db.from("visit_assignees").upsert(added, { onConflict: "visit_id,user_id", ignoreDuplicates: true }) : { error: null };
  const off = new Map<string, string[]>();
  for (const m of listing) for (const id of m.people!.off) off.set(id, [...(off.get(id) ?? []), m.visit.id]);
  let trouble = put.error;
  for (const [user, visits] of off) trouble ??= (await s.db.from("visit_assignees").delete().eq("company_id", s.companyId).eq("user_id", user).in("visit_id", visits)).error;
  if (trouble) for (const m of listing) failed.set(m.visit.id, `${Object.keys(m.fields).length ? "it moved, but " : ""}the people on it couldn't be changed: ${dbError(trouble).message}`);
  // One that moved but kept its people is named with that, not said to have stayed.
  if (failed.size === plan.moves.length && !listing.some((m) => Object.keys(m.fields).length)) throw new HttpError(400, `Nothing was moved: ${[...failed.values()][0]}`);

  // Anytime visits on an organized day go into the route (with automatic routes on), a crew's day at a time.
  const arriving = new Map<string, LookedVisit[]>();
  for (const m of plan.moves) {
    const keptItsPlace = m.visit.route_order !== null && !("route_order" in m.fields);
    if (failed.has(m.visit.id) || m.after.starts_at || keptItsPlace || (!m.fields.scheduled_on && !m.fields.crew_id)) continue;
    const key = `${m.after.crew_id}|${m.after.scheduled_on}`;
    arriving.set(key, [...(arriving.get(key) ?? []), m.after]);
  }
  for (const visits of arriving.values()) await fitQuietly(s, visits.map((v) => v.id), visits[0]!.crew_id, visits[0]!.scheduled_on!);
  return { moved: plan.moves.filter((m) => !failed.has(m.visit.id)), failed: plan.moves.filter((m) => failed.has(m.visit.id)).map((m) => ({ visit: m.visit, why: failed.get(m.visit.id)! })) };
}

/**
 * A crew's route (Organize route): see services/routes.ts. Ordering takes about a quarter second
 * at 100 stops and grows fast, so a day is limited to MAX_ROUTE_STOPS.
 */
export { MAX_ROUTE_STOPS, previewRoute, saveRoute, undoRoute } from "./routes";

/** Suggest open slots in working hours (company settings.working_hours, default 7:00-18:00), on the days the business works. */
export async function findTime(s: Scope, body: { date_from: string; days: number; duration_min: number; crew_id?: string }) {
  const { tz, settings } = await companyZone(s);
  const hours = { start: settings.working_hours?.start ?? "07:00", end: settings.working_hours?.end ?? "18:00" };
  const open = workdays(settings);
  const dateTo = addDays(body.date_from, body.days - 1);

  let query = s.db
    .from("visits")
    .select("starts_at, ends_at, scheduled_on")
    .eq("company_id", s.companyId)
    .gte("scheduled_on", body.date_from)
    .lte("scheduled_on", dateTo)
    .not("starts_at", "is", null)
    .not("status", "eq", "cancelled");
  if (body.crew_id) query = query.eq("crew_id", body.crew_id);
  const busy = must(await query).map((v) => ({ start: new Date(v.starts_at).getTime(), end: new Date(v.ends_at ?? v.starts_at).getTime() }));
  // A crew's people (its lead and members): their own calendars count against it, other people's don't.
  const crew = body.crew_id ? must(await s.db.from("crews").select("lead_user_id, crew_members(user_id)").eq("id", body.crew_id))[0] : undefined;
  const people = body.crew_id ? new Set([crew?.lead_user_id, ...(crew?.crew_members ?? []).map((m) => m.user_id)]) : null;
  // Busy time on other calendars counts too (a crew's own calendars, its people's, and the whole team's).
  for (const e of await calendarEvents(s, body.date_from, dateTo, body.crew_id)) {
    if (!e.busy || !e.source?.blocks_time) continue;
    if (people && e.source.user_id && !e.source.crew_id && !people.has(e.source.user_id)) continue;
    if (e.starts_at && e.ends_at) busy.push({ start: Date.parse(e.starts_at), end: Date.parse(e.ends_at) });
    else busy.push({ start: zonedTimeToUtc(e.starts_on, "00:00", tz).getTime(), end: zonedTimeToUtc(addDays(e.ends_on, 1), "00:00", tz).getTime() });
  }

  const slots: Array<{ starts_at: string; ends_at: string }> = [];
  const need = body.duration_min * 60_000;
  // Slots start on the company's time step (every 5 minutes, unless Settings → Schedule says otherwise).
  const step = Math.max(5, scheduleSettings(settings).timeStep) * 60_000;
  const now = Math.ceil(Date.now() / step) * step;
  for (let day = body.date_from; day <= dateTo && slots.length < 10; day = addDays(day, 1)) {
    if (!open.includes(weekday(day))) continue;
    const dayStart = Math.max(zonedTimeToUtc(day, hours.start, tz).getTime(), now);
    const dayEnd = zonedTimeToUtc(day, hours.end, tz).getTime();
    const blocks = busy.filter((b) => b.end > dayStart && b.start < dayEnd).sort((a, b) => a.start - b.start);
    let cursor = dayStart;
    for (const block of [...blocks, { start: dayEnd, end: dayEnd }]) {
      if (block.start - cursor >= need && slots.length < 10) {
        slots.push({ starts_at: new Date(cursor).toISOString(), ends_at: new Date(cursor + need).toISOString() });
      }
      cursor = Math.max(cursor, block.end);
    }
  }
  return { timezone: tz, slots };
}

/**
 * On-demand work (snow, storm cleanup): one visit per chosen job on a date. Each gets a crew and
 * nobody listed, so the crew's members are the people on it (visitPeople): the database tells them
 * (private.visit_crew_told), folded into one notification each. With `skip_booked`, a job that
 * already has a visit that day (not a cancelled one) gets no second one, and is in `skipped`: asked
 * twice, the work isn't doubled. The schedule screen picks its jobs one by one, so it adds what's picked.
 */
export async function bulkVisits(s: Scope, body: { job_ids: string[]; date: string; crew_id?: string; skip_booked?: boolean }): Promise<{ created: number; skipped?: Array<{ job_id: string; title: string }> }> {
  if (!DISPATCH.includes(s.role) || !s.permissions.includes("schedule")) throw new HttpError(403, "Your role can't schedule the whole team.");
  const found = must(await s.db.from("jobs").select("id, title, property_id, default_crew_id").eq("company_id", s.companyId).in("id", body.job_ids));
  const booked = body.skip_booked
    ? new Set(must(await s.db.from("visits").select("job_id").eq("company_id", s.companyId).eq("scheduled_on", body.date).neq("status", "cancelled").in("job_id", body.job_ids)).map((v) => v.job_id))
    : null;
  const skipped = found.filter((j) => booked?.has(j.id)).map((j) => ({ job_id: j.id, title: j.title }));
  const jobs = found.filter((j) => !booked?.has(j.id));
  if (!jobs.length && skipped.length) return { created: 0, skipped };
  const { error } = await s.db.from("visits").insert(
    jobs.map((j) => ({
      company_id: s.companyId,
      job_id: j.id,
      property_id: j.property_id,
      title: j.title,
      scheduled_on: body.date,
      crew_id: body.crew_id ?? j.default_crew_id,
    })),
  );
  if (error) throw dbError(error);
  return { created: jobs.length, ...(skipped.length && { skipped }) };
}

/**
 * After a recurring job's schedule changes: create its upcoming visits now, and drop ones it no
 * longer has; with `refresh`, the ones already made take its new title, crew and time too. It's done
 * with the server's key (the visits are the job's, not a crew's), so who may ask is checked here: a
 * dispatcher with "Schedule the whole team".
 */
export async function generateVisits(s: Scope, env: Env, jobId: string, refresh = false): Promise<{ created: number; removed: number; updated: number }> {
  if (!DISPATCH.includes(s.role) || !s.permissions.includes("schedule")) throw new HttpError(403, msg("Your role can't schedule the whole team, so a recurring job's visits can't be made for it. Ask the office."));
  const owned = must(await s.db.from("jobs").select("id, kind, status").eq("id", jobId).eq("company_id", s.companyId).maybeSingle(), "Job not found.");
  if (owned.kind !== "recurring" || owned.status !== "active") return { created: 0, removed: 0, updated: 0 };
  const admin = adminClient(env);
  const job = await recurringJob(admin, jobId);
  if (!job) throw new HttpError(404, "Job not found.");
  try {
    return await materializeJob(admin, job, true, refresh);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : "Couldn't schedule the visits.");
  }
}
