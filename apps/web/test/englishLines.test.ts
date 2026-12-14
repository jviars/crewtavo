/**
 * The lines the database writes on an invoice or a quote ("Deposit for …", "Visit on Dec 14, 2026",
 * "Less deposit (invoice #12)"), as a client's document prints them in English: word for word, with
 * nobody choosing a language, and with a client whose language is Spanish while nobody may choose
 * one. Written before those lines had Spanish, so English can't change with it.
 */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, describe, expect, it } from "vitest";
import { invoiceDocument as buildInvoice, quoteDocument as buildQuote, type DocumentInvoice, type DocumentQuote, type DocumentQuoteLine } from "../src/features/documents/build";
import { invoiceDocument, type InvoiceView } from "../src/features/hub/document";

/** Every name and description the database writes on an invoice's lines, as it writes them. */
export const SYSTEM_LINES: Array<{ name: string; description: string | null }> = [
  { name: "Deposit for Smith driveway: phase 2", description: null },
  { name: "Retainage release: Smith driveway: phase 2", description: "Amount held back on earlier invoices for this job" },
  { name: "Deposit for Smith driveway: phase 2", description: "Part of the $12,400.00 total, tax included" },
  { name: "Deposit for Smith driveway: phase 2", description: "Part of the $12,400.00 total" },
  { name: "Progress billing: Smith driveway: phase 2", description: "40.0% of the $12,400.00 contract" },
  { name: "Progress billing: Smith driveway: phase 2", description: "Taxed part of 40.0% of the $12,400.00 contract" },
  { name: "Progress billing: Smith driveway: phase 2", description: "Untaxed part of 40.0% of the $12,400.00 contract" },
  { name: "Weekly mowing", description: "Visit on Dec 14, 2026" },
  { name: "Visit on Dec 14, 2026: gate was locked", description: null },
  { name: "Visit on Dec 14, 2026", description: null },
  { name: "Mulch", description: "Extra work, visit on Dec 14, 2026\nTwo extra beds by the porch" },
  { name: "Mulch", description: "Extra work, visit on Dec 14, 2026" },
  { name: "Less deposit (invoice #12)", description: null },
  { name: "Less progress billing (invoice #13)", description: "Taxed part" },
  { name: "Less progress billing (invoice #13)", description: "Untaxed part" },
  { name: "Less On approval (invoice #14)", description: null },
  { name: "Late fee", description: "The invoice was due December 14, 2026" },
  { name: "Minimum charge", description: "Brings the invoice up to our minimum" },
  { name: "Membership, billed monthly", description: null },
  { name: "Membership, 12 months", description: null },
  { name: "Promo code SPRING25", description: null },
  { name: "Discount", description: null },
  { name: "Change order discount", description: null },
];

/** Titles the database gives an invoice. */
export const SYSTEM_TITLES = ["Deposit: Smith driveway: phase 2", "Smith driveway: phase 2 (completed visits)", "Retainage: Smith driveway: phase 2", "Weekly mowing (December 2026)"];

const invoice = (subject: string): DocumentInvoice =>
  ({
    number: 77, issued_on: "2026-12-14", due_on: "2026-12-31", subject, notes: null,
    subtotal: 1000, discount_amount: 0, tax_amount: 0, tax_rate: 0, total: 1000, retainage_amount: 0, amount_paid: 0, balance_due: 1000, promo: null,
    client: { display_name: "Dana Whitfield" },
    lines: SYSTEM_LINES.map((l, i) => ({ ...l, quantity: 1, unit: "ea", unit_price: 10, sort: i })),
    payments: [],
  }) as unknown as DocumentInvoice;

afterEach(() => {
  setLanguageChoice(false);
  setLocale("en");
});

describe("the lines the database writes, in English", () => {
  installSpanish();

  for (const [who, locale] of [["nobody choosing a language", null], ["a Spanish client while nobody may choose one", "es"]] as const) {
    it(`prints every invoice line and title word for word, for ${who}`, () => {
      for (const title of SYSTEM_TITLES) {
        const doc = buildInvoice(invoice(title), { timeZone: "America/New_York", locale });
        expect(doc.title).toBe(title);
        expect(doc.lines.map((l) => [l.name, l.description])).toEqual(SYSTEM_LINES.map((l) => [l.name, l.description]));
      }
    });

    it(`prints a price set on site as the quote has it, for ${who}`, () => {
      const lines = [
        { id: "a", name: "Tear-off and new shingles", description: null, quantity: 1, unit: "ea", unit_price: 9000, sort: 0, option_id: null },
        { id: "b", name: "Price adjustment", description: null, quantity: 1, unit: "ea", unit_price: -400, sort: 1, option_id: null, kind: "site_adjustment" },
      ] as unknown as DocumentQuoteLine[];
      const quote = { number: 12, title: "New roof", subtotal: 8600, discount_amount: 0, tax_amount: 0, total: 8600, client: { display_name: "Dana" } } as unknown as DocumentQuote;
      expect(buildQuote(quote, lines, { locale }).lines.map((l) => l.name)).toEqual(["Tear-off and new shingles", "Price adjustment"]);
    });
  }

  it("shows them the same on the Client Hub's invoice for a Spanish client while nobody may choose a language", () => {
    setLocale("es");
    const view = {
      kind: "invoice", home: null, can_pay: true, tips: false,
      company: { name: "Acme", phone: null, email: null, website: null, timezone: "America/New_York", branding: {}, logo: null, address: [] },
      invoice: { id: "i1", status: "sent", ...invoice("Deposit: Smith driveway: phase 2") },
    } as unknown as InvoiceView;
    const doc = invoiceDocument(view);
    expect(doc.title).toBe("Deposit: Smith driveway: phase 2");
    expect(doc.lines.map((l) => l.name)).toEqual(SYSTEM_LINES.map((l) => l.name));
  });
});
