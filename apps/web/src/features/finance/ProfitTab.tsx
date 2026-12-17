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
import { jobCount, sum, TabBody } from "./shared";
import { msg, t } from "@/lib/i18n";

type Job = Awaited<ReturnType<typeof loadProfit>>["jobs"][number];

/** Where a dollar of the work goes, in the order it's spent; profit last, in ink. */
const SPENT = [
  { key: "labor", label: msg("Labor"), color: "var(--job)", light: false, of: (j: Job) => j.labor },
  { key: "materials", label: msg("Materials"), color: "var(--cost-materials)", light: true, of: (j: Job) => j.materials },
  { key: "crew", label: msg("Subs and crew pay"), color: "var(--quote)", light: false, of: (j: Job) => j.crew_pay },
  { key: "expenses", label: msg("Expenses"), color: "var(--cost-expenses)", light: true, of: (j: Job) => j.expenses },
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
  const these = range.days === 1 ? t("this day") : t.plural(range.days, { one: "these {count} day", other: "these {count} days" }, { count: formatNumber(range.days) });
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
        const lost =
          losses.length === 1
            ? t("{job} lost {amount}", { job: losses[0]!.client ? t("{job} for {client}", { job: name(losses[0]!), client: losses[0]!.client }) : name(losses[0]!), amount: formatMoney(-losses[0]!.profit) })
            : losses.length > 1
              ? t.plural(losses.length, { one: "{count} job lost money, {amount} in all", other: "{count} jobs lost money, {amount} in all" }, { count: formatNumber(losses.length), amount: formatMoney(-sum(losses, (j) => j.profit)) })
              : null;
        const underWords = target
          ? under.length
            ? t.plural(under.length, { one: "{count} job came in under your {target}% target", other: "{count} jobs came in under your {target}% target" }, { count: formatNumber(under.length), target: formatNumber(target) })
            : t("every job came in at or over your {target}% target", { target: formatNumber(target) })
          : null;
        const tail = underWords && lost ? t("{under}, and {lost}", { under: underWords, lost }) : (underWords ?? lost);
        const cap = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
        const marginWords = t("a {margin}% margin on {revenue} of work.", { margin: margin === null ? "0" : formatNumber(Math.round(margin)), revenue: formatMoney(revenue) });
        const words = !jobs.length
          ? t("No jobs were finished in {range}.", { range: these })
          : costs
            ? tail ? t("{words} {tail}.", { words: marginWords, tail: cap(tail) }) : marginWords
            : t("on {jobs}, from their contract totals.", { jobs: jobCount(jobs.length) });
        const spent = SPENT.map((s) => ({ ...s, value: sum(jobs, s.of) }));
        const parts = [...spent, ...(profit > 0 ? [{ key: "profit", label: msg("Profit"), color: "var(--ink)", light: false, value: profit }] : [])].filter((s) => s.value > 0);
        const whole = sum(parts, (s) => s.value);
        const share = (v: number) => (revenue ? Math.round((v / revenue) * 100) : 0);
        const margins = jobs.map((j) => j.margin);
        const columns: FigureColumn<Job>[] = [
          { key: "number", label: t("Job"), value: (r) => r.number, render: (r) => <Link className="cell-link" to={`/jobs/${r.id}`}>{name(r)}</Link> },
          { key: "client", label: t("Client"), value: (r) => r.client },
          { key: "revenue", label: t("Revenue"), num: true, value: (r) => r.revenue, render: (r) => formatMoney(r.revenue) },
          { key: "cost", label: t("Costs"), num: true, value: (r) => Math.round(r.cost * 100) / 100, render: (r) => formatMoney(r.cost) },
          { key: "profit", label: t("Profit"), num: true, value: (r) => Math.round(r.profit * 100) / 100, render: (r) => <span className={r.profit < 0 ? p.loss : undefined}>{formatMoney(r.profit)}</span> },
          { key: "margin", label: t("Margin"), num: true, value: (r) => (r.margin === null ? null : Math.round(r.margin)), render: (r) => <MarginBar margin={r.margin} target={target} scale={60} />, style: { width: 200 } },
        ];
        const looseRows = looseCosts.data ?? [];
        const toCheck = (drafts.data ?? []).length;
        return (
          <div className={p.fx}>
            <div className={p.lead}>
              <section className={p.leadMain} aria-label={costs ? t("Job profit") : t("Job revenue")}>
                <div className={p.leadTop}>
                  <p className={p.cap}>{costs ? t("Profit on {jobs} finished in {range}", { jobs: jobs.length ? t("the {jobs}", { jobs: jobCount(jobs.length) }) : t("jobs"), range: these }) : t("Revenue on {jobs} finished in {range}", { jobs: jobs.length ? t("the {jobs}", { jobs: jobCount(jobs.length) }) : t("jobs"), range: these })}</p>
                  <div className={p.hero}>
                    <span className={p.heroValue} data-tone={costs && profit < 0 ? "danger" : undefined}>{formatMoney(costs ? profit : revenue)}</span>
                    {b && <Delta now={costs ? profit : revenue} before={costs ? sum(b, (j) => j.profit) : sum(b, (j) => j.revenue)} period={beforeWords(range.days)} />}
                  </div>
                  <p className={p.words}>{words}</p>
                </div>
                {costs && revenue > 0 && (
                  <Part title={t("Where each dollar of the work went")}>
                    <div className={p.dollar} role="img" aria-label={profit < 0
                      ? t("Where each dollar of the work went: {parts}; a loss of {loss}", { parts: parts.map((s) => `${t(s.label)} ${share(s.value)}%`).join(", "), loss: formatMoney(-profit) })
                      : t("Where each dollar of the work went: {parts}", { parts: parts.map((s) => `${t(s.label)} ${share(s.value)}%`).join(", ") })}>
                      {parts.map((s) => (
                        <i key={s.key} style={{ flexGrow: s.value, flexBasis: 0, background: s.color }} data-light={s.light || undefined} data-profit={s.key === "profit" || undefined}>
                          {s.value / whole >= 0.14 ? `${s.key === "crew" ? t("Subs and crew") : t(s.label)} ${share(s.value)}%` : ""}
                        </i>
                      ))}
                    </div>
                    <div className={p.keys}>
                      {spent.map((s) => <span key={s.key}><i style={{ background: s.color }} aria-hidden="true" />{t(s.label)} <b>{formatMoney(s.value)}</b></span>)}
                      <span><i style={{ background: profit < 0 ? "var(--late3)" : "var(--ink)" }} aria-hidden="true" />{profit < 0 ? t("Loss") : t("Profit")} <b data-tone={profit < 0 ? "danger" : undefined}>{formatMoney(profit)}</b></span>
                    </div>
                  </Part>
                )}
                {costs && margins.some((m) => m !== null) && (
                  <Part title={t("Jobs by margin")} count={jobCount(margins.filter((m) => m !== null).length)}>
                    <MarginBands margins={margins} target={target} />
                  </Part>
                )}
              </section>
              <aside className={p.side} aria-label={t("The jobs")}>
                <SideFigure label={t("Jobs finished")} value={formatNumber(jobs.length)} delta={b && <Delta now={jobs.length} before={b.length} />} note={noTotal ? t.plural(noTotal, { one: "{count} job with no contract total", other: "{count} jobs with no contract total" }, { count: formatNumber(noTotal) }) : t("finished or waiting to be invoiced")} />
                <SideFigure label={t("Job revenue")} value={formatMoney(revenue)} delta={b && <Delta now={revenue} before={sum(b, (j) => j.revenue)} />} note={t("the jobs' contract totals")} />
                <SideFigure label={t("Average job")} value={formatMoney(jobs.length ? revenue / jobs.length : 0)} note={jobs.length ? undefined : t("No jobs finished")} />
                {costs && (
                  <SideFigure
                    label={t("Under your target margin")}
                    value={target ? formatNumber(under.length) : t("No target")}
                    tone={!target ? "quiet" : under.length ? "warning" : undefined}
                    note={
                      <>
                        {target ? t("target {target}%", { target: formatNumber(target) }) : t("Set one with the revenue goal")}
                        {hasRole(session, "admin") && goals.data && <> · <button type="button" className={p.link} onClick={() => setEditing(true)}>{target ? t("Edit") : t("Set")}</button></>}
                      </>
                    }
                  />
                )}
              </aside>
            </div>

            {/* Receipts for any job, or none: each waits as a draft until it's checked and saved as an expense. */}
            {costs && office && (
              <Part
                title={t("Receipts and supplier invoices")}
                count={toCheck ? t("{count} to check", { count: formatNumber(toCheck) }) : undefined}
                action={
                  <button type="button" onClick={() => setLoose(!loose)} aria-expanded={loose}>
                    {loose ? t("Hide costs with no job") : looseRows.length ? t("Costs with no job: {count}, {amount}", { count: formatNumber(looseRows.length), amount: formatMoney(sum(looseRows, (e) => Number(e.amount))) }) : t("Costs with no job")}
                  </button>
                }
              >
                <div className={p.receipts}><ReceiptDrafts onSaved={refresh} /></div>
              </Part>
            )}
            {/* The ones saved with no job: nothing else lists them, so they're kept findable here. */}
            {costs && office && loose && <CostsWithoutJob onChanged={() => queryClient.invalidateQueries({ queryKey: ["finance", cid, "profit"] })} />}

            {costs && (
              <Part title={t("Job profitability")} count={jobs.length ? jobCount(jobs.length) : undefined} note={t("labor, crew pay, expenses and materials against each contract total")}>
                <FigureTable
                  rows={jobs}
                  columns={columns}
                  rowKey={(r) => r.id}
                  filename={`job-profitability-${range.from}-to-${range.to}`}
                  initialSort={{ key: "margin", desc: false }}
                  focus={target && under.length ? { rows: under, words: under.length === 1 ? t("The one job under your {target}% target, lowest margin first", { target: formatNumber(target) }) : t("The {count} under your {target}% target, lowest margin first", { count: formatNumber(under.length), target: formatNumber(target) }) } : undefined}
                  foot={t("Lowest margin first")}
                  empty={t("No jobs finished in {range}", { range: these })}
                  label={t("Profit on each job")}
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
