/**
 * The invoice attached as a PDF to the email that sends it, when the business turns it on
 * (Settings → Company, core attachesInvoicePdf; services/sales.ts deliver, services/invoicePaper.ts):
 * made once for everyone it goes to, as the client's Client Hub copy prints, never on a text or a
 * quote or from someone who doesn't see the money, and never a reason for the email not to go.
 * Making the PDF itself is a stand-in here; documentPdf.test.ts draws real ones.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguageChoice } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { BASE, CO, env, id, INVOICE, PAT, QUOTE, world, type Row } from "./messageWorld";

const current = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<typeof import("../src/lib/supabase")>()),
  adminClient: () => current.db,
  userClient: () => current.db,
}));
const m = vi.hoisted(() => ({
  sendEmail: vi.fn(),
  sendSms: vi.fn(),
  emailReady: vi.fn(),
  smsReady: vi.fn(),
  documentPdf: vi.fn(),
  reportError: vi.fn(),
}));
vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  sendEmail: m.sendEmail,
  sendSms: m.sendSms,
  emailReady: m.emailReady,
  smsReady: m.smsReady,
}));
vi.mock("../src/integrations/stripe", async (original) => ({
  ...(await original<typeof import("../src/integrations/stripe")>()),
  stripeAccess: async () => null,
  hubPayment: async () => ({ enabled: false, processing: false, imported: false }),
  syncStripeInvoice: async () => undefined,
}));
vi.mock("../src/services/documentPdf", async (original) => ({
  ...(await original<typeof import("../src/services/documentPdf")>()),
  documentPdf: m.documentPdf,
}));
vi.mock("../src/lib/monitoring", async (original) => ({
  ...(await original<typeof import("../src/lib/monitoring")>()),
  reportError: m.reportError,
}));
vi.mock("../src/lib/links", async (original) => {
  const real = await original<typeof import("../src/lib/links")>();
  const url = (base: string, link: { t: string; id: string }, who: string) => `${base}/hub/${who}-${link.t}-${link.id.slice(-2)}`;
  return {
    ...real,
    clientLinks: async (_env: unknown, base: string, link: { t: string; id: string }) => ({ own: url(base, link, "own"), office: url(base, link, "office"), copy: url(base, link, "copy"), kept: real.KEPT_LINK }),
  };
});

const { sendInvoice, sendQuote } = await import("../src/services/sales");
const { Busy } = await import("../src/pdf/threads");

type Mail = { to: string; subject: string; text: string; attachments?: Array<{ filename: string; contentType: string; content: Uint8Array }> };
const emails = () => m.sendEmail.mock.calls.map(([, message]) => message as Mail);
const PDF = Buffer.from("%PDF-1.7 invoice 7");

/** Late fees on, and the invoice attached unless `attach` says otherwise. */
const settings = (attach = true): Row => ({ attach_invoice_pdf: attach, late_fee: { type: "flat", amount: 25, grace_days: 7 } });

/** Invoice #7 to Pat: two lines out of order, a promo code, a payment and a tip-only payment, a custom field to print. */
const invoice = (w: ReturnType<typeof world>, values: Row = {}): Row => ({
  id: INVOICE, company_id: CO, number: 7, kind: "standard", status: "draft", subject: "Driveway sealcoat", notes: "Thanks for choosing us.",
  issued_on: "2026-12-01", due_on: "2026-12-15", late_fee_at: null, no_late_fee: false,
  subtotal: 450, discount_amount: 50, credit_amount: 0, tax_rate: 0, tax_amount: 0, total: 400, retainage_amount: 0, amount_paid: 100, balance_due: 300,
  client_id: PAT, job_id: null, billing_month: null, promo: { code: "SPRING", kind: "amount", value: 50, description: null }, credits: [],
  client: { ...w.embeddedClient, billing_address: null, tax_exempt: false, tax_exempt_note: null },
  job: null,
  lines: [
    { id: id(201), name: "Sealcoat", description: "Two coats", quantity: 1, unit: "job", unit_price: 300, list_price: null, sort: 2, discount_quote_id: null },
    { id: id(202), name: "Crack fill", description: null, quantity: 100, unit: "ft", unit_price: 1.5, list_price: null, sort: 1, discount_quote_id: null },
  ],
  payments: [
    { amount: 100, tip_amount: 0, received_at: "2026-12-01T16:00:00Z" },
    { amount: 0, tip_amount: 10, received_at: "2026-12-01T17:00:00Z" },
  ],
  custom_fields: { permit: "P-1042", gate: "4321" },
  ...values,
});

function setUp(options: { attach?: boolean; invoice?: Row; contacts?: Row[] } = {}) {
  const w = world({
    settings: settings(options.attach ?? true),
    tables: {
      invoices: [],
      document_templates: [],
      contract_sections: [],
      custom_field_definitions: [
        { company_id: CO, record_type: "invoice", key: "permit", label: "Permit number", type: "text", choices: null, show_on_pdf: true, show_in_portal: false, sort: 1, archived_at: null },
        { company_id: CO, record_type: "invoice", key: "gate", label: "Gate code", type: "text", choices: null, show_on_pdf: false, show_in_portal: false, sort: 2, archived_at: null },
      ],
      client_contacts: options.contacts ?? [],
    },
  });
  w.tables.invoices!.push(invoice(w, options.invoice));
  current.db = w.db;
  return w;
}
const scope = (w: ReturnType<typeof world>, extra: Row = {}) => ({ db: w.db, env: env as never, companyId: CO, baseUrl: BASE, ...extra });

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T18:00:00Z"));
  m.sendEmail.mockResolvedValue({ sent: true, id: "em_1" });
  m.sendSms.mockResolvedValue({ sent: true, id: "SM1" });
  m.emailReady.mockResolvedValue(true);
  m.smsReady.mockResolvedValue(true);
  m.documentPdf.mockResolvedValue(PDF);
});
afterEach(() => {
  vi.useRealTimers();
  setLanguageChoice(false);
});

describe("an invoice emailed with its PDF", () => {
  it("goes with the PDF attached and says so, and the office hears it went", async () => {
    const w = setUp();
    const result = await sendInvoice(scope(w), INVOICE, { channel: "email" });
    expect(result).toMatchObject({ sent: true, sent_to: ["pat@example.com"], pdf: { attached: true } });
    const [mail] = emails();
    expect(mail!.attachments).toEqual([{ filename: "Invoice 7.pdf", contentType: "application/pdf", content: PDF }]);
    expect(mail!.text).toBe(
      "Hi Pat,\n\nHere's your invoice for $300.00. You can view it online:\n\nhttps://ops.example.com/hub/own-invoice-30\n\nThe invoice is attached as a PDF.\n\nThanks,\nRidge Paving\n\nRidge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
    );
    // The timeline says it went with the PDF, with no working link.
    expect(w.tables.messages![0]!.body).toContain("The invoice is attached as a PDF.");
    expect(w.tables.invoices![0]!.status).toBe("sent");
  });

  it("prints the client's copy, as the Client Hub prints it", async () => {
    const w = setUp();
    await sendInvoice(scope(w), INVOICE, { channel: "email" });
    expect(m.documentPdf).toHaveBeenCalledTimes(1);
    const [, input] = m.documentPdf.mock.calls[0]!;
    expect(input).toMatchObject({ companyId: CO, currency: "USD", timeZone: "America/New_York", company: { name: "Ridge Paving", phone: "540-555-0100", email: "office@ridge.example" } });
    expect(input.data).toMatchObject({
      kind: "invoice",
      number: 7,
      date: "2026-12-01",
      dueOn: "2026-12-15",
      title: "Driveway sealcoat",
      // Only the field marked to print.
      facts: ["Permit number: P-1042"],
      client: { name: "Pat Lee", lines: [] },
      subtotal: 450,
      discount: 50,
      discountLabel: "Promo code SPRING",
      total: 400,
      // A tip on its own doesn't change what's owed, so it isn't listed.
      payments: [{ label: "Paid Dec 1, 2026", amount: 100 }],
      balanceDue: 300,
      // The late fee it could still carry is told before it's added.
      notes: "Thanks for choosing us.\n\nA late fee of $25.00 is added once if this invoice is still unpaid 7 days after its due date.",
    });
    expect(input.data.lines.map((l: Row) => l.name)).toEqual(["Crack fill", "Sealcoat"]);
  });

  it("prints its contract sections in their paragraphs and items, and its checklists as rows, with no browser to read them", async () => {
    const section = id(301);
    const w = setUp({ invoice: { job_id: id(401) } });
    w.tables.document_templates!.push({ id: id(501), company_id: CO, is_default: true, settings: { invoice_sections: [section] } });
    w.tables.contract_sections!.push({ id: section, company_id: CO, title: "Payment terms", body: "<p>Pay within <strong>15 days</strong>.</p><ul><li>Cards</li><li>Checks</li></ul>", place: "terms", initials: false, sort: 1, created_at: "2026-01-01T00:00:00Z" });
    Object.assign(w.tables, {
      visits: [{ id: id(402), company_id: CO, job_id: id(401), scheduled_on: "2026-11-30", status: "completed", invoice_id: INVOICE }],
      checklist_templates: [{ id: id(403), company_id: CO, name: "Walkthrough", show_to_client: true, items: [{ key: "gate", label: "Gate closed", type: "check", required: true }, { key: "note", label: "Notes", type: "text", required: false }] }],
      checklist_responses: [{ id: id(404), company_id: CO, visit_id: id(402), template_id: id(403), answers: { gate: true, note: "Swept the drive\nMoved the hose" }, completed_at: "2026-11-30T20:00:00Z", created_at: "2026-11-30T19:00:00Z" }],
    });
    await sendInvoice(scope(w), INVOICE, { channel: "email" });
    const sections = m.documentPdf.mock.calls[0]![1].data.contract.sections;
    expect(sections).toEqual([
      // Read into its paragraphs and list items, as a browser reads it.
      expect.objectContaining({
        title: "Payment terms",
        blocks: [
          { kind: "p", html: "Pay within <strong>15 days</strong>." },
          { kind: "li", list: "ul", number: 1, html: "Cards" },
          { kind: "li", list: "ul", number: 2, html: "Checks" },
        ],
      }),
      // A checklist's answers are rows of two cells, as a browser reads its table.
      expect.objectContaining({
        title: "Walkthrough · Nov 30, 2026",
        blocks: [
          { kind: "row", table: 1, head: false, columns: 2, cells: [{ tag: "td", html: "Gate closed", colSpan: 1 }, { tag: "td", html: "Yes", colSpan: 1 }] },
          { kind: "row", table: 1, head: false, columns: 2, cells: [{ tag: "td", html: "Notes", colSpan: 1 }, { tag: "td", html: "Swept the drive<br>Moved the hose", colSpan: 1 }] },
        ],
      }),
    ]);
  });

  it("asks for nothing on an invoice that's written off, and tells of no late fee once one can't be added", async () => {
    const w = setUp({ invoice: { status: "written_off", balance_due: 300 } });
    await sendInvoice(scope(w), INVOICE, { channel: "email" });
    const [, input] = m.documentPdf.mock.calls[0]!;
    expect(input.data.balanceDue).toBe(0);
    expect(input.data.notes).toBe("Thanks for choosing us.");
  });

  it("is made once for everyone it goes to, and the sender's own copy carries it too", async () => {
    const w = setUp();
    const result = await sendInvoice(scope(w, { copyTo: "me@ridge.example" }), INVOICE, { channel: "email", recipients: ["pat@example.com", "sam@example.com"] });
    expect(result).toMatchObject({ sent_to: ["pat@example.com", "sam@example.com"], copy: { to: "me@ridge.example", sent: true }, pdf: { attached: true } });
    expect(m.documentPdf).toHaveBeenCalledTimes(1);
    expect(emails().map((mail) => [mail.to, mail.attachments?.[0]?.filename])).toEqual([
      ["pat@example.com", "Invoice 7.pdf"],
      ["sam@example.com", "Invoice 7.pdf"],
      ["me@ridge.example", "Invoice 7.pdf"],
    ]);
  });

  it("still goes when the PDF can't be made, without it, and the office is told why", async () => {
    const w = setUp();
    m.documentPdf.mockRejectedValue(new Busy());
    const result = await sendInvoice(scope(w), INVOICE, { channel: "email" });
    expect(result).toMatchObject({ sent: true, pdf: { attached: false, reason: "Too many PDFs are being made at once." } });
    expect(emails()[0]!.attachments).toBeUndefined();
    expect(emails()[0]!.text).not.toContain("attached");
    expect(m.reportError).not.toHaveBeenCalled();
    expect(w.tables.invoices![0]!.status).toBe("sent");

    // Something unexpected is a fault to look at, and the email still goes.
    m.sendEmail.mockClear();
    m.documentPdf.mockRejectedValue(new Error("typst blew up"));
    w.tables.invoices![0]!.status = "draft";
    expect(await sendInvoice(scope(w), INVOICE, { channel: "email" })).toMatchObject({ sent: true, pdf: { attached: false, reason: "The PDF couldn't be made." } });
    expect(emails()).toHaveLength(1);
    expect(m.reportError).toHaveBeenCalledWith(expect.objectContaining({ message: "typst blew up" }), { company_id: CO, invoice_id: INVOICE });
  });

  it("isn't made for a text, a copied link, a quote, a business that hasn't turned it on, or a sender who doesn't see the money", async () => {
    let w = setUp();
    expect(await sendInvoice(scope(w), INVOICE, { channel: "sms" })).not.toHaveProperty("pdf");
    w.tables.invoices![0]!.status = "draft";
    expect(await sendInvoice(scope(w), INVOICE, { channel: "link" })).not.toHaveProperty("pdf");
    w.tables.quotes = [{ id: QUOTE, company_id: CO, number: 12, status: "draft", total: 900, tax_rate: 0, discount_amount: 0, promo: null, client_id: PAT, range_low: null, range_high: null, range_accepted_at: null, priced_on_site_at: null, exact_sent_at: null, recurrence_rule: null, client: w.embeddedClient, lines: [{ id: id(203), option_id: null, quantity: 1, unit_price: 900, taxable: false, optional: false, selected: true }], options: [] }];
    expect(await sendQuote(scope(w), QUOTE, { channel: "email" })).not.toHaveProperty("pdf");

    w = setUp({ attach: false });
    expect(await sendInvoice(scope(w), INVOICE, { channel: "email" })).not.toHaveProperty("pdf");

    w = setUp();
    expect(await sendInvoice(scope(w, { noMoney: true, copyTo: "crew@ridge.example" }), INVOICE, { channel: "email" })).not.toHaveProperty("pdf");
    expect(m.documentPdf).not.toHaveBeenCalled();
    expect(emails().every((mail) => !mail.attachments && !mail.text.includes("attached"))).toBe(true);
  });

  it("is named and introduced in the client's language", async () => {
    setLanguageChoice(true);
    installSpanish();
    const w = setUp();
    w.pat.locale = "es";
    await sendInvoice(scope(w), INVOICE, { channel: "email" });
    expect(emails()[0]!.attachments![0]!.filename).toBe("Factura 7.pdf");
    expect(emails()[0]!.text).toContain("Le adjuntamos la factura en PDF.");
    expect(m.documentPdf.mock.calls[0]![1].data.locale).toBe("es");
  });
});

describe("the send dialog's choices for one invoice email", () => {
  it("attaches the PDF when it's ticked, with the business's switch off, and not when it's unticked, with the switch on", async () => {
    let w = setUp({ attach: false });
    expect(await sendInvoice(scope(w), INVOICE, { channel: "email", attach_pdf: true })).toMatchObject({ sent: true, pdf: { attached: true } });
    expect(emails()[0]!.attachments?.[0]?.filename).toBe("Invoice 7.pdf");
    expect(emails()[0]!.text).toContain("The invoice is attached as a PDF.");

    m.sendEmail.mockClear();
    w = setUp({ attach: true });
    expect(await sendInvoice(scope(w), INVOICE, { channel: "email", attach_pdf: false })).not.toHaveProperty("pdf");
    expect(emails()[0]!.attachments).toBeUndefined();
    expect(emails()[0]!.text).not.toContain("attached");
  });

  it("never attaches it for a sender who doesn't see the money, or on a text, even ticked", async () => {
    let w = setUp({ attach: false });
    expect(await sendInvoice(scope(w, { noMoney: true }), INVOICE, { channel: "email", attach_pdf: true })).not.toHaveProperty("pdf");
    w = setUp({ attach: false });
    expect(await sendInvoice(scope(w), INVOICE, { channel: "sms", attach_pdf: true })).not.toHaveProperty("pdf");
    expect(m.documentPdf).not.toHaveBeenCalled();
  });

  it("sends the business's own words as the whole email, with each person's own link where it says {{link}}", async () => {
    const w = setUp({ attach: false });
    const message = "Hi Pat,\n\nWe just finished Crack fill and Sealcoat. Your total is $400.00. Here's your invoice:\n\n{{link}}\n\nRidge Paving";
    const result = await sendInvoice(scope(w), INVOICE, { channel: "email", recipients: ["pat@example.com", "sam@example.com"], subject: "Your sealcoat invoice", message, message_is_body: true, attach_pdf: true });
    expect(result).toMatchObject({ sent: true, sent_to: ["pat@example.com", "sam@example.com"], pdf: { attached: true } });
    const [pat, sam] = emails();
    expect(pat!.subject).toBe("Your sealcoat invoice");
    // No greeting, line about the PDF or sign-off of Crewtavo's own around it: the business wrote the whole email.
    expect(pat!.text).toBe(
      "Hi Pat,\n\nWe just finished Crack fill and Sealcoat. Your total is $400.00. Here's your invoice:\n\nhttps://ops.example.com/hub/own-invoice-30\n\nRidge Paving\n\nRidge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
    );
    expect(pat!.attachments?.[0]?.filename).toBe("Invoice 7.pdf");
    // Anyone else gets the office's copy of the link, never the client's own.
    expect(sam!.text).toContain("https://ops.example.com/hub/office-invoice-30");
    expect(sam!.text).not.toContain("own-invoice");
    // The timeline keeps the words with no working link.
    expect(w.tables.messages![0]!.body).toBe("Hi Pat,\n\nWe just finished Crack fill and Sealcoat. Your total is $400.00. Here's your invoice:\n\n[Client Hub link]\n\nRidge Paving");
    expect(w.tables.messages![0]!.subject).toBe("Your sealcoat invoice");
    expect(w.tables.invoices![0]!.status).toBe("sent");
  });

  it("adds the link at the end when the business's words leave it out", async () => {
    const w = setUp({ attach: false });
    await sendInvoice(scope(w), INVOICE, { channel: "email", message: "Thanks for choosing Ridge Paving.", message_is_body: true });
    expect(emails()[0]!.text.startsWith("Thanks for choosing Ridge Paving.\n\nhttps://ops.example.com/hub/own-invoice-30")).toBe(true);
  });

  it("keeps Crewtavo's own email around a message that isn't the whole email, on a text, or on a quote", async () => {
    let w = setUp({ attach: false });
    await sendInvoice(scope(w), INVOICE, { channel: "email", message: "Thanks for your business." });
    expect(emails()[0]!.text).toBe("Hi Pat,\n\nThanks for your business.\n\nhttps://ops.example.com/hub/own-invoice-30\n\nThanks,\nRidge Paving\n\nRidge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100");

    w = setUp({ attach: false });
    await sendInvoice(scope(w), INVOICE, { channel: "sms", message: "Thanks for your business.", message_is_body: true });
    expect(m.sendSms.mock.calls[0]![1].body).toMatch(/^Ridge Paving: Thanks for your business\. https:\/\/ops\.example\.com\/hub\/own-invoice-30/);

    m.sendEmail.mockClear();
    w = setUp({ attach: false });
    w.tables.quotes = [{ id: QUOTE, company_id: CO, number: 12, status: "draft", total: 900, tax_rate: 0, discount_amount: 0, promo: null, client_id: PAT, range_low: null, range_high: null, range_accepted_at: null, priced_on_site_at: null, exact_sent_at: null, recurrence_rule: null, client: w.embeddedClient, lines: [{ id: id(203), option_id: null, quantity: 1, unit_price: 900, taxable: false, optional: false, selected: true }], options: [] }];
    await sendQuote(scope(w), QUOTE, { channel: "email", message: "Our price.", message_is_body: true });
    expect(emails()[0]!.text.startsWith("Hi Pat,\n\nOur price.")).toBe(true);
  });
});
