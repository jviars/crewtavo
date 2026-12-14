/**
 * What the job page's Create invoice dialog offers for a job, and which choice it opens on. The
 * database decides the same when the invoice is made (create_invoice_for_job).
 */
import { formatMoneyCents } from "@/lib/format";
import { t } from "@/lib/i18n";

export type InvoiceKind = "standard" | "deposit" | "progress" | "visits" | "retainage";

export interface InvoiceJob {
  id: string;
  contract_total: number;
  /** What the quote asked for up front; 0 when it asked for none. */
  deposit: number;
  /**
   * The job's deposit invoice, once it has one that isn't void: made by hand here, or as the client
   * approved the quote in the Client Hub (hub_deposit_invoice).
   */
  depositInvoice: number | null;
  /** Deposits and progress invoices so far (not void), before tax. */
  billed: number;
  uninvoicedVisits: number;
  kind: string;
  /** A recurring job at a fixed price, whose invoice is its lines once. */
  fixed?: boolean;
  /**
   * A job billed by the visit (core billsByVisit), the only kind Completed visits is for: on any
   * other it would bill the whole job once for each visit, and the database refuses it.
   */
  byVisit: boolean;
  retainageHeld: number;
  /** A one-off job's final invoice, once it has one that isn't void. */
  finalInvoice: number | null;
}

export interface InvoiceChoice {
  kind: InvoiceKind;
  title: string;
  body: string;
}

/** The choice the dialog opens on: what the job is most likely to need next. */
export function firstInvoiceKind(job: InvoiceJob): InvoiceKind {
  if (job.kind === "recurring") return job.byVisit ? "visits" : "standard";
  if (!job.finalInvoice) return "standard";
  return job.retainageHeld > 0.005 ? "retainage" : "progress";
}

/**
 * The amount a choice's field starts with: the deposit the quote asked for, until it's been
 * invoiced (a second one is never filled in for them). Empty for everything else.
 */
export const startingAmount = (job: InvoiceJob, kind: InvoiceKind) => (kind === "deposit" && job.deposit && !job.depositInvoice ? String(job.deposit) : "");

/** The choices shown, in order. */
export function invoiceChoices(job: InvoiceJob): InvoiceChoice[] {
  const visits = job.uninvoicedVisits;
  const all: Array<InvoiceChoice & { hidden?: boolean }> = [
    {
      kind: "standard",
      title: job.fixed ? t("The job's price") : t("Final invoice"),
      body: job.fixed ? t("All the job's line items, once.")
        : job.finalInvoice ? t("Already created: invoice #{number}. Void it to bill the job again.", { number: job.finalInvoice })
          : job.billed ? t("All line items, less {amount} already billed as deposits or progress.", { amount: formatMoneyCents(job.billed) })
            : t("All the job's line items."),
    },
    {
      kind: "visits",
      title: t("Completed visits"),
      body: visits ? t.plural(visits, { one: "{count} completed visit isn't invoiced yet.", other: "{count} completed visits aren't invoiced yet." }) : t("No completed visits are waiting to be invoiced."),
      hidden: !job.byVisit || (job.kind !== "recurring" && !visits),
    },
    {
      kind: "deposit",
      title: t("Deposit"),
      body: job.depositInvoice ? t("Deposit already invoiced (#{number}). Enter an amount only to bill another.", { number: job.depositInvoice })
        : job.deposit ? t("The quote asked for {amount}.", { amount: formatMoneyCents(job.deposit) })
          : t("Bill an amount up front."),
    },
    { kind: "progress", title: t("Progress payment"), body: t("Bill part of the contract now (a pay application)."), hidden: Boolean(job.finalInvoice) },
    { kind: "retainage", title: t("Retainage"), body: t("Bill the {amount} held back on earlier invoices.", { amount: formatMoneyCents(job.retainageHeld) }), hidden: !(job.retainageHeld > 0.005) },
  ];
  return all.filter((c) => !c.hidden).map(({ kind, title, body }) => ({ kind, title, body }));
}
