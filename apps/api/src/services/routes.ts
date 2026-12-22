/**
 * A crew's route for a day: which of its visits are stops, where the day starts, and the plan
 * (packages/core/src/routing.ts) turned into each visit's stop number and times. Used by Organize
 * route on the schedule and by AI assistants (previewRoute, saveRoute, undoRoute), by anytime
 * visits added to an organized day, and by automatic routes (settings.schedule.auto_routes), which
 * organize each crew's coming week once and never redo a day someone ordered by hand. An assistant can
 * organize several days and crews at once (planRoutes, saveRoutes): all of them planned before any is saved.
 */
import { createHash } from "node:crypto";
import { addDays, arrivalWindowMin, DISPATCH, driveBetween, localDate, localTime, planRoute, scheduleSettings, zonedTimeToUtc, type LatLng, type PlannedStop, type RoutePlan, type RouteStop } from "@crewtavo/core";
import { clockStyle, writtenDate, endWithStop } from "@crewtavo/core/regional";
import type { Env } from "../env";
import { dbError, HttpError, must } from "../lib/http";
import { adminClient, type Db } from "../lib/supabase";
import { geocodeAddress } from "./external";
import { addressOf, saveLocation } from "./properties";
import type { Scope } from "./schedule";
import { settingsAs } from "../lib/companySettings";
import { msg, translator, type Translate } from "@crewtavo/core/i18n";

/** Ordering takes about a quarter second at 100 stops and grows fast (2.6 s at 200), blocking the server. */
export const MAX_ROUTE_STOPS = 100;
/** How many days ahead automatic routes organize. */
const AUTO_DAYS = 7;

const DAY_FIELDS =
  "id, title, kind, status, starts_at, ends_at, route_order, time_fixed, property:properties(id, line1, line2, city, region, postal_code, country, lat, lng), job:jobs(number, visit_duration_min, client:clients(display_name))";

export interface DayVisit {
  id: string;
  title: string;
  kind: string;
  status: string;
  starts_at: string | null;
  ends_at: string | null;
  route_order: number | null;
  time_fixed: boolean;
  property: { id: string; line1: string; line2: string | null; city: string | null; region: string | null; postal_code: string | null; country: string | null; lat: number | null; lng: number | null } | null;
  job: { number: number; visit_duration_min: number; client: { display_name: string } | null } | null;
}

export interface CompanyClock {
  tz: string;
  settings: Record<string, any>;
  /** Where the business is (companies.country): its times are written that way. */
  country?: string | null;
}

const STARTED = ["en_route", "in_progress", "completed"];

/** What the database refuses about one visit: whose it is, or a value it can't have. */
const ABOUT_ONE = new Set(["22023", "22P02", "23503", "23505", "23514", "42501", "P0002"]);
/**
 * Why a change to one of several visits was refused, for going on with the others and saying which
 * wasn't changed. Null for anything else (the database out of reach, a fault): the next visit would
 * meet it too, so the work stops there.
 */
export const whyRefused = (error: { message: string; code?: string }): string | null => (ABOUT_ONE.has(error.code ?? "") ? dbError(error).message : null);
/** Said of a visit that's no longer as it was read, or that row-level security keeps from the person: the database answers the same for both. */
export const NOT_AS_IT_WAS = msg("It changed just now, or it isn't yours to move.");

/** A crew's visits on a day (crewId null: the visits with no crew), cancelled ones left out. */
export async function loadDay(db: Db, companyId: string, crewId: string | null, date: string): Promise<DayVisit[]> {
  let query = db.from("visits").select(DAY_FIELDS).eq("company_id", companyId).eq("scheduled_on", date).neq("status", "cancelled");
  query = crewId ? query.eq("crew_id", crewId) : query.is("crew_id", null);
  const { data, error } = await query.order("id");
  if (error) throw new Error(error.message);
  return data as unknown as DayVisit[];
}

/**
 * Find map locations for stops whose property has none yet (imported clients, say), a few per
 * request, so they can be routed. Updates the visits in place, and the properties unless it's only
 * to see how a route would come out (`save` false).
 */
export async function locateMissing(db: Db, env: Env, visits: DayVisit[], { limit = 8, save = true } = {}): Promise<void> {
  const missing = [...new Map(visits.filter((v) => v.status === "scheduled" && v.property && v.property.lat == null && v.property.line1).map((v) => [v.property!.id, v.property!])).values()].slice(0, limit);
  for (const p of missing) {
    const { address, options } = addressOf(p);
    const hit = await geocodeAddress(address, options).catch(() => null);
    if (!hit) continue;
    if (save && !(await saveLocation(db, p.id, hit).then(() => true, () => false))) continue;
    for (const v of visits) if (v.property?.id === p.id) Object.assign(v.property, { lat: hit.lat, lng: hit.lng });
  }
}

/** A time of day in the business's time zone, in minutes after midnight. */
export const minutesOf = (iso: string, tz: string) => {
  const [h, m] = localTime(new Date(iso), tz).split(":").map(Number);
  return h! * 60 + m!;
};
const toMinutes = (hhmm: string | undefined, fallback: number) => {
  // A time that was never set is the fallback: Number("") is 0, which would read as midnight.
  const [h, m] = hhmm ? hhmm.split(":").map(Number) : [];
  return Number.isFinite(h) ? h! * 60 + (m || 0) : fallback;
};
/** The working day (Settings → Company), 7:00 to 18:00 until it's set, in minutes after midnight. */
export const workingDay = (settings: Record<string, any>) => ({ start: toMinutes(settings.working_hours?.start, 7 * 60), end: toMinutes(settings.working_hours?.end, 18 * 60) });
const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(Math.round(minutes) % 60).padStart(2, "0")}`;
/** "3:40 pm"; where the business's country keeps time another way, "3:40 p.m." (Canada) or "15:40" (the UK). */
export const clockLabel = (minutes: number, country?: string | null) => {
  const m = Math.round(minutes) % (24 * 60);
  const h = Math.floor(m / 60);
  if (clockStyle(country) !== "AM") return writtenDate(new Date(Date.UTC(2000, 0, 1, h, m % 60)), "FMHH12:MI AM", country);
  return `${h % 12 || 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};
const lengthOf = (v: DayVisit) => (v.starts_at && v.ends_at ? Math.max(1, Math.round((Date.parse(v.ends_at) - Date.parse(v.starts_at)) / 60_000)) : (v.job?.visit_duration_min ?? 60));
export const located = (v: DayVisit): LatLng | null => (v.property?.lat != null && v.property?.lng != null ? { lat: v.property.lat, lng: v.property.lng } : null);
/** The order the crew has now: stop numbers first, then times. */
const currentOrder = (a: DayVisit, b: DayVisit) =>
  a.route_order != null && b.route_order != null
    ? a.route_order - b.route_order
    : a.starts_at && b.starts_at
      ? a.starts_at.localeCompare(b.starts_at)
      : a.starts_at
        ? -1
        : b.starts_at
          ? 1
          : (a.route_order ?? 999) - (b.route_order ?? 999);

export interface PlannedVisit {
  visit: DayVisit;
  order: number;
  starts_at: string | null;
  ends_at: string | null;
  planned: PlannedStop;
}

export interface DayPlan {
  date: string;
  times: boolean;
  shop: LatLng | null;
  returnToShop: boolean;
  /** Where the driving starts: the shop, or on today's route where the crew is. */
  from: LatLng | null;
  stops: PlannedVisit[];
  started: DayVisit[];
  /** The open stops in the order they have now, and as planned: their driving, and which can't be reached in time. */
  before: RoutePlan;
  after: RoutePlan;
  milesBefore: number;
  milesAfter: number;
  /** Minutes after midnight. */
  finish: number;
  workEnd: number;
  warnings: string[];
  changes: Array<{ id: string; route_order: number; starts_at: string | null; ends_at: string | null }>;
}

/**
 * Plan a crew's day. Visits a crew has started or finished stay as they are; on today's route the
 * rest start from the last of those, after now. Without `order`, the shortest order; with it, that
 * order, with stops not in it fitted in. `keep` lists visits whose times stay put, like fixed ones.
 */
export function planDay(visits: DayVisit[], company: CompanyClock, date: string, options: { now?: Date; order?: string[]; keep?: Set<string> } = {}): DayPlan {
  const { tz, settings } = company;
  const s = scheduleSettings(settings);
  const now = options.now ?? new Date();
  const today = localDate(now, tz);
  if (date < today) throw new HttpError(400, "That day is over, so its route can't change.");
  const shop: LatLng | null = settings.depot?.lat != null ? { lat: settings.depot.lat, lng: settings.depot.lng } : null;
  const { start: workStart, end: workEnd } = workingDay(settings);

  const started = visits.filter((v) => STARTED.includes(v.status)).sort(currentOrder);
  const open = visits.filter((v) => v.status === "scheduled");
  if (open.length > MAX_ROUTE_STOPS) {
    throw new HttpError(400, `That's ${open.length} stops. Route ordering handles up to ${MAX_ROUTE_STOPS} at a time, so split them across crews or days first.`);
  }

  // Today: from where the crew is (the last visit it started), no earlier than now.
  let dayStart = workStart;
  let from = shop;
  if (date === today) {
    const nowMin = minutesOf(now.toISOString(), tz);
    dayStart = Math.max(workStart, Math.ceil(nowMin / s.timeStep) * s.timeStep);
    const last = [...started].reverse().find((v) => located(v));
    if (last) from = located(last);
    for (const v of started) if (v.status !== "completed" && v.ends_at && localDate(new Date(v.ends_at), tz) === date) dayStart = Math.max(dayStart, minutesOf(v.ends_at, tz));
  }

  // Fixed: the customer expects the time, or it's timed with no address (a shop meeting).
  const isFixed = (v: DayVisit) => Boolean(v.starts_at) && (v.time_fixed || !v.property || Boolean(options.keep?.has(v.id)));
  const toStop = (v: DayVisit): RouteStop => ({ id: v.id, at: located(v), minutes: lengthOf(v), fixed: isFixed(v) ? minutesOf(v.starts_at!, tz) : null });
  const stops = open.map(toStop);
  const base = { from, dayStart, returnTo: s.returnToShop ? shop : null, speedMph: s.speedMph, setupMin: s.setupMin, step: s.timeStep };
  const before = planRoute({ ...base, stops, order: [...open].sort(currentOrder).map((v) => v.id) });
  const plan = planRoute({ ...base, stops, order: options.order });

  const byId = new Map(open.map((v) => [v.id, v]));
  const iso = (minutes: number) => zonedTimeToUtc(date, hhmm(minutes), tz).toISOString();
  const planned: PlannedVisit[] = plan.stops.map((p, i) => {
    const visit = byId.get(p.id)!;
    const keepTime = p.fixed;
    const timed = keepTime || (s.routeTimes && p.end < 24 * 60);
    return {
      visit,
      order: started.length + i + 1,
      starts_at: keepTime ? visit.starts_at : timed ? iso(p.start) : null,
      ends_at: keepTime ? visit.ends_at : timed ? iso(p.end) : null,
      planned: p,
    };
  });

  const warnings: string[] = [];
  for (const p of planned.filter((x) => x.planned.late)) warnings.push(endWithStop(`${p.visit.title} can't be reached by ${clockLabel(p.planned.start, company.country)}`));
  const nowhere = planned.filter((p) => !p.planned.located).length;
  if (nowhere) warnings.push(`${nowhere === 1 ? "1 stop has" : `${nowhere} stops have`} no map location, so ${nowhere === 1 ? "it goes" : "they go"} last. Check the address on the client.`);
  if (s.routeTimes && planned.some((p) => p.planned.end > 24 * 60)) warnings.push("The route runs past midnight. Move some stops to another day.");
  else if (planned.length && plan.finish > workEnd) warnings.push(`Done around ${clockLabel(plan.finish, company.country)}, after the workday ends at ${clockLabel(workEnd, company.country)}.`);
  if (!shop) warnings.push("Add the shop address in Settings → Company so routes start and end there.");

  const sameTime = (a: string | null, b: string | null) => (a && b ? Date.parse(a) === Date.parse(b) : a === b);
  const changes = planned
    .filter((p) => p.visit.route_order !== p.order || !sameTime(p.visit.starts_at, p.starts_at) || !sameTime(p.visit.ends_at, p.ends_at))
    .map((p) => ({ id: p.visit.id, route_order: p.order, starts_at: p.starts_at, ends_at: p.ends_at }));

  return { date, times: s.routeTimes, shop, returnToShop: s.returnToShop, from, stops: planned, started, before, after: plan, milesBefore: before.miles, milesAfter: plan.miles, finish: plan.finish, workEnd, warnings, changes };
}

export type Previous = Array<{ id: string; route_order: number | null; starts_at: string | null; ends_at: string | null }>;

const pastMidnight = (day: DayPlan) => day.times && day.stops.some((p) => !p.planned.fixed && p.planned.end > 24 * 60);

/**
 * Write a day's plan to its visits and remember the day as organized. Returns what the changed
 * visits had before, for Undo. When one is refused, the ones before it are put back: never half a route.
 */
export async function saveDay(db: Db, companyId: string, crewId: string | null, day: DayPlan, mark: { byHand: boolean; userId: string | null }): Promise<Previous> {
  if (pastMidnight(day)) throw new HttpError(400, "That route runs past midnight. Move some stops to another day first.");
  const previous: Previous = [];
  const byId = new Map(day.stops.map((p) => [p.visit.id, p.visit]));
  for (const change of day.changes) {
    const { id, ...fields } = change;
    // Only while it's still on this day: a time from this plan would bring back a visit moved off it meanwhile.
    const { data: changed, error } = await db.from("visits").update(fields).eq("id", id).eq("company_id", companyId).eq("scheduled_on", day.date).select("id");
    if (error) {
      for (const { id: done, ...was } of previous) {
        const back = await db.from("visits").update(was).eq("id", done).eq("company_id", companyId).eq("scheduled_on", day.date);
        if (back.error) console.error("Couldn't put a visit back after its route failed to save", back.error.message);
      }
      throw error.code === "42501" || error.code === "22023" ? new HttpError(403, error.message) : new Error(error.message);
    }
    // Moved off the day meanwhile: not changed, so there's nothing of it to undo.
    if (!changed?.length) continue;
    const v = byId.get(id)!;
    previous.push({ id, route_order: v.route_order, starts_at: v.starts_at, ends_at: v.ends_at });
  }
  await markDay(db, companyId, crewId, day.date, { ...mark, miles: day.milesAfter });
  return previous;
}

export async function markDay(db: Db, companyId: string, crewId: string | null, date: string, mark: { byHand: boolean; userId: string | null; miles?: number | null }) {
  const { error } = await db.from("routes").upsert(
    {
      company_id: companyId,
      crew_id: crewId,
      route_date: date,
      by_hand: mark.byHand,
      ...(mark.miles != null && { miles: Math.round(mark.miles * 10) / 10 }),
      organized_at: new Date().toISOString(),
      organized_by: mark.userId,
    },
    { onConflict: "company_id,crew_id,route_date" },
  );
  if (error) throw error.code === "42501" ? new HttpError(403, "You can plan your own crew's route.") : new Error(error.message);
}

export async function dayRoute(db: Db, companyId: string, crewId: string | null, date: string) {
  let query = db.from("routes").select("by_hand, organized_at, miles").eq("company_id", companyId).eq("route_date", date);
  query = crewId ? query.eq("crew_id", crewId) : query.is("crew_id", null);
  const { data, error } = await query.maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

/**
 * With automatic routes on: fit new anytime visits (`only` these, or every unnumbered one) into the
 * day's route, where they add the least driving. The rest keeps its order; visits someone put at a
 * time keep it, and other unnumbered anytime visits are left out. Nothing happens on a day that
 * hasn't been organized, or whose route was undone.
 */
export async function fitIntoRoute(db: Db, companyId: string, crewId: string | null, date: string, company: CompanyClock, userId: string | null, options: { now?: Date; only?: string[] } = {}): Promise<number> {
  const now = options.now ?? new Date();
  if (!scheduleSettings(company.settings).autoRoutes || date < localDate(now, company.tz)) return 0;
  const route = await dayRoute(db, companyId, crewId, date);
  if (!route) return 0;
  const visits = await loadDay(db, companyId, crewId, date);
  const open = visits.filter((v) => v.status === "scheduled");
  const order = open.filter((v) => v.route_order != null).sort((a, b) => a.route_order! - b.route_order!).map((v) => v.id);
  const unnumbered = open.filter((v) => v.route_order == null && !v.starts_at);
  const newcomers = unnumbered.filter((v) => !options.only || options.only.includes(v.id));
  if (!order.length || !newcomers.length) return 0;
  const left = new Set(unnumbered.filter((v) => !newcomers.includes(v)).map((v) => v.id));
  const keep = new Set(open.filter((v) => v.route_order == null && v.starts_at).map((v) => v.id));
  const day = planDay(visits.filter((v) => !left.has(v.id)), company, date, { now, order, keep });
  await saveDay(db, companyId, crewId, day, { byHand: route.by_hand, userId });
  return newcomers.length;
}

/**
 * The "routes" task (hourly): for each company with automatic routes, each crew's next week. A day
 * not organized yet is organized (shortest order); an organized day gets its new anytime visits
 * fitted in. Today is left alone: crews may be partway through it.
 */
export async function autoRoutes(env: Env, now = new Date()) {
  const admin = adminClient(env);
  const { data: companies, error } = await admin.from("companies").select("id, timezone, settings, country").eq("settings->schedule->>auto_routes", "true");
  if (error) throw new Error(error.message);
  let organized = 0;
  let fitted = 0;
  const problems: string[] = [];
  for (const company of companies ?? []) {
    const clock = { tz: company.timezone, settings: (company.settings ?? {}) as Record<string, any>, country: company.country };
    const today = localDate(now, clock.tz);
    const first = addDays(today, 1);
    const last = addDays(today, AUTO_DAYS);
    const [visits, routes] = await Promise.all([
      admin.from("visits").select("crew_id, scheduled_on, route_order, starts_at").eq("company_id", company.id).eq("status", "scheduled").not("crew_id", "is", null).gte("scheduled_on", first).lte("scheduled_on", last).limit(5000),
      admin.from("routes").select("crew_id, route_date").eq("company_id", company.id).gte("route_date", first).lte("route_date", last),
    ]);
    if (visits.error || routes.error) {
      problems.push(`${company.id}: ${(visits.error ?? routes.error)!.message}`);
      continue;
    }
    const done = new Set(routes.data.map((r) => `${r.crew_id}|${r.route_date}`));
    const days = new Map<string, { crew: string; date: string; newcomers: number }>();
    for (const v of visits.data) {
      const key = `${v.crew_id}|${v.scheduled_on}`;
      const day = days.get(key) ?? { crew: v.crew_id!, date: v.scheduled_on!, newcomers: 0 };
      if (v.route_order == null && !v.starts_at) day.newcomers++;
      days.set(key, day);
    }
    for (const [key, day] of days) {
      try {
        if (!done.has(key)) {
          const plan = planDay(await loadDay(admin, company.id, day.crew, day.date), clock, day.date, { now });
          await saveDay(admin, company.id, day.crew, plan, { byHand: false, userId: null });
          organized++;
        } else if (day.newcomers) {
          fitted += await fitIntoRoute(admin, company.id, day.crew, day.date, clock, null, { now });
        }
      } catch (err) {
        problems.push(`${company.id} ${key}: ${err instanceof Error ? err.message : err}`);
      }
    }
  }
  return { companies: companies?.length ?? 0, organized, fitted, problems };
}

// ---- Organize route, for the schedule and AI assistants -----------------------------------------

export async function companyClock(s: Scope): Promise<CompanyClock> {
  const [company, settings] = await Promise.all([s.db.from("companies").select("timezone, country").eq("id", s.companyId).maybeSingle(), settingsAs(s.db, s.companyId)]);
  return { tz: must(company).timezone, settings, country: must(company).country };
}

/** With automatic routes on, anytime visits added to an organized day go into its route. Never fails the visit. */
export async function fitQuietly(s: Scope, visitIds: string[], crewId: string | null, date: string, company?: CompanyClock) {
  try {
    const clock = company ?? (await companyClock(s));
    if (!scheduleSettings(clock.settings).autoRoutes) return;
    await fitIntoRoute(s.db, s.companyId, crewId, date, clock, s.userId ?? null, { only: visitIds });
  } catch (error) {
    // The visit is saved either way; the hourly routes task tries again.
    console.error("Couldn't fit a visit into its route", error instanceof Error ? error.message : error);
  }
}

/** Whose routes the person may plan: every crew's, and the visits with no crew ("all"), or only the crews they're on, for a crew lead without "Schedule the whole team". */
export async function routesTheyPlan(s: Scope): Promise<"all" | ReadonlySet<string>> {
  if (!DISPATCH.includes(s.role)) return new Set();
  if (s.permissions.includes("schedule")) return "all";
  return new Set(must(await s.db.rpc("my_crew_ids", { p_company: s.companyId })) as string[]);
}
const plans = (theirs: "all" | ReadonlySet<string>, crewId: string | null) => theirs === "all" || (crewId !== null && theirs.has(crewId));

/** People who schedule plan routes; a crew lead without "Schedule the whole team" only their own crew's. */
async function mayRoute(s: Scope, crewId: string | null) {
  if (!DISPATCH.includes(s.role)) throw new HttpError(403, "Your role can't plan routes.");
  if (!plans(await routesTheyPlan(s), crewId)) throw new HttpError(403, "You can plan your own crew's route. Pick your crew.");
}

const miles = (m: number) => Math.round(m * 10) / 10;

/** A day for a crew (crew_id null: the visits with no crew, never every crew's at once). */
export interface RouteDay {
  date: string;
  crew_id?: string | null;
  /** Someone's own order of the open stops; without it, the shortest. */
  order?: string[];
}

/** A planned day as Organize route shows it: the driving, and each stop with its time and what it had before. */
export function shownRoute(day: DayPlan, company: Pick<CompanyClock, "tz" | "country">) {
  const stop = (v: DayVisit) => ({
    id: v.id,
    title: v.title,
    status: v.status,
    client: v.job?.client?.display_name ?? null,
    address: v.property ? [v.property.line1, v.property.city].filter(Boolean).join(", ") : null,
    lat: v.property?.lat ?? null,
    lng: v.property?.lng ?? null,
    was_order: v.route_order,
    was_starts_at: v.starts_at,
    was_ends_at: v.ends_at,
  });
  return {
    date: day.date,
    timezone: company.tz,
    times: day.times,
    shop: day.shop,
    return_to_shop: day.returnToShop,
    miles_before: miles(day.milesBefore),
    miles_after: miles(day.milesAfter),
    finish: day.stops.length ? clockLabel(day.finish, company.country) : null,
    late_finish: day.stops.length > 0 && day.finish > day.workEnd,
    changes: day.changes.length,
    warnings: day.warnings,
    started: day.started.map((v) => ({ ...stop(v), order: v.route_order, starts_at: v.starts_at, ends_at: v.ends_at })),
    stops: day.stops.map((p) => ({
      ...stop(p.visit),
      order: p.order,
      starts_at: p.starts_at,
      ends_at: p.ends_at,
      minutes: p.planned.end - p.planned.start,
      drive_min: p.planned.driveMin,
      drive_miles: miles(p.planned.driveMiles),
      fixed: p.planned.fixed,
      late: p.planned.late,
      located: p.planned.located,
    })),
  };
}

/**
 * A crew's day as Organize route would leave it: the shortest order (or `order`), each stop's time
 * and the driving between stops, without saving it. A property with no spot on the map is looked up,
 * and its spot kept unless this is only a `look`.
 */
export async function previewRoute(s: Scope, env: Env, body: RouteDay, { look = false } = {}) {
  const crewId = body.crew_id ?? null;
  await mayRoute(s, crewId);
  const company = await companyClock(s);
  const visits = await loadDay(s.db, s.companyId, crewId, body.date);
  await locateMissing(s.db, env, visits, { save: !look });
  const day = planDay(visits, company, body.date, { order: body.order });
  const route = await dayRoute(s.db, s.companyId, crewId, body.date);
  return { ...shownRoute(day, company), by_hand: route?.by_hand ?? false, organized_at: route?.organized_at ?? null };
}

/** Save a crew's route: the order (`by_hand` when someone arranged it) and each stop's time. Returns what to undo. */
export async function saveRoute(s: Scope, body: RouteDay & { by_hand?: boolean }) {
  const crewId = body.crew_id ?? null;
  await mayRoute(s, crewId);
  const company = await companyClock(s);
  const visits = await loadDay(s.db, s.companyId, crewId, body.date);
  const day = planDay(visits, company, body.date, { order: body.order });
  const previous = await saveDay(s.db, s.companyId, crewId, day, { byHand: Boolean(body.by_hand), userId: s.userId ?? null });
  return { saved: previous.length, previous, now: day.changes, miles_before: miles(day.milesBefore), miles_after: miles(day.milesAfter), warnings: day.warnings };
}

// ---- Several days and crews at once, for AI assistants -------------------------------------------

/** The most days one ask may cover, and the most crews' days one may change: as many as its card can list. */
export const MOST_ROUTE_DAYS = 14;
export const MOST_ROUTES = 50;

/** A visit with its crew and day, for planning many days at once. */
type RangeVisit = DayVisit & { crew_id: string | null; scheduled_on: string };

/** Every crew's visits between two dates (inclusive), cancelled ones left out. */
async function loadDays(db: Db, companyId: string, from: string, to: string): Promise<RangeVisit[]> {
  const out: RangeVisit[] = [];
  for (let offset = 0; out.length === offset; offset += 1000) {
    const { data, error } = await db.from("visits").select(`${DAY_FIELDS}, crew_id, scheduled_on`).eq("company_id", companyId).gte("scheduled_on", from).lte("scheduled_on", to).neq("status", "cancelled").order("id").range(offset, offset + 999);
    if (error) throw dbError(error);
    out.push(...(data as unknown as RangeVisit[]));
  }
  return out;
}

export interface RoutesAsk {
  from: string;
  to: string;
  /** null among them: the visits with no crew. "all": every crew with visits the person may plan, or in a business that has none, the visits. */
  crews: ReadonlyArray<string | null> | "all";
  /** Someone's own order, for one crew's day. */
  order?: string[];
  /** Days whose order someone set by hand too. They're left alone otherwise. */
  by_hand?: boolean;
  /** One crew's one day, asked for by name: planned whatever state it's in. */
  this_day?: boolean;
  /** Only to see how they'd come out: a map location found on the way isn't saved. */
  look?: boolean;
}

export interface PlannedRoute {
  date: string;
  crew_id: string | null;
  crew: string;
  plan: DayPlan;
  /** Its order was set by hand until now. */
  by_hand: boolean;
  /** Visits that had a time and get another, and anytime visits that get one. */
  retimed: number;
  timed: number;
  /** Clients' set times that move by an hour or more: who the "visit moved" message is about (private.visit_moved). */
  moved: number;
  /** Changes whenever the day's visits, or what they'd get, do: what was OK'd is what's saved. */
  version: string;
}

export interface RoutesPlan {
  planned: PlannedRoute[];
  /** Days with nothing to change: in an order as good as any found, with the right times. */
  in_order: number;
  /** `why` is in English, for the AI's answer; a card has it in the person's language (assistant-tools/routes.ts). */
  left_alone: Array<{ date: string; crew_id: string | null; crew: string; why: string }>;
  /** Open visits with no crew that weren't asked for, when the business has crews: in nobody's route. */
  no_crew: number;
  /** A crew's name, or what the visits with no crew go by, in English unless a card's language is given. */
  nameOf: (crewId: string | null, t?: Translate) => string;
}

/** Whether a client's visit moves enough for them to be told, as the database decides it (private.visit_moved): not within the arrival window they were given. */
function movesForClient(v: DayVisit, start: string | null, windowMin: number) {
  if ((v.kind !== "job" && v.kind !== "assessment") || !v.starts_at || !start) return false;
  const by = (Date.parse(start) - Date.parse(v.starts_at)) / 60_000;
  return Math.abs(by) >= 60 && !(by >= 0 && by <= windowMin);
}

/** What a day's plan was made from and what it gives each visit, in a few letters. Today's times move with the clock, so there only the order counts. */
function versionOf(day: DayPlan, today: boolean) {
  const visits = [...day.started, ...day.stops.map((p) => p.visit)].map((v) => [v.id, v.status, v.starts_at, v.ends_at, v.route_order, v.time_fixed]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const gets = day.stops.map((p) => [p.visit.id, p.order, ...(today ? [] : [p.starts_at, p.ends_at])]);
  return createHash("sha256").update(JSON.stringify([visits, gets])).digest("hex").slice(0, 8);
}

const lateStops = (plan: RoutePlan) => plan.stops.filter((p) => p.late).length;

/**
 * Plan crews' routes over several days without saving anything, each as Organize route would. Left
 * alone, and listed with why: a day ordered by hand, one its crew has started (in an ask for several
 * days), and one that can't be planned. Planned again after an OK, a day comes out the same unless
 * its visits changed (`version`).
 */
export async function planRoutes(s: Scope, env: Env, ask: RoutesAsk, now = new Date()): Promise<RoutesPlan> {
  if (!DISPATCH.includes(s.role)) throw new HttpError(403, "Your role can't plan routes.");
  const [company, theirs] = await Promise.all([companyClock(s), routesTheyPlan(s)]);
  const today = localDate(now, company.tz);
  if (ask.to < today) throw new HttpError(400, ask.from === ask.to ? "That day is over, so its route can't change." : "Those days are over, so their routes can't change.");
  if (ask.to < ask.from || addDays(ask.from, MOST_ROUTE_DAYS - 1) < ask.to) throw new HttpError(400, `Organize up to ${MOST_ROUTE_DAYS} days at a time, the first day first.`);
  if (ask.crews !== "all" && ask.crews.some((crew) => !plans(theirs, crew))) throw new HttpError(403, "You can plan your own crew's route. Pick your crew.");
  const from = ask.from < today ? today : ask.from;
  const [visits, crews, routes] = await Promise.all([
    loadDays(s.db, s.companyId, from, ask.to),
    s.db.from("crews").select("id, name, active").eq("company_id", s.companyId).order("name").order("id").limit(500),
    s.db.from("routes").select("crew_id, route_date, by_hand").eq("company_id", s.companyId).gte("route_date", from).lte("route_date", ask.to).limit(1000),
  ]);
  const names = new Map(must(crews).map((c) => [c.id, c.name]));
  if (ask.crews !== "all" && ask.crews.some((crew) => crew && !names.has(crew))) throw new HttpError(404, "One of those crews isn't there. list_crews has their ids.");
  const byHand = new Set(must(routes).filter((r) => r.by_hand).map((r) => `${r.route_date}|${r.crew_id ?? ""}`));
  const hasCrews = must(crews).some((c) => c.active);
  const wanted = (crew: string | null) => (ask.crews === "all" ? (crew ? plans(theirs, crew) : !hasCrews && plans(theirs, null)) : ask.crews.includes(crew));
  const mine = visits.filter((v) => wanted(v.crew_id));
  await locateMissing(s.db, env, mine, { save: !ask.look });

  const days = new Map<string, RangeVisit[]>();
  for (const v of mine) days.set(`${v.scheduled_on}|${v.crew_id ?? ""}`, [...(days.get(`${v.scheduled_on}|${v.crew_id ?? ""}`) ?? []), v]);
  const name = (crew: string | null, t: Translate = translator("en")) => (crew ? names.get(crew) ?? t("A crew") : t("No crew"));
  const out: RoutesPlan = { planned: [], in_order: 0, left_alone: [], no_crew: hasCrews && !wanted(null) ? visits.filter((v) => !v.crew_id && v.status === "scheduled").length : 0, nameOf: name };
  const window = arrivalWindowMin(company.settings);
  for (const [key, all] of [...days].sort(([a, x], [b, y]) => a.slice(0, 10).localeCompare(b.slice(0, 10)) || name(x[0]!.crew_id).localeCompare(name(y[0]!.crew_id)) || a.localeCompare(b))) {
    const { crew_id, scheduled_on: date } = all[0]!;
    if (!all.some((v) => v.status === "scheduled")) continue;
    const leave = (why: string) => void out.left_alone.push({ date, crew_id, crew: name(crew_id), why });
    if (!ask.this_day) {
      if (byHand.has(key) && !ask.by_hand) { leave(msg("its order was set by hand")); continue; }
      if (date === today && ask.from !== ask.to && all.some((v) => STARTED.includes(v.status))) { leave(msg("the crew has started today's route")); continue; }
    }
    let plan: DayPlan;
    try {
      plan = planDay(all, company, date, { now, order: ask.order });
      // Every stop has its place already, and the new order drives no less and is late for no fewer: it keeps its order, and only times that are off change.
      if (!ask.this_day && plan.stops.every((p) => p.visit.route_order != null) && plan.milesAfter > plan.milesBefore - 0.1 && lateStops(plan.after) >= lateStops(plan.before)) {
        plan = planDay(all, company, date, { now, order: plan.before.stops.map((p) => p.id) });
      }
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      leave(error.message);
      continue;
    }
    if (pastMidnight(plan)) { leave(msg("the route would run past midnight, so some of its stops need another day")); continue; }
    if (!ask.this_day && !plan.changes.length) { out.in_order++; continue; }
    const restarts = plan.stops.filter((p) => p.starts_at !== p.visit.starts_at && !(p.starts_at && p.visit.starts_at && Date.parse(p.starts_at) === Date.parse(p.visit.starts_at)));
    out.planned.push({
      date, crew_id, crew: name(crew_id), plan, by_hand: byHand.has(key),
      retimed: restarts.filter((p) => p.visit.starts_at).length, timed: restarts.filter((p) => !p.visit.starts_at).length,
      moved: plan.stops.filter((p) => movesForClient(p.visit, p.starts_at, window)).length,
      version: versionOf(plan, date === today),
    });
    // Ordering many stops is real work: let other requests in between days.
    await new Promise((done) => setImmediate(done));
  }
  return out;
}

/** One crew's day as it was before its route was organized: only the visits that changed. */
export interface DayBefore {
  date: string;
  crew_id: string | null;
  visits: Previous;
  /** What organizing gave them, so one somebody changed since can be told from one that's as it was left. */
  now?: Previous;
}

/** Save routes planned a moment ago (planRoutes; `byHand` when someone gave the order), each whole or not at all, and say which couldn't be. `before` is what undoes them (planUndo). */
export async function saveRoutes(s: Scope, planned: readonly PlannedRoute[], byHand = false): Promise<{ saved: PlannedRoute[]; before: DayBefore[]; failed: Array<{ date: string; crew: string; why: string }> }> {
  const saved: PlannedRoute[] = [];
  const before: DayBefore[] = [];
  const failed: Array<{ date: string; crew: string; why: string }> = [];
  for (const route of planned) {
    try {
      before.push({ date: route.date, crew_id: route.crew_id, visits: await saveDay(s.db, s.companyId, route.crew_id, route.plan, { byHand, userId: s.userId ?? null }), now: route.plan.changes });
      saved.push(route);
    } catch (error) {
      if (!(error instanceof HttpError)) console.error("Couldn't save one of several routes", error instanceof Error ? error.message : error);
      failed.push({ date: route.date, crew: route.crew, why: error instanceof HttpError ? error.message : "it couldn't be saved" });
    }
  }
  return { saved, before, failed };
}

/** The crews with open visits on these days that the person may plan, and how many have none: what to ask when nobody said which crew. */
export async function crewsWithVisits(s: Scope, from: string, to: string): Promise<{ crews: Array<{ name: string; visits: number }>; no_crew: number }> {
  const [visits, crews, theirs] = await Promise.all([loadDays(s.db, s.companyId, from, to), s.db.from("crews").select("id, name").eq("company_id", s.companyId).order("name").order("id").limit(500), routesTheyPlan(s)]);
  const open = visits.filter((v) => v.status === "scheduled");
  return {
    crews: must(crews).filter((c) => plans(theirs, c.id)).map((c) => ({ name: c.name, visits: open.filter((v) => v.crew_id === c.id).length })).filter((c) => c.visits),
    no_crew: open.filter((v) => !v.crew_id).length,
  };
}

/**
 * Puts one crew's day back as it was, visit by visit. Only one still waiting to be done, on that day
 * and with that crew: the old time of one moved since would bring it back. One the database refuses
 * doesn't hold up the rest.
 */
async function putBack(s: Scope, day: DayBefore): Promise<{ back: Set<string>; refused: Map<string, string>; stopped: HttpError | null }> {
  const back = new Set<string>();
  const refused = new Map<string, string>();
  for (const { id, ...fields } of day.visits) {
    let query = s.db.from("visits").update(fields).eq("id", id).eq("company_id", s.companyId).eq("status", "scheduled").eq("scheduled_on", day.date);
    query = day.crew_id ? query.eq("crew_id", day.crew_id) : query.is("crew_id", null);
    const { data, error } = await query.select("id");
    const why = error && whyRefused(error);
    if (error && !why) return { back, refused, stopped: dbError(error) };
    if (why) refused.set(id, why);
    else if (data?.length) back.add(id);
  }
  return { back, refused, stopped: null };
}

/** Undo Organize route: the visits' order and times as they were. The day is then left as it is. */
export async function undoRoute(s: Scope, body: { date: string; crew_id?: string | null; visits: Previous }) {
  const crewId = body.crew_id ?? null;
  await mayRoute(s, crewId);
  const { back, refused, stopped } = await putBack(s, { date: body.date, crew_id: crewId, visits: body.visits });
  // Marked for the ones that went back too, or automatic routes would organize the day again.
  if (back.size || (!stopped && !refused.size)) await markDay(s.db, s.companyId, crewId, body.date, { byHand: true, userId: s.userId ?? null });
  const trouble = stopped ?? (refused.size ? new HttpError(400, [...new Set(refused.values())].join(" ")) : null);
  if (trouble) throw back.size ? new HttpError(trouble.status, `${back.size} of ${body.visits.length} visits went back as they were, and the rest didn't. ${trouble.message}`) : trouble;
  return { restored: back.size };
}

/** Why a visit that isn't waiting to be done stays as it is: in English here, and on a card in the person's language. */
export const STAYS: Record<string, string> = {
  en_route: msg("the crew is on the way"), in_progress: msg("it's under way"), completed: msg("it's done"), cancelled: msg("it's cancelled"), unscheduled: msg("it has no date yet"),
};

/** A visit an undo puts back, or leaves: as it is now, and what it had before. */
export interface UndoneVisit {
  visit: DayVisit;
  was: Previous[number];
  /** Its client's set time goes back by an hour or more: they're told by the same rule as when it was organized. */
  moved?: boolean;
}
export interface UndoPlan {
  days: Array<{ date: string; crew_id: string | null; going: UndoneVisit[] }>;
  left: Array<UndoneVisit & { date: string; crew_id: string | null; why: string }>;
  /** Visits deleted since, or that the person can't see: there's no name to give them. */
  gone: number;
  nameOf: (crewId: string | null, t?: Translate) => string;
}

/**
 * What putting organized days back would do, with everything checked and nothing changed: each visit
 * still waiting, on its day and with its crew gets back the place and time it had; the rest are left,
 * with why. One that's back already is in neither.
 */
export async function planUndo(s: Scope, asked: readonly DayBefore[], now = new Date()): Promise<UndoPlan> {
  if (!DISPATCH.includes(s.role)) throw new HttpError(403, "Your role can't plan routes.");
  const [company, theirs] = await Promise.all([companyClock(s), routesTheyPlan(s)]);
  if (asked.some((day) => !plans(theirs, day.crew_id))) throw new HttpError(403, "You can plan your own crew's route. Pick your crew.");
  const over = asked.filter((day) => day.date < localDate(now, company.tz)).map((day) => day.date);
  if (over.length) throw new HttpError(400, `${[...new Set(over)].join(", ")} is over, so its route can't change. Nothing was put back: leave it out to put the other days back.`);
  if (new Set(asked.map((day) => `${day.date}|${day.crew_id}`)).size < asked.length) throw new HttpError(400, "That's the same crew's day twice. Organized more than once, it goes back one time at a time, the last first.");
  const ids = asked.flatMap((day) => day.visits.map((v) => v.id));
  const found: RangeVisit[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    found.push(...(must(await s.db.from("visits").select(`${DAY_FIELDS}, crew_id, scheduled_on`).eq("company_id", s.companyId).in("id", ids.slice(i, i + 100))) as unknown as RangeVisit[]));
  }
  const crews = must(await s.db.from("crews").select("id, name").eq("company_id", s.companyId).order("name").order("id").limit(500));
  const names = new Map(crews.map((c) => [c.id, c.name]));
  const byId = new Map(found.map((v) => [v.id, v]));
  const same = (a: string | null, b: string | null) => (a && b ? Date.parse(a) === Date.parse(b) : a === b);
  const window = arrivalWindowMin(company.settings);
  const out: UndoPlan = { days: [], left: [], gone: 0, nameOf: (crew, t = translator("en")) => (crew ? names.get(crew) ?? t("A crew") : t("No crew")) };
  for (const { date, crew_id, visits } of asked) {
    const going: UndoneVisit[] = [];
    for (const was of visits) {
      const visit = byId.get(was.id);
      if (!visit) { out.gone++; continue; }
      const why = STAYS[visit.status] ?? (visit.scheduled_on !== date ? msg("it's on another day now") : visit.crew_id !== crew_id ? msg("another crew has it now") : null);
      if (why) { out.left.push({ visit, was, date, crew_id, why }); continue; }
      if (visit.route_order === was.route_order && same(visit.starts_at, was.starts_at) && same(visit.ends_at, was.ends_at)) continue;
      going.push({ visit, was, moved: movesForClient(visit, was.starts_at, window) });
    }
    if (going.length) out.days.push({ date, crew_id, going });
  }
  return out;
}

/** Put them back (planUndo), a day at a time, and say which visits didn't go back after all. With the database out of reach, the rest aren't tried. */
export async function undoRoutes(s: Scope, plan: UndoPlan): Promise<{ back: number; failed: UndoPlan["left"] }> {
  let back = 0;
  const failed: UndoPlan["left"] = [];
  let stopped: HttpError | null = null;
  for (const { date, crew_id, going } of plan.days) {
    const day: Awaited<ReturnType<typeof putBack>> = stopped ? { back: new Set(), refused: new Map(), stopped } : await putBack(s, { date, crew_id, visits: going.map((g) => g.was) });
    stopped = day.stopped;
    back += day.back.size;
    // The visits are back either way: a day that isn't marked could only be organized again with others.
    if (day.back.size) await markDay(s.db, s.companyId, crew_id, date, { byHand: true, userId: s.userId ?? null }).catch((error: unknown) => console.error("Couldn't mark a day's route as undone", error));
    for (const g of going) if (!day.back.has(g.visit.id)) failed.push({ ...g, date, crew_id, why: day.refused.get(g.visit.id) ?? stopped?.message ?? "it changed a moment ago" });
  }
  return { back, failed };
}

type Place = { lat: number | null; lng: number | null } | null;
const placeOf = (p: Place): LatLng | null => (p?.lat != null && p.lng != null ? { lat: p.lat, lng: p.lng } : null);

/**
 * When a crew on its way should get to a visit, for the client's text ({{eta}}): the drive from where
 * the phone was when they tapped On my way (`from`, which isn't kept), or else from the crew's last
 * visit finished that day (the person's own, for a visit with no crew), timed as routes time drives.
 * Null when neither is known, and the text leaves it out.
 */
export async function arrivalTime(db: Db, companyId: string, visitId: string, from: LatLng | null, userId?: string, now = Date.now()): Promise<string | null> {
  const [{ data: visit }, settings] = await Promise.all([
    db.from("visits").select("scheduled_on, crew_id, property:properties(lat, lng)").eq("id", visitId).eq("company_id", companyId).maybeSingle(),
    settingsAs(db, companyId).catch(() => null),
  ]);
  const to = placeOf(visit?.property ?? null);
  if (!visit || !to) return null;
  let start = from;
  if (!start && visit.scheduled_on && (visit.crew_id || userId)) {
    const last = db.from("visits").select("property:properties(lat, lng)").eq("company_id", companyId).eq("scheduled_on", visit.scheduled_on).eq("status", "completed").neq("id", visitId);
    const { data } = await (visit.crew_id ? last.eq("crew_id", visit.crew_id) : last.eq("completed_by", userId!)).order("completed_at", { ascending: false }).limit(1).maybeSingle();
    start = placeOf(data?.property ?? null);
  }
  if (!start) return null;
  const { minutes } = driveBetween(start, to, scheduleSettings(settings).speedMph);
  return new Date(now + minutes * 60_000).toISOString();
}
