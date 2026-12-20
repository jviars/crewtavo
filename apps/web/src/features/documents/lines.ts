/**
 * The lines a quote or an invoice prints, and the words of their totals: which lines count, the
 * tax's rate, a tax-exempt client, custom fields in the strip and a promo code's discount. Plain
 * functions with nothing from the browser (no `@/` imports), so the server prints an invoice the
 * same way (invoice.ts, for the PDF on an invoice's email). build.ts re-exports what others use.
 */
import type { Translate } from "@crewtavo/core/i18n";
import { translateLine } from "@crewtavo/core/i18n/patterns";
import { countsOn, lineTotal, regularPrice, toCents, type Amount } from "@crewtavo/core/money";
import type { DocumentLine } from "./types";

/** The client as the totals read them: whether they're tax exempt, and their certificate number or note. */
type TaxedClient = { tax_exempt?: boolean | null; tax_exempt_note?: string | null } | null | undefined;

/** The rate the tax was worked out at, when it's known: "VAT (20%)" in the totals. */
export const rateOf = (rate: Amount) => (rate === null || rate === undefined || String(rate).trim() === "" ? {} : { taxRate: Number(rate) });

/** "Tax exempt" in the totals, for a tax-exempt client charged no tax (with their certificate number or note). */
export const exemption = (client: TaxedClient, tax: Amount) => (client?.tax_exempt && Number(tax ?? 0) === 0 ? { taxExempt: client.tax_exempt_note?.trim() || "" } : {});

/** Custom fields as the strip prints them: "Permit number: P-1042". */
export const fieldFacts = (fields: ReadonlyArray<{ label: string; text: string }> | undefined) => (fields ?? []).map((f) => `${f.label}: ${f.text}`);

export interface DocumentQuoteLine {
  name: string;
  description?: string | null;
  quantity: Amount;
  unit: string;
  unit_price: Amount;
  /** Its regular price, when it's sold for less (core regularPrice). */
  list_price?: Amount;
  optional?: boolean | null;
  selected?: boolean | null;
  /**
   * The option it's on; null for a line on every option (and every line of a quote without options).
   * Required, so a screen that forgets to load it doesn't print every option's lines as shared.
   */
  option_id: string | null;
  sort?: number | null;
  /** site_adjustment for a price set on site (core isSiteAdjustment). */
  kind?: string | null;
  service_id?: string | null;
  formula?: string | null;
  /** Printed as the line's mark (DocumentLine.mark), for a screen that shows which line just changed. */
  mark?: string;
}

/**
 * Whether a line counts while `shownOptionId` is the option shown: it's shared or on that option,
 * and it isn't an add-on the customer left off (core countsOn). Lines of a quote without options
 * all count but those add-ons.
 */
export const countedLine = (l: { option_id?: string | null; optional?: boolean | null; selected?: boolean | null }, shownOptionId: string | null = null) => countsOn(l, shownOptionId);

/** A price set on site, as a line prints it. */
const siteLine = (l: DocumentQuoteLine) => l.kind === "site_adjustment";

/**
 * A quote's lines as printed: the ones that count with that option shown (none for a quote without
 * options), in order. A price set on site prints as a normal line; one set below the estimate on an
 * option is booked as two lines, the taxed part and the untaxed (core siteAdjustmentLines), and
 * prints as the one price adjustment it is.
 */
export function documentLines(lines: readonly DocumentQuoteLine[], shownOptionId: string | null = null): DocumentLine[] {
  const counted = lines
    .map((line, i) => ({ line, i }))
    .filter(({ line }) => countedLine(line, shownOptionId))
    .sort((a, b) => (a.line.sort ?? 0) - (b.line.sort ?? 0) || a.i - b.i)
    .map(({ line }) => line);
  const printed: DocumentLine[] = [];
  counted.forEach((line, i) => {
    const total = lineTotal(line.quantity, line.unit_price);
    const last = printed.at(-1);
    if (last && siteLine(line) && siteLine(counted[i - 1]!)) {
      const sum = (toCents(last.total) + toCents(total)) / 100;
      Object.assign(last, { unit_price: sum, total: sum, description: last.description ?? (line.description?.trim() || null) });
      return;
    }
    const regular = regularPrice(line);
    printed.push({ name: line.name, description: line.description?.trim() || null, quantity: Number(line.quantity ?? 0), unit: line.unit, unit_price: Number(line.unit_price ?? 0), total, ...(regular !== null ? { list_price: regular } : {}), ...(line.mark ? { mark: line.mark } : {}) });
  });
  return printed;
}

/**
 * Lines as the reader reads them: a name or description the database wrote ("Deposit for …", "Visit
 * on Dec 14, 2026") in their language (core translateLine); the business's own words as typed. The
 * same lines, untouched, in English.
 */
export function spokenLines(lines: DocumentLine[], t: Translate): DocumentLine[] {
  if (t.locale === "en") return lines;
  return lines.map((l) => ({ ...l, name: translateLine(t.locale, l.name), description: translateLine(t.locale, l.description) }));
}

/** The discount's label in the totals: the promo's code, with its rule as part of the same whole line. */
export const promoDiscountLabel = (code: string, everyVisit: boolean | null | undefined, t: Translate) =>
  everyVisit == null ? t("Promo code {code}", { code }) : everyVisit ? t("Promo code {code} · off every visit", { code }) : t("Promo code {code} · one-time discount", { code });
