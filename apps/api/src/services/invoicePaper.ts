/**
 * An invoice as a PDF, made on the server for the email that sends it, when the business attaches
 * one (Settings → Company, core attachesInvoicePdf; services/sales.ts deliver): the client can keep
 * or print it without opening the link. It's the copy the client's Client Hub page prints
 * (routes/public.ts, apps/web features/hub/document.ts): the same columns (HUB_INVOICE_COLUMNS),
 * its contract filled in, the custom fields marked to print and the checklists shown to clients,
 * and the late-fee notice, drawn by the same builder (apps/web features/documents/invoice.ts) on
 * the business's template, in the client's language.
 *
 * Read with the server's key, each read limited to the business the invoice is sent from.
 */
import { lateFeeCouldApply, lateFeeSettings } from "@crewtavo/core/billing";
import { formatter } from "@crewtavo/core/format";
import type { Translate } from "@crewtavo/core/i18n";
import { clientInvoiceDocument } from "../../../web/src/features/documents/invoice";
import type { DocumentData } from "../../../web/src/features/documents/types";
import type { Env } from "../env";
import { hubPayment } from "../integrations/stripe";
import { must } from "../lib/http";
import type { EmailAttachment } from "../lib/smtp";
import { adminClient } from "../lib/supabase";
import { contractPieces } from "../pdf/contractPieces";
import { invoiceContract, invoiceFill, invoiceInput } from "./contracts";
import { documentBusiness } from "./documentBusiness";
import { documentPdf, tooMuchToDraw, tooMuchToRead } from "./documentPdf";
import { HUB_INVOICE_COLUMNS, hubFields, invoiceChecklists } from "./hubRecords";

/** An invoice too long for its PDF (PDF_LIMITS): far longer than any real one. */
export class TooLongToPrint extends Error {
  constructor() {
    super("The invoice is too long to make into a PDF.");
  }
}

/**
 * The invoice as its client's copy prints, and the business's letterhead and template for it: what
 * documentPdf draws. A draft is printed as it will be once it's sent (the late fee it could carry
 * is said, as the Client Hub says it).
 */
export async function invoicePaper(env: Env, companyId: string, invoiceId: string, t: Translate) {
  const admin = adminClient(env);
  const [business, found] = await Promise.all([documentBusiness(env, companyId), admin.from("invoices").select(HUB_INVOICE_COLUMNS).eq("company_id", companyId).eq("id", invoiceId).maybeSingle()]);
  const invoice = must(found, "Invoice not found.");
  const { row, company, country, template } = business;
  const [online, fields, checklists, fill] = await Promise.all([
    hubPayment(env, admin, companyId, invoice.id),
    hubFields(admin, companyId, "invoice", invoice.custom_fields, row.country),
    invoiceChecklists(admin, companyId, invoice),
    invoiceFill(admin, companyId, invoice.job?.quote),
  ]);
  // The template's terms and invoice sections, filled in with the invoice's facts, as the Hub's.
  const contract = await invoiceContract(admin, companyId, template, invoiceInput(invoice, invoice.client, invoice.job?.property ?? null, row, template, fill));
  const fee = lateFeeSettings({ late_fee: (row.settings as { late_fee?: unknown } | null)?.late_fee });
  const timeZone = row.timezone || "UTC";
  const currency = row.currency || "USD";
  const lines = [...invoice.lines].sort((a, b) => a.sort - b.sort);
  const client = invoice.client ? { display_name: invoice.client.display_name, tax_exempt: invoice.client.tax_exempt, tax_exempt_note: invoice.client.tax_exempt_note } : null;
  const data: DocumentData = clientInvoiceDocument(
    { ...invoice, lines, client, pdf_fields: fields.pdf_fields, checklists },
    {
      timeZone,
      country,
      locale: t.locale,
      // As the Hub prints it (hubInvoiceContract): its sections after the notes, none to initial.
      // Read into the paragraphs, items and rows it prints in here, as a page reads it before it sends one to print.
      contract: { sections: contract.sections.map((s) => ({ id: s.id, title: s.title, html: s.body, blocks: contractPieces(s.body), place: s.place, initials: false })) },
      lateFee: lateFeeCouldApply(invoice, fee, online.imported) ? fee : null,
      money: (amount) => formatter(t.locale, { currency, country }).moneyCents(amount),
    },
  );
  // Its terms are the filled-in ones (build.ts contractTemplate).
  return { template: { ...template, terms: contract.terms }, company, data, currency, timeZone };
}

/**
 * The invoice's PDF, as an email attachment named as the client reads it ("Invoice 1042.pdf").
 * Throws TooLongToPrint, and Busy or TookTooLong as documentPdf does.
 */
export async function invoicePdf(env: Env, companyId: string, invoiceId: string, t: Translate): Promise<EmailAttachment> {
  const paper = await invoicePaper(env, companyId, invoiceId, t);
  if (tooMuchToRead(paper.data) || tooMuchToDraw(paper.data)) throw new TooLongToPrint();
  const pdf = await documentPdf(env, { companyId, ...paper });
  return { filename: `${t("Invoice")} ${paper.data.number ?? ""}`.trim() + ".pdf", contentType: "application/pdf", content: pdf };
}
