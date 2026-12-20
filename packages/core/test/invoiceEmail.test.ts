import { afterEach, describe, expect, it } from "vitest";
import { setLanguageChoice, translator } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";
import { fillInvoiceEmail, invoiceEmail, itemNames, starterInvoiceEmail, withLink, type InvoiceEmailValues } from "../src/invoiceEmail";

/** A business's own invoice email: what's saved, its starter, the fields filled in for one invoice, and the link. */

const en = translator("en");
afterEach(() => setLanguageChoice(false));

const values = (over: Partial<InvoiceEmailValues> = {}): InvoiceEmailValues => ({
  clientName: "Pat Lee",
  companyName: "Afternoon Plumbing",
  companyPhone: "540-555-0100",
  number: 1042,
  items: "Drain cleaning and Water heater",
  total: "$450.00",
  balance: "$350.00",
  dueDate: "Dec 15, 2026",
  ...over,
});

describe("the saved invoice email", () => {
  it("is the business's own only once it has a message", () => {
    expect(invoiceEmail({})).toBeNull();
    expect(invoiceEmail(null)).toBeNull();
    expect(invoiceEmail({ invoice_email: null })).toBeNull();
    expect(invoiceEmail({ invoice_email: { subject: "Hi", body: "  " } })).toBeNull();
    expect(invoiceEmail({ invoice_email: { body: "Thanks" } })).toEqual({ subject: "", body: "Thanks" });
    expect(invoiceEmail({ invoice_email: { subject: "Your bill", body: "Thanks" } })).toEqual({ subject: "Your bill", body: "Thanks" });
  });
});

describe("the work an invoice lists", () => {
  it("names each line once, in the invoice's order, leaving out discounts and the lines Crewtavo adds", () => {
    const lines = [
      { name: "Water heater", unit_price: 1200, sort: 2 },
      { name: "Drain  cleaning ", unit_price: 150, sort: 1 },
      { name: "Water heater", unit_price: 40, sort: 3 },
      { name: "Senior discount", unit_price: -20, sort: 4 },
      { name: "Minimum charge", unit_price: 30, sort: 5, kind: "minimum" },
      { name: "Late fee", unit_price: 25, sort: 6, kind: "late_fee" },
      { name: "", unit_price: 5, sort: 7 },
    ];
    expect(itemNames(lines, en)).toBe("Drain cleaning and Water heater");
    expect(itemNames([{ name: "A" }, { name: "B" }, { name: "C" }], en)).toBe("A, B and C");
    expect(itemNames([], en)).toBe("");
  });
});

describe("filling it in for one invoice", () => {
  it("puts the invoice's details in and leaves the link for the server", () => {
    const { subject, body } = starterInvoiceEmail(en);
    expect(fillInvoiceEmail(subject, values(), en)).toBe("Invoice #1042 from Afternoon Plumbing");
    expect(fillInvoiceEmail(body, values(), en)).toBe(
      "Hi Pat,\n\nWe just finished Drain cleaning and Water heater. Thank you for choosing Afternoon Plumbing! Your total is $450.00. Here's your invoice:\n\n{{link}}\n\nAfternoon Plumbing\n540-555-0100",
    );
  });

  it("fills every field, and leaves no gap for one that's empty", () => {
    const text = "{{client.name}} owes {{ balance }} by {{due_date}}.\n\n{{company.name}}\n{{company.phone}}";
    expect(fillInvoiceEmail(text, values(), en)).toBe("Pat Lee owes $350.00 by Dec 15, 2026.\n\nAfternoon Plumbing\n540-555-0100");
    expect(fillInvoiceEmail(text, values({ companyPhone: null }), en)).toBe("Pat Lee owes $350.00 by Dec 15, 2026.\n\nAfternoon Plumbing");
    // A business's name is said in full, and no name at all is "there".
    expect(fillInvoiceEmail("Hi {{client.first_name}},", values({ clientName: "Lee Family Farms LLC" }), en)).toBe("Hi Lee Family Farms LLC,");
    expect(fillInvoiceEmail("Hi {{client.first_name}},", values({ clientName: null }), en)).toBe("Hi there,");
  });

  it("starts in Spanish for someone writing in Spanish", () => {
    installSpanish();
    setLanguageChoice(true);
    const es = translator("es");
    const { subject, body } = starterInvoiceEmail(es);
    expect(subject).toBe("Factura #{{number}} de {{company.name}}");
    expect(body).toContain("{{items}}");
    expect(body).toContain("{{total}}");
    expect(body).toContain("{{link}}");
    expect(body).not.toMatch(/We just finished/);
  });
});

describe("the link", () => {
  it("goes where {{link}} is, every time it's there", () => {
    expect(withLink("Pay here:\n\n{{link}}\n\nThanks", "https://x.example/hub/1")).toBe("Pay here:\n\nhttps://x.example/hub/1\n\nThanks");
    expect(withLink("{{ link }} or {{LINK}}", "L")).toBe("L or L");
    // A link with "$&" in it goes as it is.
    expect(withLink("{{link}}", "https://x.example/?a=$&")).toBe("https://x.example/?a=$&");
  });

  it("goes at the end when the business took {{link}} out", () => {
    expect(withLink("Thanks for your business.\n", "https://x.example/hub/1")).toBe("Thanks for your business.\n\nhttps://x.example/hub/1");
  });
});
