/**
 * Owed (Subs-List.dc.html): subs' pay for work that's done and not paid yet, one row a sub with its
 * jobs, the day the oldest was done and what it comes to, and "No W-9" beside the amount for a sub
 * with none on file (a US business's). A row opens to show its jobs. Tick a sub to pick all of
 * theirs, or a job to pick just it, then mark them paid at once (MarkPaidDialog).
 */
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { ErrorState } from "@/components/ui/States";
import { formatMoney, formatMoneyCents } from "@/lib/format";
import { MarkPaidDialog } from "./MarkPaidDialog";
import { owedSelection } from "./pay";
import type { JobPay } from "./payData";
import { Tile } from "./SubCharts";
import { dayWords, shortName, type OwedGroup } from "./subFigures";
import styles from "./Subs.module.css";
import { t } from "@/lib/i18n";

/** Whole dollars when there are no cents, as the figures above read. */
export const money = (n: number) => (Math.round(n * 100) % 100 === 0 ? formatMoney(n) : formatMoneyCents(n));
/** "#4131", or the job's title when it has no number. */
const jobName = (job: JobPay["job"]) => (job?.number ? `#${job.number}` : job?.title ?? "A job");
/** "#4131, #4122, #4118", and how many more past three. */
const jobList = (pays: readonly JobPay[]) => {
  const shown = pays.slice(-3).reverse().map((p) => jobName(p.job));
  return pays.length > 3 ? t("{shown} and {count} more", { shown: shown.join(", "), count: pays.length - 3 }) : shown.join(", ");
};

/** A box that shows a dash while only some of what it stands for are picked. */
function PickBox({ label, checked, some, onChange }: { label: string; checked: boolean; some?: boolean; onChange: (on: boolean) => void }) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = Boolean(some) && !checked;
  });
  return (
    // The label around the box makes the square around it a target on a phone.
    <label className={styles.pick}>
      <input ref={box} type="checkbox" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function OwedCard({ groups, total, noW9, today, error, onRetry }: {
  groups: ReadonlyArray<OwedGroup<JobPay>>;
  total: number;
  /** Subs with no W-9 on file, warned beside what they're owed (a US business's). */
  noW9: ReadonlySet<string>;
  today: string;
  error?: unknown;
  onRetry?: () => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [paying, setPaying] = useState(false);
  const rows = groups.flatMap((g) => g.pays);
  // Only what's still owed counts as picked.
  const selected = new Set([...picked].filter((id) => rows.some((r) => r.id === id)));
  const sel = owedSelection(rows, selected);
  const pick = (ids: readonly string[], on: boolean) =>
    setPicked((p) => {
      const next = new Set(p);
      for (const id of ids) on ? next.add(id) : next.delete(id);
      return next;
    });
  const toggle = (subId: string) => setOpen((o) => { const next = new Set(o); if (next.has(subId)) next.delete(subId); else next.add(subId); return next; });

  return (
    <section className={styles.section} aria-labelledby="subs-owed">
      <div className={styles.head}>
        <h2 className={styles.h2} id="subs-owed">{t("Owed")}</h2>
        <span className={styles.headFigure}>{money(total)}</span>
        {rows.length > 0 && (
          <span className={styles.headAction}>
            <Button size="sm" icon="check" disabled={!sel.count} onClick={() => setPaying(true)}>
              {sel.count ? t.plural(sel.count, { one: "Mark {count} job paid", other: "Mark {count} jobs paid" }, { count: sel.count }) : t("Mark paid")}
            </Button>
          </span>
        )}
      </div>
      {error && !rows.length ? (
        <ErrorState compact title={t("Couldn't load what's owed")} error={error} onRetry={onRetry} />
      ) : !rows.length ? (
        <p className={styles.none}>{t("Nothing owed. Work marked done shows here until you mark it paid.")}</p>
      ) : (
        <>
          <table className={styles.owed}>
            <thead>
              <tr>
                <th scope="col" className={styles.pickCol}>
                  <PickBox label={t("Pick all")} checked={selected.size === rows.length} some={selected.size > 0} onChange={(on) => setPicked(on ? new Set(rows.map((r) => r.id)) : new Set())} />
                </th>
                <th scope="col">{t("Subcontractor")}</th>
                <th scope="col">{t("Jobs done, not paid")}</th>
                <th scope="col" className={styles.sinceCol}>{t("Since")}</th>
                <th scope="col" className={styles.num}>{t("Pay")}</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const ids = g.pays.map((p) => p.id);
                const all = ids.every((id) => selected.has(id));
                const isOpen = open.has(g.subId);
                return [
                  <tr key={g.subId} className={styles.owedSub} data-picked={ids.some((id) => selected.has(id)) || undefined}>
                    <td className={styles.oPick}><PickBox label={t("Pick all of {name}'s jobs", { name: g.name })} checked={all} some={ids.some((id) => selected.has(id))} onChange={(on) => pick(ids, on)} /></td>
                    <td className={styles.oName}>
                      <span className={styles.owedName}>
                        <Tile id={g.subId} name={g.name} small />
                        <Link to={`/subs/${g.subId}`}>{shortName(g.name)}</Link>
                      </span>
                    </td>
                    <td className={styles.oJobs}>
                      <button type="button" className={styles.owedJobs} aria-expanded={isOpen} onClick={() => toggle(g.subId)} title={isOpen ? t("Hide the jobs") : t("See the jobs")}>
                        <span>{jobList(g.pays)}</span>
                        <Icon name={isOpen ? "chevronUp" : "chevronDown"} size={14} />
                      </button>
                    </td>
                    <td className={cx(styles.quiet, styles.oSince)}>{g.since ? dayWords(g.since, today) : ""}</td>
                    <td className={cx(styles.num, styles.oPay)}>
                      <span className={styles.owedPay}>
                        {noW9.has(g.subId) && <span className={styles.pill} data-tone="warning" title={t("Get their W-9 before you pay them")}>{t("No W-9")}</span>}
                        <b>{money(g.total)}</b>
                      </span>
                    </td>
                  </tr>,
                  ...(isOpen
                    ? [...g.pays].reverse().map((p) => (
                        <tr key={p.id} className={styles.owedLine} data-picked={selected.has(p.id) || undefined}>
                          <td className={styles.oPick}><PickBox label={p.job?.number
                            ? t("Pick {name} on job #{number}", { name: g.name, number: p.job.number })
                            : t("Pick {name} on {job}", { name: g.name, job: p.job?.title ?? t("this job") })} checked={selected.has(p.id)} onChange={(on) => pick([p.id], on)} /></td>
                          <td colSpan={2} className={styles.oName}>{p.job ? <Link to={`/jobs/${p.job.id}`}>{p.job.number ? <b>#{p.job.number}</b> : null} {p.job.title}</Link> : t("A job")}</td>
                          <td className={cx(styles.quiet, styles.oSince)}>{p.earned_on ? dayWords(p.earned_on, today) : ""}</td>
                          <td className={cx(styles.num, styles.oPay)}>{formatMoneyCents(p.total)}</td>
                        </tr>
                      ))
                    : []),
                ];
              })}
            </tbody>
          </table>
          <p className={styles.note} aria-live="polite">
            {sel.count ? t("{count} picked, {total}.", { count: sel.count, total: formatMoneyCents(sel.total) }) : t("Open a row to see its jobs. Tick a sub to pay all of theirs, or one job to pay just it.")}
          </p>
        </>
      )}
      {paying && (
        <MarkPaidDialog
          pays={rows.filter((r) => selected.has(r.id)).map((r) => ({ id: r.id, total: r.total, label: `${r.sub?.name ?? "Sub"}, ${r.job?.number ? `job #${r.job.number}` : r.job?.title ?? "a job"}` }))}
          onClose={() => setPaying(false)}
          onPaid={() => setPicked(new Set())}
        />
      )}
    </section>
  );
}
