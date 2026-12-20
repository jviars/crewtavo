/**
 * What subs were paid, for the people who check it: each sub's total for a calendar year with who
 * needs a 1099-NEC (the bookkeeper's list), and the workers' comp audit for a policy period (the
 * auditor's). Both are worked out by the database and the API (services/jobPay.ts), and download
 * as CSV. No tax ID numbers anywhere: they stay on the W-9. The 1099 is a US business's: elsewhere
 * the year-end totals aren't offered (core usesIrsForms).
 */
import { certificateText, coverageLabel, jobPayStatusLabel, wcPartNote, type WcCertificate } from "@crewtavo/core/jobPay";
import { taxClassificationLabel, usesIrsForms } from "@crewtavo/core/subs";
import { useMutation } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { BackLink, PageHeader, useDocumentTitle } from "@/components/ui/PageHeader";
import { Loading, StatsSkeleton, TableSkeleton } from "@/components/ui/Skeleton";
import { Stat, StatStrip } from "@/components/ui/StatStrip";
import { EmptyState, ErrorState, NoAccess } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { FilterTabs } from "@/components/ui/Toolbar";
import { api } from "@/lib/api";
import { downloadCsv } from "@/lib/csv";
import { companyCountry, formatMoneyCents, todayIn } from "@/lib/format";
import { useSession } from "@/lib/session";
import { auditPresets, coverageTone, defaultYear, thresholdText, workDays, yearChoices } from "./pay";
import { handlesSubPay, useWcAudit, useYearTotals } from "./payData";
import styles from "./Subs.module.css";
import { t } from "@/lib/i18n";

const download = (path: string) => api.get<{ filename: string; csv: string }>(path).then((r) => downloadCsv(r.filename, r.csv));

// ---------------------------------------------------------------------------------------------
// Year-end totals
// ---------------------------------------------------------------------------------------------

export function YearEndPage() {
  const session = useSession();
  if (!handlesSubPay(session)) return <NoAccess title={t("Year-end totals")} />;
  if (!usesIrsForms(companyCountry())) return <NotHere />;
  return <YearEnd />;
}

/** Opened by its address by a business outside the US, which has no 1099s to send. */
function NotHere() {
  useDocumentTitle(t("Year-end totals"));
  return (
    <>
      <BackLink to="/subs">{t("Subcontractors")}</BackLink>
      <EmptyState icon="dollar" title={t("Year-end totals are for 1099s")}>
        {t("They're what a US business sends its subs at the end of the year. What you paid each sub is on their page, under Pay.")}
      </EmptyState>
    </>
  );
}

function YearEnd() {
  const session = useSession();
  const today = todayIn(session.company.timezone);
  const [params, setParams] = useSearchParams();
  const choices = yearChoices(today);
  const asked = Number(params.get("year"));
  const year = Number.isInteger(asked) && asked >= 2000 && asked <= Number(today.slice(0, 4)) ? asked : defaultYear(today);
  const totals = useYearTotals(year);
  const csv = useMutation({ meta: { inline: true }, mutationFn: () => download(`/subs/1099/csv?year=${year}`) });
  useDocumentTitle(t("Year-end totals"));
  const d = totals.data;
  const card = d ? d.subs.reduce((s, r) => s + r.card_or_app_total, 0) : 0;
  const payroll = d ? d.subs.some((r) => (r.payroll_total ?? 0) > 0) : false;

  return (
    <>
      <BackLink to="/subs">{t("Subcontractors")}</BackLink>
      <PageHeader
        title={t("Year-end totals")}
        lede={t("What you paid each sub in {year}, by the day you paid them, for their 1099-NEC.", { year })}
        actions={<Button icon="download" loading={csv.isPending} disabled={!d?.subs.length} onClick={() => csv.mutate()}>{t("Download CSV")}</Button>}
      />
      <FormError error={csv.error} />
      {/* The year, picked like the audit's period: a segmented control here, chips on a phone. */}
      <div className={styles.periodBar}>
        <FilterTabs label={t("Year")} value={String(year)} onChange={(y) => setParams({ year: y }, { replace: true })} options={(choices.includes(year) ? choices : [year, ...choices]).map((y) => ({ value: String(y), label: String(y) }))} />
      </div>

      {totals.isPending && <Loading className="stack-lg"><StatsSkeleton count={3} /><TableSkeleton columns={5} /></Loading>}
      {totals.error && <ErrorState error={totals.error} onRetry={() => totals.refetch()} />}
      {d && (
        <div className="stack-lg">
          <div className="callout callout-info">
            <Icon name="info" size={16} />
            <div className={`grow ${styles.notes}`}>
              <span>{thresholdText(year, d.threshold)}{d.threshold_note ? ` ${d.threshold_note}` : ""}</span>
              <span>{t("Card and payment-app payments are left out: the card company or app reports those on a 1099-K.")}</span>
              {payroll && <span>{t("Payments through your payroll service are counted. If the service paid a sub, it may file their 1099 itself: check before you send one.")}</span>}
              <span>{t("Tax ID numbers aren't kept here. Your bookkeeper takes them from each sub's W-9 on file.")}</span>
            </div>
          </div>
          {d.subs.length === 0 ? (
            <EmptyState icon="dollar" title={t("No subs were marked paid in {year}", { year })}>{t("Mark subs' pay paid from a job, from their page, or from what's owed under Subcontractors.")}</EmptyState>
          ) : (
            <>
              <StatStrip label={t("Totals for {year}", { year })}>
                <Stat label={t("Paid to subs")} value={formatMoneyCents(d.total)} note={card > 0 ? t("Plus {amount} by card or app", { amount: formatMoneyCents(card) }) : undefined} />
                <Stat label={t("Subs paid")} value={String(d.subs.length)} />
                <Stat label={t("Need a 1099")} value={String(d.needing_1099)} />
              </StatStrip>
              <div className="card">
                <table className="table table-stack">
                  <thead><tr><th>{t("Sub")}</th><th>{t("Tax classification")}</th><th className="num">{t("Total")}</th><th className="num">{t("Payments")}</th><th>{t("1099-NEC")}</th><th>{t("Note")}</th></tr></thead>
                  <tbody>
                    {d.subs.map((s) => (
                      <tr key={s.subcontractor_id}>
                        <td style={{ minWidth: 160 }}>
                          <Link className="cell-link" to={`/subs/${s.subcontractor_id}`}>{s.name}</Link>
                          {s.contact_name && <div className="muted small">{s.contact_name}</div>}
                        </td>
                        <td>
                          {taxClassificationLabel(s.tax_classification) ? t(taxClassificationLabel(s.tax_classification)!) : <span className="muted">{t("No W-9")}</span>}
                          {s.corporation && <div><span className="chip">{t("Corporation: usually no 1099")}</span></div>}
                        </td>
                        <td className="num tabular strong">{formatMoneyCents(s.total)}</td>
                        <td className="num tabular">{s.payments}<span className="mobile-inline"> {s.payments === 1 ? t("payment") : t("payments")}</span></td>
                        <td>
                          <span className="mobile-inline small">{t("1099-NEC: ")}</span>
                          {s.needs_1099 ? <StatusPill label={t("Needed")} tone="warning" /> : <StatusPill label={t("Not needed")} tone="muted" />}
                        </td>
                        <td className="small muted" style={{ minWidth: 200 }}>{s.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// The workers' comp audit
// ---------------------------------------------------------------------------------------------

export function WorkersCompPage() {
  const session = useSession();
  if (!handlesSubPay(session)) return <NoAccess title={t("Workers' comp audit")} />;
  return <WorkersComp />;
}

function WorkersComp() {
  const session = useSession();
  const today = todayIn(session.company.timezone);
  const presets = auditPresets(today);
  const [params, setParams] = useSearchParams();
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const from = iso.test(params.get("from") ?? "") ? params.get("from")! : presets[0].from;
  const to = iso.test(params.get("to") ?? "") ? params.get("to")! : presets[0].to;
  const valid = from <= to;
  const audit = useWcAudit(from, to, valid);
  const csv = useMutation({ meta: { inline: true }, mutationFn: () => download(`/subs/workers-comp/csv?from=${from}&to=${to}`) });
  const setRange = (f: string, t: string) => setParams({ from: f, to: t }, { replace: true });
  useDocumentTitle(t("Workers' comp audit"));
  const d = audit.data;

  return (
    <>
      <BackLink to="/subs">{t("Subcontractors")}</BackLink>
      <PageHeader
        title={t("Workers' comp audit")}
        lede={t("At your workers' comp audit, the auditor asks what you paid subs during the policy period and whether each one had their own workers' comp. Work by a sub who wasn't covered can be charged to your policy as if they were your employee, so keep a current certificate (or exemption) on file for every sub.")}
        actions={<Button icon="download" loading={csv.isPending} disabled={!d?.rows.length} onClick={() => csv.mutate()}>{t("Download CSV")}</Button>}
      />
      <FormError error={csv.error} />

      <div className={styles.periodBar}>
        {/* A choice, not an action: the highlight slides to the period picked. */}
        <FilterTabs label={t("Period")} value={presets.find((p) => from === p.from && to === p.to)?.key ?? ""} onChange={(key) => { const p = presets.find((x) => x.key === key); if (p) setRange(p.from, p.to); }} options={presets.map((p) => ({ value: p.key, label: p.label }))} />
        <div className={styles.dates} role="group" aria-label={t("Policy period")}>
          <span className={styles.datesLabel}>{t("Policy period")}</span>
          <input className="input" type="date" value={from} max={to} onChange={(e) => e.target.value && setRange(e.target.value, to)} aria-label={t("Policy starts")} />
          <span className="muted">{t("to")}</span>
          <input className="input" type="date" value={to} min={from} onChange={(e) => e.target.value && setRange(from, e.target.value)} aria-label={t("Policy ends")} />
        </div>
      </div>

      {!valid && <div className="callout callout-warning"><Icon name="alert" size={16} /><div className="grow">{t("The period has to end on or after it starts.")}</div></div>}
      {valid && audit.isPending && <Loading className="stack-lg"><StatsSkeleton count={3} /><TableSkeleton columns={6} /></Loading>}
      {audit.error && <ErrorState error={audit.error} onRetry={() => audit.refetch()} />}
      {d && (
        d.rows.length === 0 ? (
          <EmptyState icon="clipboard" title={t("No sub work in this period")}>{t("Pay on jobs that's agreed, done or paid shows here, by the days the work was done.")}</EmptyState>
        ) : (
          <div className="stack-lg">
            <StatStrip label={t("Totals for the period")}>
              <Stat
                label={t("Sub work in the period")}
                value={formatMoneyCents(d.totals.amount)}
                note={d.totals.not_paid_yet > 0
                  ? t("{paid} paid, {unpaid} not paid yet", { paid: formatMoneyCents(d.totals.paid), unpaid: formatMoneyCents(d.totals.not_paid_yet) })
                  : t.plural(d.totals.subs, { one: "{count} sub, all paid", other: "{count} subs, all paid" }, { count: d.totals.subs })}
              />
              <Stat label={t("Covered")} value={formatMoneyCents(d.totals.covered)} />
              <Stat label={t("Not covered")} value={formatMoneyCents(d.totals.not_covered)} tone={d.totals.not_covered > 0 ? "danger" : undefined} note={d.totals.not_covered_subs ? t.plural(d.totals.not_covered_subs, { one: "{count} sub", other: "{count} subs" }) : undefined} />
            </StatStrip>
            <div className="card">
              <table className="table table-stack">
                <thead><tr><th>{t("Sub")}</th><th>{t("Job")}</th><th>{t("Days worked")}</th><th className="num">{t("Amount")}</th><th>{t("Workers' comp")}</th><th>{t("Certificate on file")}</th></tr></thead>
                <tbody>
                  {d.rows.map((r) => {
                    const docs = Array.isArray(r.documents) ? (r.documents as WcCertificate[]) : [];
                    return (
                      <tr key={r.job_pay_id}>
                        <td style={{ minWidth: 140 }}><Link className="cell-link" to={`/subs/${r.subcontractor_id}`}>{r.sub_name}</Link></td>
                        <td><Link className={styles.jobLink} to={`/jobs/${r.job_id}`}>{r.job_number ? `#${r.job_number} ` : ""}{r.job_title}</Link></td>
                        <td className="small"><span className="mobile-inline">{t("Worked")} </span>{workDays(r.work_dates)}</td>
                        <td className="num tabular">
                          <strong>{formatMoneyCents(Number(r.amount))}</strong>
                          <div className={`muted small ${styles.nowrap}`}>{r.status === "paid" ? t("Paid") : t("{status}, not paid yet", { status: jobPayStatusLabel(r.status, t) })}</div>
                          {wcPartNote(r) && <div className="muted small">{wcPartNote(r)}</div>}
                        </td>
                        <td>
                          <StatusPill label={t(coverageLabel(r.coverage))} tone={coverageTone(r.coverage)} />
                          {r.coverage === "partly" && <div className="muted small tabular">{t("{amount} not covered", { amount: formatMoneyCents(Number(r.uncovered_amount)) })}</div>}
                        </td>
                        <td className="small" style={{ minWidth: 200 }}>{docs.length ? docs.map((c) => <div key={c.id}>{certificateText(c, companyCountry())}</div>) : <span className="muted">{t("None for these days")}</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className={styles.reportNote}>
              {t("Amounts are what you paid, or agreed to pay where it isn't paid yet. Only certificates you've verified count, and one without a start date is taken as a one-year policy: add the date to be sure. Partly covered work, and work running past these dates, is split by days.")}
            </p>
          </div>
        )
      )}
    </>
  );
}
