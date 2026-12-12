/**
 * What came into each stage of the workflow, for the line behind each of Home's figures and the words
 * under it: requests that came in, what the quotes sent came to, jobs started, and what was invoiced.
 * The database adds each day up (public.workflow_by_day). Pure, so it's unit tested.
 */
import { addDays } from "@crewtavo/core/time";

/** One of the company's days (YYYY-MM-DD) and what came into each stage on it. */
export interface WorkflowDay {
  day: string;
  requests: number | string;
  quoted: number | string;
  jobs: number | string;
  invoiced: number | string;
}

export type Stage = "requests" | "quoted" | "jobs" | "invoiced";

export interface StageTrend {
  /** What came in over each of the last few seven days, oldest first, the last ending today; empty when there's too little to draw. */
  weeks: number[];
  /** This month so far, and the same days of last month. */
  month: number;
  lastMonth: number;
}

export type Trends = Record<Stage, StageTrend>;

const STAGES: Stage[] = ["requests", "quoted", "jobs", "invoiced"];

/** Weeks of line behind each figure, and the fewest worth drawing: fewer weeks of work in Crewtavo than that and there's no line. */
export const TREND_WEEKS = 8;
export const MIN_TREND_WEEKS = 4;

/**
 * Each stage's seven-day totals and this month against the same days of last month (the 1st to
 * today's date, as "vs. Nov 1–11" says). The weeks run back from today, so the last is a whole week
 * rather than a Monday's few hours. Weeks before anything came into any stage are left off, so a
 * business new to Crewtavo doesn't get a flat line of weeks it wasn't using it; with fewer than
 * MIN_TREND_WEEKS left there's no line at all.
 */
export function stageTrends(days: WorkflowDay[], today: string, weeks = TREND_WEEKS): Trends {
  const first = addDays(today, -(7 * weeks - 1));
  const monthStart = `${today.slice(0, 8)}01`;
  const [y, m] = today.split("-").map(Number) as [number, number];
  const lastMonthStart = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
  const date = Number(today.slice(8));
  const out = Object.fromEntries(STAGES.map((s) => [s, { weeks: new Array<number>(weeks).fill(0), month: 0, lastMonth: 0 }])) as Trends;
  for (const d of days) {
    if (d.day > today) continue;
    for (const s of STAGES) {
      const n = Number(d[s]) || 0;
      if (d.day >= first) out[s].weeks[Math.floor(dayNumber(d.day, first) / 7)]! += n;
      if (d.day >= monthStart) out[s].month += n;
      else if (d.day >= lastMonthStart && Number(d.day.slice(8)) <= date) out[s].lastMonth += n;
    }
  }
  const start = Math.min(...STAGES.map((s) => out[s].weeks.findIndex((n) => n !== 0)).filter((i) => i >= 0));
  for (const s of STAGES) {
    const kept = Number.isFinite(start) ? out[s].weeks.slice(start) : [];
    out[s] = { weeks: kept.length >= MIN_TREND_WEEKS ? kept.map(round) : [], month: round(out[s].month), lastMonth: round(out[s].lastMonth) };
  }
  return out;
}

const dayNumber = (day: string, from: string) => Math.round((Date.parse(day) - Date.parse(from)) / 86_400_000);
const round = (n: number) => Math.round(n * 100) / 100;

/**
 * The words under a figure: what came in this month, and how that stands against the same days of
 * last month ("11 came in this month, 3 more than Nov 1–11"). More is green and fewer red, as with
 * Collected this month; with nothing last month to compare with, the first part alone.
 */
export function cameWords(
  trend: Pick<StageTrend, "month" | "lastMonth">,
  { verb, money }: { verb: string; money: (n: number) => string | undefined },
  vs: string,
): { lead: string; change?: { text: string; tone?: "good" | "danger" }; after?: string } {
  const amount = money(trend.month);
  const lead = trend.month === 0 ? `${amount === undefined ? "None" : "Nothing"} ${verb} this month` : `${amount ?? trend.month} ${verb} this month`;
  if (!trend.lastMonth) return { lead };
  const diff = round(trend.month - trend.lastMonth);
  if (diff === 0) return { lead, after: `, the same as ${vs}` };
  const by = money(Math.abs(diff));
  const word = diff > 0 ? "more" : by === undefined ? "fewer" : "less";
  return { lead: `${lead}, `, change: { text: `${by ?? Math.abs(diff)} ${word}`, tone: diff > 0 ? "good" : "danger" }, after: ` than ${vs}` };
}
