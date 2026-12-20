/**
 * Home's workflow (Home-Trends.dc.html): requests, quotes, jobs and invoices left to right as a flat
 * strip of figures between hairlines. Each stage wears its own color on its icon and name, and has a
 * line of the last eight weeks behind its figure: what came into it each week (requests that came in,
 * quotes sent, jobs started, what was invoiced), then this month against the same days of last month
 * in words. Under that, only what someone must see to: requests waiting over 2 days in amber, quotes
 * approved and jobs to invoice, invoices past due in red. On a phone (Mobile-Work.dc.html) the strip
 * is two across in a rounded block and each figure keeps one short note in place of the rest. Each
 * figure opens its list.
 */
import { AnimatedNumber, MONEY } from "@/components/ui/AnimatedNumber";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Stat, StatStrip } from "@/components/ui/StatStrip";
import { statusText } from "@/components/ui/StatusPill";
import { formatMoney, formatMoneyCompact } from "@/lib/format";
import { cameWords, type Stage, type Trends } from "./trends";
import type { Dashboard } from "./types";
import styles from "./WorkflowStrip.module.css";
import { t } from "@/lib/i18n";

interface Row {
  label: string;
  value: string;
  tone?: "warning" | "danger";
}

interface Column {
  key: string;
  label: string;
  /** The stage's own icon, which also gives the column its color (WorkflowStrip.module.css). */
  icon: IconName;
  to: string;
  /** The figure, and the word after it ("open", "awaiting"). */
  value: number;
  money?: boolean;
  unit: string;
  /** The line behind the figure: which of the stage's history it is, and the words for it. */
  trend: { stage: Stage; verb: string; noun: string };
  /** Under the line, only what someone must see to. */
  rows: Row[];
  /** A phone's one line under the figure, amber or red like the row it stands for. */
  note: string;
  noteTone?: "warning" | "danger";
}

/** The four columns, from the dashboard's counts. Pure, so it's unit tested. */
export function workflowColumns(workflow: Dashboard["workflow"], showInvoices = true): Column[] {
  const { requests, quotes, jobs, invoices } = workflow;
  const openQuotes = quotes.awaiting + (quotes.approved ?? 0) + quotes.draft;
  const columns: Column[] = [
    {
      key: "requests", label: t("Requests"), icon: "requests", to: "/requests",
      value: requests.new + requests.assessment_complete, unit: t("open"),
      trend: { stage: "requests", verb: "came in", noun: t("Requests that came in") },
      // Late work, not late money: a new request nobody has answered in two days.
      rows: requests.overdue > 0 ? [{ label: t("Waiting over 2 days"), value: String(requests.overdue), tone: "warning" }] : [],
      note: requests.overdue > 0 ? t("{count} waiting", { count: requests.overdue }) : t("{count} new", { count: requests.new }),
      noteTone: requests.overdue > 0 ? "warning" : undefined,
    },
    {
      key: "quotes", label: t("Quotes"), icon: "quote", to: "/quotes",
      value: quotes.awaiting_value + (quotes.approved_value ?? 0) + quotes.draft_value, money: true, unit: t("{count} open", { count: openQuotes }),
      trend: { stage: "quoted", verb: "sent", noun: t("Quotes sent") },
      // Approved and waiting to become a job.
      rows: quotes.approved ? [{ label: t("{status}, {count}", { status: statusText("quote", "approved"), count: quotes.approved }), value: formatMoney(quotes.approved_value ?? 0) }] : [],
      note: t("{count} open", { count: openQuotes }),
    },
    {
      key: "jobs", label: t("Jobs"), icon: "job", to: "/jobs",
      value: jobs.active, unit: t("active"),
      trend: { stage: "jobs", verb: "started", noun: t("Jobs started") },
      rows: jobs.to_invoice > 0 ? [{ label: t("{status}, {count}", { status: statusText("job", "requires_invoicing"), count: jobs.to_invoice }), value: formatMoney(jobs.to_invoice_value) }] : [],
      note: t("{count} to invoice", { count: jobs.to_invoice }),
    },
    {
      key: "invoices", label: t("Invoices"), icon: "invoice", to: "/invoices",
      value: invoices.awaiting_value, money: true, unit: t("awaiting"),
      trend: { stage: "invoiced", verb: "invoiced", noun: t("Invoiced") },
      rows: [
        ...(invoices.past_due > 0 ? [{ label: t("{status}, {count}", { status: statusText("invoice", "overdue"), count: invoices.past_due }), value: formatMoney(invoices.past_due_value), tone: "danger" as const }] : []),
        // Autopay's, only when there's one: charges that failed, and ones waiting for the office's OK.
        ...(invoices.autopay_failed ? [{ label: t("Autopay failed, {count}", { count: invoices.autopay_failed }), value: formatMoney(invoices.autopay_failed_value ?? 0), tone: "danger" as const }] : []),
        ...(invoices.autopay_approval ? [{ label: t("Needs your OK"), value: String(invoices.autopay_approval) }] : []),
      ],
      note: invoices.past_due > 0 ? t("{amount} past due", { amount: formatMoney(invoices.past_due_value) }) : t("{count} awaiting", { count: invoices.awaiting }),
      noteTone: invoices.past_due > 0 ? "danger" : undefined,
    },
  ];
  return columns.filter((col) => showInvoices || col.key !== "invoices");
}

/**
 * `trends` is what came into each stage (undefined while it loads, null when it couldn't be read) and
 * `vs` names the same days of last month ("Nov 1–11").
 */
export function WorkflowStrip({ workflow, showInvoices = true, trends, vs }: { workflow: Dashboard["workflow"]; showInvoices?: boolean; trends?: Trends | null; vs: string }) {
  return (
    <StatStrip label={t("Workflow")} className={styles.flow}>
      {workflowColumns(workflow, showInvoices).map((col) => {
        const trend = trends?.[col.trend.stage];
        const words = trend && cameWords(trend, { verb: col.trend.verb, money: (n) => (col.money ? formatMoneyCompact(n) : undefined) }, vs);
        return (
          <Stat
            key={col.key}
            to={col.to}
            label={
              <>
                <Icon name={col.icon} size={16} />
                {col.label}
              </>
            }
            value={
              <>
                <AnimatedNumber value={col.value} format={col.money ? MONEY : undefined} />
                <span className={styles.unit}>{col.unit}</span>
              </>
            }
            note={
              <>
                <span className={styles.trend}>
                  {trend && trend.weeks.length > 0 ? (
                    <TrendLine weeks={trend.weeks} label={t("{what} each week, the last {count} weeks: {figures}", { what: col.trend.noun, count: trend.weeks.length, figures: trend.weeks.map((n) => (col.money ? formatMoney(n) : String(n))).join(", ") })} />
                  ) : (
                    trends === undefined && <span className={styles.waiting} aria-hidden="true" />
                  )}
                  {words && (
                    <span className={styles.came}>
                      {words.lead}
                      {words.change && <b data-tone={words.change.tone}>{words.change.text}</b>}
                      {words.after}
                    </span>
                  )}
                </span>
                {col.rows.length > 0 && (
                  <span className={styles.rows}>
                    {col.rows.map((row) => (
                      <span key={row.label} className={styles.row} data-tone={row.tone}>
                        <span>{row.label}</span>
                        <b>{row.value}</b>
                      </span>
                    ))}
                  </span>
                )}
                <span className={styles.note} data-tone={col.noteTone}>{col.note}</span>
              </>
            }
          />
        );
      })}
    </StatStrip>
  );
}

/**
 * The stage's weeks as a line over its tint, the tallest week at the top. Drawn to fill its box, so
 * the stroke keeps its width however wide the column is.
 */
function TrendLine({ weeks, label }: { weeks: number[]; label: string }) {
  const max = Math.max(0, ...weeks);
  const points = weeks.map((n, i) => `${((i / (weeks.length - 1)) * 100).toFixed(2)} ${(max > 0 ? 38 - (Math.max(0, n) / max) * 34 : 38).toFixed(2)}`);
  const line = `M${points.join("L")}`;
  return (
    <svg className={styles.spark} viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label={label}>
      <path className={styles.area} d={`${line}L100 40L0 40Z`} />
      <path className={styles.line} d={line} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
