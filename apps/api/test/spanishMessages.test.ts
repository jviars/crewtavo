/**
 * What a Spanish-speaking client is sent: the quote, the invoice and its reminder, a text with how to
 * stop, autopay's receipt and notice, a booking's confirmation, the calendar file and the website
 * form's pages, all in usted, with language choice on (as it is only here). The English they must
 * stay is in englishMessages.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forClients, languageChoice, setLanguageChoice, translator } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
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
  setLanguageChoice(true);
  installSpanish();
  m.stripeAccess.mockResolvedValue(null);
  m.stripeCapabilities.mockResolvedValue({ connected: true, own: true, livemode: true, autopay: true, refunds: true, webhook_current: true });
});
afterEach(() => {
  vi.useRealTimers();
  setLanguageChoice(false);
});


const line = (values: Row = {}) => ({ id: id(200), option_id: null, quantity: 1, unit_price: 18304, taxable: false, optional: false, selected: true, ...values });
const quote = (w: ReturnType<typeof world>, values: Row = {}) => ({
  id: QUOTE, company_id: CO, number: 12, status: "draft", total: 18304, tax_rate: 0, discount_amount: 0, promo: null, client_id: PAT, range_low: null, range_high: null,
  range_accepted_at: null, priced_on_site_at: null, exact_sent_at: null, recurrence_rule: null, client: w.embeddedClient, lines: [line()], options: [], ...values,
});
const invoice = (w: ReturnType<typeof world>, values: Row = {}) => ({
  id: INVOICE, company_id: CO, number: 7, status: "draft", total: 400, balance_due: 400, due_on: "2026-12-15", client_id: PAT, client: w.embeddedClient, lines: [{ id: id(201) }], ...values,
});
const scope = (w: ReturnType<typeof world>) => ({ db: w.db, env: env as never, companyId: CO, baseUrl: BASE });

const chargeWorld = (charge: Row = {}, options: { preset?: string; settings?: Row; jobTitle?: string | null; invoiceValues?: Row; method?: Row | null; clientLocale?: "es" | "en" | null; companyLocale?: "es" | "en" } = {}) => {
  const w = world({
    preset: options.preset ?? "lawn_exterior",
    settings: options.settings,
    clientLocale: options.clientLocale === undefined ? "es" : options.clientLocale ?? undefined,
    companyLocale: options.companyLocale,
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
const booked = (values: Row = {}) => ({
  companyId: CO, clientId: PAT, requestId: REQUEST, visitId: VISIT, title: "Lawn mowing", startsAt: "2026-12-10T14:00:00Z", booked: true, text: true, details: null, ...values,
});

it("is checked with language choice on, and Spanish installed", () => expect(languageChoice()).toBe(true));

describe("a quote sent to a Spanish-speaking client", () => {
  it("goes out in Spanish, with usted, by email and by text with how to stop", async () => {
    const w = world({ clientLocale: "es", tables: { quotes: [] } });
    w.tables.quotes!.push(quote(w));
    current.db = w.db;
    await sendQuote(scope(w), QUOTE, { channel: "email" });
    w.tables.quotes![0]!.status = "draft";
    await sendQuote(scope(w), QUOTE, { channel: "sms" });
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Cotización n.º 12 de Ridge Paving

      Hola, Pat:

      Gracias por la oportunidad. Esta es su cotización ($18,304.00). Puede revisar los detalles, elegir las opciones que desee y aprobarla en línea:

      https://ops.example.com/hub/own-quote-20

      Gracias,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
    expect(emails()[0]!.html).toContain('lang="es-US"');
    expect(texts()[0]!.body).toMatchInlineSnapshot(`
      "Ridge Paving: Gracias por la oportunidad. Esta es su cotización ($18,304.00). Puede revisar los detalles, elegir las opciones que desee y aprobarla en línea: https://ops.example.com/hub/own-quote-20

      Responda STOP para dejar de recibir mensajes."
    `);
    expect(w.tables.messages!.map((r) => [r.channel, r.subject])).toMatchInlineSnapshot(`
      [
        [
          "email",
          "Cotización n.º 12",
        ],
        [
          "sms",
          "Cotización n.º 12",
        ],
      ]
    `);
  });

  it("says what a repeating quote costs each visit, and how many options it offers", async () => {
    const w = world({ clientLocale: "es", tables: { quotes: [] } });
    w.tables.quotes!.push(quote(w, { recurrence_rule: "FREQ=WEEKLY" }));
    current.db = w.db;
    await sendQuote(scope(w), QUOTE, { channel: "email" });
    w.tables.quotes![0]!.recurrence_rule = null;
    w.tables.quotes![0]!.status = "draft";
    w.tables.quotes![0]!.lines = [line({ id: id(210), option_id: id(211), unit_price: 9000 }), line({ id: id(212), option_id: id(213), unit_price: 12000 })];
    w.tables.quotes![0]!.options = [{ id: id(211) }, { id: id(213) }];
    await sendQuote(scope(w), QUOTE, { channel: "email" });
    expect(emails().map((e) => e.text.split("\n\n")[1])).toMatchInlineSnapshot(`
      [
        "Gracias por la oportunidad. Esta es su cotización ($18,304.00 por visita). Puede revisar los detalles, elegir las opciones que desee y aprobarla en línea:",
        "Gracias por la oportunidad. Esta es su cotización, con 2 opciones desde $9,000.00. Puede compararlas, elegir la que quiera y aprobarla en línea:",
      ]
    `);
  });

  it("goes out as a price range in Spanish, with the amounts in dollars", async () => {
    const w = world({ clientLocale: "es", tables: { quotes: [] } });
    w.tables.quotes!.push(quote(w, { range_low: 18300, range_high: 24600, status: "draft" }));
    current.db = w.db;
    const result = rangeMessage({ name: "Ridge Paving", currency: "USD" }, 18300, 24600, 2, forClients(translator("es")));
    expect(result).toMatchInlineSnapshot(`
      {
        "intro": "Gracias por permitirnos revisar su techo. Según nuestras mediciones, su techo nuevo costará entre $18,300 y $24,600, según la opción que elija. Puede ver las opciones y avisarnos cuándo quiere que vayamos:",
        "subject": "Su estimado de techo de Ridge Paving",
      }
    `);
    expect(optionsMessage("USD", [9000, 12000], forClients(translator("es")))).toMatchInlineSnapshot(`
      {
        "intro": "Gracias por la oportunidad. Esta es su cotización, con 2 opciones desde $9,000.00. Puede compararlas, elegir la que quiera y aprobarla en línea:",
      }
    `);
    expect(rangeMessage({ name: "Ridge Paving", currency: "USD" }, 18300, 24600, 0)).toEqual({ intro: expect.stringContaining("Thanks for having us look at your roof"), subject: "Your roof estimate from Ridge Paving" });
  });

  it("keeps what the business typed exactly as typed", async () => {
    const w = world({ clientLocale: "es", tables: { quotes: [] } });
    w.tables.quotes!.push(quote(w));
    current.db = w.db;
    await sendQuote(scope(w), QUOTE, { channel: "email", subject: "Your paving quote", message: "Here you go, thanks for waiting." });
    const sent = emails()[0]!;
    expect(sent.subject).toBe("Your paving quote");
    expect(sent.text).toContain("Hola, Pat:\n\nHere you go, thanks for waiting.\n\n");
    expect(sent.text).toContain("Gracias,\nRidge Paving");
  });

  it("writes the send dialog's subject in the client's language when it wasn't changed", async () => {
    const w = world({ clientLocale: "es", tables: { quotes: [] } });
    w.tables.quotes!.push(quote(w));
    current.db = w.db;
    await sendQuote(scope(w), QUOTE, { channel: "email", subject: "Quote #12 from Ridge Paving", subject_as_offered: true });
    expect(emails()[0]!.subject).toBe("Cotización n.º 12 de Ridge Paving");
  });

  it("speaks the business's language when the client has none, and English when neither does", async () => {
    const send = async (clientLocale: "es" | undefined, companyLocale: "es" | undefined) => {
      const w = world({ clientLocale, companyLocale, tables: { quotes: [] } });
      w.tables.quotes!.push(quote(w));
      current.db = w.db;
      m.sendEmail.mockClear();
      await sendQuote(scope(w), QUOTE, { channel: "email" });
      return emails()[0]!.subject;
    };
    expect(await send(undefined, "es")).toBe("Cotización n.º 12 de Ridge Paving");
    expect(await send("es", undefined)).toBe("Cotización n.º 12 de Ridge Paving");
    expect(await send(undefined, undefined)).toBe("Quote #12 from Ridge Paving");
  });

  it("stays English while language choice is off, whatever the client's language", async () => {
    setLanguageChoice(false);
    const w = world({ clientLocale: "es", companyLocale: "es", tables: { quotes: [] } });
    w.tables.quotes!.push(quote(w));
    current.db = w.db;
    await sendQuote(scope(w), QUOTE, { channel: "email" });
    expect(emails()[0]!.subject).toBe("Quote #12 from Ridge Paving");
    expect(emails()[0]!.text).toContain("Hi Pat,");
    expect(emails()[0]!.html).toContain('lang="en-US"');
  });
});

describe("an invoice and its reminder, to a Spanish-speaking client", () => {
  it("goes out in Spanish, with where to view or pay it, and the note an automatic send brings", async () => {
    const w = world({ clientLocale: "es", tables: { invoices: [] } });
    w.tables.invoices!.push(invoice(w));
    current.db = w.db;
    await sendInvoice(scope(w), INVOICE, { channel: "email" });
    w.tables.invoices![0]!.status = "draft";
    m.stripeAccess.mockResolvedValue({ key: "rk_live_own", own: true });
    await sendInvoice(scope(w), INVOICE, { channel: "email" }, { note: "This invoice is above the amount you agreed to have taken automatically, so it's yours to pay." });
    await sendInvoice(scope(w), INVOICE, { channel: "sms" });
    expect(emails().map(read)).toMatchInlineSnapshot(`
      [
        "To: pat@example.com
      Subject: Factura n.º 7 de Ridge Paving

      Hola, Pat:

      Esta es su factura por $400.00. Puede verla en línea:

      https://ops.example.com/hub/own-invoice-30

      Gracias,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
        "To: pat@example.com
      Subject: Factura n.º 7 de Ridge Paving

      Hola, Pat:

      Esta es su factura por $400.00. Esta factura supera el monto que usted aceptó que se cobrara automáticamente, así que le corresponde pagarla. Puede verla y pagarla en línea:

      https://ops.example.com/hub/own-invoice-30

      Gracias,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
      ]
    `);
    expect(texts().map((t) => t.body)).toMatchInlineSnapshot(`
      [
        "Ridge Paving: Esta es su factura por $400.00. Puede verla y pagarla en línea: https://ops.example.com/hub/own-invoice-30

      Responda STOP para dejar de recibir mensajes.",
      ]
    `);
  });

  it("reminds, in Spanish, of what's due, what was due and what has no date", async () => {
    const w = world({ clientLocale: "es", tables: { invoices: [] } });
    w.tables.invoices!.push(
      invoice(w, { id: id(231), number: 4, status: "sent", due_on: "2026-12-15" }),
      invoice(w, { id: id(232), number: 5, status: "sent", due_on: "2026-11-29" }),
      invoice(w, { id: id(233), number: 6, status: "sent", due_on: null, balance_due: 1234.5 }),
    );
    current.db = w.db;
    expect(await remindInvoices(scope(w), [id(231), id(232), id(233)])).toEqual({ sent: 3, skipped: [] });
    expect(emails().map(read)).toMatchInlineSnapshot(`
      [
        "To: pat@example.com
      Subject: Recordatorio: factura n.º 4 de Ridge Paving

      Hola, Pat:

      Un recordatorio amable: aún se debe $400.00 de la factura n.º 4, que vence el 15 de diciembre. Puede verla en línea:

      https://ops.example.com/hub/own-invoice-31

      Gracias,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
        "To: pat@example.com
      Subject: Recordatorio: factura n.º 5 de Ridge Paving

      Hola, Pat:

      Un recordatorio amable: aún se debe $400.00 de la factura n.º 5, que venció el 29 de noviembre. Puede verla en línea:

      https://ops.example.com/hub/own-invoice-32

      Gracias,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
        "To: pat@example.com
      Subject: Recordatorio: factura n.º 6 de Ridge Paving

      Hola, Pat:

      Un recordatorio amable: aún se debe $1,234.50 de la factura n.º 6. Puede verla en línea:

      https://ops.example.com/hub/own-invoice-33

      Gracias,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
      ]
    `);
  });
});

describe("a text's line about how to stop", () => {
  it("is in Spanish and keeps STOP, and isn't doubled when the text already tells how", async () => {
    const admin = world().db;
    current.db = admin;
    const sent: string[] = [];
    const send = async (body: string) => {
      sent.push(body);
      return { sent: true as const, id: "SM" };
    };
    await textWithStopLine(admin, CO, "+15405550199", "Ridge Paving: Hola.", send, { stopLine: "Responda STOP para dejar de recibir mensajes." });
    await textWithStopLine(admin, CO, "+15405550198", "Ridge Paving: Responda STOP para no recibir más.", send, { promotional: true, stopLine: "Responda STOP para dejar de recibir mensajes." });
    expect(sent).toMatchInlineSnapshot(`
      [
        "Ridge Paving: Hola.

      Responda STOP para dejar de recibir mensajes.",
        "Ridge Paving: Responda STOP para no recibir más.",
      ]
    `);
    expect(renderCampaignText("Oferta: {{link}}", "Pat Lee", { name: "Ridge Paving", phone: "540-555-0100" }, "https://x.test/t/a", "Responda STOP para dejar de recibir mensajes.")).toMatchInlineSnapshot(`
      "Ridge Paving: Oferta: https://x.test/t/a

      Responda STOP para dejar de recibir mensajes."
    `);
  });
});

describe("autopay's messages to a Spanish-speaking client", () => {
  it("thanks them for the charge in Spanish, with a tip and a way to change the card", async () => {
    const w = chargeWorld();
    expect(await sendAutopayReceipt(env as never, w.db, CHARGE)).toBe("sent");
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Recibo de la factura n.º 2

      Hola, Pat:

      Cargamos $45.00 a su Visa terminada en 4242 por Weekly mow (factura n.º 2). Gracias.

      ¿Agregar una propina para la cuadrilla?

      https://ops.example.com/hub/own-invoice-30?tip=1

      Puede cambiar su tarjeta o desactivar el pago automático cuando quiera:

      https://ops.example.com/hub/own-client-10?view=autopay

      Gracias,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
    expect(w.tables.messages!.map((r) => r.subject)).toMatchInlineSnapshot(`
      [
        "Recibo de la factura n.º 2",
      ]
    `);
  });

  it("has Spanish for a receipt with no job, no amount and no card, and for credit that paid it", async () => {
    const a = chargeWorld({ charged_amount: null }, { jobTitle: null, method: null });
    a.tables.payments = [];
    await sendAutopayReceipt(env as never, a.db, CHARGE);
    const b = chargeWorld({ charged_amount: 0 });
    await sendAutopayReceipt(env as never, b.db, CHARGE);
    expect(emails().map((e) => e.text.split("\n\n")[1])).toMatchInlineSnapshot(`
      [
        "La factura n.º 2 se pagó con el crédito de su cuenta, por lo que no se hizo ningún cargo. Gracias.",
        "La factura n.º 2 de Weekly mow se pagó con el crédito de su cuenta, por lo que no se hizo ningún cargo a su Visa terminada en 4242. Gracias.",
      ]
    `);
  });

  it("says in Spanish the card couldn't be charged, and when it's tried again", async () => {
    const w = chargeWorld({ status: "failed", failures: 1, last_error: "Your card was declined." }, { invoiceValues: { balance_due: 45, status: "sent" } });
    await sendAutopayNotice(env as never, w.db, CHARGE, "failed", 1);
    const x = chargeWorld({ status: "needs_client", failures: 2, last_error: "Your card was declined." }, { invoiceValues: { balance_due: 45, status: "sent" } });
    await sendAutopayNotice(env as never, x.db, CHARGE, "needs_client", 2);
    expect(emails().map(read)).toMatchInlineSnapshot(`
      [
        "To: pat@example.com
      Subject: No pudimos cobrar su tarjeta por la factura n.º 2

      Hola, Pat:

      No pudimos cobrar la factura n.º 2 ($45.00) a su Visa terminada en 4242. Su banco indicó: Your card was declined. Lo intentaremos de nuevo el 4 dic. Puede pagarla ahora o actualizar su tarjeta:

      https://ops.example.com/hub/own-invoice-30

      https://ops.example.com/hub/own-client-10?view=autopay

      Gracias,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
        "To: pat@example.com
      Subject: No pudimos cobrar su tarjeta por la factura n.º 2

      Hola, Pat:

      No pudimos cobrar de nuevo la factura n.º 2 ($45.00) a su Visa terminada en 4242, por lo que el pago automático está en pausa hasta que actualice su tarjeta. Su banco indicó: Your card was declined. Puede pagarla ahora o actualizar su tarjeta:

      https://ops.example.com/hub/own-invoice-30

      https://ops.example.com/hub/own-client-10?view=autopay

      Gracias,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
      ]
    `);
  });

  it("texts a client with no email, and the text is short, with the Spanish line about how to stop", async () => {
    const w = chargeWorld({ status: "failed", failures: 1, last_error: "Your card was declined." }, { invoiceValues: { balance_due: 45, status: "sent" } });
    w.tables.clients![0]!.email = null;
    await sendAutopayNotice(env as never, w.db, CHARGE, "failed", 1);
    expect(texts().map((t) => t.body)).toMatchInlineSnapshot(`
      [
        "Ridge Paving: No pudimos cobrar la factura n.º 2 ($45.00) a su Visa terminada en 4242. Lo intentaremos de nuevo el 4 dic. Pague o actualice su tarjeta: https://ops.example.com/hub/own-invoice-30

      Responda STOP para dejar de recibir mensajes.",
      ]
    `);
  });

  it("copies the agreement in Spanish, as typed in the terms, and invites in Spanish", async () => {
    const w = chargeWorld();
    expect(await sendAutopayAgreed(env as never, w.db, id(90))).toBe("sent");
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: El pago automático está activado con Ridge Paving

      Hola, Pat:

      Usted activó el pago automático con Ridge Paving el 1 nov. Haremos el cargo a su Visa terminada en 4242 al final del día de cada visita.

      Lo que usted aceptó:

      We charge the card on file after each visit is done.

      ¿No fue usted, o cambió de opinión? Desactívelo aquí:

      https://ops.example.com/hub/own-client-10?view=autopay

      Gracias,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100"
    `);
    const v = chargeWorld();
    v.tables.autopay_authorizations!.length = 0;
    v.tables.client_payment_methods!.length = 0;
    const invite = (channel: "email" | "sms") => sendAutopayInvite(env as never, v.db, { companyId: CO, clientId: PAT, channel, baseUrl: BASE, createdBy: null });
    m.sendEmail.mockClear();
    await invite("email");
    await invite("sms");
    expect(emails().map(read)).toMatchInlineSnapshot(`
      [
        "To: pat@example.com
      Subject: Configure el pago automático con Ridge Paving

      Hola, Pat:

      Gracias por elegir a Ridge Paving. Para el cuidado de su césped, mantenemos una tarjeta guardada y la cobramos después de cada visita, así que no tiene que pagar cada vez. Guarde la suya de forma segura con Stripe aquí (toma un minuto):

      https://ops.example.com/hub/own-client-10?view=autopay

      Recibirá un recibo después de cada visita. Puede actualizar su tarjeta o desactivarlo cuando quiera.

      Gracias,
      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141 · 540-555-0100",
      ]
    `);
    expect(texts().map((t) => t.body)).toMatchInlineSnapshot(`
      [
        "Ridge Paving: gracias por elegirnos. Mantenemos una tarjeta guardada y la cobramos después de cada visita. Guarde la suya de forma segura con Stripe: https://ops.example.com/hub/own-client-10?view=autopay

      Responda STOP para dejar de recibir mensajes.",
      ]
    `);
  });
});

describe("a booking's confirmation, in Spanish", () => {
  const spanish = () => {
    const w = world({ clientLocale: "es" });
    current.db = w.db;
    return w;
  };

  it("tells the client they're booked, with a link to change it and the deposit paid, by email and by text", async () => {
    const w = spanish();
    const { pricedWords } = await import("../src/services/formBookings");
    expect(await confirmBooking(env as never, w.db, booked({ details: (t: never) => pricedWords({ deposit: 20, total: 45, per_visit: 45, every_weeks: 1, currency: "USD" }, t) }), BASE)).toEqual({ emailed: true, texted: true });
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Su reserva está confirmada para jue, 10 de dic, 9:00 a.m.

      Hola, Pat:

      Su reserva está confirmada: Lawn mowing, jue, 10 de dic, 9:00 a.m.

      Anticipo pagado: $20.00. Después, $45.00 por visita, cada semana.

      ¿Necesita cambiarla? Puede pedir que se mueva o se cancele aquí:
      https://ops.example.com/hub/own-client-10

      ¿Preguntas? Responda a este correo o llame al 540-555-0100.

      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141"
    `);
    expect(texts()[0]!.body).toMatchInlineSnapshot(`
      "Ridge Paving: Su reserva está confirmada: Lawn mowing, jue, 10 de dic, 9:00 a.m. Anticipo pagado: $20.00. Después, $45.00 por visita, cada semana. ¿Preguntas? Llame al 540-555-0100.

      Responda STOP para dejar de recibir mensajes."
    `);
  });

  it("says a request is waiting on the office, in Spanish", async () => {
    const w = spanish();
    await confirmBooking(env as never, w.db, booked({ booked: false, visitId: null }), BASE);
    expect(read(emails()[0]!)).toMatchInlineSnapshot(`
      "To: pat@example.com
      Subject: Recibimos su solicitud para jue, 10 de dic, 9:00 a.m.

      Hola, Pat:

      Recibimos su solicitud de Lawn mowing para jue, 10 de dic, 9:00 a.m. Este horario aún no está confirmado: le avisaremos en cuanto lo esté.

      ¿Preguntas? Responda a este correo o llame al 540-555-0100.

      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141"
    `);
  });

  it("words what was paid and what is to come in Spanish", async () => {
    const { pricedWords } = await import("../src/services/formBookings");
    const t = forClients(translator("es"));
    expect(pricedWords({ deposit: 20, total: 45, per_visit: 45, every_weeks: 1, currency: "USD" }, t)).toMatchInlineSnapshot(`"Anticipo pagado: $20.00. Después, $45.00 por visita, cada semana."`);
    expect(pricedWords({ deposit: 0, total: 450, per_visit: 45, every_weeks: 2, currency: "USD" }, t)).toMatchInlineSnapshot(`"Total: $450.00. Después, $45.00 por visita, cada 2 semanas."`);
    expect(pricedWords({ deposit: 20, total: 45, per_visit: 45, every_weeks: 1, currency: "USD" })).toBe("Deposit paid: $20.00. Then $45.00 a visit, every week.");
  });
});

describe("an answer to a request to move or cancel a visit, in Spanish", () => {
  const change = (kind: "reschedule" | "cancel", extra: Row = {}, title = "Lawn mowing") => {
    const w = world({
      clientLocale: "es",
      tables: {
        visit_change_requests: [{ id: id(400), company_id: CO, kind, status: "pending", starts_at: null, ends_at: null, scheduled_on: null, visit: { id: VISIT, title, status: "scheduled", scheduled_on: "2026-12-10", starts_at: "2026-12-10T14:00:00Z", ends_at: "2026-12-10T15:00:00Z" }, client: { id: PAT, display_name: "Pat Lee", email: "pat@example.com", phone: "+15405550101", locale: "es" }, ...extra }],
        visits: [{ id: VISIT, company_id: CO, scheduled_on: "2026-12-10", starts_at: "2026-12-10T14:00:00Z", status: "scheduled" }],
      },
    });
    current.db = w.db;
    return w;
  };
  const answer = (w: ReturnType<typeof change>, approve: boolean, note?: string) =>
    answerVisitChange({ db: w.db, companyId: CO, role: "owner", userId: "u1", env: env as never } as never, env as never, id(400), { approve, note }, BASE);

  it("says their visit is cancelled, or that it stays, with the office's note as typed", async () => {
    await answer(change("cancel"), true).catch(() => undefined);
    await answer(change("cancel"), false, "We can't make it that day, sorry.").catch(() => undefined);
    await answer(change("reschedule"), false, "").catch(() => undefined);
    expect(emails().map(read)).toMatchInlineSnapshot(`
      [
        "To: pat@example.com
      Subject: Su visita (jue, 10 de dic, 9:00 a.m.) está cancelada

      Hola, Pat:

      Su visita de Lawn mowing (jue, 10 de dic, 9:00 a.m.) está cancelada, como usted lo pidió.

      ¿Preguntas? Responda a este correo o llame al 540-555-0100.

      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141",
        "To: pat@example.com
      Subject: Sobre su visita (jue, 10 de dic, 9:00 a.m.)

      Hola, Pat:

      No podemos cancelar su visita de Lawn mowing, por lo que sigue programada para jue, 10 de dic, 9:00 a.m.

      We can't make it that day, sorry.

      ¿Preguntas? Responda a este correo o llame al 540-555-0100.

      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141",
        "To: pat@example.com
      Subject: Sobre su visita (jue, 10 de dic, 9:00 a.m.)

      Hola, Pat:

      No podemos mover su visita de Lawn mowing, por lo que sigue programada para jue, 10 de dic, 9:00 a.m.

      ¿Preguntas? Responda a este correo o llame al 540-555-0100.

      Ridge Paving

      Ridge Paving · 1 Main St, Radford, VA, 24141",
      ]
    `);
  });

  it("renders a generated snow visit title in the client's language, without touching a typed title", async () => {
    await answer(change("cancel", {}, "Salt: Smith lot (push 1 of 2)"), true).catch(() => undefined);
    expect(emails()[0]!.subject).toBe("Su visita (jue, 10 de dic, 9:00 a.m.) está cancelada");
    expect(emails()[0]!.text).toContain("Su visita de Pasada de sal: Smith lot (pasada 1 de 2) (jue, 10 de dic, 9:00 a.m.) está cancelada, como usted lo pidió.");
  });
});

describe("the calendar files, in Spanish", () => {
  it("adds a line in Spanish to a booked time's file, and nothing while language choice is off", () => {
    const visit = { id: VISIT, title: "Lawn mowing", starts_at: "2026-12-10T14:00:00Z", ends_at: "2026-12-10T15:00:00Z" };
    expect(bookingCalendar({ name: "Ridge Paving" }, visit, { line1: "12 Oak Ln", city: "Radford" }, "es")).toMatchInlineSnapshot(`
      "BEGIN:VCALENDAR
      VERSION:2.0
      PRODID:-//Crewtavo//Schedule//EN
      CALSCALE:GREGORIAN
      METHOD:PUBLISH
      X-WR-CALNAME;LANGUAGE=es:Ridge Paving
      REFRESH-INTERVAL;VALUE=DURATION:PT30M
      X-PUBLISHED-TTL:PT30M
      BEGIN:VEVENT
      UID:00000000-0000-4000-8000-000000000040@crewtavo
      DTSTAMP:20261201T150000Z
      DTSTART:20261210T140000Z
      DTEND:20261210T150000Z
      SUMMARY;LANGUAGE=es:Ridge Paving: Lawn mowing
      LOCATION:12 Oak Ln\\, Radford
      DESCRIPTION;LANGUAGE=es:Su visita con Ridge Paving.
      END:VEVENT
      END:VCALENDAR
      "
    `);
    expect(bookingCalendar({ name: "Ridge Paving" }, visit, null, "en")).not.toContain("DESCRIPTION");
    setLanguageChoice(false);
    expect(bookingCalendar({ name: "Ridge Paving" }, visit, null, "es")).not.toContain("DESCRIPTION");
    expect(bookingCalendar({ name: "Ridge Paving" }, visit, null, "es")).not.toContain("LANGUAGE");
    setLanguageChoice(true);
    const snow = { ...visit, title: "Salt: Smith lot (push 1 of 2)" };
    expect(bookingCalendar({ name: "Ridge Paving" }, snow, null, "es")).toContain("SUMMARY;LANGUAGE=es:Ridge Paving: Pasada de sal: Smith lot (pasada 1 de 2)");
    expect(bookingCalendar({ name: "Ridge Paving" }, snow, null, "en")).toContain("SUMMARY:Ridge Paving: Salt: Smith lot (push 1 of 2)");
  });

  it("is the visit in Spanish when a client downloads it from their page, cancelled or not", async () => {
    const w = world({
      clientLocale: "es",
      tables: {
        visits: [{
          id: VISIT, company_id: CO, title: "Lawn mowing", scheduled_on: "2026-12-10", starts_at: "2026-12-10T14:00:00Z", ends_at: "2026-12-10T15:00:00Z", status: "scheduled",
          job: { client_id: PAT }, request: null, property: { line1: "12 Oak Ln", city: "Radford" }, company: { name: "Ridge Paving", settings: w0().settings },
        }, {
          id: id(41), company_id: CO, title: "Hedge trim", scheduled_on: "2026-12-11", starts_at: null, ends_at: null, status: "cancelled",
          job: { client_id: PAT }, request: null, property: null, company: { name: "Ridge Paving", settings: w0().settings },
        }, {
          id: id(42), company_id: CO, title: "Smith lot (push 2 of 3)", scheduled_on: "2026-12-12", starts_at: null, ends_at: null, status: "scheduled",
          job: { client_id: PAT }, request: null, property: null, company: { name: "Ridge Paving", settings: w0().settings },
        }],
      },
    });
    current.db = w.db;
    const real = await vi.importActual<typeof import("../src/lib/links")>("../src/lib/links");
    const token = (await real.clientLink(env as never, BASE, { c: CO, t: "client", id: PAT })).split("/hub/")[1]!;
    const files = [];
    for (const file of [VISIT, id(41), id(42)]) {
      const res = await app.request(`/api/hub/${token}/visits/${file}.ics`, {}, env as never);
      expect(res.status).toBe(200);
      files.push((await res.text()).split("\r\n").filter((l) => /LANGUAGE|DESCRIPTION|SUMMARY|STATUS/.test(l)));
    }
    expect(files).toMatchInlineSnapshot(`
      [
        [
          "X-WR-CALNAME;LANGUAGE=es:Ridge Paving",
          "SUMMARY;LANGUAGE=es:Ridge Paving: Lawn mowing",
          "DESCRIPTION;LANGUAGE=es:Su visita con Ridge Paving.",
        ],
        [
          "X-WR-CALNAME;LANGUAGE=es:Ridge Paving",
          "SUMMARY;LANGUAGE=es:Ridge Paving: Hedge trim",
          "DESCRIPTION;LANGUAGE=es:Su visita con Ridge Paving. Esta visita se canceló",
          "STATUS:CANCELLED",
        ],
        [
          "X-WR-CALNAME;LANGUAGE=es:Ridge Paving",
          "SUMMARY;LANGUAGE=es:Ridge Paving: Smith lot (pasada 2 de 3)",
          "DESCRIPTION;LANGUAGE=es:Su visita con Ridge Paving.",
        ],
      ]
    `);
  });
});

function w0() {
  return world().company;
}

describe("a website form's pages, in the business's language", () => {
  const FORM = {
    id: id(500), key: "3fa9c2d71b", kind: "contact", name: "Formulario de contacto", email_to: ["office@greenlawn.example"], redirect_url: null, allowed_sites: ["greenlawn.example"], bot_check: "off", bot_check_armed_at: null,
    company: { id: CO, name: "Green Lawn", settings: { website_forms: { enabled: true }, careers: { enabled: true }, locale: "es" }, website: null },
  };
  const page = (html: string) => ({
    heading: html.match(/<h1>([^<]*)<\/h1>/)?.[1],
    text: html.match(/<\/h1>\n<p>([^<]*)<\/p>/)?.[1],
    back: html.match(/id="back" hidden>([^<]*)</)?.[1],
    lang: html.match(/<html lang="([^"]*)"/)?.[1],
    title: html.match(/<title>([^<]*)<\/title>/)?.[1],
  });

  it("thanks the person in Spanish, and says what went wrong with a way back", async () => {
    const w = world({ tables: { website_forms: [FORM, { ...FORM, id: id(501), key: "9zz8yy7xx6", kind: "careers", name: "Empleos" }] } });
    current.db = w.db;
    const get = async (path: string, init: RequestInit = {}) => {
      const res = await app.request(path, init, env as never);
      return [res.status, page(await res.text())];
    };
    const wrong = { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://evil.example" }, body: "email=a%40b.co" };
    expect([await get("/f/3fa9c2d71b/thanks"), await get("/f/9zz8yy7xx6/thanks"), await get("/f/3fa9c2d71b"), await get("/f/3fa9c2d71b", wrong)]).toMatchInlineSnapshot(`
      [
        [
          200,
          {
            "back": "Volver al sitio web",
            "heading": "¡Gracias! Su mensaje se envió.",
            "lang": "es",
            "text": "Green Lawn le responderá pronto.",
            "title": "¡Gracias!",
          },
        ],
        [
          200,
          {
            "back": "Volver al sitio web",
            "heading": "¡Gracias! Su solicitud se envió.",
            "lang": "es",
            "text": "Green Lawn se pondrá en contacto con usted.",
            "title": "¡Gracias!",
          },
        ],
        [
          200,
          {
            "back": undefined,
            "heading": "Formulario de contacto de Green Lawn",
            "lang": "es",
            "text": "Esta dirección recibe mensajes desde un formulario del sitio web de Green Lawn. Use el formulario de ese sitio para enviar uno.",
            "title": "Formulario de contacto",
          },
        ],
        [
          403,
          {
            "back": "Volver al formulario",
            "heading": "Su mensaje no se envió",
            "lang": "es",
            "text": "Este formulario solo recibe mensajes desde su propio sitio web.",
            "title": "No se envió",
          },
        ],
      ]
    `);
    const html = await (await app.request("/f/3fa9c2d71b/thanks", {}, env as never)).text();
    expect(html).not.toContain("Privacy policy");
  });

  it("answers fetch() in Spanish too, and stays English for a business with no language", async () => {
    const w = world({ tables: { website_forms: [FORM, { ...FORM, id: id(502), key: "enenenen99", company: { ...FORM.company, settings: { website_forms: { enabled: true } } } }] } });
    current.db = w.db;
    const json = async (key: string) => (await app.request(`/f/${key}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: "{}" }, env as never)).json();
    expect(await json("3fa9c2d71b")).toMatchObject({ ok: false, error: "Este formulario solo recibe mensajes desde su propio sitio web." });
    expect(await json("enenenen99")).toMatchObject({ ok: false, error: "This form only takes messages from its own website." });
  });
});
