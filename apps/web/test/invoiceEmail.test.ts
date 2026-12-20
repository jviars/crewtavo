/**
 * An invoice's email in the business's own words (Settings → Company → Invoice email, core
 * invoiceEmail.ts): the settings form, and the send dialog starting in those words with the
 * invoice's details filled in, and with the PDF ticked or not (quotes/SendDialog.tsx).
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { InvoiceEmailValues } from "@crewtavo/core/invoiceEmail";

const session = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));
vi.mock("../src/lib/session", async (original) => ({
  ...(await original<typeof import("../src/lib/session")>()),
  useSession: () => ({ company: { id: "co", name: "Afternoon Plumbing", phone: "540-555-0100", settings: session.settings }, config: { features: { email: true, sms: true } }, userId: "me" }),
}));

const { SendDialog } = await import("../src/features/quotes/SendDialog");
const { invoiceEmailForm, invoiceEmailSetting } = await import("../src/features/settings/InvoiceEmailSettings");
const { invoiceEmailFill } = await import("../src/features/invoices/emailFill");

const fill: InvoiceEmailValues = invoiceEmailFill(
  {
    number: 1042,
    total: 450,
    balance_due: 450,
    due_on: null,
    client: { display_name: "Pat Lee" },
    lines: [
      { name: "Water heater", unit_price: 300, sort: 2 },
      { name: "Drain cleaning", unit_price: 150, sort: 1 },
      { name: "Late fee", unit_price: 25, sort: 3, kind: "late_fee" },
    ],
  },
  { name: "Afternoon Plumbing", phone: "540-555-0100" },
);

function dialog(settings: Record<string, unknown>, kind: "invoice" | "quote" = "invoice", withFill = true): string {
  session.settings = settings;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(SendDialog, { kind, id: "inv1", number: 1042, email: "pat@example.com", phone: null, fill: withFill ? fill : undefined, onClose: () => {} })),
  );
}

const OWN = {
  subject: "Your invoice #{{number}} from {{company.name}}",
  body: "Hi {{client.first_name}}, this is {{company.name}}.\n\nWe just completed your {{items}}. Thank you for choosing us! Your total is {{total}}.\n\n{{link}}",
};

describe("the invoice's details", () => {
  it("are the work done, the money and when it's due, as the office reads them", () => {
    expect(fill).toEqual({ clientName: "Pat Lee", companyName: "Afternoon Plumbing", companyPhone: "540-555-0100", number: 1042, items: "Drain cleaning and Water heater", total: "$450.00", balance: "$450.00", dueDate: "On receipt" });
  });
});

describe("sending an invoice", () => {
  it("starts in the business's own words, filled in for this invoice, with {{link}} left for each person's own link", () => {
    const html = dialog({ invoice_email: OWN });
    expect(html).toContain('value="Your invoice #1042 from Afternoon Plumbing"');
    expect(html).toContain("Hi Pat, this is Afternoon Plumbing.\n\nWe just completed your Drain cleaning and Water heater. Thank you for choosing us! Your total is $450.00.\n\n{{link}}</textarea>");
    expect(html).toContain("is where the link to the invoice goes");
  });

  it("offers the PDF, ticked as the business attaches it to every invoice email", () => {
    let html = dialog({ attach_invoice_pdf: true });
    expect(html).toMatch(/<input type="checkbox" checked=""\/>Attach the invoice as a PDF/);
    expect(html).toContain("Send email with PDF");
    expect(html).toContain("The link and the invoice&#x27;s PDF are added automatically.");

    html = dialog({});
    expect(html).toMatch(/<input type="checkbox"\/>Attach the invoice as a PDF/);
    expect(html).toContain(">Send email</");
  });

  it("is Crewtavo's usual email when the business hasn't written its own, or for a quote, which has no PDF", () => {
    let html = dialog({});
    expect(html).toContain('value="Invoice #1042 from Afternoon Plumbing"');
    expect(html).toMatch(/<textarea class="textarea" maxLength="4000" placeholder="Thanks for your business."><\/textarea>/);

    html = dialog({ invoice_email: OWN, attach_invoice_pdf: true }, "quote");
    expect(html).toContain('value="Quote #1042 from Afternoon Plumbing"');
    expect(html).not.toContain("Thank you for choosing us");
    expect(html).not.toContain("Attach the invoice as a PDF");
  });

  it("is the usual email where the dialog isn't given the invoice's details (on site)", () => {
    const html = dialog({ invoice_email: OWN }, "invoice", false);
    expect(html).not.toContain("Thank you for choosing us");
    expect(html).toContain('value="Invoice #1042 from Afternoon Plumbing"');
  });
});

describe("the Invoice email setting", () => {
  it("is off with the starter words ready to write from, until the business saves its own", () => {
    const off = invoiceEmailForm({});
    expect(off.on).toBe(false);
    expect(off.subject).toBe("Invoice #{{number}} from {{company.name}}");
    expect(off.body).toContain("{{items}}");
    expect(off.body).toContain("{{link}}");
    expect(invoiceEmailForm({ invoice_email: OWN })).toEqual({ on: true, ...OWN });
  });

  it("saves the words when it's on, null when it's off, and won't save an empty message", () => {
    expect(invoiceEmailSetting({ on: true, subject: "  Your   invoice ", body: " Thanks\n\n{{link}} " })).toEqual({ subject: "Your invoice", body: "Thanks\n\n{{link}}" });
    expect(invoiceEmailSetting({ on: false, ...OWN })).toBeNull();
    expect(() => invoiceEmailSetting({ on: true, subject: "Hi", body: "  " })).toThrow("Write the message, or turn your own invoice email off.");
  });
});
