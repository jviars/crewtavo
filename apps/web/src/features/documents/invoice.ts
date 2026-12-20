/**
 * An invoice as a document (types.ts): what was billed, what's been paid and refunded, what's left,
 * and what prints after its notes. Plain functions with nothing from the browser (no `@/` imports),
 * so the PDF the server attaches to an invoice's email (apps/api/src/services/invoicePaper.ts) is
 * the invoice the office and the Client Hub print. build.ts re-exports it, with the business's
 * country from the session.
 */
import { lateFeeNotice, type LateFee } from "@crewtavo/core/billing";
import type { ClientChecklist } from "@crewtavo/core/forms";
import { translator, type Locale, type Translate } from "@crewtavo/core/i18n";
import { translateLine } from "@crewtavo/core/i18n/patterns";
import type { Amount } from "@crewtavo/core/money";
import { localDate } from "@crewtavo/core/time";
import { contractTable, escapeHtml } from "../../lib/html";
import { documentLines, exemption, fieldFacts, promoDiscountLabel, rateOf, spokenLines, type DocumentQuoteLine } from "./lines";
import type { DocumentContract, DocumentData, DocumentSection } from "./types";
import { shortDate } from "./words";

/** Fixed words in English, for callers with no language of their own. */
const EN = translator("en");

/** The invoice fields a document reads: the staff app's invoice row and the Client Hub's both fit. */
export interface DocumentInvoice {
  number: number | null;
  issued_on: string;
  due_on: string | null;
  subject: string | null;
  notes: string | null;
  subtotal: Amount;
  discount_amount: Amount;
  /** Referral credits: what the invoice takes of them (credit_amount), each with its note. */
  credit_amount?: Amount;
  credits?: ReadonlyArray<{ amount: Amount; note: string }> | null;
  /** The rate its tax was worked out at, for "VAT (20%)" in the totals; left out (older servers), the tax's name alone. */
  tax_rate?: Amount;
  tax_amount: Amount;
  total: Amount;
  retainage_amount: Amount;
  balance_due: Amount;
  promo?: { code?: string | null } | null;
  /** tax_exempt prints "Tax exempt" in the totals, with tax_exempt_note. */
  client?: { display_name: string; tax_exempt?: boolean | null; tax_exempt_note?: string | null } | null;
  /** An invoice offers no options: every line is on it. */
  lines: ReadonlyArray<Omit<DocumentQuoteLine, "option_id">>;
  payments: ReadonlyArray<{ amount: Amount; received_at: string }>;
  /** The invoice's custom fields marked to print, in the strip with its subject. */
  pdf_fields?: ReadonlyArray<{ label: string; text: string }>;
  /** The checklists shown to the client on the visits it bills, printed after its contract (the Client Hub sends them). */
  checklists?: readonly ClientChecklist[];
}

/** A checklist answer in the document's language: fixed yes/no and signature words translate, while typed answers stay as typed. */
export function checklistAnswerText(answer: { text: string; type?: string }, t: Translate): string {
  if (answer.type === "check" || (!answer.type && (answer.text === "Yes" || answer.text === "No"))) {
    return answer.text === "Yes" ? t("Yes") : answer.text === "No" ? t("No") : answer.text;
  }
  if (answer.type === "signature" && answer.text === "Signed") return t("Signed");
  return answer.text;
}

/**
 * Each checklist as a section of its own: its name and visit day (written as the business's country
 * writes dates), then a row for each answer. Its rows go with it as blocks too, as contractBlocks
 * reads its table in a browser, so a PDF the server makes (which reads no HTML) prints them as rows.
 */
export const checklistSections = (checklists: readonly ClientChecklist[] = [], t: Translate = EN, country: string | null = null): DocumentSection[] =>
  checklists.map((c, i) => {
    const rows = c.answers.map((a) => [escapeHtml(a.label), escapeHtml(checklistAnswerText(a, t)).replace(/\n/g, "<br>")] as const);
    return {
      id: `checklist-${i}`,
      title: c.visit_on ? `${c.name} · ${shortDate(c.visit_on, undefined, country, t.locale)}` : c.name,
      html: `<table><tbody>${rows.map(([label, answer]) => `<tr><td>${label}</td><td>${answer}</td></tr>`).join("")}</tbody></table>`,
      blocks: contractTable(rows.map((cells) => ({ thead: false, cells: cells.map((html) => ({ tag: "td" as const, html, colSpan: 1, rowSpan: 1 })) })), 1),
      place: "terms",
      initials: false,
    };
  });

/** A referral credit's note in the document's language: the server's fixed shapes translate; anything else is as it came. */
export function creditNoteLabel(note: string, t: Translate): string {
  if (note === "Referral credit") return t("Referral credit");
  const friend = /^Referral credit: thanks for referring (.+)$/.exec(note);
  return friend ? t("Referral credit: thanks for referring {friend}", { friend: friend[1]! }) : note;
}

/**
 * Each credit as much of it as the invoice takes, in the order they went on, so they add up to
 * credit_amount. A void invoice keeps the credit it was sent with after the credits are given
 * back, so what no credit accounts for is one "Referral credit" line.
 */
function invoiceCredits(credits: ReadonlyArray<{ amount: Amount; note: string }>, total: number, t: Translate) {
  let left = Math.round(total * 100);
  const lines: Array<{ label: string; amount: number }> = [];
  for (const c of credits) {
    const cents = Math.min(Math.round(Number(c.amount) * 100), left);
    if (cents <= 0) break;
    lines.push({ label: creditNoteLabel(c.note, t), amount: cents / 100 });
    left -= cents;
  }
  if (left > 0) lines.push({ label: t("Referral credit"), amount: left / 100 });
  return lines;
}

/**
 * An invoice as its template document: what was billed, what's been paid and refunded (on the
 * business's calendar, `timeZone`), and what's left, with its contract sections after its notes.
 * `lateFeeNote` (core lateFeeNotice, where a late fee could still go on it) is printed as the last
 * paragraph of its notes, so the client is told about the fee before one is added. Its dates are
 * written as the business's `country` writes them.
 */
export function invoiceDocument(inv: DocumentInvoice, extras: { timeZone: string; country: string | null; contract?: DocumentContract | null; lateFeeNote?: string | null; locale?: Locale | null }): DocumentData {
  const t = translator(extras.locale);
  const day = (at: string) => shortDate(localDate(new Date(at), extras.timeZone), undefined, extras.country, t.locale);
  // Printed as deductions from the total ("−$500.00"); a refund's negative amount adds back. A
  // payment that was only a tip doesn't change what's owed, so it isn't among them.
  const payments = inv.payments
    .filter((p) => Number(p.amount) !== 0)
    .map((p) => ({ label: Number(p.amount) > 0 ? t("Paid {date}", { date: day(p.received_at) }) : t("Refunded {date}", { date: day(p.received_at) }), amount: Number(p.amount) }));
  if (Number(inv.retainage_amount) > 0) payments.unshift({ label: t("Retainage (billed later)"), amount: Number(inv.retainage_amount) });
  const discount = Math.min(Number(inv.discount_amount), Math.max(Number(inv.subtotal), 0));
  return {
    kind: "invoice",
    ...(inv.credits?.length || Number(inv.credit_amount ?? 0) > 0 ? { credits: invoiceCredits(inv.credits ?? [], Number(inv.credit_amount ?? 0), t) } : {}),
    number: inv.number,
    locale: t.locale,
    date: inv.issued_on,
    dueOn: inv.due_on,
    title: translateLine(t.locale, inv.subject),
    ...(inv.pdf_fields?.length ? { facts: fieldFacts(inv.pdf_fields) } : {}),
    client: { name: inv.client?.display_name ?? "", lines: [] },
    lines: spokenLines(documentLines(inv.lines.map((l) => ({ ...l, option_id: null }))), t),
    subtotal: Number(inv.subtotal),
    discount,
    discountLabel: discount > 0 && inv.promo?.code ? promoDiscountLabel(inv.promo.code, null, t) : undefined,
    tax: Number(inv.tax_amount),
    ...rateOf(inv.tax_rate),
    ...exemption(inv.client, inv.tax_amount),
    total: Number(inv.total),
    payments,
    balanceDue: Number(inv.balance_due),
    notes: [inv.notes?.trim(), extras.lateFeeNote?.trim()].filter(Boolean).join("\n\n") || null,
    ...(extras.contract || inv.checklists?.length ? { contract: { sections: [...(extras.contract?.sections ?? []), ...checklistSections(inv.checklists, t, extras.country)] } } : {}),
  };
}

/**
 * The client's copy of an invoice: the Client Hub's printout (features/hub/document.ts) and the PDF
 * on the invoice's email (apps/api/src/services/invoicePaper.ts), from what the Hub's page is sent.
 * Written off, nothing is left to ask the client for; its contract prints after its notes; and where
 * a late fee could still go on it, the notice says so, with the fee in `money` (the business's
 * currency).
 */
export function clientInvoiceDocument(
  invoice: DocumentInvoice & { status: string },
  extras: { timeZone: string; country: string | null; locale: Locale | null | undefined; contract: DocumentContract | null; lateFee: LateFee | null | undefined; money: (amount: number) => string },
): DocumentData {
  const t = translator(extras.locale);
  const billed = invoice.status === "written_off" ? { ...invoice, balance_due: 0 } : invoice;
  return invoiceDocument(billed, { timeZone: extras.timeZone, country: extras.country, locale: t.locale, contract: extras.contract, lateFeeNote: extras.lateFee ? lateFeeNotice(extras.lateFee, extras.money, t) : null });
}

