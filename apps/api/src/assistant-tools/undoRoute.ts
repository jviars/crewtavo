/** Tavo putting a route it organized back as it was. */
import { createHash } from "node:crypto";
import { localTime, zonedTimeToUtc } from "@crewtavo/core";
import { formatter } from "@crewtavo/core/format";
import { msg, translator, type Translate } from "@crewtavo/core/i18n";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { z } from "zod";
import { MOST_ROUTES, planUndo, undoRoutes, type DayBefore, type UndoneVisit, type UndoPlan } from "../services/routes";
import { companyArg, scopeOf, tool, type AnyTool, type ToolContext } from "./tool";

/** The most visits one answer of organize_route carries what they had for: a few busy crews' week. Each is about 40 tokens, twice. */
const MOST_UNDONE = 200;

/** A day as undo_route takes it: `version` is its visits as they were, in as few letters as say it. */
interface WrittenDay {
  date: string;
  crew_id: string | null;
  version: string;
}

/** The end of a `version`: whether it's still what organize_route wrote, and not copied wrong. */
const sum = (day: Pick<DayBefore, "date" | "crew_id">, visits: string) => createHash("sha256").update(`${day.date}|${day.crew_id}|${visits}`).digest("hex").slice(0, 6);

type Placed = Pick<DayBefore["visits"][number], "route_order" | "starts_at" | "ends_at">;
/** A visit's stop number, start in the company's own time and length in minutes, "-" for none. */
const place = (v: Placed, timezone: string) =>
  [v.route_order ?? "-", v.starts_at ? localTime(new Date(v.starts_at), timezone) : "-", v.starts_at && v.ends_at ? Math.round((Date.parse(v.ends_at) - Date.parse(v.starts_at)) / 60_000) : "-"].join(" ");

/** Each visit's id, the place it had and the one it has `now` (as organizing left it, or as a card showed it), then the sum of them all. */
function write(day: DayBefore, timezone: string): WrittenDay {
  const now = new Map(day.now?.map((v) => [v.id, v]));
  const visits = day.visits.map((v) => [v.id, place(v, timezone), ...(now.has(v.id) ? [place(now.get(v.id)!, timezone)] : [])].join(" ")).join(";");
  return { date: day.date, crew_id: day.crew_id, version: `${visits};${sum(day, visits)}` };
}

/** What `write` wrote, and by visit the place it had when that was written. */
function read(day: WrittenDay, timezone: string): { before: DayBefore; seen: Array<[string, string]> } {
  const end = day.version.lastIndexOf(";");
  const visits = day.version.slice(0, Math.max(end, 0));
  if (!visits || day.version.slice(end + 1) !== sum(day, visits)) throw new Error(`That isn't what organize_route answered for ${day.date}, so nothing was put back. Give that day's date, crew_id and version from its undo_route exactly as they are.`);
  const parts = visits.split(";").map((visit) => visit.split(" ") as [string, string, string, string, ...string[]]);
  return {
    before: {
      date: day.date,
      crew_id: day.crew_id,
      visits: parts.map(([id, order, start, minutes]) => {
        const starts = start === "-" ? null : zonedTimeToUtc(day.date, start, timezone);
        return { id, route_order: order === "-" ? null : Number(order), starts_at: starts?.toISOString() ?? null, ends_at: starts && minutes !== "-" ? new Date(starts.getTime() + Number(minutes) * 60_000).toISOString() : null };
      }),
    },
    seen: parts.flatMap(([id, , , , ...now]) => (now.length ? [[id, now.join(" ")] as [string, string]] : [])),
  };
}

/** What organize_route's answer carries so its days can be put back: whole days, the first ones first, as many as an answer should hold. */
export function undoOf(days: readonly DayBefore[], timezone: string): { undo_route?: WrittenDay[]; undo_note?: string } {
  const changed = days.filter((day) => day.visits.length);
  if (!changed.length) return {};
  let visits = 0;
  const kept = changed.filter((day) => (visits += day.visits.length) <= MOST_UNDONE);
  const left = changed.length - kept.length;
  return {
    ...(kept.length && { undo_route: kept.map((day) => write(day, timezone)) }),
    ...(left && { undo_note: `undo_route leaves out ${left} of the ${changed.length} crews' days: that's more visits than one answer holds.` }),
  };
}

const nameOf = ({ visit }: UndoneVisit) => [visit.job?.client?.display_name, visit.title].filter(Boolean).join(": ");

/** The visits left as they are, each with why: for the card in the person's language, for the answer in English. */
function leftAlone(plan: Pick<UndoPlan, "left" | "gone">, t: Translate): string[] {
  return [
    ...plan.left.map((v) => `${v.date} · ${nameOf(v)}: ${translateError(t.locale, v.why)}`),
    ...(plan.gone ? [t.plural(plan.gone, { one: "{count} visit that isn't there any more", other: "{count} visits that aren't there any more" })] : []),
  ];
}

/** Where each visit goes, for the card: its time now and the one it had, or its stop number where only that changes. */
function goingBack(ctx: ToolContext, plan: UndoPlan, t: Translate): string[] {
  const words = formatter(t.locale, { country: ctx.country });
  const time = (at: string | null) => (at ? words.time(at, ctx.timezone) : t("anytime"));
  const stop = (order: number | null) => (order === null ? t("no stop number") : t("stop {number}", { number: order }));
  return plan.days.flatMap(({ date, crew_id, going }) =>
    going.map(({ visit, was }) => {
      const [now, then] = [time(visit.starts_at), time(was.starts_at)];
      return `${date} · ${plan.nameOf(crew_id, t)} · ${nameOf({ visit, was })}: ${now === then ? `${stop(visit.route_order)} → ${stop(was.route_order)}` : `${now} → ${then}`}`;
    }),
  );
}

/** Clients whose set time goes back by an hour or more. */
const movedIn = (going: readonly UndoneVisit[]) => going.filter((v) => v.moved).length;

async function planned(ctx: ToolContext, days: readonly WrittenDay[]): Promise<UndoPlan> {
  const asked = days.map((day) => read(day, ctx.timezone));
  const plan = await planUndo(scopeOf(ctx), asked.map((day) => day.before));
  // One that isn't where organizing left it, or where the person's card had it, was changed by someone since: that change stays.
  const seen = new Map(asked.flatMap((day) => day.seen));
  const since = (v: UndoneVisit) => seen.has(v.visit.id) && seen.get(v.visit.id) !== place(v.visit, ctx.timezone);
  plan.left.push(...plan.days.flatMap(({ date, crew_id, going }) => going.filter(since).map((v) => ({ ...v, date, crew_id, why: msg("its time or place in the route was changed since") }))));
  plan.days = plan.days.map((day) => ({ ...day, going: day.going.filter((v) => !since(v)) })).filter((day) => day.going.length);
  if (!plan.days.length) {
    const left = leftAlone(plan, translator("en"));
    throw new Error(`There's nothing to put back: ${left.length ? `${left.slice(0, 10).join("; ")}${left.length > 10 ? `; and ${left.length - 10} more` : ""}` : "those visits are as they were before already"}.`);
  }
  return plan;
}

export const undoRouteTools = {
  undo_route: tool({
    description:
      "Put a crew's day, or the days one organize_route call saved, back as they were before: each visit's stop number and time. Give the days wanted from that answer's undo_route. A visit somebody moved or gave another time since, or that's started or done, is left alone and named. The day then counts as ordered by hand. A client whose set time goes back by an hour or more is told ten minutes later, if the business has that message on; undone before the first message went out, they hear nothing. Without that (organized on the Schedule page, or too long ago in the chat) it can't: organize_route takes an order, and move_visits or update_visit a time.",
    input: z.object({
      days: z
        .array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD."), crew_id: z.uuid().nullable(), version: z.string().max(30_000) }))
        .min(1)
        .max(MOST_ROUTES)
        .describe("From organize_route's answer, exactly as they are."),
      ...companyArg,
    }),
    area: "schedule",
    beta: true,
    // The card holds the visits that go back now and where each one was, so what runs after the OK is only that.
    pin: async (ctx, a) => {
      const plan = await planned(ctx, a.days);
      const t = translator(ctx.locale);
      const left = leftAlone(plan, t);
      const moved = movedIn(plan.days.flatMap((day) => day.going));
      return {
        days: plan.days.map(({ date, crew_id, going }) => write({ date, crew_id, visits: going.map((g) => g.was), now: going.map((g) => g.visit) }, ctx.timezone)),
        visits_put_back: goingBack(ctx, plan, t),
        moved_an_hour_or_more: moved,
        ...(!moved && { clients_told: t("Nobody: Crewtavo doesn't write to them over less than an hour, or a later start within their arrival window") }),
        ...(left.length && { left_alone: left }),
      };
    },
    run: async (ctx, a) => {
      const plan = await planned(ctx, a.days);
      const { back, failed } = await undoRoutes(scopeOf(ctx), plan);
      const left = leftAlone({ left: [...plan.left, ...failed], gone: plan.gone }, translator("en"));
      if (!back) throw new Error(`Nothing was put back. ${left.slice(0, 10).join("; ")}`);
      const notBack = new Set(failed.map((v) => v.visit.id));
      const days = plan.days.map((day) => ({ ...day, going: day.going.filter((g) => !notBack.has(g.visit.id)) }));
      const moved = movedIn(days.flatMap((day) => day.going));
      return {
        visits_put_back: back,
        days: days.map(({ date, crew_id, going }) => ({ date, crew: plan.nameOf(crew_id), visits: going.length })),
        ...(moved && { moved_an_hour_or_more: moved }),
        ...(left.length && { left_alone: left }),
      };
    },
  }),
} satisfies Record<string, AnyTool>;
