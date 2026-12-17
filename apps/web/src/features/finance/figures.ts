/**
 * The sums and shapes behind Finance's charts, kept apart from React so they can be tested: round
 * steps for an axis, the dates to name under a chart, a smooth line that never overshoots,
 * jobs by margin band and where the target falls among them, invoice payments by how long they took,
 * how late an invoice is, the change on the period before, and where a scatter's labels can go.
 */
import { dateLocale, formatNumber } from "@/lib/format";
import { msg, t } from "@/lib/i18n";

/** Round steps from 0 to at least `max`: `count` of them, each 1, 2, 2.5 or 5 times a power of ten (whole numbers for counts). */
export function niceTicks(max: number, count = 4, whole = false): number[] {
  const top = max > 0 ? max : count;
  const mag = 10 ** Math.floor(Math.log10(top / count));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => (!whole || (s >= 1 && Number.isInteger(s))) && s * count >= top) ?? 10 * mag;
  return Array.from({ length: count + 1 }, (_, i) => Math.round(i * step * 1000) / 1000);
}

/** Whole days from one date (YYYY-MM-DD) to another. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** A smooth path through the points that never bends past one (a monotone cubic, as Recharts draws "monotone"). */
export function monotonePath(points: ReadonlyArray<readonly [number, number]>): string {
  const p = points;
  const n = p.length;
  if (!n) return "";
  const f = (v: number) => (Math.round(v * 10) / 10).toString();
  if (n === 1) return `M${f(p[0]![0])} ${f(p[0]![1])}`;
  const d = p.slice(0, -1).map((q, i) => {
    const dx = p[i + 1]![0] - q[0];
    return dx ? (p[i + 1]![1] - q[1]) / dx : 0;
  });
  const m = p.map((_, i) => (i === 0 ? d[0]! : i === n - 1 ? d[n - 2]! : d[i - 1]! * d[i]! <= 0 ? 0 : (d[i - 1]! + d[i]!) / 2));
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i]! / d[i]!;
    const c = m[i + 1]! / d[i]!;
    const s = a * a + c * c;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i]!;
      m[i + 1] = t * c * d[i]!;
    }
  }
  return p
    .map((q, i) => {
      if (!i) return `M${f(q[0])} ${f(q[1])}`;
      const [x0, y0] = p[i - 1]!;
      const h = (q[0] - x0) / 3;
      return `C${f(x0 + h)} ${f(y0 + m[i - 1]! * h)} ${f(q[0] - h)} ${f(q[1] - m[i]! * h)} ${f(q[0])} ${f(q[1])}`;
    })
    .join(" ");
}

/** Add whole days to a date (YYYY-MM-DD). */
const plusDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Dates to name under a chart of the range, each at the middle of its day as a share of the range:
 * up to `count` days evenly spread, or, over 120 days, the first of each month (every other one
 * past `count` of them). `month` marks a month's first day, named by its month.
 */
export function dayTicks(from: string, to: string, count = 7): Array<{ x: number; day: string; month: boolean }> {
  const days = daysBetween(from, to) + 1;
  const at = (day: string) => (daysBetween(from, day) + 0.5) / days;
  if (days > 120) {
    const firsts: string[] = [];
    for (let d = from.slice(8) === "01" ? from : `${plusDays(`${from.slice(0, 7)}-28`, 4).slice(0, 7)}-01`; d <= to; d = `${plusDays(`${d.slice(0, 7)}-28`, 4).slice(0, 7)}-01`) firsts.push(d);
    const step = Math.ceil(firsts.length / count);
    return firsts.filter((_, i) => i % step === 0).map((day) => ({ x: at(day), day, month: true }));
  }
  const n = Math.min(count, days);
  if (n === 1) return [{ x: 0.5, day: from, month: false }];
  return [...new Set(Array.from({ length: n }, (_, i) => Math.round((i * (days - 1)) / (n - 1))))].map((k) => ({ x: at(plusDays(from, k)), day: plusDays(from, k), month: false }));
}

/* ------------------------------------------------------------------ Jobs by margin */

export const BANDS = [msg("Under 0%"), msg("0–10%"), msg("10–20%"), msg("20–30%"), msg("30–40%"), msg("40–50%"), msg("50% +")] as const;

/** Which band a margin (in percent) falls in: under 0, then tens up to 50, then 50 and over. */
export const bandOf = (margin: number) => (margin < 0 ? 0 : Math.min(BANDS.length - 1, Math.floor(margin / 10) + 1));

/** How many jobs in each band; jobs with no revenue have no margin and aren't counted. */
export function bandCounts(margins: ReadonlyArray<number | null>): number[] {
  const out = BANDS.map(() => 0);
  for (const m of margins) if (m !== null && Number.isFinite(m)) out[bandOf(m)]!++;
  return out;
}

/** Where the target margin falls along the bands, in columns from the left: 4 for 30% (between 20–30% and 30–40%), 4.5 for 35%. */
export function targetAt(target: number): number {
  if (target <= 0) return 1;
  if (target >= 50) return BANDS.length - 1;
  return 1 + target / 10;
}

/** A band that's wholly under the target (its top at or below it) is drawn as under. */
export const bandUnder = (band: number, target: number | null) => target !== null && band > 0 && band < BANDS.length - 1 && band * 10 <= target;

/* ------------------------------------------------------------------ Time to get paid */

export const WAITS = [
  { key: "week", label: msg("Within a week"), max: 7 },
  { key: "month", label: msg("1–4 weeks"), max: 30 },
  { key: "two", label: msg("1–2 months"), max: 60 },
  { key: "more", label: msg("2 months +"), max: Infinity },
] as const;

/** Invoice payments by how many days after the invoice they came: what came in each wait, how many, and its share of all of it. */
export function waitGroups(waits: ReadonlyArray<{ days: number; amount: number }>) {
  const all = waits.reduce((s, w) => s + w.amount, 0);
  let floor = -Infinity;
  return WAITS.map((g) => {
    const rows = waits.filter((w) => w.days > floor && w.days <= g.max);
    floor = g.max;
    const amount = rows.reduce((s, w) => s + w.amount, 0);
    return { key: g.key, label: g.label, amount, count: rows.length, share: all > 0 ? amount / all : 0 };
  });
}

/** Whole percents that add up to 100 (largest remainders), so four columns never say 101%. */
export function wholeShares(shares: readonly number[]): number[] {
  const total = shares.reduce((s, v) => s + v, 0);
  if (!(total > 0)) return shares.map(() => 0);
  const raw = shares.map((s) => (s / total) * 100);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((s, v) => s + v, 0);
  const order = raw.map((v, i) => [v - Math.floor(v), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    out[i]!++;
    left--;
  }
  return out;
}

/* ------------------------------------------------------------------ Late and change */

/** How a late invoice's tag reads: amber up to 30 days, red past that. */
export const lateTone = (days: number): "warning" | "danger" => (days > 30 ? "danger" : "warning");

/** "the 90 days before", "the day before": the period a figure is compared with. */
export const beforeWords = (days: number) =>
  days === 1
    ? t("the day before")
    : t.plural(days, { one: "the {count} day before", other: "the {count} days before" }, { count: formatNumber(days) });

/** The change on the period before, in whole percent ("24×" from nine times up); null with nothing before to compare. */
export function changeOf(now: number, before: number): { dir: "up" | "down" | "flat"; text: string } | null {
  if (!before) return null;
  const change = Math.round(((now - before) / Math.abs(before)) * 100);
  if (change === 0) return { dir: "flat", text: t("Same") };
  const text = change >= 900 ? `${formatNumber(Math.round(now / before))}×` : `${formatNumber(Math.abs(change))}%`;
  return { dir: change > 0 ? "up" : "down", text };
}

/** A column head over each row's line through the range: "Sep – Dec", or the one month's name. */
export function monthSpan(from: string, to: string): string {
  const month = (d: string, long = false) => new Date(`${d}T12:00:00Z`).toLocaleDateString(dateLocale(), { month: long ? "long" : "short", timeZone: "UTC" });
  if (from.slice(0, 7) === to.slice(0, 7)) return month(from, true);
  return t("{from} – {to}", { from: month(from), to: month(to) });
}

/* ------------------------------------------------------------------ Words */

/** How a way of paying is said at the start of a sentence: "Cards brought in 62% of it". */
export const METHOD_WORDS: Record<string, string> = { card: msg("Cards"), ach: msg("Bank transfers"), check: msg("Checks"), cash: msg("Cash"), other: msg("Other payments") };

/**
 * The words under what was collected: how many payments and refunds, the way of paying that brought
 * in the most, and how long an invoice took to be paid on average. Says only what the figures hold.
 */
export function collectedWords({ payments, refunds, top, wait }: { payments: number; refunds: number; top: { method: string; share: number } | null; wait: number | null }): string {
  if (!payments && !refunds) return t("No payments came in.");
  const paymentCount = t.plural(payments, { one: "{count} payment", other: "{count} payments" }, { count: formatNumber(payments) });
  const refundCount = t.plural(refunds, { one: "{count} refund", other: "{count} refunds" }, { count: formatNumber(refunds) });
  const first = refunds ? t("from {payments}, less {refunds}.", { payments: paymentCount, refunds: refundCount }) : t("from {payments}.", { payments: paymentCount });
  const days = wait === null ? null : Math.round(wait);
  const waited =
    days === null
      ? null
      : t.plural(days, { one: "an invoice was paid {count} day after it went out, on average", other: "an invoice was paid {count} days after it went out, on average" }, { count: formatNumber(days) });
  const word = top ? t(METHOD_WORDS[top.method] ?? METHOD_WORDS.other!) : null;
  const share = top ? Math.round(top.share * 100) : 0;
  const brought = word ? (share >= 100 ? t("{method} brought in all of it", { method: word }) : t("{method} brought in {share}% of it", { method: word, share })) : null;
  const cap = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
  if (brought && waited) return t("{first} {brought}, and {waited}.", { first, brought, waited });
  if (brought) return t("{first} {brought}.", { first, brought });
  if (waited) return t("{first} {waited}.", { first, waited: cap(waited) });
  return first;
}

/* ------------------------------------------------------------------ Labels on a scatter */

export interface Box { x: number; y: number; w: number; h: number }
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Where each dot's label goes: to its right, else its left, else above or below it, the first place
 * that's inside the plot and clear of the other labels and dots (and anything `blocked`). Null where there's none: that dot
 * keeps its name on hover and in the table. Dots are placed in the order given (the biggest first).
 */
export function placeLabels(dots: ReadonlyArray<{ x: number; y: number; r: number; w: number; h: number }>, bounds: { w: number; h: number }, blocked: readonly Box[] = []): Array<{ x: number; y: number; anchor: "start" | "end" } | null> {
  const taken: Box[] = [...dots.map((d) => ({ x: d.x - d.r, y: d.y - d.r, w: d.r * 2, h: d.r * 2 })), ...blocked];
  return dots.map((d, i) => {
    const gap = d.r + 5;
    const tries: Array<{ box: Box; x: number; y: number; anchor: "start" | "end" }> = [
      { box: { x: d.x + gap, y: d.y - d.h / 2, w: d.w, h: d.h }, x: d.x + gap, y: d.y, anchor: "start" },
      { box: { x: d.x - gap - d.w, y: d.y - d.h / 2, w: d.w, h: d.h }, x: d.x - gap, y: d.y, anchor: "end" },
      { box: { x: d.x - 4, y: d.y - gap - d.h, w: d.w, h: d.h }, x: d.x - 4, y: d.y - gap - d.h / 2, anchor: "start" },
      { box: { x: d.x - 4, y: d.y + gap, w: d.w, h: d.h }, x: d.x - 4, y: d.y + gap + d.h / 2, anchor: "start" },
    ];
    for (const t of tries) {
      const inside = t.box.x >= 0 && t.box.y >= 0 && t.box.x + t.box.w <= bounds.w && t.box.y + t.box.h <= bounds.h;
      if (!inside) continue;
      if (taken.some((b, j) => j !== i && overlaps(b, t.box))) continue;
      taken.push(t.box);
      return { x: t.x, y: t.y, anchor: t.anchor };
    }
    return null;
  });
}
