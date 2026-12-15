/**
 * The schedule step: the signed estimate becomes a job (every line comes along; with options, the
 * shared ones and the option chosen), and the deposit it asked for can be billed straight away. Once
 * there's a job, it's the way to its schedule.
 */
import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { RelatedList, RelatedRow } from "@/components/ui/Section";
import { EntityStatus } from "@/components/ui/StatusPill";
import { api } from "@/lib/api";
import { formatMoneyCents } from "@/lib/format";
import { can, hasRole, useSession } from "@/lib/session";
import { invoiceKindText } from "../../invoices/kind";
import type { FlowInvoice } from "../../paving/ProjectFlow";
import type { EstimateQuote } from "../estimate";
import type { RoofProjectExtras } from "./data";
import { depositLabel, jobLinesText, OPEN, SIGNED } from "./model";
import styles from "./flow.module.css";
import { T, t } from "@/lib/i18n";

/**
 * Making the job from the signed estimate, and billing its deposit: the page's band and this step
 * share them. The deposit can be billed by the office only (POST /jobs/:id/invoice), once, before
 * the final invoice bills everything that was left.
 */
export function useScheduleActions(quote: EstimateQuote, extras: RoofProjectExtras, invoices: FlowInvoice[] | undefined, refresh: () => void) {
  const session = useSession();
  const navigate = useNavigate();
  const job = extras.jobs[0] ?? null;
  const deposit = Number(extras.deposit_amount);
  const canBill = hasRole(session, "admin", "office") && can(session, "invoices");
  // Billed already, or the final invoice is out: it bills everything that was left, the deposit included.
  const billed = (invoices ?? []).some((i) => (i.kind === "deposit" || i.kind === "standard") && i.status !== "void");
  const convert = useMutation({
    meta: { success: t("Job created"), tone: "job" },
    mutationFn: () => api.post<{ job_id: string }>(`/quotes/${quote.id}/convert`),
    onSuccess: (r) => {
      refresh();
      navigate(`/jobs/${r.job_id}`);
    },
  });
  const bill = useMutation({
    meta: { success: t("Deposit invoice created"), tone: "invoice" },
    mutationFn: async () => {
      const jobId = job?.id ?? (await api.post<{ job_id: string }>(`/quotes/${quote.id}/convert`)).job_id;
      return (await api.post<{ invoice_id: string }>(`/jobs/${jobId}/invoice`, { kind: "deposit", amount: deposit })).invoice_id;
    },
    onSuccess: (invoiceId) => {
      refresh();
      navigate(`/invoices/${invoiceId}`);
    },
    // The job may have been made before the invoice failed.
    onError: refresh,
  });
  const canDeposit = deposit > 0 && canBill && (job ? invoices !== undefined && !billed : true);
  return { job, deposit, canDeposit, convert, bill, depositLabel: depositLabel(deposit, Number(quote.total)) };
}

/** The job's invoices as rows, each opening its invoice (the band has the way to make another). */
export function RoofInvoices({ invoices }: { invoices: FlowInvoice[] | undefined }) {
  if (!invoices) return null;
  if (!invoices.length) return <p className={styles.note}>{t("No invoices yet. Deposit, progress or final: clients pay online from their link.")}</p>;
  return (
    <RelatedList label={t("Invoices")}>
      {invoices.map((inv) => (
        <RelatedRow
          key={inv.id}
          to={`/invoices/${inv.id}`}
          lead={<span className="rel-icon"><Icon name="invoice" size={15} /></span>}
          title={t("Invoice #{number}", { number: inv.number ?? "" })}
          detail={inv.kind !== "standard" ? (invoiceKindText(inv.kind) ?? inv.kind) : undefined}
          end={<><EntityStatus kind="invoice" status={inv.status} /><b>{formatMoneyCents(inv.total)}</b></>}
        />
      ))}
    </RelatedList>
  );
}

export function RoofSchedule({ quote, extras, invoices, canSell, current, withActions = true, refresh }: {
  quote: EstimateQuote;
  extras: RoofProjectExtras;
  /** The job's invoices, for whether the deposit's been billed (undefined until they load). */
  invoices: FlowInvoice[] | undefined;
  canSell: boolean;
  /** Its next step is this section's green button (the page's band has it otherwise). */
  current?: boolean;
  /** Its buttons: left off where the page's band has them. */
  withActions?: boolean;
  refresh: () => void;
}) {
  const { job, canDeposit, convert, bill, depositLabel: label } = useScheduleActions(quote, extras, invoices, refresh);
  const depositButton = canDeposit && (
    <Button icon="invoice" loading={bill.isPending} disabled={convert.isPending} onClick={() => bill.mutate()}>
      {label}
    </Button>
  );

  if (job) {
    return (
      <div className={styles.stepBody}>
        <RelatedList label={t("The job")}>
          <RelatedRow to={`/jobs/${job.id}`} lead={<span className="rel-icon"><Icon name="job" size={15} /></span>} title={t("Job #{number}", { number: job.number })} end={<EntityStatus kind="job" status={job.status} />} />
        </RelatedList>
        {withActions && (
          <div className={styles.actions}>
            <Link className={current ? "btn btn-primary" : "btn"} to={`/jobs/${job.id}`}><Icon name="calendar" size={16} />{t("Schedule the visits")}</Link>
            {depositButton}
          </div>
        )}
        <p className={styles.note}>{t("Put it on a crew's day; the crew app shows them the scope, checklist and photos.")}</p>
      </div>
    );
  }
  if (!canSell) return <p className={styles.note}>{t("The office turns it into a job once it's signed.")}</p>;
  if (SIGNED.includes(quote.status)) {
    return (
      <div className={styles.stepBody}>
        <p className={styles.stepLead}>{t("Turn the signed estimate into a job.")} {jobLinesText(quote)}</p>
        <div className={styles.actions}>
          <Button variant={current ? "primary" : undefined} icon="calendar" loading={convert.isPending} disabled={bill.isPending} onClick={() => convert.mutate()}>{t("Schedule the job")}</Button>
          {depositButton}
        </div>
      </div>
    );
  }
  const early = quote.lines.length > 0 && OPEN.includes(quote.status);
  if (!early) return <p className={styles.note}>{t("After it's signed, the estimate becomes the crew's job.")}</p>;
  // An estimate with options becomes the job of the one they chose, so that's marked first (the quote's Mark approved asks which).
  if (quote.options.length) {
    return (
      <p className={styles.note}>
        <T
          text="Usually after it's signed. If {client} said yes another way, <link>mark it approved on the quote</link> with the option they chose, then make the job here."
          client={quote.client?.display_name ?? t("the client")}
          link={(inner) => <Link to={`/quotes/${quote.id}`}>{inner}</Link>}
        />
      </p>
    );
  }
  return (
    <div className={styles.stepBody}>
      <p className={styles.note}>{t("Usually after it's signed. If {client} said yes another way, you can make the job now.", { client: quote.client?.display_name ?? t("the client") })}</p>
      <div className={styles.actions}>
        <Button size="sm" icon="job" loading={convert.isPending} onClick={() => convert.mutate()}>{t("Create the job")}</Button>
      </div>
    </div>
  );
}
