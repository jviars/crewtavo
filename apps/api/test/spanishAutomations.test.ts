/**
 * Automation messages and review requests in two languages, with language choice on (a test's own
 * switch, reset after each): a message with a Spanish version goes to a client who reads Spanish,
 * one without goes in English, the template variables fill in in the recipient's language, new
 * businesses get the Spanish starters and "Add Spanish versions" adds them only to untouched
 * starters. The English with the switch off is pinned in englishAutomations.test.ts.
 */
import { etaWords, greetingName, TERMS_VERSION } from "@crewtavo/core";
import { addSpanishVersions, STARTER_MESSAGES } from "@crewtavo/core/automationStarters";
import { setLanguageChoice } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";

vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  emailReady: vi.fn(async () => true),
  sendEmail: vi.fn(async () => ({ sent: true, id: "email-1" })),
  sendSms: vi.fn(async () => ({ sent: true, id: "sms-1" })),
}));

const notify = await import("../src/lib/notify");
const { buildContext, money, moneyRange, performAction, visitTime, visitWhen, withEvent } = await import("../src/services/automations");
const { sendReviewRequest } = await import("../src/services/reviews");
const { adminClient } = await import("../src/lib/supabase");
const sendEmail = vi.mocked(notify.sendEmail);
const sendSms = vi.mocked(notify.sendSms);

const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
  TWILIO_ACCOUNT_SID: "AC123",
  TWILIO_AUTH_TOKEN: "twilio-token",
  TWILIO_FROM_NUMBER: "+15405550000",
};
const NY = "America/New_York";
const CO = "00000000-0000-4000-8000-0000000000c1";
const ANA_ID = "00000000-0000-4000-8000-0000000000a1";
const NOBODY_ID = "00000000-0000-4000-8000-0000000000a2";
const VISIT = "00000000-0000-4000-8000-0000000000f1";
const PLACE = "00000000-0000-4000-8000-0000000000b1";
const QUOTE = "00000000-0000-4000-8000-0000000000d1";
const INVOICE = "00000000-0000-4000-8000-0000000000d2";
const REQUEST = "00000000-0000-4000-8000-0000000000d3";
const BASE = "https://ops.example.com";

type Row = Record<string, any>;

const person = (over: Row = {}): Row => ({
  id: ANA_ID, company_id: CO, display_name: "Ana Smith", email: "ana@example.com", phone: "+15405550100", tags: [], status: "active", lead_source: null,
  review_opt_out: false, marketing_opt_out: false, sms_opt_out_at: null, reviewed_at: null, ...over,
});
const companyRow = (settings: Row = {}): Row => ({
  id: CO, name: "Acme Lawn", phone: "555-0100", email: "office@acme.example", website: null, timezone: NY, currency: "USD", trade_preset: "lawn_care", country: "US",
  address: { line1: "1 Main St", city: "Radford", region: "VA", postal_code: "24141" }, settings,
});
const place = { id: PLACE, company_id: CO, line1: "12 Oak St", city: "Radford", region: "VA", client_id: ANA_ID };
const visitRow = (over: Row = {}): Row => ({
  id: VISIT, company_id: CO, title: "Fall cleanup", kind: "job", status: "scheduled", scheduled_on: "2026-10-29", starts_at: "2026-10-29T13:00:00Z", eta_at: "2026-10-27T15:19:00Z",
  job_id: "job-1", property_id: PLACE, property: place, job: { client_id: ANA_ID, kind: "one_off" }, request: null, ...over,
});
const quoteRow = (over: Row = {}): Row => ({
  id: QUOTE, company_id: CO, number: 12, title: "Spring mulch", status: "sent", total: 1234.5, tax_rate: 0, discount_amount: 0, range_low: null, range_high: null, priced_on_site_at: null,
  exact_sent_at: null, roof_package_id: null, work_kind: null, option_id: null, client_id: ANA_ID, property_id: PLACE, package: null, property: place, promo: null, options: [],
  lines: [{ name: "Mulch", option_id: null, quantity: 1, unit_price: 1234.5, taxable: false, optional: false, selected: true }], ...over,
});
const invoiceRow = (over: Row = {}): Row => ({
  id: INVOICE, company_id: CO, number: 34, subject: "", status: "overdue", kind: "standard", total: 800, balance_due: 650.25, amount_paid: 149.75, client_id: ANA_ID, job_id: null, job: null, lines: [{ name: "Mowing" }], ...over,
});
const requestRow = (): Row => ({
  id: REQUEST, company_id: CO, number: 3, title: "Mow the lawn", status: "new", source: "web_form", client_id: ANA_ID, property_id: PLACE, asked_starts_at: null, asked_ends_at: null, property: place,
});

/** PostgREST over fetch: GETs answer from `tables`, filtered by eq. on the row's own columns; functions answer true. */
function serve(tables: Record<string, Row[]>, rpc: Record<string, (body: any) => unknown> = {}) {
  const calls: Array<{ method: string; path: string; body: any }> = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/rest\/v1\//, "");
    const text = typeof init?.body === "string" ? init.body : "";
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      // a form
    }
    calls.push({ method: (init?.method ?? "GET").toUpperCase(), path, body });
    if (path.startsWith("rpc/")) {
      const fn = rpc[path.slice(4)];
      return Response.json(fn ? (fn(body) ?? null) : true);
    }
    if ((init?.method ?? "GET").toUpperCase() !== "GET") return Response.json([]);
    let rows = tables[path] ?? [];
    for (const [column, filter] of url.searchParams) {
      if (rows.some((r) => column in r) && filter.startsWith("eq.")) rows = rows.filter((r) => String(r[column]) === filter.slice(3));
    }
    return Response.json(rows);
  });
  return calls;
}
const world = (over: Record<string, Row[]> = {}, rpc: Record<string, (body: any) => unknown> = {}) =>
  serve(
    {
      companies: [companyRow()], clients: [person(), person({ id: NOBODY_ID, display_name: "" })], visits: [visitRow()], properties: [place], quotes: [quoteRow()], invoices: [invoiceRow()], requests: [requestRow()],
      activity: [{ id: 5, company_id: CO, verb: "visit.rescheduled", data: { was_scheduled_on: "2026-10-28", was_starts_at: "2026-10-28T18:30:00Z" } }], ...over,
    },
    rpc,
  );

beforeEach(() => {
  installSpanish();
  setLanguageChoice(true);
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-27T15:00:00Z") }); // Tuesday, 11am in New York
  sendEmail.mockClear();
  sendSms.mockClear();
});
afterEach(() => {
  setLanguageChoice(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const spanishClient = () => person({ locale: "es" });
const reminder = {
  type: "send_email" as const, subject: "Reminder: {{company.name}} is coming {{date}}", body: "Hi {{client.first_name}}, we are coming{{time}}. Total {{total}}.",
  es: { subject: "Recordatorio: {{company.name}} irá el {{date}}", body: "Hola {{client.first_name}}, vamos{{time}}." },
};

describe("a message with a Spanish version", () => {
  it("is sent to a client who reads Spanish, with the day and the time in Spanish", async () => {
    world({ clients: [spanishClient()] });
    const admin = adminClient(env);
    const ctx = { ...(await buildContext(env, admin, CO, "visit", VISIT, BASE))!, trigger: "visit.reminder" };
    expect(ctx.locale).toBe("es");
    await performAction(env, admin, ctx, reminder, "Reminder", BASE);
    const email = sendEmail.mock.calls[0]![1];
    expect(email.subject).toBe("Recordatorio: Acme Lawn irá el jueves, 29 de octubre");
    expect(email.text).toContain("Hola Ana, vamos a las 9:00 a.m.");
  });

  it("is sent to a client with a language of their own over the business's, and to one with none in the business's", async () => {
    world({ companies: [companyRow({ locale: "es" })], clients: [person({ locale: "en" })] });
    const admin = adminClient(env);
    const english = { ...(await buildContext(env, admin, CO, "visit", VISIT, BASE))!, trigger: "visit.reminder" };
    await performAction(env, admin, english, reminder, "Reminder", BASE);
    expect(sendEmail.mock.calls[0]![1].subject).toBe("Reminder: Acme Lawn is coming Thursday, October 29");
    world({ companies: [companyRow({ locale: "es" })], clients: [person()] });
    const spanish = { ...(await buildContext(env, admin, CO, "visit", VISIT, BASE))!, trigger: "visit.reminder" };
    await performAction(env, admin, spanish, reminder, "Reminder", BASE);
    expect(sendEmail.mock.calls[1]![1].subject).toBe("Recordatorio: Acme Lawn irá el jueves, 29 de octubre");
  });

  it("is sent as a text in Spanish too, and the copy on the timeline says the same", async () => {
    const calls = world({ clients: [spanishClient()] });
    const admin = adminClient(env);
    const ctx = { ...(await buildContext(env, admin, CO, "visit", VISIT, BASE))!, trigger: "visit.reminder" };
    await performAction(env, admin, ctx, { type: "send_sms", body: "Hi {{client.first_name}}{{time}}.", es: { body: "Hola {{client.first_name}}{{time}}." } }, "Text", BASE);
    expect(sendSms.mock.calls[0]![1].body.startsWith("Hola Ana a las 9:00 a.m.")).toBe(true);
    expect(calls.find((c) => c.method === "POST" && c.path === "messages")!.body.body).toBe("Hola Ana a las 9:00 a.m.");
  });

  it("says how to stop texts in Spanish, with STOP kept, and in English when the words are English", async () => {
    world({ clients: [spanishClient()] });
    const admin = adminClient(env);
    const ctx = { ...(await buildContext(env, admin, CO, "visit", VISIT, BASE))!, trigger: "visit.reminder" };
    await performAction(env, admin, ctx, { type: "send_sms", body: "Hi {{client.first_name}}.", es: { body: "Hola {{client.first_name}}." } }, "Text", BASE);
    expect(sendSms.mock.calls[0]![1].body).toBe("Hola Ana.\n\nResponda STOP para dejar de recibir mensajes.");
    await performAction(env, admin, ctx, { type: "send_sms", body: "Hi {{client.first_name}}." }, "Text", BASE);
    expect(sendSms.mock.calls[1]![1].body).toBe("Hi Ana.\n\nReply STOP to opt out.");
  });

  it("is sent in English to a client who reads English", async () => {
    world();
    const admin = adminClient(env);
    const ctx = { ...(await buildContext(env, admin, CO, "visit", VISIT, BASE))!, trigger: "visit.reminder" };
    await performAction(env, admin, ctx, reminder, "Reminder", BASE);
    expect(sendEmail.mock.calls[0]![1].text).toContain("Hi Ana, we are coming at 9:00 AM. Total");
  });
});

describe("a message without a Spanish version", () => {
  it("goes in English to a client who reads Spanish, with its day, time and amounts in English", async () => {
    world({ clients: [spanishClient()], quotes: [quoteRow()] });
    const admin = adminClient(env);
    const loaded = (await buildContext(env, admin, CO, "visit", VISIT, BASE))!;
    const twin = (await buildContext(env, admin, CO, "visit", VISIT, BASE, undefined, "en"))!;
    const ctx = { ...loaded, team: twin.vars, trigger: "visit.reminder" };
    expect(ctx.vars.date).toBe("jueves, 29 de octubre");
    await performAction(env, admin, ctx, { type: "send_email", subject: "Coming {{date}}", body: "Hi {{client.first_name}}, we come{{time}}." }, "Reminder", BASE);
    expect(sendEmail.mock.calls[0]![1].subject).toBe("Coming Thursday, October 29");
    expect(sendEmail.mock.calls[0]![1].text).toContain("Hi Ana, we come at 9:00 AM.");
  });
});

describe("what the template variables fill in, in Spanish", () => {
  it("writes a visit's day and time the Spanish way, and its range", () => {
    expect(visitTime("2026-10-29T13:00:00Z", NY, 0, "US", "es")).toBe(" a las 9:00 a.m.");
    expect(visitTime("2026-10-29T13:00:00Z", NY, 120, "US", "es")).toBe(" entre las 9:00 a.m. y las 11:00 a.m.");
    expect(visitWhen("2026-10-29T13:00:00Z", "2026-10-29", NY, 0, "US", "es")).toEqual({ date: "jueves, 29 de octubre", time: " a las 9:00 a.m." });
  });

  it("writes money and a range of it, a greeting for nobody, and the arrival time", () => {
    expect(money(1234.5, "USD", "es")).toBe("$1,234.50");
    expect(moneyRange(18300, 21050, "USD", "es")).toBe("$18,300 a $21,050");
    expect(greetingName("", "es")).toBe("estimado cliente");
    expect(greetingName("Ana Smith", "es")).toBe("Ana");
    const now = Date.parse("2026-10-27T15:00:00Z");
    expect(etaWords("2026-10-27T15:19:00Z", now, "es")).toBe(" y debería llegar en aproximadamente 20 minutos");
    expect(etaWords("2026-10-27T16:00:00Z", now, "es")).toBe(" y debería llegar en aproximadamente 1 hora");
    expect(etaWords("2026-10-27T17:30:00Z", now, "es")).toBe(" y debería llegar en aproximadamente 2 horas y 30 minutos");
  });

  it("fills a Spanish client's visit, quote, invoice and client", async () => {
    world({ clients: [spanishClient()] });
    const admin = adminClient(env);
    const visit = (await buildContext(env, admin, CO, "visit", VISIT, BASE))!;
    expect(visit.vars).toMatchObject({ title: "Fall cleanup", date: "jueves, 29 de octubre", time: " a las 9:00 a.m.", eta: " y debería llegar en aproximadamente 20 minutos", status: "Programada" });
    const quote = (await buildContext(env, admin, CO, "quote", QUOTE, BASE))!;
    expect(quote.vars).toMatchObject({ total: "$1,234.50", status: "Esperando respuesta" });
    const invoice = (await buildContext(env, admin, CO, "invoice", INVOICE, BASE))!;
    expect(invoice.vars).toMatchObject({ title: "Factura #34", balance: "$650.25", status: "Vencida" });
    world({ clients: [person({ locale: "es", display_name: "" })], quotes: [quoteRow({ range_low: 18300, range_high: 21050 })] });
    const range = (await buildContext(env, admin, CO, "quote", QUOTE, BASE))!;
    expect(range.vars.total).toBe("$18,300 a $21,050");
    expect(range.vars.client).toMatchObject({ first_name: "estimado cliente" });
  });

  it("translates an invoice's generated subject in a Spanish client's variables, while a typed subject stays as written", async () => {
    world({ clients: [spanishClient()], invoices: [invoiceRow({ subject: "Meadowbrook clubhouse (December 2026)" })] });
    const admin = adminClient(env);
    expect((await buildContext(env, admin, CO, "invoice", INVOICE, BASE))!.vars.title).toBe("Meadowbrook clubhouse (diciembre de 2026)");
    expect((await buildContext(env, admin, CO, "invoice", INVOICE, BASE, undefined, "en"))!.vars.title).toBe("Meadowbrook clubhouse (December 2026)");
    world({ clients: [spanishClient()], invoices: [invoiceRow({ subject: "Salt delivery, March services" })] });
    expect((await buildContext(env, admin, CO, "invoice", INVOICE, BASE))!.vars.title).toBe("Salt delivery, March services");
  });

  it("translates a generated snow visit title in a Spanish client's variables, while the team's English copy and a typed title stay as written", async () => {
    world({ clients: [spanishClient()], visits: [visitRow({ title: "Salt: Smith lot (push 1 of 2)" })] });
    const admin = adminClient(env);
    const visit = (await buildContext(env, admin, CO, "visit", VISIT, BASE))!;
    expect(visit.vars.title).toBe("Pasada de sal: Smith lot (pasada 1 de 2)");
    const twin = (await buildContext(env, admin, CO, "visit", VISIT, BASE, undefined, "en"))!;
    expect(twin.vars.title).toBe("Salt: Smith lot (push 1 of 2)");
    world({ clients: [spanishClient()], visits: [visitRow({ title: "Weekly mow" })] });
    expect((await buildContext(env, admin, CO, "visit", VISIT, BASE))!.vars.title).toBe("Weekly mow");
  });

  it("translates a deleted snow visit's title for the client too, keeping the office copy canonical", async () => {
    world({ clients: [spanishClient()], visits: [] });
    const admin = adminClient(env);
    const gone = { title: "Salt: Smith lot (push 1 of 2)", kind: "job", client_id: ANA_ID, property_id: null, job_id: null };
    expect((await buildContext(env, admin, CO, "visit", VISIT, BASE, gone))!.vars.title).toBe("Pasada de sal: Smith lot (pasada 1 de 2)");
    expect((await buildContext(env, admin, CO, "visit", VISIT, BASE, gone, "en"))!.vars.title).toBe("Salt: Smith lot (push 1 of 2)");
  });

  it("writes the day a client asked for in their language too", async () => {
    world({
      clients: [spanishClient()],
      activity: [{ id: 5, company_id: CO, verb: "visit.reschedule_requested", data: { request_id: "ask-1" } }],
      visit_change_requests: [{ id: "ask-1", company_id: CO, scheduled_on: "2026-11-02", starts_at: "2026-11-02T14:30:00Z", message: "", reason: "" }],
    });
    const loaded = (await buildContext(env, adminClient(env), CO, "visit", VISIT, BASE))!;
    const ctx = await withEvent(adminClient(env), loaded, "visit.reschedule_requested", 5);
    expect(ctx.vars.change).toMatchObject({ when: "lun, 2 de nov, 9:30 a.m." });
  });

  it("says where a visit was, as the client last knew it, in Spanish", async () => {
    world({ clients: [spanishClient()] });
    const loaded = (await buildContext(env, adminClient(env), CO, "visit", VISIT, BASE))!;
    const ctx = await withEvent(adminClient(env), loaded, "visit.rescheduled", 5);
    expect(ctx.vars.old).toEqual({ date: "miércoles, 28 de octubre", time: " a las 2:30 p.m." });
  });

  it("is English, whatever language a client has, once the switch is off", async () => {
    setLanguageChoice(false);
    world({ clients: [spanishClient()] });
    const visit = (await buildContext(env, adminClient(env), CO, "visit", VISIT, BASE))!;
    expect(visit.locale).toBeUndefined();
    expect(visit.vars).toMatchObject({ date: "Thursday, October 29", time: " at 9:00 AM" });
  });
});

describe("a Spanish client sent a message without Spanish", () => {
  it("keeps the links made for them, nested ones too, while the values go in English", async () => {
    world({ clients: [spanishClient()], visits: [visitRow()] });
    const admin = adminClient(env);
    const loaded = (await buildContext(env, admin, CO, "visit", VISIT, BASE))!;
    const twin = (await buildContext(env, admin, CO, "visit", VISIT, BASE, undefined, "en"))!;
    const ctx = {
      ...loaded,
      trigger: "visit.scheduled",
      team: { ...twin.vars, autopay: { card: "Visa ending 4242", reason: "", expires: "" } },
      vars: { ...loaded.vars, link: "https://ops.example.com/h/abc", autopay: { link: "https://ops.example.com/h/abc?view=autopay", card: "Visa ending 4242", reason: "", expires: "" } },
    };
    await performAction(env, admin, ctx, { type: "send_email", subject: "Hello", body: "{{date}} {{link}} {{autopay.link}}" }, "Autopay", BASE);
    const text = sendEmail.mock.calls[0]![1].text as string;
    expect(text).toContain("Thursday, October 29 https://");
    expect(text).toContain(" https://ops.example.com/h/abc?view=autopay");
  });
});

describe("one o'clock in Spanish", () => {
  it("says 'a la 1:00' and 'entre la 1:00 p.m. y las 3:00 p.m.'", () => {
    expect(visitTime("2026-10-29T17:00:00Z", NY, 0, "US", "es")).toBe(" a la 1:00 p.m.");
    expect(visitTime("2026-10-29T17:00:00Z", NY, 120, "US", "es")).toBe(" entre la 1:00 p.m. y las 3:00 p.m.");
    expect(visitTime("2026-10-29T16:00:00Z", NY, 60, "US", "es")).toBe(" entre las 12:00 p.m. y la 1:00 p.m.");
  });
});

describe("the review request in two languages", () => {
  const asking = (settings: Row = {}, client: Row = spanishClient()) =>
    serve({ companies: [companyRow({ review_url: "https://g.page/r/acme/review", marketing: { enabled: true }, ...settings })], clients: [client], review_requests: [{ id: "rr-1", company_id: CO, link_token: "AbCdEf123456" }] }, { begin_review_request: () => "rr-1", last_review_ask: () => null });
  const ask = (client: Row = spanishClient()) =>
    sendReviewRequest(env, adminClient(env), { companyId: CO, client: client as never, channel: "email", baseUrl: BASE, automatic: false, createdBy: null });

  it("sends Crewtavo's Spanish to a Spanish client while the business hasn't written its own", async () => {
    asking();
    await ask();
    const email = sendEmail.mock.calls[0]![1];
    expect(email.subject).toBe("¿Cómo lo hicimos? Un pequeño favor de Acme Lawn");
    expect(email.text).toContain("Hola Ana, gracias por elegir a Acme Lawn. Si tiene un minuto, ¿nos dejaría una reseña rápida?");
    expect(email.text).toContain("Cancelar la suscripción: https://");
    expect(email.html).toContain('<html lang="es-US">');
  });

  it("sends the business's Spanish message when it wrote one, and its English to everyone else", async () => {
    asking({ review_message: "Thanks {{client.first_name}}: {{link}}", review_message_es: "Gracias {{client.first_name}}: {{link}}" });
    await ask();
    expect(sendEmail.mock.calls[0]![1].text).toContain("Gracias Ana: https://ops.example.com/api/public/r/AbCdEf123456");
    asking({ review_message: "Thanks {{client.first_name}}: {{link}}", review_message_es: "Gracias {{client.first_name}}: {{link}}" }, person());
    await ask(person());
    expect(sendEmail.mock.calls[1]![1].text).toContain("Thanks Ana: https://");
  });

  it("sends the business's English to a Spanish client when it wrote only that", async () => {
    asking({ review_message: "Thanks {{client.first_name}}: {{link}}" });
    await ask();
    const email = sendEmail.mock.calls[0]![1];
    expect(email.text).toContain("Thanks Ana: https://");
    // English words, English all through: no Spanish subject or footer around them.
    expect(email.subject).toBe("How did we do? A quick favor from Acme Lawn");
    expect(email.text).toContain("Unsubscribe: https://");
    expect(email.text).not.toContain("Cancelar");
  });
});

/** A rule as a business has it, from a starter message. */
const ruleOf = (id: string, name: string, actions: unknown[]): Row => ({ id, company_id: CO, name, actions });
const FRAGMENTS: Record<string, string> = { quote_followup: "Following up on your quote", invoice_overdue: "Reminder: invoice", visit_reminder: "is coming", on_my_way: "on the way to" };
const starter = (key: string, type: "send_email" | "send_sms") => STARTER_MESSAGES.find((m) => m.type === type && (m.type === "send_email" ? m.subject : m.body).includes(FRAGMENTS[key]!))!;
const asAction = (m: (typeof STARTER_MESSAGES)[number]) => (m.type === "send_email" ? { type: "send_email", subject: m.subject, body: m.body } : { type: "send_sms", body: m.body });

describe("Spanish for the starter rules", () => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: "user-1", role: "authenticated", exp: Math.floor(Date.now() / 1000) + 600 })}.c2ln`;

  it("has a Spanish for every starter message", () => {
    for (const m of STARTER_MESSAGES) {
      const [rule] = addSpanishVersions([{ id: "r", name: "x", actions: [asAction(m) as never] }]);
      expect(rule, m.type + String(m.body.slice(0, 30))).toBeDefined();
      const action = rule!.actions[0] as { es?: { subject?: string; body: string } };
      expect(action.es?.body).toBeTruthy();
      expect(action.es!.body).not.toBe(m.body);
    }
  });

  it("are added to a new business made while language choice is on", async () => {
    const rules = [
      ruleOf("r1", "Follow up on sent quotes", [asAction(starter("quote_followup", "send_email"))]),
      ruleOf("r2", "Remind clients of a visit", [asAction(starter("visit_reminder", "send_email"))]),
    ];
    const patched: Array<{ id: string | null; actions: any[] }> = [];
    const merged: any[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/auth/v1/user") return Response.json({ id: "user-1", aud: "authenticated", role: "authenticated" });
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;
      if (url.pathname === "/rest/v1/rpc/create_company") return Response.json("company-1");
      if (url.pathname === "/rest/v1/rpc/merge_company_settings") merged.push(body.p_settings);
      if (url.pathname === "/rest/v1/rpc/texting_starters") return Response.json(null);
      if (url.pathname === "/rest/v1/automation_rules" && method === "GET") return Response.json(rules);
      if (url.pathname === "/rest/v1/automation_rules" && method === "PATCH") patched.push({ id: url.searchParams.get("id"), actions: body.actions });
      if (url.pathname === "/rest/v1/companies" && method === "GET") return Response.json({ settings: {} });
      return Response.json(method === "GET" ? [] : null);
    });
    const body = { name: "Acme Lawn", trade_preset: "lawn_exterior", timezone: "America/Chicago", terms_version: TERMS_VERSION, locale: "es" };
    const res = await app.request("/api/companies", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }, env);
    expect(res.status).toBe(201);
    expect(patched.map((p) => p.id)).toEqual(["eq.r1", "eq.r2"]);
    expect(patched[0]!.actions[0].subject).toBe("Following up on your quote from {{company.name}}");
    expect(patched[0]!.actions[0].es.subject).toBe("Seguimiento de su cotización de {{company.name}}");
    expect(merged.some((s) => String(s.review_message_es).startsWith("Hola {{client.first_name}}, gracias por elegir a"))).toBe(true);
  });
});

describe("testing a rule from the Español tab", () => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: "user-1", role: "authenticated", exp: Math.floor(Date.now() / 1000) + 600 })}.c2ln`;
  const rule = { name: "Remind", trigger: "visit.rescheduled", conditions: [], actions: [reminder, { type: "send_sms", body: "Hi {{client.first_name}}, see you {{date}}." }] };

  /** The office previewing, with the latest rescheduled visit to test on; the client reads English. */
  async function test(lang?: "en" | "es", reader?: "es", shape: object = rule) {
    world({ activity: [{ id: 5, company_id: CO, verb: "visit.rescheduled", subject_type: "visit", subject_id: VISIT, data: {} }] }, { current_role: () => "owner", role_in: () => "owner" });
    const tables = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/auth/v1/user") return Response.json({ id: "user-1", aud: "authenticated", role: "authenticated" });
      if (url.pathname === "/rest/v1/memberships") return Response.json({ role: "owner", role_id: null, custom_role: null, subcontractor_id: null });
      return tables(input, init);
    });
    const res = await app.request(
      "/api/automations/preview",
      { method: "POST", headers: { Authorization: `Bearer ${token}`, "x-company-id": CO, "Content-Type": "application/json", ...(reader && { "x-crewtavo-locale": reader }) }, body: JSON.stringify({ ...shape, ...(lang && { lang }) }) },
      env,
    );
    expect(res.status).toBe(200);
    return (await res.json()) as { previews: Array<{ type: string; title?: string; body?: string }>; failed: string | null; warnings: string[] };
  }

  it("shows the Spanish version with its day and time in Spanish, and a message without one in English", async () => {
    const [email, text] = (await test("es")).previews;
    expect(email).toMatchObject({ title: "Recordatorio: Acme Lawn irá el jueves, 29 de octubre", body: "Hola Ana, vamos a las 9:00 a.m." });
    expect(text!.body).toBe("Hi Ana, see you Thursday, October 29.");
  });

  it("shows the English from the English tab, and from either while language choice is off", async () => {
    const english = (await test()).previews;
    expect(english[0]).toMatchObject({ title: "Reminder: Acme Lawn is coming Thursday, October 29", body: "Hi Ana, we are coming at 9:00 AM. Total ." });
    setLanguageChoice(false);
    expect((await test("es")).previews).toEqual(english);
  });

  it("tells someone who reads Spanish what it found in Spanish, and leaves the messages in the client's language", async () => {
    const shape = { ...rule, conditions: [{ field: "client.tags", op: "includes", value: "vip" }], actions: [...rule.actions, { type: "create_task", title: "Call Ana", days_from_now: 3 }, { type: "invite_autopay", channel: "email" }] };
    const english = await test(undefined, undefined, shape);
    const spanish = await test(undefined, "es", shape);
    expect(english.failed).toMatch(/vip/);
    expect(spanish.failed).not.toBe(english.failed);
    expect(spanish.failed).toMatch(/vip/);
    expect(english.warnings.length).toBeGreaterThan(0);
    expect(spanish.warnings).toHaveLength(english.warnings.length);
    for (const [i, warning] of spanish.warnings.entries()) expect(warning, english.warnings[i]).not.toBe(english.warnings[i]);
    expect(english.previews[2]!.body).toBe("Due in 3 days");
    expect(spanish.previews[2]!.body).toBe("Toca en 3 días");
    expect(spanish.previews[1]!.body).toBe(english.previews[1]!.body);
    expect(english.previews[3]!.body).toContain("[autopay link]");
    expect(spanish.previews[3]!.body).toContain("[enlace de pago automático]");
  });
});

describe("the Add Spanish versions button", () => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: "user-1", role: "authenticated", exp: Math.floor(Date.now() / 1000) + 600 })}.c2ln`;

  function press(rules: Row[], settings: Row = {}) {
    const patched: Array<{ id: string | null; actions: any[] }> = [];
    const merged: any[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;
      if (url.pathname === "/auth/v1/user") return Response.json({ id: "user-1", aud: "authenticated", role: "authenticated" });
      if (url.pathname.startsWith("/rest/v1/rpc/")) {
        if (url.pathname.endsWith("merge_company_settings")) merged.push(body.p_settings);
        return Response.json(url.pathname.endsWith("current_role") || url.pathname.endsWith("role_in") ? "owner" : null);
      }
      if (url.pathname === "/rest/v1/automation_rules" && method === "GET") return Response.json(rules);
      if (url.pathname === "/rest/v1/automation_rules" && method === "PATCH") patched.push({ id: url.searchParams.get("id"), actions: body.actions });
      if (url.pathname === "/rest/v1/companies" && method === "GET") return Response.json({ settings });
      if (url.pathname === "/rest/v1/memberships") return Response.json({ role: "owner", role_id: null, custom_role: null, subcontractor_id: null });
      return Response.json(method === "GET" ? [] : null);
    });
    const request = () => app.request("/api/automations/spanish-versions", { method: "POST", headers: { Authorization: `Bearer ${token}`, "x-company-id": CO, "Content-Type": "application/json" }, body: "{}" }, env);
    return { patched, merged, request };
  }

  it("adds Spanish only to a starter that still says exactly its English, and says which", async () => {
    const edited = { ...asAction(starter("invoice_overdue", "send_email")), body: "Hi {{client.first_name}}, please pay invoice #{{number}}." };
    const mine = { type: "send_email", subject: "Our own", body: "Our own words" };
    const done = { ...asAction(starter("visit_reminder", "send_email")), es: { subject: "Suyo", body: "Suyo propio" } };
    const { patched, request } = press([
      ruleOf("r1", "Follow up on sent quotes", [asAction(starter("quote_followup", "send_email"))]),
      ruleOf("r2", "Past due invoices", [edited]),
      ruleOf("r3", "A rule of our own", [mine, { type: "add_tag", tag: "x" }]),
      ruleOf("r4", "Remind clients of a visit", [done]),
      ruleOf("r5", "Tell clients we are on the way", [asAction(starter("on_my_way", "send_sms"))]),
    ]);
    const res = await request();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ rules: ["Follow up on sent quotes", "Tell clients we are on the way"], review: true });
    expect(patched.map((p) => p.id)).toEqual(["eq.r1", "eq.r5"]);
    expect(patched[0]!.actions[0].body).toBe(starter("quote_followup", "send_email").body);
    expect(patched[1]!.actions[0].es.body).toContain("Nuestra cuadrilla ya va en camino");
  });

  it("leaves a review message the business wrote, and one already in Spanish, alone", async () => {
    const own = press([], { review_message: "Our own words {{link}}" });
    expect(await (await own.request()).json()).toEqual({ rules: [], review: false });
    expect(own.merged).toEqual([]);
    const had = press([], { review_message_es: "Ya existe {{link}}" });
    expect(await (await had.request()).json()).toEqual({ rules: [], review: false });
  });

  it("is not there while language choice is off", async () => {
    setLanguageChoice(false);
    const { patched, request } = press([ruleOf("r1", "Follow up on sent quotes", [asAction(starter("quote_followup", "send_email"))])]);
    expect((await request()).status).toBe(404);
    expect(patched).toEqual([]);
  });
});
