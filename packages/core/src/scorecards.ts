/**
 * Technician scorecards (Metrics → Scorecards): how each person's work went over a date range, worked
 * out the same way for the screen and for a report emailed on a schedule (the API reads the rows,
 * this adds them up). docs/scorecards.md says it for the business.
 *
 * What counts, for each team member (subs are paid by the job and aren't scored):
 *   * Visits done: work visits finished in the range that they were on (the visit's own people,
 *     else its crew's). Assessments, tasks and events aren't work visits.
 *   * Revenue: each of those visits' value before tax, shared equally among the people on it. A
 *     visit's value is its own price; else, for a recurring job, what one visit of it costs; else
 *     its job's contract total over the job's visits. Average ticket is the visits' whole value over
 *     how many; revenue per hour is their share over the paid hours they worked in the range.
 *   * On time: of their visits with a start time that they clocked in on, how many they clocked in
 *     on by the end of the arrival window (Settings → Company), or by the start time when there's none.
 *   * Callbacks: a finished visit is called back when, within the set number of days of its
 *     finishing, a visit is booked for the same property and the same service that isn't part of the
 *     plan: on another job (not a recurring one), or added to the same one-off job after the work was
 *     done. The same service: the two jobs share a price list item, or, with none on either, have the
 *     same title. The next visit of a recurring job is never one.
 *   * Review mentions: reviews posted in the range that name them: their full name, or their first
 *     name when nobody else on the team has it.
 *   * Quotes: quotes sent in the range credited to them (the salesperson, else whoever made it), how
 *     many were won and for how much.
 */
import { msg } from "./i18n";
import { lineTotal, toCents } from "./money";
import { visitPrice } from "./promos";

export const CALLBACK_DAYS = [7, 14, 30, 60, 90] as const;
export const DEFAULT_CALLBACK_DAYS = 30;

/** A callback window from a URL or saved filter: one of the offered day counts, else 30. */
export function callbackDays(value: unknown): number {
  const n = Number(value);
  return (CALLBACK_DAYS as readonly number[]).includes(n) ? n : DEFAULT_CALLBACK_DAYS;
}

type Money = number | string | null | undefined;

export interface ScoreJob {
  kind: string;
  title: string;
  property_id: string | null;
  contract_total: Money;
  lines: ReadonlyArray<{ quantity: number | string; unit_price: number | string; discount_billing?: string | null; service_id: string | null }>;
  /** Its work visits that weren't cancelled, for a one-off job's value per visit. */
  visit_count: number;
}

/** A work visit finished in the range. */
export interface ScoreVisit {
  id: string;
  job_id: string | null;
  property_id: string | null;
  price: Money;
  starts_at: string | null;
  completed_at: string;
  /** The people on it: its own, else its crew's. */
  people: readonly string[];
  job: ScoreJob | null;
}

/** A work visit booked after one finished (a callback, maybe). */
export interface LaterVisit {
  id: string;
  job_id: string | null;
  property_id: string | null;
  created_at: string;
  job: Pick<ScoreJob, "kind" | "title" | "property_id"> & { lines: ReadonlyArray<{ service_id: string | null }> } | null;
}

export interface ScoreTime { user_id: string; visit_id: string | null; started_at: string; /** Paid hours, breaks as the business pays them. */ paid_hours: number }
export interface ScoreQuote { status: string; total: Money; salesperson_id: string | null; created_by: string | null }
export interface ScoreReview { id: string; comment: string | null; rating: number | null; reviewer_name?: string | null; posted_at: string }
export interface ScorePerson { user_id: string; name: string }

export interface Callback { visit_id: string; return_visit_id: string; days: number }
export interface LateArrival { visit_id: string; minutes_late: number }

export interface Scorecard {
  user_id: string;
  name: string;
  visits: number;
  revenue: number;
  avg_ticket: number | null;
  hours: number;
  revenue_per_hour: number | null;
  timed_arrivals: number;
  on_time: number;
  on_time_rate: number | null;
  late: LateArrival[];
  callbacks: Callback[];
  callback_rate: number | null;
  review_mentions: ScoreReview[];
  review_rating: number | null;
  quotes_sent: number;
  quotes_won: number;
  won_value: number;
  conversion: number | null;
}

const cents = (n: number) => Math.round(n * 100) / 100;
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
const WON = new Set(["approved", "converted"]);

/** A visit's value before tax: its own price; one visit of a recurring job; else its share of the job's contract. */
export function visitValue(v: Pick<ScoreVisit, "price" | "job">): number {
  if (v.price !== null && v.price !== undefined && v.price !== "") return toCents(v.price) / 100;
  const job = v.job;
  if (!job) return 0;
  if (job.kind === "recurring") return Math.max(0, visitPrice(job.contract_total ?? jobLinesTotal(job), job.lines));
  const total = job.contract_total === null || job.contract_total === undefined ? jobLinesTotal(job) : Number(job.contract_total);
  return job.visit_count > 0 ? cents(total / job.visit_count) : 0;
}

function jobLinesTotal(job: Pick<ScoreJob, "lines">) {
  return job.lines.reduce((s, l) => s + toCents(lineTotal(l.quantity, l.unit_price)), 0) / 100;
}

const serviceIds = (job: { lines: ReadonlyArray<{ service_id: string | null }> } | null) => new Set((job?.lines ?? []).flatMap((l) => (l.service_id ? [l.service_id] : [])));
const sameText = (a: string | undefined, b: string | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether `later` is a callback of the finished visit `done`, within `days` of its finishing. */
export function isCallback(done: Pick<ScoreVisit, "id" | "job_id" | "property_id" | "completed_at" | "job">, later: LaterVisit, days: number): boolean {
  if (later.id === done.id) return false;
  const property = done.property_id ?? done.job?.property_id ?? null;
  if (!property || (later.property_id ?? later.job?.property_id ?? null) !== property) return false;
  const after = Date.parse(later.created_at) - Date.parse(done.completed_at);
  if (after <= 0 || after > days * 86_400_000) return false;
  // Not part of the plan: the next visit of a recurring job never is, nor a new recurring job.
  if (later.job?.kind === "recurring") return false;
  if (later.job_id && later.job_id === done.job_id && done.job?.kind === "recurring") return false;
  // The same service: a price list item in common, or with none on either, the same title.
  const a = serviceIds(done.job);
  const b = serviceIds(later.job);
  if (a.size || b.size) return [...a].some((id) => b.has(id));
  return later.job_id === done.job_id || sameText(done.job?.title, later.job?.title);
}

const words = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const named = (text: string, name: string) => new RegExp(`(^|[^\\p{L}])${escape(words(name))}($|[^\\p{L}])`, "u").test(words(text));

/** Whether a review's words name this person: their full name, or a first name nobody else on the team has. */
export function mentions(comment: string | null, person: ScorePerson, team: readonly ScorePerson[]): boolean {
  if (!comment?.trim() || !person.name.trim()) return false;
  if (person.name.trim().includes(" ") && named(comment, person.name.trim())) return true;
  const first = person.name.trim().split(/\s+/)[0]!;
  if (first.length < 2) return false;
  const shared = team.some((m) => m.user_id !== person.user_id && words(m.name.trim().split(/\s+/)[0] ?? "") === words(first));
  return !shared && named(comment, first);
}

export interface ScorecardInput {
  team: readonly ScorePerson[];
  visits: readonly ScoreVisit[];
  later: readonly LaterVisit[];
  time: readonly ScoreTime[];
  quotes: readonly ScoreQuote[];
  reviews: readonly ScoreReview[];
  arrivalWindowMin: number;
  callbackDays: number;
}

/** Each team member's scorecard, busiest first, and the team's. */
export function scorecards(input: ScorecardInput): { people: Scorecard[]; team: Omit<Scorecard, "user_id" | "name" | "late" | "callbacks" | "review_mentions"> & { callbacks: number; review_mentions: number } } {
  const cards = new Map<string, Scorecard & { ticket: number }>();
  const card = (id: string) => {
    let c = cards.get(id);
    if (!c) {
      const name = input.team.find((m) => m.user_id === id)?.name ?? "Former team member";
      c = { user_id: id, name, visits: 0, revenue: 0, avg_ticket: null, hours: 0, revenue_per_hour: null, timed_arrivals: 0, on_time: 0, on_time_rate: null, late: [], callbacks: [], callback_rate: null, review_mentions: [], review_rating: null, quotes_sent: 0, quotes_won: 0, won_value: 0, conversion: null, ticket: 0 };
      cards.set(id, c);
    }
    return c;
  };
  const onTeam = new Set(input.team.map((m) => m.user_id));
  // First clock-in by each person on each visit.
  const arrived = new Map<string, number>();
  for (const t of input.time) {
    if (!t.visit_id) continue;
    const key = `${t.visit_id}:${t.user_id}`;
    const at = Date.parse(t.started_at);
    if (!arrived.has(key) || at < arrived.get(key)!) arrived.set(key, at);
  }
  let teamValue = 0;
  let teamCallbacks = 0;
  const calledBack = new Map<string, Callback>();
  for (const v of input.visits) {
    const back = input.later.filter((l) => isCallback(v, l, input.callbackDays)).sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
    if (back) calledBack.set(v.id, { visit_id: v.id, return_visit_id: back.id, days: Math.max(0, Math.round((Date.parse(back.created_at) - Date.parse(v.completed_at)) / 86_400_000)) });
  }
  for (const v of input.visits) {
    const people = [...new Set(v.people)].filter((p) => onTeam.has(p));
    if (!people.length) continue;
    const value = visitValue(v);
    teamValue += value;
    if (calledBack.has(v.id)) teamCallbacks++;
    for (const p of people) {
      const c = card(p);
      c.visits++;
      c.revenue += value / people.length;
      c.ticket += value;
      const back = calledBack.get(v.id);
      if (back) c.callbacks.push(back);
      const at = arrived.get(`${v.id}:${p}`);
      if (v.starts_at && at !== undefined) {
        c.timed_arrivals++;
        const due = Date.parse(v.starts_at) + input.arrivalWindowMin * 60_000;
        // A minute's grace for the clock: 9:00:40 is 9:00.
        if (at < due + 60_000) c.on_time++;
        else c.late.push({ visit_id: v.id, minutes_late: Math.round((at - due) / 60_000) });
      }
    }
  }
  for (const t of input.time) if (onTeam.has(t.user_id)) card(t.user_id).hours += t.paid_hours;
  for (const q of input.quotes) {
    const id = q.salesperson_id ?? q.created_by;
    if (!id || !onTeam.has(id)) continue;
    const c = card(id);
    c.quotes_sent++;
    if (WON.has(q.status)) { c.quotes_won++; c.won_value += Number(q.total ?? 0); }
  }
  for (const r of input.reviews) for (const m of input.team) if (mentions(r.comment, m, input.team)) card(m.user_id).review_mentions.push(r);

  const people = [...cards.values()].map(({ ticket, ...c }) => {
    const rated = c.review_mentions.filter((r) => r.rating !== null);
    return {
      ...c,
      revenue: cents(c.revenue),
      avg_ticket: c.visits ? cents(ticket / c.visits) : null,
      hours: Math.round(c.hours * 100) / 100,
      revenue_per_hour: c.hours > 0 ? cents(c.revenue / c.hours) : null,
      on_time_rate: ratio(c.on_time, c.timed_arrivals),
      callback_rate: ratio(c.callbacks.length, c.visits),
      review_rating: rated.length ? Math.round((rated.reduce((s, r) => s + r.rating!, 0) / rated.length) * 10) / 10 : null,
      won_value: cents(c.won_value),
      conversion: ratio(c.quotes_won, c.quotes_sent),
    };
  });
  people.sort((a, b) => b.visits - a.visits || b.revenue - a.revenue || a.name.localeCompare(b.name));
  const sumOf = (f: (c: Scorecard) => number) => people.reduce((s, c) => s + f(c), 0);
  const workVisits = input.visits.filter((v) => v.people.some((p) => onTeam.has(p))).length;
  const hours = sumOf((c) => c.hours);
  const timed = sumOf((c) => c.timed_arrivals);
  const sent = sumOf((c) => c.quotes_sent);
  const rated = input.reviews.filter((r) => r.rating !== null && input.team.some((m) => mentions(r.comment, m, input.team)));
  return {
    people,
    team: {
      visits: workVisits,
      revenue: cents(teamValue),
      avg_ticket: workVisits ? cents(teamValue / workVisits) : null,
      hours: Math.round(hours * 100) / 100,
      revenue_per_hour: hours > 0 ? cents(teamValue / hours) : null,
      timed_arrivals: timed,
      on_time: sumOf((c) => c.on_time),
      on_time_rate: ratio(sumOf((c) => c.on_time), timed),
      callbacks: teamCallbacks,
      callback_rate: ratio(teamCallbacks, workVisits),
      review_mentions: new Set(people.flatMap((c) => c.review_mentions.map((r) => r.id))).size,
      review_rating: rated.length ? Math.round((rated.reduce((s, r) => s + r.rating!, 0) / rated.length) * 10) / 10 : null,
      quotes_sent: sent,
      quotes_won: sumOf((c) => c.quotes_won),
      won_value: cents(sumOf((c) => c.won_value)),
      conversion: ratio(sumOf((c) => c.quotes_won), sent),
    },
  };
}

/** The columns a scorecard table and its spreadsheet show; revenue ones only for those who see money. */
export function scorecardColumns(money: boolean) {
  return [
    { key: "name", label: msg("Name") },
    { key: "visits", label: msg("Visits done"), num: true },
    ...(money ? [{ key: "revenue", label: msg("Revenue"), num: true, money: true }, { key: "avg_ticket", label: msg("Average ticket"), num: true, money: true }, { key: "revenue_per_hour", label: msg("Revenue per hour"), num: true, money: true }] : []),
    { key: "hours", label: msg("Hours worked"), num: true },
    { key: "on_time_rate", label: msg("On time"), num: true, percent: true },
    { key: "callbacks", label: msg("Callbacks"), num: true },
    { key: "review_mentions", label: msg("Review mentions"), num: true },
    { key: "conversion", label: msg("Quotes won"), num: true, percent: true },
    ...(money ? [{ key: "won_value", label: msg("Won value"), num: true, money: true }] : []),
  ] as Array<{ key: string; label: string; num?: boolean; money?: boolean; percent?: boolean }>;
}

/** One scorecard as the plain values of its row: numbers, with a percent as a whole number and none as "". */
export function scorecardRow(c: Scorecard, money: boolean): Record<string, string | number> {
  const p = (n: number | null) => (n === null ? "" : Math.round(n * 100));
  return {
    name: c.name,
    visits: c.visits,
    ...(money ? { revenue: c.revenue, avg_ticket: c.avg_ticket ?? "", revenue_per_hour: c.revenue_per_hour ?? "" } : {}),
    hours: c.hours,
    on_time_rate: p(c.on_time_rate),
    callbacks: c.callbacks.length,
    review_mentions: c.review_mentions.length,
    conversion: p(c.conversion),
    ...(money ? { won_value: c.won_value } : {}),
  };
}
