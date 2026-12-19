/**
 * The Subcontractors pages' small pieces drawn in plain CSS (Subs-List.dc.html, Sub-Page.dc.html):
 * a sub's tile (their initials on a muted color of their own), the paperwork dots, and a year's pay
 * by month, a bar a month with what it came to above it and the month so far hatched. Figures come
 * from subFigures.ts.
 */
import { useSyncExternalStore } from "react";
import { cx } from "@/components/ui/Button";
import { formatMoney } from "@/lib/format";
import { paperworkChip, type PaperworkRow } from "./paperwork";
import { barMoney, initials, monthLabel, monthName, PAPER_SHORT, paperTone, tileColor, type MonthFigure } from "./subFigures";
import styles from "./Subs.module.css";
import { t } from "@/lib/i18n";

/** Where the list's table turns into the app's inbox rows and the sub's page stacks (base.css .two-col). */
const NARROW = "(max-width: 900px)";
const subscribe = (change: () => void) => {
  const query = window.matchMedia(NARROW);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
};
export const useNarrow = () => useSyncExternalStore(subscribe, () => window.matchMedia(NARROW).matches, () => false);

/** A sub's mark: their initials on their own color. */
export function Tile({ id, name, small }: { id: string; name: string; small?: boolean }) {
  return (
    <span className={cx(styles.tile, small && styles.tileSmall)} style={{ background: tileColor(id) }} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

/** A sub's papers on one line: each one's short name after a dot, red or amber only when it's a problem; "Exempt" beside an exemption. */
export function PaperDots({ statuses }: { statuses: readonly PaperworkRow[] }) {
  return (
    <span className={styles.papers}>
      {statuses.map((p) => {
        const tone = paperTone(p);
        return (
          <span key={p.requirement} className={styles.paper} data-tone={tone}>
            <i aria-hidden="true" />
            {PAPER_SHORT[p.requirement ?? ""] ? t(PAPER_SHORT[p.requirement ?? ""]) : p.requirement}
            {p.kind === "wc_exemption" && tone === "ok" && <small>{t("Exempt")}</small>}
            <span className="sr-only">: {paperworkChip(p).label}</span>
          </span>
        );
      })}
    </span>
  );
}

/**
 * A year by month: a bar each, what it came to above it, `now` (this month, when it's this year)
 * hatched as "so far", and the months after it left empty. `jobs` adds how many jobs under each.
 */
export function MonthBars({ months, now, label, jobs, tall }: { months: readonly MonthFigure[]; now: number | null; label: string; jobs?: boolean; tall?: boolean }) {
  const max = Math.max(0, ...months.map((m) => m.amount));
  const top = months.findIndex((m) => m.amount === max && max > 0);
  const said = months.map((m, i) => (m.amount > 0
    ? jobs
      ? t("{month} {amount}, {jobs}", { month: monthName(i), amount: formatMoney(m.amount), jobs: t.plural(m.jobs, { one: "{count} job", other: "{count} jobs" }) })
      : t("{month} {amount}", { month: monthName(i), amount: formatMoney(m.amount) })
    : null)).filter(Boolean);
  return (
    <div className={styles.months} data-tall={tall || undefined} role="img" aria-label={now != null
        ? t("{label}: {amounts}. {month} so far.", { label, amounts: said.length ? said.join("; ") : t("nothing paid yet"), month: monthName(now) })
        : t("{label}: {amounts}", { label, amounts: said.length ? said.join("; ") : t("nothing paid yet") })}>
      {months.map((m, i) => (
        <div key={i} className={styles.month} aria-hidden="true">
          <span className={styles.monthBar}>
            {m.amount > 0 && (
              <span className={styles.monthValue} data-keep={i === top || i === now || undefined}>
                {barMoney(m.amount)}
              </span>
            )}
            <i style={{ height: max ? `${Math.max(m.amount > 0 ? 1.5 : 0, (m.amount / max) * 84)}%` : 0 }} data-now={i === now || undefined} />
          </span>
          <span className={styles.monthLabel} data-now={i === now || undefined}>{monthLabel(i)}</span>
          {jobs && <span className={styles.monthJobs}>{m.jobs ? `${m.jobs} ${m.jobs === 1 ? "job" : "jobs"}` : ""}</span>}
        </div>
      ))}
    </div>
  );
}
