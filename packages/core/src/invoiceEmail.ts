/**
 * A business's own invoice email (Settings → Company → Invoice email, settings.invoice_email): the
 * subject and the whole message, with fields from the invoice in them ({{items}}, {{total}}). The
 * send dialog fills the fields in with the invoice's own details, and the person can still change
 * the words before it goes; the server puts each person's own link where {{link}} is
 * (services/sales.ts deliver). Not set, an invoice goes with the email Crewtavo has always written,
 * in the client's own language.
 */
import { andList } from "./andList";
import { greetingName, renderTemplate } from "./automations";
import { msg, type Translate } from "./i18n";

export interface InvoiceEmail {
  subject: string;
  body: string;
}

export const INVOICE_EMAIL_SUBJECT_MAX = 200;
/** Room left for the invoice's own details in the 4,000 characters a message may be once they're in. */
export const INVOICE_EMAIL_BODY_MAX = 2000;

/** The fields a business can put in its invoice email, in the order they're offered. */
export const INVOICE_EMAIL_FIELDS: ReadonlyArray<{ token: string; label: string }> = [
  { token: "client.first_name", label: msg("Client first name") },
  { token: "client.name", label: msg("Client name") },
  { token: "company.name", label: msg("Your company") },
  { token: "company.phone", label: msg("Your phone") },
  { token: "number", label: msg("Invoice number") },
  { token: "items", label: msg("Line items") },
  { token: "total", label: msg("Total") },
  { token: "balance", label: msg("Balance due") },
  { token: "due_date", label: msg("Due date") },
  { token: "link", label: msg("Client Hub link") },
];

/** The business's own invoice email, or null for Crewtavo's usual one. */
export function invoiceEmail(settings: unknown): InvoiceEmail | null {
  const own = (settings as { invoice_email?: unknown } | null)?.invoice_email as Partial<InvoiceEmail> | null | undefined;
  if (!own || typeof own.body !== "string" || !own.body.trim()) return null;
  return { subject: typeof own.subject === "string" ? own.subject : "", body: own.body };
}

/** What a business's own invoice email starts as, in the language of whoever's writing it. */
export function starterInvoiceEmail(t: Translate): InvoiceEmail {
  return {
    subject: t("{label} from {company}", { label: t("Invoice #{number}", { number: "{{number}}" }), company: "{{company.name}}" }),
    body: [
      t("Hi {name},", { name: "{{client.first_name}}" }),
      t("We just finished {items}. Thank you for choosing {company}! Your total is {total}. Here's your invoice:", { items: "{{items}}", company: "{{company.name}}", total: "{{total}}" }),
      "{{link}}",
      "{{company.name}}\n{{company.phone}}",
    ].join("\n\n"),
  };
}

/** One line of an invoice, as much of it as the email reads. */
export interface InvoiceEmailLine {
  name: string | null;
  /** A line Crewtavo adds itself (a minimum charge, a late fee): not work done. */
  kind?: string | null;
  unit_price?: number | string | null;
  sort?: number | null;
}

/** "Drain cleaning and Water heater", the work on the invoice: each name once, in the invoice's order, without its discounts or the lines Crewtavo adds itself. */
export function itemNames(lines: readonly InvoiceEmailLine[], t: Translate): string {
  const names = [...lines]
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
    .filter((line) => !line.kind && Number(line.unit_price ?? 0) >= 0)
    .map((line) => (line.name ?? "").trim().replace(/\s+/g, " "))
    .filter(Boolean);
  return andList([...new Set(names)], t);
}

/** The invoice's details as they read in its email, written already for the reader (money and dates formatted). */
export interface InvoiceEmailValues {
  clientName: string | null | undefined;
  companyName: string;
  companyPhone?: string | null;
  number: number | string | null | undefined;
  items: string;
  total: string;
  balance: string;
  dueDate: string;
}

/** The email's words with this invoice's details in them: every field but {{link}}, which the server fills in for each person it goes to. */
export function fillInvoiceEmail(text: string, values: InvoiceEmailValues, t: Translate): string {
  return renderTemplate(text, {
    client: { first_name: greetingName(values.clientName, t.locale), name: values.clientName?.trim() || "" },
    company: { name: values.companyName, phone: values.companyPhone ?? "" },
    number: values.number ?? "",
    items: values.items,
    total: values.total,
    balance: values.balance,
    due_date: values.dueDate,
    link: "{{link}}",
  }).replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** The message with this person's link where {{link}} is, or after it when the business took {{link}} out. */
export function withLink(text: string, link: string): string {
  const at = /\{\{\s*link\s*\}\}/gi;
  const filled = text.replace(at, () => link);
  return filled === text ? `${text.trimEnd()}\n\n${link}` : filled;
}
