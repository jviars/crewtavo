/** Crews' driving, organized: the order of each day's stops and the time each one gets, for one crew's day or many at once. */
import { localTime } from "@crewtavo/core";
import { translator } from "@crewtavo/core/i18n";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { z } from "zod";
import { tavoBeta } from "../env";
import { clockLabel, crewsWithVisits, MOST_ROUTES, planRoutes, previewRoute, saveRoute, saveRoutes, shownRoute, type DayBefore, type PlannedRoute, type RoutesPlan } from "../services/routes";
import { companyArg, scopeOf, tool, type ToolContext } from "./tool";
import { undoOf } from "./undoRoute";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

const input = z.object({
  date,
  last_date: date.optional().describe("Also every day after date through this one, up to two weeks in all."),
  crew_id: z.uuid().nullable().optional().describe("null: the visits with no crew."),
  crew_ids: z.array(z.uuid()).min(1).max(50).optional().describe("Several crews."),
  all_crews: z.boolean().optional().describe("Every crew."),
  include_by_hand: z.boolean().optional().describe("With several days or crews: also the days whose order someone set by hand, when the person asks for that."),
  order: z.array(z.uuid()).max(100).optional().describe("The open stops' visit ids in the order wanted, for one crew's day. Leave out for the shortest route."),
  save: z.boolean().default(true),
  plan: z
    .array(z.object({ date, crew_id: z.uuid().nullable(), version: z.string() }))
    .max(MOST_ROUTES)
    .optional()
    .describe("Filled in by Crewtavo when it asks for the person's OK. Leave it out."),
  ...companyArg,
});
type Ask = z.infer<typeof input>;

const oneDay = (a: Ask) => !a.all_crews && !a.crew_ids && (!a.last_date || a.last_date === a.date);
const tenth = (n: number) => Math.round(n * 10) / 10;
const sum = (routes: readonly PlannedRoute[], of: (r: PlannedRoute) => number) => routes.reduce((total, r) => total + of(r), 0);
const some = <T extends Record<string, unknown>>(fields: T) => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== 0 && v !== false && v !== undefined)) as Partial<T>;

/**
 * "Organize tomorrow" with no crew said used to plan the visits with no crew and answer as if that were
 * the day. With crews out that day it's asked instead, and nothing is planned or saved.
 */
async function crewSaid(ctx: ToolContext, a: Ask) {
  if (a.crew_id !== undefined || a.crew_ids || a.all_crews) return;
  const { crews, no_crew } = await crewsWithVisits(scopeOf(ctx), a.date, a.last_date ?? a.date);
  if (!crews.length) return;
  const names = crews.map((c) => `${c.name} (${c.visits} ${c.visits === 1 ? "visit" : "visits"})`).join(", ");
  throw new Error(`Nothing was organized: which crews? With visits then: ${names}${no_crew ? `, and ${no_crew} ${no_crew === 1 ? "visit has" : "visits have"} no crew` : ""}. Give all_crews, crew_ids or crew_id${no_crew ? ", or crew_id null for the visits with no crew" : ""}.`);
}

function planned(ctx: ToolContext, a: Ask, look: boolean): Promise<RoutesPlan> {
  if (oneDay(a)) return planRoutes(scopeOf(ctx), ctx.env, { from: a.date, to: a.date, crews: [a.crew_id ?? null], order: a.order, this_day: true, look });
  if (a.order) throw new Error("order is for one crew on one day: give date and crew_id only.");
  // No crew said and none out these days (crewSaid): the visits are nobody's, as in a business with no crews.
  const crews = a.all_crews ? ("all" as const) : a.crew_ids || a.crew_id !== undefined ? [...new Set([...(a.crew_ids ?? []), ...(a.crew_id !== undefined ? [a.crew_id] : [])])] : [null];
  return planRoutes(scopeOf(ctx), ctx.env, { from: a.date, to: a.last_date ?? a.date, crews, by_hand: a.include_by_hand, look });
}

/** One crew's day, stop by stop, with its times in the company's own time zone. */
function stopByStop<T extends ReturnType<typeof shownRoute>>(plan: T, timezone: string) {
  const local = (iso: string | null) => (iso ? localTime(new Date(iso), timezone) : null);
  return {
    ...plan,
    stops: plan.stops.map((s) => ({ order: s.order, visit_id: s.id, title: s.title, client: s.client, address: s.address, start_time: local(s.starts_at), end_time: local(s.ends_at), drive_min: s.drive_min, drive_miles: s.drive_miles, fixed: s.fixed, late: s.late, located: s.located })),
    started: plan.started.map((s) => ({ visit_id: s.id, title: s.title, status: s.status })),
  };
}

/** Fixed-time visits a route can't reach in time: the crew would be late for them. */
const lateFor = (r: PlannedRoute, timezone: string) =>
  r.plan.stops.filter((p) => p.planned.late).map((p) => [p.visit.starts_at && localTime(new Date(p.visit.starts_at), timezone), p.visit.job?.client?.display_name, p.visit.title].filter(Boolean).join(" · "));

const totals = (routes: readonly PlannedRoute[]) => ({
  miles_before: tenth(sum(routes, (r) => r.plan.milesBefore)),
  miles_after: tenth(sum(routes, (r) => r.plan.milesAfter)),
  ...some({ visits_retimed: sum(routes, (r) => r.retimed), visits_given_a_time: sum(routes, (r) => r.timed), moved_an_hour_or_more: sum(routes, (r) => r.moved) }),
});

/** Why there's nothing to do, in words. */
function nothing(plan: RoutesPlan): string {
  const reasons = [
    ...(plan.in_order ? [`${plan.in_order === 1 ? "one crew's day is" : `${plan.in_order} crews' days are`} in a good order already`] : []),
    ...plan.left_alone.map((d) => `${d.date}, ${d.crew}: ${d.why.replace(/\.$/, "")}`),
  ];
  return `There's nothing to organize: ${reasons.length ? reasons.join("; ") : "no open visits on those days for those crews"}.`;
}

/** What else the answer says: the visits in no route, where the day starts, and the days left out. */
const notes = (ctx: ToolContext, a: Ask, plan: RoutesPlan) => [
  ...(plan.no_crew ? [`${plan.no_crew} ${plan.no_crew === 1 ? "visit has" : "visits have"} no crew, so ${plan.no_crew === 1 ? "it's" : "they're"} in no route.`] : []),
  ...(a.all_crews && !ctx.permissions.includes("schedule") ? ["Only the person's own crew: they can't plan the others' routes."] : []),
  ...(plan.planned.some((r) => !r.plan.shop) ? ["No shop address is set (Settings → Company), so routes don't start or end there."] : []),
  "Miles are an estimate.",
];

function tooMany(plan: RoutesPlan) {
  if (plan.planned.length > MOST_ROUTES) throw new Error(`That's ${plan.planned.length} crews' days to change, and one call takes up to ${MOST_ROUTES}. Do fewer days or crews at a time.`);
}

/** Said when nobody named a crew and none is out (crewSaid): whose day this was. */
const uncrewed = (a: Ask) => a.crew_id === undefined && { note: "No crew has visits that day, so these are the visits with no crew." };

/** What undo_route needs to put these days back. Only Tavo has that tool, with its beta on: nobody else is sent it. */
const undoFor = (ctx: ToolContext, before: readonly DayBefore[]) => (ctx.chatFiles && tavoBeta(ctx.env) ? undoOf(before, ctx.timezone) : {});

/** All of it planned first, then each crew's day saved whole. With an OK'd plan, only the days still as they were then. */
async function organize(ctx: ToolContext, a: Ask) {
  const plan = await planned(ctx, a, !a.save);
  const key = (r: { date: string; crew_id: string | null }) => `${r.date}|${r.crew_id ?? ""}`;
  const okd = a.plan && new Map(a.plan.map((r) => [key(r), r.version]));
  const routes = okd ? plan.planned.filter((r) => okd.get(key(r)) === r.version) : plan.planned;
  if (!okd) tooMany(plan);
  const still = new Set(routes.map(key));
  const changed_since = (a.plan ?? []).filter((r) => !still.has(key(r))).map((r) => ({ date: r.date, crew: plan.nameOf(r.crew_id) }));
  const { saved, before, failed } = a.save ? await saveRoutes(scopeOf(ctx), routes, Boolean(a.order)) : { saved: routes, before: [], failed: [] };
  // One crew's day reads the same whether it went through a card or not.
  if (oneDay(a) && saved[0]) return { saved: true, changed: saved[0].plan.changes.length, ...stopByStop(shownRoute(saved[0].plan, { tz: ctx.timezone, country: ctx.country }), ctx.timezone), ...uncrewed(a), ...undoFor(ctx, before) };
  return {
    saved: a.save && saved.length > 0,
    days: saved.map((r) => ({
      date: r.date, crew: r.crew, stops: r.plan.stops.length, miles_before: tenth(r.plan.milesBefore), miles_after: tenth(r.plan.milesAfter),
      done: clockLabel(r.plan.finish, ctx.country),
      ...some({ after_hours: r.plan.finish > r.plan.workEnd, retimed: r.retimed, given_a_time: r.timed, no_map_location: r.plan.stops.filter((p) => !p.planned.located).length }),
      ...(lateFor(r, ctx.timezone).length && { late_for: lateFor(r, ctx.timezone) }),
    })),
    ...totals(saved),
    ...(plan.in_order && { already_in_order: plan.in_order }),
    ...(plan.left_alone.length && { left_alone: plan.left_alone.map(({ date, crew, why }) => ({ date, crew, why })) }),
    ...(changed_since.length && { changed_since_the_ok: changed_since }),
    ...(failed.length && { not_saved: failed }),
    ...undoFor(ctx, before),
    note: [...(saved.length || failed.length || changed_since.length ? [] : [nothing(plan)]), ...(changed_since.length ? ["The days in changed_since_the_ok aren't as they were when the person OK'd this, so they were left alone: organize them again to see their new plan."] : []), ...notes(ctx, a, plan)].join(" "),
  };
}

export const routeTools = {
  organize_route: tool({
    description:
      "Organize a crew's route for a date (crew_id null: the visits with no crew), or several days (last_date) and crews (crew_ids, all_crews) in one go: the shortest driving order from the shop, each stop's time from the visit's length plus the drive, fixed-time visits kept where they are. Up to 100 stops a day. With save false, only shows the plan (miles before and after, finish time, warnings). order sets the order by hand (visit ids); that day is then never reordered automatically. Visits already started stay put. Over several days or crews, a day someone ordered by hand is left alone and listed. Saving one that moves a client's set time by an hour or more tells that client ten minutes later, if the business has that message on (Settings → Client notifications).",
    input,
    area: "schedule",
    // Every day is planned before the card, so it says what changes, and the OK is for that plan: `version` says whether a day is still the same (organize).
    pin: async (ctx, a) => {
      await crewSaid(ctx, a);
      if (!a.save) return {};
      const plan = await planned(ctx, a, true);
      if (!plan.planned.length) throw new Error(nothing(plan));
      tooMany(plan);
      const t = translator(ctx.locale);
      // The days stay as they're written here: the page that shows the card turns them into its own.
      const late = plan.planned.flatMap((r) => lateFor(r, ctx.timezone).map((visit) => `${r.date} · ${plan.nameOf(r.crew_id, t)} · ${visit}`));
      return {
        ...totals(plan.planned),
        ...(late.length && { late_for: late }),
        ...(plan.left_alone.length && { left_alone: plan.left_alone.map((d) => `${d.date} · ${plan.nameOf(d.crew_id, t)} · ${translateError(t.locale, d.why)}`) }),
        plan: plan.planned.map((r) => ({
          date: r.date, crew_id: r.crew_id, ...(!r.crew_id && { crew: plan.nameOf(null, t) }), miles_before: tenth(r.plan.milesBefore), miles_after: tenth(r.plan.milesAfter),
          ...some({ retimed: r.retimed, given_a_time: r.timed, late: lateFor(r, ctx.timezone).length, by_hand: r.by_hand }),
          version: r.version,
        })),
      };
    },
    run: async (ctx, a) => {
      if (!a.plan) await crewSaid(ctx, a);
      if (!oneDay(a) || (a.save && a.plan)) return organize(ctx, a);
      const crew_id = a.crew_id ?? null;
      const plan = await previewRoute(scopeOf(ctx), ctx.env, { ...a, crew_id }, { look: !a.save });
      const summary = stopByStop(plan, ctx.timezone);
      if (!a.save) return { saved: false, ...summary };
      if (!plan.stops.length) return { saved: false, ...summary, note: "There are no open visits to organize that day." };
      const saved = await saveRoute(scopeOf(ctx), { date: a.date, crew_id, order: plan.stops.map((s) => s.id), by_hand: Boolean(a.order) });
      return { saved: true, changed: saved.saved, ...summary, ...uncrewed(a), ...undoFor(ctx, [{ date: a.date, crew_id, visits: saved.previous, now: saved.now }]) };
    },
  }),
};
