/**
 * The English of everything Crewtavo sends clients, pinned word for word, with language choice off
 * (these tests turn it off; it's on in the app since 2026-12-19). Adding Spanish to these messages must not change one byte of them: this file is
 * written before that work and never edited with it. If a line here fails, the change is wrong.
 * Spanish is in spanishMessages.test.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { languageChoice, setLanguageChoice } from "@crewtavo/core/i18n";
import { BASE, card, CARD, CHARGE, CO, env, id, INVOICE, JOB, PAT, QUOTE, REQUEST, VISIT, world, type Row } from "./messageWorld";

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
  stripeAccess: vi.fn(),
  stripeCapabilities: vi.fn(),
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
  stripeAccess: m.stripeAccess,
  stripeCapabilities: m.stripeCapabilities,
  syncStripeInvoice: async () => undefined,
}));
// A link says which kind it is and whose it is, so a message shows who it would open for.
vi.mock("../src/lib/links", async (original) => {
  const real = await original<typeof import("../src/lib/links")>();
  const url = (base: string, link: { t: string; id: string }, who: string) => `${base}/hub/${who}-${link.t}-${link.id.slice(-2)}`;
  return {
    ...real,
    clientLink: async (_env: unknown, base: string, link: { t: string; id: string }) => url(base, link, "own"),
    clientLinks: async (_env: unknown, base: string, link: { t: string; id: string }) => ({ own: url(base, link, "own"), office: url(base, link, "office"), copy: url(base, link, "copy"), kept: real.KEPT_LINK }),
  };
});

const { sendQuote, sendInvoice, remindInvoices, rangeMessage, optionsMessage } = await import("../src/services/sales");
const { sendAutopayAgreed, sendAutopayInvite, sendAutopayNotice, sendAutopayReceipt, autopayInviteText } = await import("../src/services/autopay");
const { confirmBooking, bookingCalendar } = await import("../src/services/onlineBooking");
const { answerVisitChange } = await import("../src/services/visitChanges");
const { buildCalendar } = await import("../src/lib/ics");
const { renderEmail } = await import("../src/lib/email");
const { formPage } = await import("../src/services/websiteForms");
const { textWithStopLine } = await import("../src/services/stopLine");
const { renderCampaignText } = await import("@crewtavo/core/campaigns");
const { app } = await import("../src/app");

const emails = () => m.sendEmail.mock.calls.map(([, message]) => message as { to: string; subject: string; text: string; html: string });
const texts = () => m.sendSms.mock.calls.map(([, message]) => message as { to: string; body: string });
/** The part of an email people read, without its page. */
const read = (message: { to: string; subject: string; text: string }) => `To: ${message.to}\nSubject: ${message.subject}\n\n${message.text}`;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T15:00:00Z"));
  m.sendEmail.mockResolvedValue({ sent: true, id: "em_1" });
  m.sendSms.mockResolvedValue({ sent: true, id: "SM1" });
  m.emailReady.mockResolvedValue(true);
  m.smsReady.mockResolvedValue(true);
  m.stripeAccess.mockResolvedValue(null);
  m.stripeCapabilities.mockResolvedValue({ connected: true, own: true, livemode: true, autopay: true, refunds: true, webhook_current: true });
});
afterEach(() => vi.useRealTimers());

// Written for the language choice off, and kept that way here: it's on in the app since 2026-12-19.
beforeAll(() => setLanguageChoice(false));
afterAll(() => setLanguageChoice(true));

it("is checked with language choice off", () => expect(languageChoice()).toBe(false));

// ---------------------------------------------------------------------------------------------
// Quotes and invoices
// ---------------------------------------------------------------------------------------------

const line = (values: Row = {}) => ({ id: id(200), option_id: null, quantity: 1, unit_price: 18304, taxable: false, optional: false, selected: true, ...values });
const quote = (w: ReturnType<typeof world>, values: Row = {}) => ({
  id: QUOTE, company_id: CO, number: 12, status: "draft", total: 18304, tax_rate: 0, discount_amount: 0, promo: null, client_id: PAT, range_low: null, range_high: null,
  range_accepted_at: null, priced_on_site_at: null, exact_sent_at: null, recurrence_rule: null, client: w.embeddedClient, lines: [line()], options: [], ...values,
});
const invoice = (w: ReturnType<typeof world>, values: Row = {}) => ({
  id: INVOICE, company_id: CO, number: 7, status: "draft", total: 400, balance_due: 400, due_on: "2026-12-15", client_id: PAT, client: w.embeddedClient, lines: [{ id: id(201) }], ...values,
});
const scope = (w: ReturnType<typeof world>) => ({ db: w.db, env: env as never, companyId: CO, baseUrl: BASE });

describe("a quote sent to a client", () => {
  it("goes out at its exact price, by email and then by text", async () => {
    const w = world({ tables: { quotes: [] } });
    w.tables.quotes!.push(quote(w));
    current.db = w.db;
    await sendQuote(scope(w), QUOTE, { channel: "email" });
    w.tables.quotes![0]!.status = "draft";
    await sendQuote(scope(w), QUOTE, { channel: "sms" });
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Quote #12 from Ridge Paving

      Hi Pat,

      Thanks for the opportunity. Here's your quote ($18,304.00). You can review the details, choose any options and approve it online:

      https://ops.example.com/hub/own-quote-20

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
    expect(emails()[0]!.html).toMatchInlineSnapshot(`
      "<!doctype html><html lang="en-US"><body style="margin:0;padding:24px 12px;background:#f6f5f1;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#0f2a35">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;border:1px solid #e3e2dd">
      <tr><td style="padding:20px 24px 0;font-weight:800;font-size:17px">Ridge Paving</td></tr>
      <tr><td style="padding:16px 24px 8px;font-size:15px;line-height:1.6"><p style="margin:0 0 16px">Hi Pat,</p><p style="margin:0 0 16px">Thanks for the opportunity. Here's your quote ($18,304.00). You can review the details, choose any options and approve it online:</p><p style="margin:0 0 20px"><a href="https://ops.example.com/hub/own-quote-20" style="display:inline-block;background:#3b7d23;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:8px">View online</a></p><p style="margin:0 0 16px">Thanks,<br>Ridge Paving</p></td></tr>
      </table>
      <p style="max-width:560px;margin:12px auto 0;font-size:12px;color:#5f6f76;text-align:center">Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100</p>

      </td></tr></table></body></html>"
    `);
    expect(texts()[0]!.body).toMatchInlineSnapshot(`
      "Ridge Paving: Thanks for the opportunity. Here's your quote ($18,304.00). You can review the details, choose any options and approve it online: https://ops.example.com/hub/own-quote-20

      Reply STOP to opt out."
    `);
    // The first text tells how to stop; the timeline keeps the words with no working link.
    expect(w.tables.messages!.map((r) => [r.channel, r.subject, r.body])).toMatchInlineSnapshot(`
      [
        [
          "email",
          "Quote #12",
          "Hi Pat,

      Thanks for the opportunity. Here's your quote ($18,304.00). You can review the details, choose any options and approve it online:

      [Client Hub link]

      Thanks,
      Ridge Paving",
        ],
        [
          "sms",
          "Quote #12",
          "Hi Pat,

      Thanks for the opportunity. Here's your quote ($18,304.00). You can review the details, choose any options and approve it online:

      [Client Hub link]

      Thanks,
      Ridge Paving",
        ],
      ]
    `);
  });

  it("says what a repeating quote costs each visit", async () => {
    const w = world({ tables: { quotes: [] } });
    w.tables.quotes!.push(quote(w, { recurrence_rule: "FREQ=WEEKLY" }));
    current.db = w.db;
    await sendQuote(scope(w), QUOTE, { channel: "email" });
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Quote #12 from Ridge Paving

      Hi Pat,

      Thanks for the opportunity. Here's your quote ($18,304.00 per visit). You can review the details, choose any options and approve it online:

      https://ops.example.com/hub/own-quote-20

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
  });

  it("says how many options it offers, and the lowest", async () => {
    const w = world({ tables: { quotes: [] } });
    const lines = [line({ id: id(210), option_id: "o1", unit_price: 16800 }), line({ id: id(211), option_id: "o2", unit_price: 21050 })];
    w.tables.quotes!.push(quote(w, { lines, options: [{ id: "o1" }, { id: "o2" }] }));
    current.db = w.db;
    await sendQuote(scope(w), QUOTE, { channel: "email" });
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Quote #12 from Ridge Paving

      Hi Pat,

      Thanks for the opportunity. Here's your quote, with 2 options from $16,800.00. You can compare them, choose the one you want and approve it online:

      https://ops.example.com/hub/own-quote-20

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
  });

  it("goes out as a price range when it's a roof estimate sent that way, with one option or several", async () => {
    const w = world({ tables: { quotes: [] } });
    w.tables.quotes!.push(quote(w, { range_low: 18300, range_high: 21050 }));
    current.db = w.db;
    await sendQuote(scope(w), QUOTE, { channel: "email" });
    const lines = [line({ id: id(210), option_id: "o1", unit_price: 17550 }), line({ id: id(211), option_id: "o2", unit_price: 45250 })];
    Object.assign(w.tables.quotes![0]!, { lines, options: [{ id: "o1" }, { id: "o2" }], range_low: 17550, range_high: 45250, status: "draft" });
    await sendQuote(scope(w), QUOTE, { channel: "email" });
    expect(emails().map(read)).toMatchInlineSnapshot(`
      [
        "To: pat@example.com
      Subject: Your roof estimate from Ridge Paving

      Hi Pat,

      Thanks for having us look at your roof. From our measurements, your new roof will cost between $18,300 and $21,050. You can see what's included and let us know when you'd like us to come out:

      https://ops.example.com/hub/own-quote-20

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
        "To: pat@example.com
      Subject: Your roof estimate from Ridge Paving

      Hi Pat,

      Thanks for having us look at your roof. From our measurements, your new roof will cost between $17,550 and $45,250, depending on the option you pick. You can see the options and let us know when you'd like us to come out:

      https://ops.example.com/hub/own-quote-20

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
      ]
    `);
    expect(rangeMessage({ name: "Ridge Paving", currency: "USD" }, 18300, 21050)).toMatchInlineSnapshot(`
      {
        "intro": "Thanks for having us look at your roof. From our measurements, your new roof will cost between $18,300 and $21,050. You can see what's included and let us know when you'd like us to come out:",
        "subject": "Your roof estimate from Ridge Paving",
      }
    `);
    expect(optionsMessage("USD", [16800, 21050])).toMatchInlineSnapshot(`
      {
        "intro": "Thanks for the opportunity. Here's your quote, with 2 options from $16,800.00. You can compare them, choose the one you want and approve it online:",
      }
    `);
  });

  it("keeps the words a person typed for the message and the subject exactly as typed", async () => {
    const w = world({ tables: { quotes: [] } });
    w.tables.quotes!.push(quote(w));
    current.db = w.db;
    await sendQuote(scope(w), QUOTE, { channel: "email", subject: "Your driveway, as promised", message: "Here you go, Pat. Any questions, call me." });
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Your driveway, as promised

      Hi Pat,

      Here you go, Pat. Any questions, call me.

      https://ops.example.com/hub/own-quote-20

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
  });
});

describe("an invoice sent to a client", () => {
  it("says where to view it, and where to pay it when the business takes payments online", async () => {
    const w = world({ tables: { invoices: [] } });
    w.tables.invoices!.push(invoice(w));
    current.db = w.db;
    await sendInvoice(scope(w), INVOICE, { channel: "email" });
    m.stripeAccess.mockResolvedValue({ key: "rk_live_own", own: true });
    w.tables.invoices![0]!.status = "draft";
    await sendInvoice(scope(w), INVOICE, { channel: "email" });
    expect(emails().map(read)).toMatchInlineSnapshot(`
      [
        "To: pat@example.com
      Subject: Invoice #7 from Ridge Paving

      Hi Pat,

      Here's your invoice for $400.00. You can view it online:

      https://ops.example.com/hub/own-invoice-30

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
        "To: pat@example.com
      Subject: Invoice #7 from Ridge Paving

      Hi Pat,

      Here's your invoice for $400.00. You can view and pay it online:

      https://ops.example.com/hub/own-invoice-30

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
      ]
    `);
    expect(emails()[1]!.html).toMatchInlineSnapshot(`
      "<!doctype html><html lang="en-US"><body style="margin:0;padding:24px 12px;background:#f6f5f1;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#0f2a35">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;border:1px solid #e3e2dd">
      <tr><td style="padding:20px 24px 0;font-weight:800;font-size:17px">Ridge Paving</td></tr>
      <tr><td style="padding:16px 24px 8px;font-size:15px;line-height:1.6"><p style="margin:0 0 16px">Hi Pat,</p><p style="margin:0 0 16px">Here's your invoice for $400.00. You can view and pay it online:</p><p style="margin:0 0 20px"><a href="https://ops.example.com/hub/own-invoice-30" style="display:inline-block;background:#3b7d23;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:8px">View online</a></p><p style="margin:0 0 16px">Thanks,<br>Ridge Paving</p></td></tr>
      </table>
      <p style="max-width:560px;margin:12px auto 0;font-size:12px;color:#5f6f76;text-align:center">Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100</p>

      </td></tr></table></body></html>"
    `);
  });

  it("adds the sentence an automatic send brings, before the link", async () => {
    const w = world({ tables: { invoices: [] } });
    w.tables.invoices!.push(invoice(w, { total: 900, balance_due: 900 }));
    current.db = w.db;
    await sendInvoice(scope(w), INVOICE, { channel: "email" }, { note: "This invoice is above the amount you agreed to have taken automatically, so it's yours to pay." });
    await sendInvoice(scope(w), INVOICE, { channel: "sms" }, { note: "This invoice is above the amount you agreed to have taken automatically, so it's yours to pay." });
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Invoice #7 from Ridge Paving

      Hi Pat,

      Here's your invoice for $900.00. This invoice is above the amount you agreed to have taken automatically, so it's yours to pay. You can view it online:

      https://ops.example.com/hub/own-invoice-30

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
    expect(texts()[0]!.body).toMatchInlineSnapshot(`
      "Ridge Paving: Here's your invoice for $900.00. This invoice is above the amount you agreed to have taken automatically, so it's yours to pay. You can view it online: https://ops.example.com/hub/own-invoice-30

      Reply STOP to opt out."
    `);
  });

  it("texts only the first time how to stop", async () => {
    const w = world({ tables: { invoices: [] } });
    w.tables.invoices!.push(invoice(w));
    current.db = w.db;
    await sendInvoice(scope(w), INVOICE, { channel: "sms" });
    await sendInvoice(scope(w), INVOICE, { channel: "sms" });
    expect(texts().map((t) => t.body)).toMatchInlineSnapshot(`
      [
        "Ridge Paving: Here's your invoice for $400.00. You can view it online: https://ops.example.com/hub/own-invoice-30

      Reply STOP to opt out.",
        "Ridge Paving: Here's your invoice for $400.00. You can view it online: https://ops.example.com/hub/own-invoice-30",
      ]
    `);
  });
});

describe("a payment reminder", () => {
  it("says when the invoice is due, or was, or nothing about a date", async () => {
    const w = world({
      tables: {
        invoices: [],
      },
    });
    w.tables.invoices!.push(
      invoice(w, { id: id(231), number: 4, status: "sent", due_on: "2026-12-15" }),
      invoice(w, { id: id(232), number: 5, status: "sent", due_on: "2026-11-29" }),
      invoice(w, { id: id(233), number: 6, status: "sent", due_on: null, balance_due: 1234.5 }),
    );
    current.db = w.db;
    expect(await remindInvoices(scope(w), [id(231), id(232), id(233)])).toEqual({ sent: 3, skipped: [] });
    m.stripeAccess.mockResolvedValue({ key: "rk_live_own", own: true });
    await remindInvoices(scope(w), [id(231)]);
    expect(emails().map(read)).toMatchInlineSnapshot(`
      [
        "To: pat@example.com
      Subject: Reminder: invoice #4 from Ridge Paving

      Hi Pat,

      A friendly reminder that $400.00 is still owed on invoice #4, which is due December 15. You can view it online:

      https://ops.example.com/hub/own-invoice-31

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
        "To: pat@example.com
      Subject: Reminder: invoice #5 from Ridge Paving

      Hi Pat,

      A friendly reminder that $400.00 is still owed on invoice #5, which was due November 29. You can view it online:

      https://ops.example.com/hub/own-invoice-32

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
        "To: pat@example.com
      Subject: Reminder: invoice #6 from Ridge Paving

      Hi Pat,

      A friendly reminder that $1,234.50 is still owed on invoice #6. You can view it online:

      https://ops.example.com/hub/own-invoice-33

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
        "To: pat@example.com
      Subject: Reminder: invoice #4 from Ridge Paving

      Hi Pat,

      A friendly reminder that $400.00 is still owed on invoice #4, which is due December 15. You can view and pay it online:

      https://ops.example.com/hub/own-invoice-31

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
      ]
    `);
  });
});

// ---------------------------------------------------------------------------------------------
// Autopay
// ---------------------------------------------------------------------------------------------

const chargeWorld = (charge: Row = {}, options: { preset?: string; settings?: Row; jobTitle?: string | null; invoiceValues?: Row; method?: Row | null } = {}) => {
  const w = world({
    preset: options.preset ?? "lawn_exterior",
    settings: options.settings,
    tables: {
      client_payment_methods: options.method === null ? [] : [card(options.method)],
      invoices: [{ id: INVOICE, company_id: CO, client_id: PAT, job_id: JOB, number: 2, total: 45, balance_due: 0, status: "paid", ...options.invoiceValues }],
      jobs: options.jobTitle === null ? [] : [{ id: JOB, company_id: CO, client_id: PAT, title: options.jobTitle ?? "Weekly mow" }],
      autopay_charges: [{
        id: CHARGE, company_id: CO, client_id: PAT, job_id: JOB, invoice_id: INVOICE, payment_method_id: CARD, status: "paid", failures: 0, due_at: "2026-12-05T04:00:00Z",
        last_error: null, decline_code: null, charged_amount: 45, created_at: "2026-11-30T20:00:00Z", ...charge,
      }],
      stripe_invoices: [{ id: id(300), company_id: CO, invoice_id: INVOICE, origin: "crewtavo", purpose: "invoice", collection: "charge_automatically", status: "paid", amount_due: 45 }],
      payments: [],
      autopay_authorizations: [{ id: id(90), company_id: CO, client_id: PAT, payment_method_id: CARD, terms: "We charge the card on file after each visit is done.", accepted_at: "2026-11-01T14:10:00Z", source: "hub", revoked_at: null, revoked_via: null, paused_at: null }],
    },
  });
  current.db = w.db;
  return w;
};

describe("autopay's receipt", () => {
  it("thanks the client for what was charged, with a tip and a way to change the card", async () => {
    const w = chargeWorld();
    expect(await sendAutopayReceipt(env as never, w.db, CHARGE)).toBe("sent");
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Receipt for invoice #2

      Hi Pat,

      We charged $45.00 to your Visa ending 4242 for Weekly mow (invoice #2). Thank you.

      Add a tip for the crew?

      https://ops.example.com/hub/own-invoice-30?tip=1

      Change your card or turn off autopay any time:

      https://ops.example.com/hub/own-client-10?view=autopay

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
    expect(emails()[0]!.html).toMatchInlineSnapshot(`
      "<!doctype html><html lang="en-US"><body style="margin:0;padding:24px 12px;background:#f6f5f1;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#0f2a35">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;border:1px solid #e3e2dd">
      <tr><td style="padding:20px 24px 0;font-weight:800;font-size:17px">Ridge Paving</td></tr>
      <tr><td style="padding:16px 24px 8px;font-size:15px;line-height:1.6"><p style="margin:0 0 16px">Hi Pat,</p><p style="margin:0 0 16px">We charged $45.00 to your Visa ending 4242 for Weekly mow (invoice #2). Thank you.</p><p style="margin:0 0 16px">Add a tip for the crew?</p><p style="margin:0 0 20px"><a href="https://ops.example.com/hub/own-invoice-30?tip=1" style="display:inline-block;background:#3b7d23;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:8px">Add a tip</a></p><p style="margin:0 0 16px">Change your card or turn off autopay any time:</p><p style="margin:0 0 20px"><a href="https://ops.example.com/hub/own-client-10?view=autopay" style="display:inline-block;background:#3b7d23;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:8px">Manage autopay</a></p><p style="margin:0 0 16px">Thanks,<br>Ridge Paving</p></td></tr>
      </table>
      <p style="max-width:560px;margin:12px auto 0;font-size:12px;color:#5f6f76;text-align:center">Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100</p>

      </td></tr></table></body></html>"
    `);
    expect(w.tables.messages!.map((r) => [r.subject, r.body])).toMatchInlineSnapshot(`
      [
        [
          "Receipt for invoice #2",
          "Hi Pat,

      We charged $45.00 to your Visa ending 4242 for Weekly mow (invoice #2). Thank you.

      Add a tip for the crew?

      [Client Hub link]

      Change your card or turn off autopay any time:

      [Client Hub link]

      Thanks,
      Ridge Paving",
        ],
      ]
    `);
  });

  it("has a version for a job with no title, no amount known, and no card", async () => {
    const w = chargeWorld({ charged_amount: null }, { jobTitle: null, method: null });
    w.tables.payments!.push({ company_id: CO, invoice_id: INVOICE, processor: "stripe", amount: 30, created_at: "2026-12-01T00:00:00Z" });
    await sendAutopayReceipt(env as never, w.db, CHARGE);
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Receipt for invoice #2

      Hi Pat,

      We charged $30.00 for invoice #2. Thank you.

      Change your card or turn off autopay any time:

      https://ops.example.com/hub/own-client-10?view=autopay

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
  });

  it("says when an account credit paid it, and when a contact gets the copy", async () => {
    const w = chargeWorld({ charged_amount: 0 });
    w.tables.client_contacts!.push({ id: id(12), company_id: CO, client_id: PAT, name: "Mo Manager", email: "mo@example.com", phone: null, notify_email: true, notify_sms: false, is_primary: false });
    w.company.settings = { ...w.company.settings };
    await sendAutopayReceipt(env as never, w.db, CHARGE);
    expect(emails().map(read)).toMatchInlineSnapshot(`
      [
        "To: pat@example.com
      Subject: Receipt for invoice #2

      Hi Pat,

      Invoice #2 for Weekly mow was paid from your account credit, so nothing was charged to your Visa ending 4242. Thank you.

      Change your card or turn off autopay any time:

      https://ops.example.com/hub/own-client-10?view=autopay

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
        "To: mo@example.com
      Subject: Receipt for invoice #2

      Hi Pat,

      Invoice #2 for Weekly mow was paid from your account credit, so nothing was charged to your Visa ending 4242. Thank you.

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
      ]
    `);
  });
});

describe("autopay's notices", () => {
  const notice = async (status: "failed" | "needs_client", failures: number, charge: Row = {}, options: Parameters<typeof chargeWorld>[1] = {}, afterwards?: (w: ReturnType<typeof chargeWorld>) => void) => {
    const w = chargeWorld({ status: status === "failed" ? "failed" : "needs_client", failures, last_error: "Your card was declined.", ...charge }, { ...options, invoiceValues: { balance_due: 45, status: "sent", ...options.invoiceValues } });
    afterwards?.(w);
    return { w, result: await sendAutopayNotice(env as never, w.db, CHARGE, status, failures) };
  };

  it("says the card couldn't be charged and when it's tried again, and what to do", async () => {
    await notice("failed", 1);
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: We couldn't charge your card for invoice #2

      Hi Pat,

      We couldn't charge your Visa ending 4242 for invoice #2 ($45.00). Your bank said: Your card was declined. We'll try again on Dec 4. You can pay it now, or update your card:

      https://ops.example.com/hub/own-invoice-30

      https://ops.example.com/hub/own-client-10?view=autopay

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
  });

  it("says autopay is paused after the card fails again", async () => {
    await notice("needs_client", 2);
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: We couldn't charge your card for invoice #2

      Hi Pat,

      We couldn't charge your Visa ending 4242 for invoice #2 ($45.00) again, so autopay is paused until you update your card. Your bank said: Your card was declined. You can pay it now, or update your card:

      https://ops.example.com/hub/own-invoice-30

      https://ops.example.com/hub/own-client-10?view=autopay

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
  });

  it("asks to confirm when the bank wants the client there", async () => {
    await notice("needs_client", 0, { last_error: null });
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Please confirm your payment for invoice #2

      Hi Pat,

      Your bank asks you to confirm the payment of $45.00 for invoice #2. Open the invoice to confirm it:

      https://ops.example.com/hub/own-invoice-30

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
  });

  it("says a bank payment didn't go through", async () => {
    await notice("needs_client", 1, {}, { method: { type: "us_bank_account", brand: null, bank_name: "Chase", last4: "6789" } });
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Your bank payment for invoice #2 didn't go through

      Hi Pat,

      The bank payment of $45.00 for invoice #2 from your Chase ending 6789 didn't go through, so autopay is paused until you update it. Your bank said: Your card was declined. You can pay it now, or update how you pay:

      https://ops.example.com/hub/own-invoice-30

      https://ops.example.com/hub/own-client-10?view=autopay

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
  });

  it("says it differently without an Apps address for links, and for a reason that isn't a decline", async () => {
    const w = chargeWorld({ status: "needs_client", failures: 1, last_error: "Insufficient funds." }, { invoiceValues: { balance_due: 45, status: "sent" } });
    await sendAutopayNotice({ ...env, APP_URL: undefined } as never, w.db, CHARGE, "needs_client", 1);
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Please confirm your payment for invoice #2

      Hi Pat,

      Your bank asks you to confirm the payment of $45.00 for invoice #2. Contact us to pay it.

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
  });

  it("texts a client with no email, and the text is short", async () => {
    await notice("failed", 1, {}, {}, (w) => {
      w.tables.clients![0]!.email = null;
    });
    expect(texts().map((t) => t.body)).toMatchInlineSnapshot(`
      [
        "Ridge Paving: We couldn't charge your Visa ending 4242 for invoice #2 ($45.00). We'll try again on Dec 4. Pay it or update your card: https://ops.example.com/hub/own-invoice-30

      Reply STOP to opt out.",
      ]
    `);
  });
});

describe("autopay's copy of the agreement and its invite", () => {
  it("emails what the client agreed to, and texts when there is no email", async () => {
    const w = chargeWorld();
    expect(await sendAutopayAgreed(env as never, w.db, id(90))).toBe("sent");
    w.tables.messages!.length = 0;
    w.tables.clients![0]!.email = null;
    expect(await sendAutopayAgreed(env as never, w.db, id(90))).toBe("sent");
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Autopay is set up with Ridge Paving

      Hi Pat,

      You set up autopay with Ridge Paving on Nov 1. We'll charge your Visa ending 4242 at the end of the day of each visit.

      What you agreed to:

      We charge the card on file after each visit is done.

      Not you, or changed your mind? Turn it off here:

      https://ops.example.com/hub/own-client-10?view=autopay

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
    expect(texts().map((t) => t.body)).toMatchInlineSnapshot(`
      [
        "Ridge Paving: You set up autopay with Ridge Paving on Nov 1. We'll charge your Visa ending 4242 at the end of the day of each visit. Not you, or changed your mind? Turn it off here: https://ops.example.com/hub/own-client-10?view=autopay

      Reply STOP to opt out.",
      ]
    `);
  });

  it("invites a client to save a card, or to confirm the one brought in from Stripe", async () => {
    const w = chargeWorld();
    w.tables.autopay_authorizations!.length = 0;
    w.tables.client_payment_methods!.length = 0;
    const invite = (channel: "email" | "sms") => sendAutopayInvite(env as never, w.db, { companyId: CO, clientId: PAT, channel, baseUrl: BASE, createdBy: null });
    expect(await invite("email")).toEqual({ sent: true, detail: "Sent by email." });
    w.tables.messages!.length = 0;
    expect(await invite("sms")).toEqual({ sent: true, detail: "Sent by text." });
    w.tables.client_payment_methods!.push(card({ source: "stripe_import", created_at: "2026-11-30T00:00:00Z" }));
    w.tables.messages!.length = 0;
    expect(await invite("email")).toEqual({ sent: true, detail: "Sent by email." });
    expect(emails().map((e) => `${e.subject}\n${e.text}`)).toMatchInlineSnapshot(`
      [
        "Set up autopay with Ridge Paving
      Hi Pat,

      Thanks for choosing Ridge Paving. For your lawn care, we keep a card on file and charge it after each visit, so there's nothing to pay each time. Save yours securely with Stripe here (takes a minute):

      https://ops.example.com/hub/own-client-10?view=autopay

      You'll get a receipt after every visit. You can update your card or turn it off anytime.

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
        "Confirm autopay with Ridge Paving
      Hi Pat,

      We have your Visa ending 4242 on file. Tap below to confirm we can charge it after each visit:

      https://ops.example.com/hub/own-client-10?view=autopay

      You'll get a receipt after every visit.

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
      ]
    `);
    expect(emails().map((e) => e.html.match(/>(Save your card|Confirm autopay)</)?.[1])).toMatchInlineSnapshot(`
      [
        "Save your card",
        "Confirm autopay",
      ]
    `);
    expect(texts().map((t) => t.body)).toMatchInlineSnapshot(`
      [
        "Ridge Paving: thanks for choosing us. We keep a card on file and charge it after each visit. Save yours securely with Stripe: https://ops.example.com/hub/own-client-10?view=autopay

      Reply STOP to opt out.",
      ]
    `);
  });

  it("words the invite for a lawn company, or another trade, with or without receipts", () => {
    const lawn = { name: "Radford Lawn Care", trade_preset: "lawn_exterior", settings: {} };
    const roofer = { name: "Top Roofs", trade_preset: "roofing", settings: { autopay: { enabled: true, receipts: false } } };
    expect([autopayInviteText(lawn, "Pat", "LINK"), autopayInviteText(roofer, "Pat", "LINK"), autopayInviteText(lawn, "Pat", "LINK", "Visa ending 4242"), autopayInviteText(roofer, "Pat", "LINK", "Visa ending 4242")]).toMatchInlineSnapshot(`
      [
        {
          "email": "Hi Pat,

      Thanks for choosing Radford Lawn Care. For your lawn care, we keep a card on file and charge it after each visit, so there's nothing to pay each time. Save yours securely with Stripe here (takes a minute):

      LINK

      You'll get a receipt after every visit. You can update your card or turn it off anytime.

      Thanks,
      Radford Lawn Care",
          "sms": "Radford Lawn Care: thanks for choosing us. We keep a card on file and charge it after each visit. Save yours securely with Stripe: LINK",
        },
        {
          "email": "Hi Pat,

      Thanks for choosing Top Roofs. We keep a card on file and charge it after each visit, so there's nothing to pay each time. Save yours securely with Stripe here (takes a minute):

      LINK

      You can update your card or turn it off anytime.

      Thanks,
      Top Roofs",
          "sms": "Top Roofs: thanks for choosing us. We keep a card on file and charge it after each visit. Save yours securely with Stripe: LINK",
        },
        {
          "email": "Hi Pat,

      We have your Visa ending 4242 on file. Tap below to confirm we can charge it after each visit:

      LINK

      You'll get a receipt after every visit.

      Thanks,
      Radford Lawn Care",
          "sms": "Radford Lawn Care: We have your Visa ending 4242 on file. Tap below to confirm we can charge it after each visit: LINK",
        },
        {
          "email": "Hi Pat,

      We have your Visa ending 4242 on file. Tap below to confirm we can charge it after each visit:

      LINK

      Thanks,
      Top Roofs",
          "sms": "Top Roofs: We have your Visa ending 4242 on file. Tap below to confirm we can charge it after each visit: LINK",
        },
      ]
    `);
  });
});

// ---------------------------------------------------------------------------------------------
// Bookings and visit changes
// ---------------------------------------------------------------------------------------------

const booked = (values: Row = {}) => ({
  companyId: CO, clientId: PAT, requestId: REQUEST, visitId: VISIT, title: "Lawn mowing", startsAt: "2026-12-10T14:00:00Z", booked: true, text: true, details: null, ...values,
});

describe("a booking's confirmation", () => {
  const bookingWorld = () => {
    const w = world();
    w.company.settings = { ...w.company.settings };
    current.db = w.db;
    return w;
  };

  it("tells the client they're booked, by email with a link to change it, and by text", async () => {
    const w = bookingWorld();
    expect(await confirmBooking(env as never, w.db, booked({ details: "Deposit paid: $20.00. Then $45.00 a visit, every week." }), BASE)).toEqual({ emailed: true, texted: true });
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: You're booked for Thu, Dec 10, 9:00 AM

      Hi Pat,

      You're booked: Lawn mowing on Thu, Dec 10, 9:00 AM.

      Deposit paid: $20.00. Then $45.00 a visit, every week.

      Need to change it? You can ask to move or cancel it here:
      https://ops.example.com/hub/own-client-10

      Questions? Reply to this email or call 540-555-0100.

      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141"
    `);
    expect(emails()[0]!.html).toMatchInlineSnapshot(`
      "<!doctype html><html lang="en-US"><body style="margin:0;padding:24px 12px;background:#f6f5f1;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#0f2a35">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;border:1px solid #e3e2dd">
      <tr><td style="padding:20px 24px 0;font-weight:800;font-size:17px">Ridge Paving</td></tr>
      <tr><td style="padding:16px 24px 8px;font-size:15px;line-height:1.6"><p style="margin:0 0 16px">Hi Pat,</p><p style="margin:0 0 16px">You're booked: Lawn mowing on Thu, Dec 10, 9:00 AM.</p><p style="margin:0 0 16px">Deposit paid: $20.00. Then $45.00 a visit, every week.</p><p style="margin:0 0 16px">Need to change it? You can ask to move or cancel it here:<br><a href="https://ops.example.com/hub/own-client-10" style="color:#2c611a;font-weight:600;word-break:break-all">https://ops.example.com/hub/own-client-10</a></p><p style="margin:0 0 16px">Questions? Reply to this email or call 540-555-0100.</p><p style="margin:0 0 16px">Ridge Paving</p></td></tr>
      </table>
      <p style="max-width:560px;margin:12px auto 0;font-size:12px;color:#5f6f76;text-align:center">Ridge Paving · 1 Main St, Radford, VA, 24141</p>

      </td></tr></table></body></html>"
    `);
    expect(texts().map((t) => t.body)).toMatchInlineSnapshot(`
      [
        "Ridge Paving: You're booked: Lawn mowing on Thu, Dec 10, 9:00 AM. Deposit paid: $20.00. Then $45.00 a visit, every week. Questions? Call 540-555-0100.

      Reply STOP to opt out.",
      ]
    `);
    expect(w.tables.messages!.map((r) => [r.channel, r.subject, r.body])).toMatchInlineSnapshot(`
      [
        [
          "email",
          "You're booked for Thu, Dec 10, 9:00 AM",
          "Hi Pat,

      You're booked: Lawn mowing on Thu, Dec 10, 9:00 AM.

      Deposit paid: $20.00. Then $45.00 a visit, every week.

      Need to change it? You can ask to move or cancel it here:
      [Client Hub link]

      Questions? Reply to this email or call 540-555-0100.

      Ridge Paving",
        ],
        [
          "sms",
          undefined,
          "Ridge Paving: You're booked: Lawn mowing on Thu, Dec 10, 9:00 AM. Deposit paid: $20.00. Then $45.00 a visit, every week. Questions? Call 540-555-0100.",
        ],
      ]
    `);
  });

  it("says a request is waiting on the office, with no phone number to call", async () => {
    const w = bookingWorld();
    w.company.phone = null as never;
    await confirmBooking(env as never, w.db, booked({ booked: false, visitId: null }), BASE);
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: We got your request for Thu, Dec 10, 9:00 AM

      Hi Pat,

      We got your request for Lawn mowing on Thu, Dec 10, 9:00 AM. This time isn't confirmed yet: we'll let you know as soon as it is.

      Questions? Reply to this email.

      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141"
    `);
    expect(texts().map((t) => t.body)).toMatchInlineSnapshot(`
      [
        "Ridge Paving: We got your request for Lawn mowing on Thu, Dec 10, 9:00 AM. This time isn't confirmed yet: we'll let you know as soon as it is.

      Reply STOP to opt out.",
      ]
    `);
  });
});

describe("an answer to a request to move or cancel a visit", () => {
  const change = (kind: "reschedule" | "cancel", extra: Row = {}) => {
    const w = world({
      tables: {
        visit_change_requests: [{ id: id(400), company_id: CO, kind, status: "pending", starts_at: null, ends_at: null, scheduled_on: null, visit: { id: VISIT, title: "Lawn mowing", status: "scheduled", scheduled_on: "2026-12-10", starts_at: "2026-12-10T14:00:00Z", ends_at: "2026-12-10T15:00:00Z" }, client: { id: PAT, display_name: "Pat Lee", email: "pat@example.com", phone: "+15405550101" }, ...extra }],
        visits: [{ id: VISIT, company_id: CO, scheduled_on: "2026-12-10", starts_at: "2026-12-10T14:00:00Z", status: "scheduled" }],
      },
    });
    current.db = w.db;
    return w;
  };
  const answer = (w: ReturnType<typeof change>, approve: boolean, note?: string) =>
    answerVisitChange({ db: w.db, companyId: CO, role: "owner", userId: "u1", env: env as never } as never, env as never, id(400), { approve, note }, BASE);

  it("tells the client their visit is cancelled, or moved, or that it stays", async () => {
    const w1 = change("cancel");
    await answer(w1, true).catch(() => undefined);
    const w2 = change("cancel");
    await answer(w2, false, "We can't make it that day, sorry.").catch(() => undefined);
    const w3 = change("reschedule");
    await answer(w3, false, "").catch(() => undefined);
    const w4 = change("reschedule", { starts_at: "2026-12-11T15:00:00Z", ends_at: "2026-12-11T16:00:00Z", scheduled_on: "2026-12-11" });
    w4.tables.visit_change_requests![0]!.visit = { id: VISIT, title: "Lawn mowing", status: "scheduled", scheduled_on: "2026-12-11", starts_at: "2026-12-11T15:00:00Z", ends_at: "2026-12-11T16:00:00Z" };
    expect(await answer(w4, true)).toEqual({ status: "approved", emailed: true });
    expect(emails().map(read)).toMatchInlineSnapshot(`
      [
        "To: pat@example.com
      Subject: Your visit on Thu, Dec 10, 9:00 AM is cancelled

      Hi Pat,

      Your Lawn mowing visit on Thu, Dec 10, 9:00 AM is cancelled, as you asked.

      Questions? Reply to this email or call 540-555-0100.

      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141",
        "To: pat@example.com
      Subject: About your visit on Thu, Dec 10, 9:00 AM

      Hi Pat,

      We can't cancel your Lawn mowing visit, so it stays on Thu, Dec 10, 9:00 AM.

      We can't make it that day, sorry.

      Questions? Reply to this email or call 540-555-0100.

      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141",
        "To: pat@example.com
      Subject: About your visit on Thu, Dec 10, 9:00 AM

      Hi Pat,

      We can't move your Lawn mowing visit, so it stays on Thu, Dec 10, 9:00 AM.

      Questions? Reply to this email or call 540-555-0100.

      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141",
        "To: pat@example.com
      Subject: Your visit is now Fri, Dec 11, 10:00 AM

      Hi Pat,

      Your Lawn mowing visit is now Fri, Dec 11, 10:00 AM.

      Questions? Reply to this email or call 540-555-0100.

      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141",
      ]
    `);
  });
});

// ---------------------------------------------------------------------------------------------
// A calendar invite, the footer and unsubscribe words, the stop line, a website form's pages
// ---------------------------------------------------------------------------------------------

describe("a calendar invite", () => {
  it("is the company's name, the visit's title, its time and place", () => {
    const visit = { id: VISIT, title: "Lawn mowing", starts_at: "2026-12-10T14:00:00Z", ends_at: "2026-12-10T15:00:00Z" };
    expect(bookingCalendar({ name: "Ridge Paving" }, visit, { line1: "12 Oak Ln", city: "Radford" })).toMatchInlineSnapshot(`
      "BEGIN:VCALENDAR
      VERSION:2.0
      PRODID:-//Crewtavo//Schedule//EN
      CALSCALE:GREGORIAN
      METHOD:PUBLISH
      X-WR-CALNAME:Ridge Paving
      REFRESH-INTERVAL;VALUE=DURATION:PT30M
      X-PUBLISHED-TTL:PT30M
      BEGIN:VEVENT
      UID:00000000-0000-4000-8000-000000000040@crewtavo
      DTSTAMP:20261201T150000Z
      DTSTART:20261210T140000Z
      DTEND:20261210T150000Z
      SUMMARY:Ridge Paving: Lawn mowing
      LOCATION:12 Oak Ln\\, Radford
      END:VEVENT
      END:VCALENDAR
      "
    `);
    expect(buildCalendar("Ridge Paving", [{ uid: "a@crewtavo", title: "Ridge Paving: Lawn mowing", date: "2026-12-10", location: "12 Oak Ln, Radford", cancelled: true }])).toMatchInlineSnapshot(`
      "BEGIN:VCALENDAR
      VERSION:2.0
      PRODID:-//Crewtavo//Schedule//EN
      CALSCALE:GREGORIAN
      METHOD:PUBLISH
      X-WR-CALNAME:Ridge Paving
      REFRESH-INTERVAL;VALUE=DURATION:PT30M
      X-PUBLISHED-TTL:PT30M
      BEGIN:VEVENT
      UID:a@crewtavo
      DTSTAMP:20261201T150000Z
      DTSTART;VALUE=DATE:20261210
      DTEND;VALUE=DATE:20261211
      TRANSP:TRANSPARENT
      SUMMARY:Ridge Paving: Lawn mowing
      LOCATION:12 Oak Ln\\, Radford
      STATUS:CANCELLED
      END:VEVENT
      END:VCALENDAR
      "
    `);
  });
});

describe("an email's frame", () => {
  it("has the company's footer and an unsubscribe link, and button words by where the link goes", () => {
    const text = "Hi Pat,\n\nA campaign message.\n\nhttps://ops.example.com/hub/abc\n\nThanks,\nRidge Paving";
    const marketing = renderEmail({ companyName: "Ridge Paving", text, footer: "Ridge Paving · 1 Main St, Radford, VA, 24141", unsubscribeUrl: "https://ops.example.com/u/xyz", buttons: { "https://ops.example.com/hub/abc": "Request work" } });
    expect(marketing).toMatchInlineSnapshot(`
      {
        "html": "<!doctype html><html lang="en-US"><body style="margin:0;padding:24px 12px;background:#f6f5f1;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#0f2a35">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;border:1px solid #e3e2dd">
      <tr><td style="padding:20px 24px 0;font-weight:800;font-size:17px">Ridge Paving</td></tr>
      <tr><td style="padding:16px 24px 8px;font-size:15px;line-height:1.6"><p style="margin:0 0 16px">Hi Pat,</p><p style="margin:0 0 16px">A campaign message.</p><p style="margin:0 0 20px"><a href="https://ops.example.com/hub/abc" style="display:inline-block;background:#3b7d23;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:8px">Request work</a></p><p style="margin:0 0 16px">Thanks,<br>Ridge Paving</p></td></tr>
      </table>
      <p style="max-width:560px;margin:12px auto 0;font-size:12px;color:#5f6f76;text-align:center">Ridge Paving · 1 Main St, Radford, VA, 24141 · <a href="https://ops.example.com/u/xyz" style="color:#5f6f76">Unsubscribe</a></p>

      </td></tr></table></body></html>",
        "text": "Hi Pat,

      A campaign message.

      https://ops.example.com/hub/abc

      Thanks,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141

      Unsubscribe: https://ops.example.com/u/xyz",
      }
    `);
    const urls = ["https://ops.example.com/hub/abc?tip=1", "https://ops.example.com/hub/abc?view=autopay", "https://ops.example.com/hub/abc", "https://ops.example.com/refer/abc", "https://ops.example.com/api/public/r/abc", "https://ops.example.com/other"];
    expect(urls.map((url) => renderEmail({ companyName: "Ridge Paving", text: `Here:\n\n${url}` }).html.match(/border-radius:8px">([^<]*)</)?.[1])).toMatchInlineSnapshot(`
      [
        "Add a tip",
        "Manage autopay",
        "View online",
        "Request a quote",
        "Leave a review",
        "Open",
      ]
    `);
  });
});

describe("the line that says how to stop texts", () => {
  it("ends the first text a number gets, and a promotional one always", async () => {
    const w = world();
    current.db = w.db;
    const sent: string[] = [];
    const send = async (body: string) => (sent.push(body), { sent: true as const, id: "x" });
    await textWithStopLine(w.db, CO, "+15405550101", "Ridge Paving: Your visit is tomorrow.", send);
    await textWithStopLine(w.db, CO, "+15405550101", "Ridge Paving: Your visit is tomorrow.", send);
    await textWithStopLine(w.db, CO, "+15405550101", "Ridge Paving: A spring special.", send, { promotional: true });
    expect(sent).toMatchInlineSnapshot(`
      [
        "Ridge Paving: Your visit is tomorrow.

      Reply STOP to opt out.",
        "Ridge Paving: Your visit is tomorrow.",
        "Ridge Paving: A spring special.

      Reply STOP to opt out.",
      ]
    `);
  });
});

describe("a website form's pages for the person who filled it in", () => {
  const company = { name: "Green Lawn", logo: null, privacy_url: "https://greenlawn.example/privacy", color: null };
  it("says thanks, and says what went wrong with a way back", () => {
    expect(formPage({ title: "Thanks!", heading: "Thanks! Your message was sent.", text: "Green Lawn will get back to you soon.", company, back: "Back to the website" })).toMatchInlineSnapshot(`
      "<!doctype html>
      <html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
      <title>Thanks!</title>
      <style>
      :root{color-scheme:light;--bg:#f6f5f1;--card:#fff;--text:#0f2a35;--muted:#5f6f76;--line:#e3e2dd;--brand:#1f4e79;--on-brand:#ffffff;--good:#1f4e79;--good-bg:color-mix(in srgb,#1f4e79 12%,#fff);--problem:#a3461b;--problem-bg:#f8e7dc}
      *{box-sizing:border-box}
      body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:var(--bg);color:var(--text);font:16px/1.55 -apple-system,"Segoe UI",Helvetica,Arial,sans-serif}
      main{width:100%;max-width:440px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px 24px;text-align:center}
      img{max-width:100%;height:auto;margin:0 auto 18px;display:block}
      .brand{margin:0 0 18px;font-weight:800;font-size:17px}
      .mark{width:52px;height:52px;border-radius:50%;display:grid;place-items:center;margin:0 auto 14px;color:var(--good);background:var(--good-bg)}
      h1{font-size:21px;line-height:1.3;margin:0 0 8px}
      p{margin:0;color:var(--muted)}
      .foot{margin-top:20px;font-size:13px}
      .foot a{color:inherit}
      button{margin-top:22px;font:inherit;font-weight:700;color:var(--on-brand);background:var(--brand);border:0;border-radius:8px;padding:11px 20px;cursor:pointer}
      button:focus-visible{outline:2px solid var(--good);outline-offset:3px}
      </style></head>
      <body><main>
      <p class="brand">Green Lawn</p>
      <div class="mark"><svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
      <h1>Thanks! Your message was sent.</h1>
      <p>Green Lawn will get back to you soon.</p>
      <button type="button" id="back" hidden>Back to the website</button>
      <script>if (history.length > 1) { var b = document.getElementById("back"); b.hidden = false; b.onclick = function () { history.back(); }; }</script>
      <p class="foot"><a href="https://greenlawn.example/privacy" target="_blank" rel="noopener noreferrer">Privacy policy</a></p>
      </main></body></html>"
    `);
    expect(formPage({ title: "Not sent", heading: "Your message wasn't sent", text: "This form only takes messages from its own website.", company, back: "Go back to the form", tone: "problem" })).toMatchInlineSnapshot(`
      "<!doctype html>
      <html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
      <title>Not sent</title>
      <style>
      :root{color-scheme:light;--bg:#f6f5f1;--card:#fff;--text:#0f2a35;--muted:#5f6f76;--line:#e3e2dd;--brand:#1f4e79;--on-brand:#ffffff;--good:#1f4e79;--good-bg:color-mix(in srgb,#1f4e79 12%,#fff);--problem:#a3461b;--problem-bg:#f8e7dc}
      *{box-sizing:border-box}
      body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:var(--bg);color:var(--text);font:16px/1.55 -apple-system,"Segoe UI",Helvetica,Arial,sans-serif}
      main{width:100%;max-width:440px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px 24px;text-align:center}
      img{max-width:100%;height:auto;margin:0 auto 18px;display:block}
      .brand{margin:0 0 18px;font-weight:800;font-size:17px}
      .mark{width:52px;height:52px;border-radius:50%;display:grid;place-items:center;margin:0 auto 14px;color:var(--problem);background:var(--problem-bg)}
      h1{font-size:21px;line-height:1.3;margin:0 0 8px}
      p{margin:0;color:var(--muted)}
      .foot{margin-top:20px;font-size:13px}
      .foot a{color:inherit}
      button{margin-top:22px;font:inherit;font-weight:700;color:var(--on-brand);background:var(--brand);border:0;border-radius:8px;padding:11px 20px;cursor:pointer}
      button:focus-visible{outline:2px solid var(--good);outline-offset:3px}
      </style></head>
      <body><main>
      <p class="brand">Green Lawn</p>
      <div class="mark"><svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M12 7v6M12 16.5v.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></div>
      <h1>Your message wasn't sent</h1>
      <p>This form only takes messages from its own website.</p>
      <button type="button" id="back" hidden>Go back to the form</button>
      <script>if (history.length > 1) { var b = document.getElementById("back"); b.hidden = false; b.onclick = function () { history.back(); }; }</script>
      <p class="foot"><a href="https://greenlawn.example/privacy" target="_blank" rel="noopener noreferrer">Privacy policy</a></p>
      </main></body></html>"
    `);
  });
});


describe("a campaign's text", () => {
  it("is the business's words with its name in front and how to stop at the end", () => {
    expect(renderCampaignText("Spring special: {{link}}", "Pat Lee", { name: "Ridge Paving", phone: "540-555-0100" }, "https://ops.example.com/t/abc")).toMatchInlineSnapshot(`
      "Ridge Paving: Spring special: https://ops.example.com/t/abc

      Reply STOP to opt out."
    `);
  });
});

describe("the calendar file a client downloads from their page", () => {
  it("is the visit as the business and the client both read it", async () => {
    const w = world({
      tables: {
        visits: [{
          id: VISIT, company_id: CO, title: "Lawn mowing", scheduled_on: "2026-12-10", starts_at: "2026-12-10T14:00:00Z", ends_at: "2026-12-10T15:00:00Z", status: "scheduled",
          job: { client_id: PAT }, request: null, property: { line1: "12 Oak Ln", city: "Radford" }, company: { name: "Ridge Paving" },
        }, {
          id: id(41), company_id: CO, title: "Hedge trim", scheduled_on: "2026-12-11", starts_at: null, ends_at: null, status: "cancelled",
          job: { client_id: PAT }, request: null, property: null, company: { name: "Ridge Paving" },
        }],
      },
    });
    current.db = w.db;
    const real = await vi.importActual<typeof import("../src/lib/links")>("../src/lib/links");
    const token = (await real.clientLink(env as never, BASE, { c: CO, t: "client", id: PAT })).split("/hub/")[1]!;
    const files = [];
    for (const file of [VISIT, id(41)]) {
      const res = await app.request(`/api/hub/${token}/visits/${file}.ics`, {}, env as never);
      expect(res.status).toBe(200);
      files.push(await res.text());
    }
    expect(files).toMatchInlineSnapshot(`
      [
        "BEGIN:VCALENDAR
      VERSION:2.0
      PRODID:-//Crewtavo//Schedule//EN
      CALSCALE:GREGORIAN
      METHOD:PUBLISH
      X-WR-CALNAME:Ridge Paving
      REFRESH-INTERVAL;VALUE=DURATION:PT30M
      X-PUBLISHED-TTL:PT30M
      BEGIN:VEVENT
      UID:00000000-0000-4000-8000-000000000040@crewtavo
      DTSTAMP:20261201T150000Z
      DTSTART:20261210T140000Z
      DTEND:20261210T150000Z
      SUMMARY:Ridge Paving: Lawn mowing
      LOCATION:12 Oak Ln\\, Radford
      END:VEVENT
      END:VCALENDAR
      ",
        "BEGIN:VCALENDAR
      VERSION:2.0
      PRODID:-//Crewtavo//Schedule//EN
      CALSCALE:GREGORIAN
      METHOD:PUBLISH
      X-WR-CALNAME:Ridge Paving
      REFRESH-INTERVAL;VALUE=DURATION:PT30M
      X-PUBLISHED-TTL:PT30M
      BEGIN:VEVENT
      UID:00000000-0000-4000-8000-000000000041@crewtavo
      DTSTAMP:20261201T150000Z
      DTSTART;VALUE=DATE:20261211
      DTEND;VALUE=DATE:20261212
      TRANSP:TRANSPARENT
      SUMMARY:Ridge Paving: Hedge trim
      STATUS:CANCELLED
      END:VEVENT
      END:VCALENDAR
      ",
      ]
    `);
  });
});

describe("a website form's address, for the person who filled the form in", () => {
  const FORM = {
    id: id(500), key: "3fa9c2d71b", kind: "contact", name: "Contact form", email_to: ["office@greenlawn.example"], redirect_url: null, allowed_sites: [], bot_check: "off", bot_check_armed_at: null,
    company: { id: CO, name: "Green Lawn", settings: { website_forms: { enabled: true }, careers: { enabled: true } }, website: null },
  };
  const page = (html: string) => ({
    heading: html.match(/<h1>([^<]*)<\/h1>/)?.[1],
    text: html.match(/<\/h1>\n<p>([^<]*)<\/p>/)?.[1],
    back: html.match(/id="back" hidden>([^<]*)</)?.[1],
    privacy: html.match(/target="_blank"[^>]*>([^<]*)</)?.[1],
    lang: html.match(/<html lang="([^"]*)"/)?.[1],
    title: html.match(/<title>([^<]*)<\/title>/)?.[1],
  });

  it("thanks them, tells what the address is for, and says when there's no such form", async () => {
    const w = world({ tables: { website_forms: [FORM, { ...FORM, id: id(501), key: "9zz8yy7xx6", kind: "careers", name: "Jobs" }] } });
    current.db = w.db;
    const get = async (path: string) => {
      const res = await app.request(path, {}, env as never);
      return [res.status, page(await res.text())];
    };
    expect(await get("/f/3fa9c2d71b/thanks")).toMatchInlineSnapshot(`
      [
        200,
        {
          "back": "Back to the website",
          "heading": "Thanks! Your message was sent.",
          "lang": "en",
          "privacy": undefined,
          "text": "Green Lawn will get back to you soon.",
          "title": "Thanks!",
        },
      ]
    `);
    expect(await get("/f/9zz8yy7xx6/thanks")).toMatchInlineSnapshot(`
      [
        200,
        {
          "back": "Back to the website",
          "heading": "Thanks! Your application was sent.",
          "lang": "en",
          "privacy": undefined,
          "text": "Green Lawn will be in touch.",
          "title": "Thanks!",
        },
      ]
    `);
    expect(await get("/f/3fa9c2d71b")).toMatchInlineSnapshot(`
      [
        200,
        {
          "back": undefined,
          "heading": "Green Lawn's Contact form",
          "lang": "en",
          "privacy": undefined,
          "text": "This address takes messages from a form on Green Lawn's website. Use the form there to send one.",
          "title": "Contact form",
        },
      ]
    `);
    expect(await get("/f/9zz8yy7xx6")).toMatchInlineSnapshot(`
      [
        200,
        {
          "back": undefined,
          "heading": "Green Lawn's Jobs",
          "lang": "en",
          "privacy": undefined,
          "text": "This address takes job applications from a form on Green Lawn's website. Use the form there to apply.",
          "title": "Jobs",
        },
      ]
    `);
    expect(await get("/f/aaaaaaaaaa/thanks")).toMatchInlineSnapshot(`
      [
        404,
        {
          "back": undefined,
          "heading": "This form isn't here",
          "lang": "en",
          "privacy": undefined,
          "text": "It may have moved, or isn't taking messages right now.",
          "title": "Form not found",
        },
      ]
    `);
    expect(await (await app.request("/f/3fa9c2d71b/thanks", {}, env as never)).text()).toMatchInlineSnapshot(`
      "<!doctype html>
      <html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
      <title>Thanks!</title>
      <style>
      :root{color-scheme:light;--bg:#f6f5f1;--card:#fff;--text:#0f2a35;--muted:#5f6f76;--line:#e3e2dd;--brand:#1f4e79;--on-brand:#ffffff;--good:#1f4e79;--good-bg:color-mix(in srgb,#1f4e79 12%,#fff);--problem:#a3461b;--problem-bg:#f8e7dc}
      *{box-sizing:border-box}
      body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:var(--bg);color:var(--text);font:16px/1.55 -apple-system,"Segoe UI",Helvetica,Arial,sans-serif}
      main{width:100%;max-width:440px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px 24px;text-align:center}
      img{max-width:100%;height:auto;margin:0 auto 18px;display:block}
      .brand{margin:0 0 18px;font-weight:800;font-size:17px}
      .mark{width:52px;height:52px;border-radius:50%;display:grid;place-items:center;margin:0 auto 14px;color:var(--good);background:var(--good-bg)}
      h1{font-size:21px;line-height:1.3;margin:0 0 8px}
      p{margin:0;color:var(--muted)}
      .foot{margin-top:20px;font-size:13px}
      .foot a{color:inherit}
      button{margin-top:22px;font:inherit;font-weight:700;color:var(--on-brand);background:var(--brand);border:0;border-radius:8px;padding:11px 20px;cursor:pointer}
      button:focus-visible{outline:2px solid var(--good);outline-offset:3px}
      </style></head>
      <body><main>
      <p class="brand">Green Lawn</p>
      <div class="mark"><svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
      <h1>Thanks! Your message was sent.</h1>
      <p>Green Lawn will get back to you soon.</p>
      <button type="button" id="back" hidden>Back to the website</button>
      <script>if (history.length > 1) { var b = document.getElementById("back"); b.hidden = false; b.onclick = function () { history.back(); }; }</script>

      </main></body></html>"
    `);
  });

  it("says what went wrong, with a way back", async () => {
    const w = world({ tables: { website_forms: [{ ...FORM, allowed_sites: ["greenlawn.example"] }, { ...FORM, id: id(501), key: "9zz8yy7xx6", kind: "careers", name: "Jobs", allowed_sites: ["greenlawn.example"] }] } });
    current.db = w.db;
    const post = async (key: string, headers: Record<string, string> = {}) => {
      const res = await app.request(`/f/${key}`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://evil.example", ...headers }, body: "email=a%40b.co" }, env as never);
      return [res.status, page(await res.text())];
    };
    expect(await post("3fa9c2d71b")).toMatchInlineSnapshot(`
      [
        403,
        {
          "back": "Go back to the form",
          "heading": "Your message wasn't sent",
          "lang": "en",
          "privacy": undefined,
          "text": "This form only takes messages from its own website.",
          "title": "Not sent",
        },
      ]
    `);
    expect(await post("9zz8yy7xx6")).toMatchInlineSnapshot(`
      [
        403,
        {
          "back": "Go back to the form",
          "heading": "Your message wasn't sent",
          "lang": "en",
          "privacy": undefined,
          "text": "This form only takes messages from its own website.",
          "title": "Not sent",
        },
      ]
    `);
    expect(await post("aaaaaaaaaa")).toMatchInlineSnapshot(`
      [
        404,
        {
          "back": "Go back to the form",
          "heading": "Your message wasn't sent",
          "lang": "en",
          "privacy": undefined,
          "text": "This form isn't taking messages right now. Call or email the business instead.",
          "title": "Not sent",
        },
      ]
    `);
    const json = await app.request("/f/3fa9c2d71b", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: "{}" }, env as never);
    expect([json.status, await json.json()]).toMatchInlineSnapshot(`
      [
        403,
        {
          "error": "This form only takes messages from its own website.",
          "errors": [
            {
              "message": "This form only takes messages from its own website.",
            },
          ],
          "ok": false,
        },
      ]
    `);
  });
});
