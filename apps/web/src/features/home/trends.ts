/**
 * What came into each stage of the workflow, for the line behind each of Home's figures and the words
 * under it: requests that came in, what the quotes sent came to, jobs started, and what was invoiced.
 * The database adds each day up (public.workflow_by_day). Pure, so it's unit tested.
 */
import { addDays } from "@crewtavo/core/time";
import { t } from "@/lib/i18n";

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

/** "11 came in this month", "Nothing invoiced this month": each stage's own words, so the Spanish can agree with its noun. */
function leadWords(verb: string, month: number, amount: string | undefined): string {
  const value = amount ?? month;
  if (verb === "sent") {
    if (month === 0) return amount === undefined ? t("None sent this month") : t("Nothing sent this month");
    return t.plural(month, { one: "{value} sent this month", other: "{value} sent this month" }, { value });
  }
  if (verb === "started") {
    if (month === 0) return amount === undefined ? t("None started this month") : t("Nothing started this month");
    return t.plural(month, { one: "{value} started this month", other: "{value} started this month" }, { value });
  }
  if (verb === "invoiced") {
    if (month === 0) return amount === undefined ? t("None invoiced this month") : t("Nothing invoiced this month");
    return t.plural(month, { one: "{value} invoiced this month", other: "{value} invoiced this month" }, { value });
  }
  if (month === 0) return amount === undefined ? t("None came in this month") : t("Nothing came in this month");
  return t.plural(month, { one: "{value} came in this month", other: "{value} came in this month" }, { value });
}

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
  const lead = leadWords(verb, trend.month, amount);
  if (!trend.lastMonth) return { lead };
  const diff = round(trend.month - trend.lastMonth);
  if (diff === 0) return { lead, after: `, ${t("the same as {when}", { when: vs })}` };
  const by = money(Math.abs(diff)) ?? Math.abs(diff);
  const text = diff > 0 ? t("{by} more", { by }) : money(Math.abs(diff)) === undefined ? t("{by} fewer", { by }) : t("{by} less", { by });
  return { lead: `${lead}, `, change: { text, tone: diff > 0 ? "good" : "danger" }, after: ` ${t("than {when}", { when: vs })}` };
}
