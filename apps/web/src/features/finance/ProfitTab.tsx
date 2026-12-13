/**
 * Finance → Profit (Finance-Profit.dc.html): the profit on the jobs finished in the range against the
 * same length of time before, and in words its margin, how many jobs came in under the target and
 * what lost money; where each dollar of the work went (labor, materials, subs and crew pay, expenses,
 * profit); the jobs by margin band with the target marked; down the side the jobs, their revenue,
 * the average job and how many are under the target (an owner edits it here). Then receipts waiting
 * to be checked, the costs with no job, and every job's profit, the ones under the target first.
 * Without job costs it's the jobs and their revenue alone.
 */
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { formatMoney, formatNumber } from "@/lib/format";
import { can, hasRole, useSession } from "@/lib/session";
import { previousRange } from "@crewtavo/core/reports";
import { ReceiptDrafts, useReceiptDrafts } from "../jobs/ReceiptDrafts";
import { CostsWithoutJob, costsWithoutJobKey, useCostsWithoutJob } from "./CostsWithoutJob";
import { beforeWords } from "./figures";
import { GoalDialog, useGoals } from "./goals";
import { loadProfit } from "./jobCosts";
import { Delta, FigureTable, MarginBands, MarginBar, Part, partStyles as p, SideFigure, type FigureColumn } from "./parts";
import type { Range } from "./range";
import { plural, sum, TabBody } from "./shared";

type Job = Awaited<ReturnType<typeof loadProfit>>["jobs"][number];

/** Where a dollar of the work goes, in the order it's spent; profit last, in ink. */
const SPENT = [
  { key: "labor", label: "Labor", color: "var(--job)", light: false, of: (j: Job) => j.labor },
  { key: "materials", label: "Materials", color: "var(--cost-materials)", light: true, of: (j: Job) => j.materials },
  { key: "crew", label: "Subs and crew pay", color: "var(--quote)", light: false, of: (j: Job) => j.crew_pay },
  { key: "expenses", label: "Expenses", color: "var(--cost-expenses)", light: true, of: (j: Job) => j.expenses },
] as const;

export function ProfitTab({ range }: { range: Range }) {
  const session = useSession();
  const { company } = session;
  const costs = can(session, "job_costs");
  const office = hasRole(session, "admin", "office");
  const cid = company.id;
  const queryClient = useQueryClient();
  const prev = previousRange(range);
  const [editing, setEditing] = useState(false);
  const [loose, setLoose] = useState(false);
  const query = useQuery({
    queryKey: ["finance", cid, "profit", range.from, range.to],
    placeholderData: keepPreviousData,
    queryFn: () => loadProfit({ companyId: cid, range, costs }),
  });
  // The same for the period before, for the changes; the tab doesn't wait for it.
  const before = useQuery({
    queryKey: ["finance", cid, "profit", prev.from, prev.to],
    queryFn: () => loadProfit({ companyId: cid, range: prev, costs }),
  });
  const goals = useGoals();
  const drafts = useReceiptDrafts();
  const looseCosts = useCostsWithoutJob(costs && office);
  const refresh = () => Promise.all([queryClient.invalidateQueries({ queryKey: ["finance", cid, "profit"] }), queryClient.invalidateQueries({ queryKey: costsWithoutJobKey(cid) })]);
  const these = range.days === 1 ? "this day" : `these ${formatNumber(range.days)} days`;
  const was = `on ${beforeWords(range.days)}`;
  return (
    <TabBody query={query}>
      {(d) => {
        const jobs = d.jobs;
        const revenue = sum(jobs, (j) => j.revenue);
        const profit = sum(jobs, (j) => j.profit);
        const margin = revenue ? (profit / revenue) * 100 : null;
        const target = d.target;
        const under = target ? jobs.filter((j) => j.margin !== null && j.margin < target).sort((a, b) => a.margin! - b.margin!) : [];
        const losses = jobs.filter((j) => j.profit < 0).sort((a, b) => a.profit - b.profit);
        const b = before.data?.jobs;
        const noTotal = jobs.filter((j) => !j.revenue).length;
        const name = (j: Job) => `${j.number ? `#${j.number} ` : ""}${j.title}`;
        const lost = losses.length === 1 ? `${name(losses[0]!)}${losses[0]!.client ? ` for ${losses[0]!.client}` : ""} lost ${formatMoney(-losses[0]!.profit)}` : losses.length > 1 ? `${plural(losses.length, "job")} lost money, ${formatMoney(-sum(losses, (j) => j.profit))} in all` : null;
        const underWords = target ? (under.length ? `${plural(under.length, "job")} came in under your ${formatNumber(target)}% target` : `every job came in at or over your ${formatNumber(target)}% target`) : null;
        const tail = [underWords, lost].filter(Boolean).join(", and ");
        const words = !jobs.length
          ? `No jobs were finished in ${these}.`
          : costs
            ? `a ${margin === null ? "0" : formatNumber(Math.round(margin))}% margin on ${formatMoney(revenue)} of work.${tail ? ` ${tail.charAt(0).toUpperCase()}${tail.slice(1)}.` : ""}`
            : `on ${plural(jobs.length, "job")}, from their contract totals.`;
        const spent = SPENT.map((s) => ({ ...s, value: sum(jobs, s.of) }));
        const parts = [...spent, ...(profit > 0 ? [{ key: "profit", label: "Profit", color: "var(--ink)", light: false, value: profit }] : [])].filter((s) => s.value > 0);
        const whole = sum(parts, (s) => s.value);
        const share = (v: number) => (revenue ? Math.round((v / revenue) * 100) : 0);
        const margins = jobs.map((j) => j.margin);
        const columns: FigureColumn<Job>[] = [
          { key: "number", label: "Job", value: (r) => r.number, render: (r) => <Link className="cell-link" to={`/jobs/${r.id}`}>{name(r)}</Link> },
          { key: "client", label: "Client", value: (r) => r.client },
          { key: "revenue", label: "Revenue", num: true, value: (r) => r.revenue, render: (r) => formatMoney(r.revenue) },
          { key: "cost", label: "Costs", num: true, value: (r) => Math.round(r.cost * 100) / 100, render: (r) => formatMoney(r.cost) },
          { key: "profit", label: "Profit", num: true, value: (r) => Math.round(r.profit * 100) / 100, render: (r) => <span className={r.profit < 0 ? p.loss : undefined}>{formatMoney(r.profit)}</span> },
          { key: "margin", label: "Margin", num: true, value: (r) => (r.margin === null ? null : Math.round(r.margin)), render: (r) => <MarginBar margin={r.margin} target={target} scale={60} />, style: { width: 200 } },
        ];
        const looseRows = looseCosts.data ?? [];
        const toCheck = (drafts.data ?? []).length;
        return (
          <div className={p.fx}>
            <div className={p.lead}>
              <section className={p.leadMain} aria-label={costs ? "Job profit" : "Job revenue"}>
                <div className={p.leadTop}>
                  <p className={p.cap}>{costs ? "Profit" : "Revenue"} on {jobs.length ? `the ${plural(jobs.length, "job")}` : "jobs"} finished in {these}</p>
                  <div className={p.hero}>
                    <span className={p.heroValue} data-tone={costs && profit < 0 ? "danger" : undefined}>{formatMoney(costs ? profit : revenue)}</span>
                    {b && <Delta now={costs ? profit : revenue} before={costs ? sum(b, (j) => j.profit) : sum(b, (j) => j.revenue)} words={was} />}
                  </div>
                  <p className={p.words}>{words}</p>
                </div>
                {costs && revenue > 0 && (
                  <Part title="Where each dollar of the work went">
                    <div className={p.dollar} role="img" aria-label={`Where each dollar of the work went: ${parts.map((s) => `${s.label} ${share(s.value)}%`).join(", ")}${profit < 0 ? `; a loss of ${formatMoney(-profit)}` : ""}`}>
                      {parts.map((s) => (
                        <i key={s.key} style={{ flexGrow: s.value, flexBasis: 0, background: s.color }} data-light={s.light || undefined} data-profit={s.key === "profit" || undefined}>
                          {s.value / whole >= 0.14 ? `${s.label === "Subs and crew pay" ? "Subs and crew" : s.label} ${share(s.value)}%` : ""}
                        </i>
                      ))}
                    </div>
                    <div className={p.keys}>
                      {spent.map((s) => <span key={s.key}><i style={{ background: s.color }} aria-hidden="true" />{s.label} <b>{formatMoney(s.value)}</b></span>)}
                      <span><i style={{ background: profit < 0 ? "var(--late3)" : "var(--ink)" }} aria-hidden="true" />{profit < 0 ? "Loss" : "Profit"} <b data-tone={profit < 0 ? "danger" : undefined}>{formatMoney(profit)}</b></span>
                    </div>
                  </Part>
                )}
                {costs && margins.some((m) => m !== null) && (
                  <Part title="Jobs by margin" count={plural(margins.filter((m) => m !== null).length, "job")}>
                    <MarginBands margins={margins} target={target} />
                  </Part>
                )}
              </section>
              <aside className={p.side} aria-label="The jobs">
                <SideFigure label="Jobs finished" value={formatNumber(jobs.length)} delta={b && <Delta now={jobs.length} before={b.length} />} note={noTotal ? `${plural(noTotal, "job")} with no contract total` : "finished or waiting to be invoiced"} />
                <SideFigure label="Job revenue" value={formatMoney(revenue)} delta={b && <Delta now={revenue} before={sum(b, (j) => j.revenue)} />} note="the jobs' contract totals" />
                <SideFigure label="Average job" value={formatMoney(jobs.length ? revenue / jobs.length : 0)} note={jobs.length ? undefined : "No jobs finished"} />
                {costs && (
                  <SideFigure
                    label="Under your target margin"
                    value={target ? formatNumber(under.length) : "No target"}
                    tone={!target ? "quiet" : under.length ? "warning" : undefined}
                    note={
                      <>
                        {target ? `target ${formatNumber(target)}%` : "Set one with the revenue goal"}
                        {hasRole(session, "admin") && goals.data && <> · <button type="button" className={p.link} onClick={() => setEditing(true)}>{target ? "Edit" : "Set"}</button></>}
                      </>
                    }
                  />
                )}
              </aside>
            </div>

            {/* Receipts for any job, or none: each waits as a draft until it's checked and saved as an expense. */}
            {costs && office && (
              <Part
                title="Receipts and supplier invoices"
                count={toCheck ? `${formatNumber(toCheck)} to check` : undefined}
                action={
                  <button type="button" onClick={() => setLoose(!loose)} aria-expanded={loose}>
                    {loose ? "Hide costs with no job" : looseRows.length ? `Costs with no job: ${formatNumber(looseRows.length)}, ${formatMoney(sum(looseRows, (e) => Number(e.amount)))}` : "Costs with no job"}
                  </button>
                }
              >
                <div className={p.receipts}><ReceiptDrafts onSaved={refresh} /></div>
              </Part>
            )}
            {/* The ones saved with no job: nothing else lists them, so they're kept findable here. */}
            {costs && office && loose && <CostsWithoutJob onChanged={() => queryClient.invalidateQueries({ queryKey: ["finance", cid, "profit"] })} />}

            {costs && (
              <Part title="Job profitability" count={jobs.length ? plural(jobs.length, "job") : undefined} note="labor, crew pay, expenses and materials against each contract total">
                <FigureTable
                  rows={jobs}
                  columns={columns}
                  rowKey={(r) => r.id}
                  filename={`job-profitability-${range.from}-to-${range.to}`}
                  initialSort={{ key: "margin", desc: false }}
                  focus={target && under.length ? { rows: under, words: `The ${under.length === 1 ? "one job" : formatNumber(under.length)} under your ${formatNumber(target)}% target, lowest margin first` } : undefined}
                  foot="Lowest margin first"
                  empty={`No jobs finished in ${these}`}
                  label="Profit on each job"
                />
              </Part>
            )}
            {editing && goals.data && <GoalDialog settings={goals.data.settings} onClose={() => setEditing(false)} />}
          </div>
        );
      }}
    </TabBody>
  );
}
