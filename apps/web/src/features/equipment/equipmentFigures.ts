/**
 * The figures Equipment's charts are drawn from, worked out from what's stored and nothing else:
 * how much a machine runs (from its odometer or hour meter readings), when a schedule kept by hours
 * or miles will come due at that rate, the Coming due chart's lines, upkeep split into service and
 * repairs (a cost logged with a repair is a repair, any other a service), and miles or hours each
 * week. No queries here, so each can be tested on its own (test/equipmentFigures.test.ts).
 */
import { documentLabel, dueSummary, expirySummary, type DueState } from "@crewtavo/core/equipment";
import { addDays } from "@crewtavo/core/time";
import type { DueRow, PaperRow } from "./equipmentData";

const DAY = 86_400_000;
/** Whole days from one date (YYYY-MM-DD) to another. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / DAY);

/** A meter reading: the odometer or hour meter on a day. */
export interface Reading {
  on: string;
  value: number;
}

/** One reading a day (the highest), oldest first, never going down: a lower reading after a higher one is a slip or a new meter, and counts as no use. */
export function cleanReadings(readings: readonly Reading[]): Reading[] {
  const byDay = new Map<string, number>();
  for (const r of readings) if (Number.isFinite(r.value)) byDay.set(r.on, Math.max(byDay.get(r.on) ?? -Infinity, r.value));
  let top = -Infinity;
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([on, value]) => {
      top = Math.max(top, value);
      return { on, value: top };
    });
}

/** How much a machine runs: miles or hours a day on average between its first and last readings of the past `days`. */
export interface Usage {
  perDay: number;
  /** The readings it's worked out between. */
  from: string;
  to: string;
}

/**
 * Miles or hours a day over the past `days` (90 unless told), from the first reading in that time to
 * the last. Unknown (null) with fewer than two readings a week or more apart, or when the meter
 * hasn't moved: then nothing kept by hours or miles can be given a date.
 */
export function usageRate(readings: readonly Reading[], today: string, days = 90): Usage | null {
  const since = addDays(today, -days);
  const points = cleanReadings(readings).filter((r) => r.on >= since && r.on <= today);
  if (points.length < 2) return null;
  const first = points[0]!, last = points[points.length - 1]!;
  const span = daysBetween(first.on, last.on);
  if (span < 7) return null;
  const perDay = (last.value - first.value) / span;
  return perDay > 0 ? { perDay, from: first.on, to: last.on } : null;
}

/**
 * The day a schedule kept by hours or miles comes due at the machine's rate: what's left over the
 * miles or hours a day, from the day of its latest reading (today when there's none). Past days for
 * one already over. Never before that reading when some is still left.
 */
export function meterDueDate(meterLeft: number, usage: Usage, readOn: string | null, today: string): string {
  const base = readOn ?? today;
  const days = meterLeft / usage.perDay;
  const date = addDays(base, Math.round(days));
  return meterLeft > 0 && date < today ? today : date;
}

/** What the Coming due chart knows of a machine: how much it runs and when its meter was last read. */
export interface MachineUsage {
  usage: Usage | null;
  readOn: string | null;
}

export type DueTone = "danger" | "warning" | "later";

/** A line on the Coming due chart: from when it was last done to when it's due. */
export interface DueLine {
  key: string;
  equipmentId: string;
  equipmentName: string;
  name: string;
  /** Tags or an inspection: no start, drawn dashed. */
  paper: boolean;
  /** When it was last done (a schedule), or null (paperwork, or never done). */
  from: string | null;
  /** When it's due; worked out from the machine's rate for hours and miles; null when that can't be known. */
  due: string | null;
  /** The due date comes from how much the machine runs rather than a date. */
  estimated: boolean;
  state: DueState;
  tone: DueTone;
  /** "18 hours over", "Due in 4 days", "Runs out in 9 days". */
  words: string;
  plan?: DueRow;
  paperRow?: PaperRow;
}

/** Days ahead the Coming due chart looks, and how far back it starts. */
export const DUE_AHEAD = 56;
export const DUE_BEHIND = 14;
/** Due within three weeks is amber. */
export const SOON_DAYS = 21;

const toneOf = (state: DueState, due: string | null, today: string): DueTone =>
  state === "overdue" || (due != null && due < today) ? "danger" : state === "due_soon" || (due != null && daysBetween(today, due) <= SOON_DAYS) ? "warning" : "later";

/**
 * Everything on equipment still in use that's overdue, coming due (as the database judges it), or
 * due within `ahead` days: schedules from when each was last done, tags and inspections from when
 * they run out. A schedule kept by hours or miles is dated by how much its machine runs, the earlier
 * of that and its date when it has both; with no rate it has no date (`due` null) and keeps its words.
 * Soonest first, the undated ones by how urgent they are.
 */
export function comingDue(
  plans: readonly DueRow[],
  papers: readonly PaperRow[],
  machines: ReadonlyMap<string, MachineUsage>,
  today: string,
  ahead = DUE_AHEAD,
  paperWords: (p: PaperRow) => string = (p) => expirySummary(p.days_left, p.expires_on),
): DueLine[] {
  const until = addDays(today, ahead);
  const lines: DueLine[] = [];
  for (const p of plans) {
    if (p.equipment_status === "retired") continue;
    const m = machines.get(p.equipment_id);
    const byMeter = p.meter !== "none" && p.meter_left != null && m?.usage ? meterDueDate(Number(p.meter_left), m.usage, m.readOn, today) : null;
    const byDate = p.next_due_on;
    const due = byMeter && byDate ? (byMeter < byDate ? byMeter : byDate) : byMeter ?? byDate;
    if (p.state === "ok" && (due == null || due > until)) continue;
    lines.push({
      key: `plan-${p.plan_id}`,
      equipmentId: p.equipment_id,
      equipmentName: p.equipment_name,
      name: p.name,
      paper: false,
      from: p.last_done_on,
      due,
      estimated: Boolean(byMeter && due === byMeter),
      state: p.state,
      tone: toneOf(p.state, due, today),
      words: dueSummary(p),
      plan: p,
    });
  }
  for (const p of papers) {
    if (p.equipment_status === "retired" || !p.expires_on) continue;
    if (p.state === "ok" && p.expires_on > until) continue;
    lines.push({
      key: `paper-${p.id}`,
      equipmentId: p.equipment_id,
      equipmentName: p.equipment_name,
      name: documentLabel(p.kind, p.name),
      paper: true,
      from: null,
      due: p.expires_on,
      estimated: false,
      state: p.state,
      tone: toneOf(p.state, p.expires_on, today),
      words: paperWords(p),
      paperRow: p,
    });
  }
  const sortDate = (l: DueLine) => l.due ?? (l.state === "overdue" ? addDays(today, -1) : l.state === "due_soon" ? today : "9999-12-31");
  return lines.sort((a, b) => sortDate(a).localeCompare(sortDate(b)) || a.equipmentName.localeCompare(b.equipmentName) || a.name.localeCompare(b.name));
}

/** Where a date sits across the chart, as a share from 0 to 100, kept inside it. */
export function chartPosition(date: string, start: string, days: number) {
  return Math.min(100, Math.max(0, (daysBetween(start, date) / days) * 100));
}

/** The chart's date marks: its first day, today, then every two weeks from a week out. */
export function dueTicks(today: string, behind = DUE_BEHIND, ahead = DUE_AHEAD): Array<{ date: string; now?: boolean }> {
  const ticks: Array<{ date: string; now?: boolean }> = [{ date: addDays(today, -behind) }, { date: today, now: true }];
  for (let d = 7; d <= ahead - 4; d += 14) ticks.push({ date: addDays(today, d) });
  return ticks;
}

// ---------------------------------------------------------------------------------------------
// Upkeep
// ---------------------------------------------------------------------------------------------

/** A cost logged on a machine (expenses with equipment_id): a repair when the entry it was logged with is one. */
export interface UpkeepCost {
  equipment_id: string;
  amount: number;
  incurred_on: string;
  repair: boolean;
}

export interface UpkeepSplit {
  service: number;
  repairs: number;
  total: number;
}

const cents = (n: number) => Math.round(n * 100) / 100;

/** Service and repairs from `from` to `to` (inclusive), each machine's. */
export function upkeepByMachine(costs: readonly UpkeepCost[], from: string, to: string): Map<string, UpkeepSplit> {
  const map = new Map<string, UpkeepSplit>();
  for (const c of costs) {
    if (c.incurred_on < from || c.incurred_on > to) continue;
    const s = map.get(c.equipment_id) ?? { service: 0, repairs: 0, total: 0 };
    if (c.repair) s.repairs = cents(s.repairs + c.amount);
    else s.service = cents(s.service + c.amount);
    s.total = cents(s.service + s.repairs);
    map.set(c.equipment_id, s);
  }
  return map;
}

/** Service and repairs from `from` to `to` (inclusive), all together. */
export function upkeepTotal(costs: readonly UpkeepCost[], from: string, to: string): UpkeepSplit {
  let service = 0, repairs = 0;
  for (const c of costs) {
    if (c.incurred_on < from || c.incurred_on > to) continue;
    if (c.repair) repairs += c.amount;
    else service += c.amount;
  }
  return { service: cents(service), repairs: cents(repairs), total: cents(service + repairs) };
}

/** The same day a year back: Feb 29 is Feb 28. */
export function sameDayLastYear(today: string): string {
  const y = Number(today.slice(0, 4)) - 1;
  const md = today.slice(5) === "02-29" ? "02-28" : today.slice(5);
  return `${y}-${md}`;
}

/** This year's upkeep so far against last year's by the same date: the share more (above 0) or less, or null with nothing last year. */
export function upkeepChange(costs: readonly UpkeepCost[], today: string): { now: number; then: number; change: number | null } {
  const year = today.slice(0, 4);
  const lastYear = String(Number(year) - 1);
  const now = upkeepTotal(costs, `${year}-01-01`, today).total;
  const then = upkeepTotal(costs, `${lastYear}-01-01`, sameDayLastYear(today)).total;
  return { now, then, change: then > 0 ? (now - then) / then : null };
}

/** A year of a machine's upkeep, for Cost to own. */
export interface UpkeepYear extends UpkeepSplit {
  year: number;
}

/**
 * Each year's service and repairs from the year it was bought (or its first cost, when it wasn't
 * dated) to this one, every year in between, even one with nothing logged.
 */
export function upkeepByYear(costs: readonly UpkeepCost[], today: string, boughtOn: string | null): UpkeepYear[] {
  const thisYear = Number(today.slice(0, 4));
  const firstCost = costs.reduce<string | null>((min, c) => (min == null || c.incurred_on < min ? c.incurred_on : min), null);
  const start = boughtOn ?? firstCost;
  if (!start) return [];
  const first = Math.min(Number(start.slice(0, 4)), firstCost ? Number(firstCost.slice(0, 4)) : Infinity, thisYear);
  const years: UpkeepYear[] = [];
  for (let y = first; y <= thisYear; y++) years.push({ year: y, ...upkeepTotal(costs, `${y}-01-01`, `${y}-12-31`) });
  return years;
}

// ---------------------------------------------------------------------------------------------
// Miles or hours each week
// ---------------------------------------------------------------------------------------------

/** The meter on a day, drawn straight between the readings either side; null outside them. */
export function meterOn(points: readonly Reading[], day: string): number | null {
  if (!points.length || day < points[0]!.on || day > points[points.length - 1]!.on) return null;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    if (p.on === day) return p.value;
    if (p.on > day) {
      const prev = points[i - 1]!;
      const span = daysBetween(prev.on, p.on);
      return prev.value + ((p.value - prev.value) * daysBetween(prev.on, day)) / span;
    }
  }
  return null;
}

/**
 * Miles or hours in each week (each starting on a day in `weekStarts`), from the readings: the meter
 * at the week's end less the meter at its start. A week before the first reading or after the last
 * is unknown (null), except the week with today in it, which counts up to the last reading.
 */
export function meterWeeks(readings: readonly Reading[], weekStarts: readonly string[], today: string): Array<number | null> {
  const points = cleanReadings(readings);
  if (points.length < 2) return weekStarts.map(() => null);
  const last = points[points.length - 1]!.on;
  return weekStarts.map((start) => {
    const end = addDays(start, 7);
    const current = start <= today && today < end;
    const to = end > last ? (current && last >= start ? last : null) : end;
    const a = meterOn(points, start);
    const b = to ? meterOn(points, to) : null;
    return a == null || b == null ? null : Math.max(0, Math.round((b - a) * 10) / 10);
  });
}

/** The last four full weeks against the eight before them: fewer, more or about the same. Null without twelve known weeks. */
export function weeksTrend(weeks: ReadonlyArray<number | null>): "fewer" | "more" | "same" | null {
  // The last week is the one going on now: left out.
  const full = weeks.slice(0, -1);
  if (full.length < 12) return null;
  const recent = full.slice(-4), before = full.slice(-12, -4);
  if (recent.some((w) => w == null) || before.some((w) => w == null)) return null;
  const avg = (xs: ReadonlyArray<number | null>) => xs.reduce<number>((s, x) => s + (x ?? 0), 0) / xs.length;
  const a = avg(recent), b = avg(before);
  if (b === 0) return a > 0 ? "more" : "same";
  const ratio = a / b;
  return ratio < 0.85 ? "fewer" : ratio > 1.15 ? "more" : "same";
}

/** A round top for a chart's scale and the step between its lines: two steps reach at least `max`. */
export function niceScale(max: number): { top: number; step: number } {
  if (!(max > 0)) return { top: 0, step: 0 };
  const half = max / 2;
  const pow = 10 ** Math.floor(Math.log10(half));
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * pow).find((s) => s >= half)!;
  return { top: step * 2, step };
}
