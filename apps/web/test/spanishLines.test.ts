/**
 * The lines the database writes on an invoice or a quote, as a Spanish client reads them: on the
 * printed document (and so the server's PDF), and on the Client Hub. The business's own lines stay
 * exactly as typed. English is held word for word by englishLines.test.ts.
 */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, describe, expect, it } from "vitest";
import { invoiceDocument as buildInvoice, quoteDocument as buildQuote, type DocumentInvoice, type DocumentQuote, type DocumentQuoteLine } from "../src/features/documents/build";
import { invoiceKickText } from "../src/features/hub/document";

afterEach(() => {
  setLanguageChoice(false);
  setLocale("en");
});

const invoice = (subject: string, lines: Array<{ name: string; description: string | null }>): DocumentInvoice =>
  ({
    number: 77, issued_on: "2026-12-14", due_on: "2026-12-31", subject, notes: null,
    subtotal: 1000, discount_amount: 0, tax_amount: 0, tax_rate: 0, total: 1000, retainage_amount: 0, amount_paid: 0, balance_due: 1000, promo: null,
    client: { display_name: "Dana Whitfield" },
    lines: lines.map((l, i) => ({ ...l, quantity: 1, unit: "ea", unit_price: 10, sort: i })),
    payments: [],
  }) as unknown as DocumentInvoice;

describe("the lines the database writes, for a Spanish client", () => {
  installSpanish();

  it("prints an invoice's title and its written lines in Spanish, and the business's own words as typed", () => {
    setLanguageChoice(true);
    const doc = buildInvoice(
      invoice("Weekly mowing (December 2026)", [
        { name: "Weekly mowing", description: "Visit on Dec 14, 2026" },
        { name: "Mulch", description: "Extra work, visit on Dec 14, 2026\nTwo extra beds" },
        { name: "Late fee", description: "The invoice was due December 4, 2026" },
        { name: "Edging", description: "Front walk only" },
      ]),
      { timeZone: "America/New_York", locale: "es" },
    );
    expect(doc.title).toBe("Weekly mowing (diciembre de 2026)");
    expect(doc.lines.map((l) => [l.name, l.description])).toEqual([
      ["Weekly mowing", "Visita del 14 de dic de 2026"],
      ["Mulch", "Trabajo adicional, visita del 14 de dic de 2026\nTwo extra beds"],
      ["Recargo por pago tardío", "La factura vencía el 4 de diciembre de 2026"],
      ["Edging", "Front walk only"],
    ]);
  });

  it("prints a price set on site in Spanish on a quote", () => {
    setLanguageChoice(true);
    const lines = [
      { id: "a", name: "Tear-off and new shingles", description: null, quantity: 1, unit: "ea", unit_price: 9000, sort: 0, option_id: null },
      { id: "b", name: "Price adjustment", description: null, quantity: 1, unit: "ea", unit_price: -400, sort: 1, option_id: null, kind: "site_adjustment" },
    ] as unknown as DocumentQuoteLine[];
    const quote = { number: 12, title: "New roof", subtotal: 8600, discount_amount: 0, tax_amount: 0, total: 8600, client: { display_name: "Dana" } } as unknown as DocumentQuote;
    expect(buildQuote(quote, lines, { locale: "es" }).lines.map((l) => l.name)).toEqual(["Tear-off and new shingles", "Ajuste de precio"]);
  });

  it("names a deposit's invoice in Spanish on the client's home", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(invoiceKickText({ number: 12, subject: "Deposit: Smith driveway" })).toContain("Anticipo: Smith driveway");
    // The page is put back in English when the choice is off (lib/i18n useClientLocale), and the title with it.
    setLanguageChoice(false);
    setLocale("en");
    expect(invoiceKickText({ number: 12, subject: "Deposit: Smith driveway" })).toBe("Deposit: Smith driveway · Invoice #12");
  });
});
