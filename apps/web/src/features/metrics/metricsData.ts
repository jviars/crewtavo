/**
 * What Metrics' tabs work out from the rows they read, kept pure so it's unit tested: the change on
 * the period before, an axis of round steps, how a bucket of a chart is named, a square a day with
 * its shades, the average for each weekday, and the rows of the Sales tab's tables.
 */
import { andList } from "@crewtavo/core/andList";
import { addDays } from "@crewtavo/core/time";
import type { Bucket } from "../finance/range";
import { formatNumber } from "@/lib/format";
import { t } from "@/lib/i18n";

/* ------------------------------------------------------------------ The change on the period before */

export type Direction = "up" | "down" | "same";

/** Numbers in these figures: English keeps the exact en-US shape they have always had; Spanish groups and decimals its own way. */
const metricNumber = (n: number) => (t.locale === "en" ? n.toLocaleString("en-US") : formatNumber(n));
export interface Delta { dir: Direction; text: string; good: boolean | null }

/**
 * The change from `before` to `now` in whole percent ("22%"), or null when there's nothing earlier to
 * compare with: a first figure isn't "up 100%". `better` says which way is good (days to approval
 * should fall), or neither (a cost that grows with the work); a change that rounds to nothing is "same".
 */
export function percentChange(now: number, before: number | null | undefined, better: "up" | "down" | "neither" = "up"): Delta | null {
  if (!before || !Number.isFinite(before) || !Number.isFinite(now)) return null;
  const change = Math.round(((now - before) / Math.abs(before)) * 100);
  if (change === 0) return { dir: "same", text: t("same"), good: null };
  const dir = change > 0 ? "up" : "down";
  const text = Math.abs(change) >= 1000 ? `${metricNumber(Math.round(now / before))}×` : `${metricNumber(Math.abs(change))}%`;
  return { dir, text, good: better === "neither" ? null : dir === better };
}

/** The change in a share, in percentage points ("7 pts"); null without an earlier share. */
export function pointsChange(now: number | null, before: number | null): Delta | null {
  if (now === null || before === null || !Number.isFinite(now) || !Number.isFinite(before)) return null;
  const pts = Math.round(now * 100) - Math.round(before * 100);
  if (pts === 0) return { dir: "same", text: t("same"), good: null };
  return { dir: pts > 0 ? "up" : "down", text: t.plural(Math.abs(pts), { one: "{count} pt", other: "{count} pts" }, { count: Math.abs(pts) }), good: pts > 0 };
}

/** A share of a whole, 0 to 1, or null with no whole. */
export const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : null);

/* ------------------------------------------------------------------ Charts */

/**
 * An axis of round steps that puts three lines under the tallest column ($15K, $30K, $45K; 3, 6, 9),
 * and the top it reaches. Counts step by whole numbers; with nothing at all, only the zero line.
 */
export function niceTicks(max: number, whole = false): { step: number; top: number; ticks: number[] } {
  if (!(max > 0)) return { step: 1, top: 1, ticks: [0] };
  const rough = max / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  let step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * power).find((s) => s >= rough)!;
  if (whole) step = Math.max(1, Math.ceil(step));
  const top = Math.ceil(max / step - 1e-9) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => Math.round(i * step * 1000) / 1000);
  return { step, top, ticks };
}

/** What one of a chart's buckets is: a day for a month or less, a week up to four months, then a month (range.ts bucketsFor). */
export function bucketUnit(buckets: Bucket[]): "day" | "week" | "month" {
  const b = buckets[0];
  if (!b) return "day";
  if (/^\d{4}-\d{2}$/.test(b.key)) return "month";
  return b.from === b.to && buckets.every((x) => x.from === x.to) ? "day" : "week";
}

/** "each week", "each day", "each month": how a chart's title says its bars. */
export const eachUnit = (buckets: Bucket[]) => { const unit = bucketUnit(buckets); return unit === "day" ? t("each day") : unit === "week" ? t("each week") : t("each month"); };

/* ------------------------------------------------------------------ Work: a square a day */

export interface HeatDay { date: string; count: number; shown: boolean }
export interface HeatWeek { monday: string; days: HeatDay[] }

/**
 * The range as weeks of seven squares, Monday first, each day with what was done on it. Days before
 * the range, after it, or still to come are kept as places in the grid but not shown.
 */
export function heatWeeks(from: string, to: string, today: string, counts: ReadonlyMap<string, number>): HeatWeek[] {
  const last = to < today ? to : today;
  const first = addDays(from, -((new Date(`${from}T12:00:00Z`).getUTCDay() + 6) % 7));
  const weeks: HeatWeek[] = [];
  for (let monday = first; monday <= last; monday = addDays(monday, 7)) {
    weeks.push({
      monday,
      days: Array.from({ length: 7 }, (_, i) => {
        const date = addDays(monday, i);
        return { date, count: counts.get(date) ?? 0, shown: date >= from && date <= last };
      }),
    });
  }
  return weeks;
}

/**
 * What the darkest shade starts at: the busy end of a usual day (nine in ten busy days do no more),
 * so one very busy day doesn't leave every other day pale. The darkest band is open ("5 or more").
 */
export function heatTop(counts: Iterable<number>): number {
  const busy = [...counts].filter((n) => n > 0).sort((a, b) => a - b);
  return busy.length ? busy[Math.floor(0.9 * (busy.length - 1))]! : 0;
}

/**
 * The shades a day takes, by how busy it was next to the top of a usual day (heatTop): four bands, the top one open
 * ("5 or more"). With five on the busiest day that's 1–2, 3, 4 and 5 or more. Each band is [low, high].
 */
export function heatBands(max: number): Array<[number, number | null]> {
  if (max <= 0) return [];
  if (max <= 4) return Array.from({ length: max }, (_, i) => [i + 1, i + 1 === max ? null : i + 1]);
  const cuts = [Math.ceil(max * 0.25), Math.ceil(max * 0.5), Math.ceil(max * 0.75)];
  for (let i = 1; i < cuts.length; i++) if (cuts[i]! <= cuts[i - 1]!) cuts[i] = cuts[i - 1]! + 1;
  return [[1, cuts[0]!], [cuts[0]! + 1, cuts[1]!], [cuts[1]! + 1, cuts[2]!], [cuts[2]! + 1, null]];
}

/** Which band a day falls in (1 up), or 0 for none. */
export function heatLevel(count: number, bands: Array<[number, number | null]>): number {
  if (count <= 0) return 0;
  const i = bands.findIndex(([, high]) => high === null || count <= high);
  return i < 0 ? bands.length : i + 1;
}

/** A band in words: "1–2", "3", "5 or more". */
export const bandWords = ([low, high]: [number, number | null]) => (high === null ? t("{count} or more", { count: low }) : low === high ? String(low) : t("{low}–{high}", { low, high }));

/**
 * Each weekday's average over the days of the range so far (Monday is 1, Sunday 7): what was done on
 * it over how many of it there were. Also how many weekdays (Monday to Friday) there were.
 */
export function weekdayAverages(from: string, to: string, today: string, counts: ReadonlyMap<string, number>) {
  const last = to < today ? to : today;
  const days = new Array<number>(8).fill(0);
  const done = new Array<number>(8).fill(0);
  for (let d = from; d <= last; d = addDays(d, 1)) {
    const dow = ((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
    days[dow]!++;
    done[dow]! += counts.get(d) ?? 0;
  }
  const averages = [1, 2, 3, 4, 5, 6, 7].map((dow) => ({ dow, days: days[dow]!, done: done[dow]!, average: days[dow]! ? done[dow]! / days[dow]! : 0 }));
  const weekdays = averages.slice(0, 5);
  return { averages, weekdays: weekdays.reduce((s, w) => s + w.days, 0), weekdayDone: weekdays.reduce((s, w) => s + w.done, 0) };
}

/* ------------------------------------------------------------------ Sales */

export const WON = new Set(["approved", "converted"]);
/** Sent and not yet answered: waiting, asked for changes, or taken back to change. */
export const WAITING = new Set(["sent", "changes_requested", "draft"]);

export interface QuoteRow { status: string; total: number | string; sent_at: string | null; approved_at: string | null }

/** A period's quotes added up: how many and how much were won, are waiting and were lost, and the days to approval. */
export function quoteTotals(quotes: readonly QuoteRow[]) {
  const t = { sent: 0, sentValue: 0, won: 0, wonValue: 0, waiting: 0, waitingValue: 0, lost: 0, lostValue: 0, other: 0, otherValue: 0, approvalDays: null as number | null };
  const days: number[] = [];
  for (const q of quotes) {
    const v = Number(q.total) || 0;
    t.sent++;
    t.sentValue += v;
    if (WON.has(q.status)) {
      t.won++;
      t.wonValue += v;
      if (q.approved_at && q.sent_at) days.push(Math.max(0, (Date.parse(q.approved_at) - Date.parse(q.sent_at)) / 86_400_000));
    } else if (WAITING.has(q.status)) { t.waiting++; t.waitingValue += v; }
    else if (q.status === "lost") { t.lost++; t.lostValue += v; }
    else { t.other++; t.otherValue += v; }
  }
  t.approvalDays = days.length ? days.reduce((s, n) => s + n, 0) / days.length : null;
  return t;
}
export type QuoteTotals = ReturnType<typeof quoteTotals>;

/* ------------------------------------------------------------------ Words */

/** "Ana", "Ana and Ben", "Ana, Ben and Cal". */
export const listWords = (names: readonly string[]) => andList(names, t);

/** How often, in words a person reads: "About 14 a month" for two months or more, "About 3 a week" from a week, else nothing. */
export function rateWords(count: number, days: number): string | null {
  if (days >= 60) return t("About {count} a month", { count: formatNumber(Math.round((count / days) * 30.4)) });
  if (days >= 14) return t("About {count} a week", { count: formatNumber(Math.round((count / days) * 7)) });
  return null;
}
