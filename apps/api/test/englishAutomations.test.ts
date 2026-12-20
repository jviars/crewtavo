/**
 * The English of what automations and the review request send, pinned with language choice off, as
 * it is today: the starter rules' emails and texts as they go, the review request, and what the
 * template variables fill in ({{date}}, {{time}}, {{total}}, {{status}}, the "there" greeting, " at ",
 * "to" in ranges). Work on a second language must leave every line here exactly as it is: if one of
 * these fails, the change is wrong, not the test. PostgREST is a stand-in answering over fetch,
 * sending is mocked, and the clock is the test's.
 */
import { etaWords, greetingName, renderTemplate, TERMS_VERSION } from "@crewtavo/core";
import { AUTOMATED_CAMPAIGNS } from "@crewtavo/core/campaigns";
import { setLanguageChoice } from "@crewtavo/core/i18n";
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
const { buildContext, executeRun, money, moneyRange, performAction, visitTime, visitWhen, withEvent } = await import("../src/services/automations");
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
  setLanguageChoice(false);
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-27T15:00:00Z") }); // Tuesday, 11am in New York
  sendEmail.mockClear();
  sendSms.mockClear();
});
afterEach(() => {
  setLanguageChoice(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("what the template variables fill in, in English", () => {
  it("writes a visit's day and time with ' at ' and ' between … and … '", () => {
    expect(visitTime("2026-10-29T13:00:00Z", NY)).toBe(" at 9:00 AM");
    expect(visitTime("2026-10-29T13:00:00Z", NY, 120)).toBe(" between 9:00 AM and 11:00 AM");
    expect(visitWhen("2026-10-29T13:00:00Z", "2026-10-29", NY)).toEqual({ date: "Thursday, October 29", time: " at 9:00 AM" });
    expect(visitWhen("2026-10-29T13:00:00Z", "2026-10-29", NY, 90)).toEqual({ date: "Thursday, October 29", time: " between 9:00 AM and 10:30 AM" });
    expect(visitWhen(null, "2026-10-29", NY)).toEqual({ date: "Thursday, October 29", time: "" });
    expect(visitWhen("2026-10-29T14:00:00Z", "2026-10-29", "Europe/London", 120, "GB")).toEqual({ date: "Thursday 29 October", time: " between 14:00 and 16:00" });
  });

  it("writes money with its cents, and a range with 'to'", () => {
    expect(money(1234.5)).toBe("$1,234.50");
    expect(money(null)).toBe("$0.00");
    expect(money(99, "CAD")).toBe("$99.00");
    expect(moneyRange(18300, 21050)).toBe("$18,300 to $21,050");
    expect(moneyRange(18300.5, 21050)).toBe("$18,300.50 to $21,050.00");
  });

  it("greets by first name, a business whole, and nobody as 'there'", () => {
    expect(greetingName("Jane Smith")).toBe("Jane");
    expect(greetingName("Town of Rocky Mount")).toBe("Town of Rocky Mount");
    expect(greetingName("")).toBe("there");
    expect(greetingName(null)).toBe("there");
    expect(greetingName("   ")).toBe("there");
    expect(renderTemplate("Hi {{client.first_name}},", { client: { first_name: greetingName("") } })).toBe("Hi there,");
  });

  it("says when the crew should arrive", () => {
    const now = Date.parse("2026-10-27T15:00:00Z");
    expect(etaWords("2026-10-27T15:19:00Z", now)).toBe(" and should arrive in about 20 minutes");
    expect(etaWords("2026-10-27T16:00:00Z", now)).toBe(" and should arrive in about 1 hour");
    expect(etaWords("2026-10-27T17:30:00Z", now)).toBe(" and should arrive in about 2 hours 30 minutes");
    expect(etaWords("2026-10-27T15:01:00Z", now)).toBe(" and should arrive in about 5 minutes");
    expect(etaWords("2026-10-27T21:00:00Z", now)).toBe("");
    expect(etaWords(null, now)).toBe("");
  });

  it("fills a visit's, a quote's, an invoice's and a client's values", async () => {
    world();
    const admin = adminClient(env);
    const visit = (await buildContext(env, admin, CO, "visit", VISIT, BASE))!;
    expect(visit.vars).toMatchObject({
      title: "Fall cleanup", address: "12 Oak St, Radford, VA", date: "Thursday, October 29", time: " at 9:00 AM", eta: " and should arrive in about 20 minutes", status: "Scheduled",
      client: { name: "Ana Smith", first_name: "Ana" }, company: { name: "Acme Lawn", phone: "555-0100" },
    });
    const quote = (await buildContext(env, admin, CO, "quote", QUOTE, BASE))!;
    expect(quote.vars).toMatchObject({ number: 12, title: "Spring mulch", total: "$1,234.50", status: "Awaiting response" });
    const invoice = (await buildContext(env, admin, CO, "invoice", INVOICE, BASE))!;
    expect(invoice.vars).toMatchObject({ number: 34, title: "Invoice #34", total: "$800.00", balance: "$650.25", status: "Past due" });
    const client = (await buildContext(env, admin, CO, "client", ANA_ID, BASE))!;
    expect(client.vars).toMatchObject({ status: "Active", last_visit: "" });
  });

  it("fills a quote sent as a range, and one with options", async () => {
    world({ quotes: [quoteRow({ range_low: 18300, range_high: 21050 })] });
    expect((await buildContext(env, adminClient(env), CO, "quote", QUOTE, BASE))!.vars.total).toBe("$18,300 to $21,050");
    world({
      quotes: [
        quoteRow({
          options: [{ id: "o1" }, { id: "o2" }],
          lines: [
            { name: "Basic", option_id: "o1", quantity: 1, unit_price: 1000, taxable: false, optional: false, selected: true },
            { name: "Better", option_id: "o2", quantity: 1, unit_price: 2000, taxable: false, optional: false, selected: true },
          ],
        }),
      ],
    });
    expect((await buildContext(env, adminClient(env), CO, "quote", QUOTE, BASE))!.vars.total).toBe("2 options from $1,000.00");
  });

  it("greets a client with no name as 'there'", async () => {
    world({ visits: [visitRow({ job: { client_id: NOBODY_ID, kind: "one_off" } })] });
    const ctx = (await buildContext(env, adminClient(env), CO, "visit", VISIT, BASE))!;
    expect(ctx.vars.client).toMatchObject({ name: "", first_name: "there" });
  });

  it("has where a visit was, as the client last knew it", async () => {
    world();
    const loaded = (await buildContext(env, adminClient(env), CO, "visit", VISIT, BASE))!;
    const ctx = await withEvent(adminClient(env), loaded, "visit.rescheduled", 5);
    expect(ctx.vars.old).toEqual({ date: "Wednesday, October 28", time: " at 2:30 PM" });
  });
});

/** The starter rules' emails and texts, as every business has them (supabase/schema private.install_*), and the trigger each is for. */
const STARTERS: Array<{ key: string; trigger: string; subject: SubjectName; type: "send_email" | "send_sms"; subjectLine?: string; body: string }> = [
  { key: "quote_followup", trigger: "quote.sent", subject: "quote", type: "send_email", subjectLine: "Following up on your quote from {{company.name}}",
    body: "Hi {{client.first_name}},\n\nJust checking whether you had any questions about quote #{{number}} ({{total}}). You can review and approve it here:\n\n{{link}}\n\nThanks,\n{{company.name}}" },
  { key: "invoice_overdue", trigger: "invoice.overdue", subject: "invoice", type: "send_email", subjectLine: "Reminder: invoice #{{number}} from {{company.name}} is past due",
    body: "Hi {{client.first_name}},\n\nThis is a friendly reminder that invoice #{{number}} has a balance of {{balance}}. You can view and pay it here:\n\n{{link}}\n\nThank you,\n{{company.name}}" },
  { key: "visit_reminder", trigger: "visit.reminder", subject: "visit", type: "send_email", subjectLine: "Reminder: {{company.name}} is coming {{date}}",
    body: "Hi {{client.first_name}},\n\nThis is a reminder that {{company.name}} is scheduled to visit {{address}} on {{date}}{{time}}.\n\nQuestions? Reply to this email or call {{company.phone}}." },
  { key: "on_my_way", trigger: "visit.en_route", subject: "visit", type: "send_sms",
    body: "Hi {{client.first_name}}, this is {{company.name}}. Our crew is on the way to {{address}} now{{eta}}." },
  { key: "reengage_past_clients", trigger: "client.inactive", subject: "client", type: "send_email", subjectLine: "It's been a while, {{client.first_name}}",
    body: "Hi {{client.first_name}},\n\nIt's been a while since we last worked together, and we'd love to help again. If anything around the property needs attention, you can ask for a visit online:\n\n{{link}}\n\nOr just reply to this email and we'll get you on the schedule.\n\nThanks,\n{{company.name}}\n{{company.phone}}" },
  { key: "win_back_lost_quotes", trigger: "quote.lost", subject: "quote", type: "send_email", subjectLine: "Still thinking about {{title}}?",
    body: "Hi {{client.first_name}},\n\nA while ago we sent you a quote for {{title}}. If the timing wasn't right, or you'd like us to take another look at the price or the work, you can ask us for a fresh quote online:\n\n{{link}}\n\nOr just reply to this email and we'll take another look.\n\nThanks,\n{{company.name}}\n{{company.phone}}" },
  { key: "visit_scheduled", trigger: "visit.scheduled", subject: "visit", type: "send_email", subjectLine: "Your visit with {{company.name}} is booked for {{date}}",
    body: "Hi {{client.first_name}},\n\nYour {{title}} visit is booked for {{date}}{{time}}.\n\nYou can see your visits, and ask to move one, here:\n\n{{link}}\n\nQuestions? Reply to this email or call {{company.phone}}.\n\n{{company.name}}" },
  { key: "visit_rescheduled", trigger: "visit.rescheduled", subject: "visit", type: "send_email", subjectLine: "Your visit with {{company.name}} has moved to {{date}}",
    body: "Hi {{client.first_name}},\n\nYour {{title}} visit has moved. It was {{old.date}}{{old.time}} and is now {{date}}{{time}}.\n\nIf that doesn't suit you, you can ask for another time here:\n\n{{link}}\n\nQuestions? Reply to this email or call {{company.phone}}.\n\n{{company.name}}" },
  { key: "visit_cancelled", trigger: "visit.cancelled", subject: "visit", type: "send_email", subjectLine: "Your visit with {{company.name}} on {{date}} is cancelled",
    body: "Hi {{client.first_name}},\n\nYour {{title}} visit on {{date}}{{time}} is cancelled.\n\nQuestions, or want another time? Reply to this email or call {{company.phone}}.\n\n{{company.name}}" },
  { key: "visit_scheduled", trigger: "visit.scheduled", subject: "visit", type: "send_sms", body: "Hi {{client.first_name}}, this is {{company.name}}. Your {{title}} visit is booked for {{date}}{{time}}." },
  { key: "visit_rescheduled", trigger: "visit.rescheduled", subject: "visit", type: "send_sms", body: "Hi {{client.first_name}}, this is {{company.name}}. Your {{title}} visit has moved from {{old.date}}{{old.time}} to {{date}}{{time}}." },
  { key: "visit_cancelled", trigger: "visit.cancelled", subject: "visit", type: "send_sms", body: "Hi {{client.first_name}}, this is {{company.name}}. Your {{title}} visit on {{date}}{{time}} is cancelled." },
  { key: "snow_scheduled", trigger: "snow.scheduled", subject: "visit", type: "send_email", subjectLine: "Snow is on the way: {{company.name}} is scheduled for {{date}}",
    body: "Hi {{client.first_name}},\n\nSnow is in the forecast, and {{company.name}} is scheduled to take care of {{address}} on {{date}}.\n\nQuestions? Reply to this email or call {{company.phone}}." },
  { key: "snow_completed", trigger: "snow.completed", subject: "visit", type: "send_email", subjectLine: "{{company.name}} has cleared {{address}}",
    body: "Hi {{client.first_name}},\n\n{{company.name}} has finished snow service at {{address}}.\n\nQuestions? Reply to this email or call {{company.phone}}." },
  { key: "request_received", trigger: "request.created", subject: "request", type: "send_email", subjectLine: "{{company.name}} got your request",
    body: "Hi {{client.first_name}},\n\nThanks for reaching out. We got your request and will be in touch soon about the next step.\n\nQuestions? Reply to this email or call {{company.phone}}.\n\n{{company.name}}" },
];
type SubjectName = "client" | "request" | "quote" | "job" | "visit" | "invoice";
const IDS: Record<SubjectName, string> = { client: ANA_ID, request: REQUEST, quote: QUOTE, job: "job-1", visit: VISIT, invoice: INVOICE };

describe("the starter rules' emails and texts, as they go", () => {
  /** What a starter sends for its own kind of record: the subject and the text of the email, or the body of the text. */
  async function sent(starter: (typeof STARTERS)[number]) {
    const calls = world({ activity: [{ id: 5, company_id: CO, verb: starter.trigger, data: { was_scheduled_on: "2026-10-28", was_starts_at: "2026-10-28T18:30:00Z" } }] });
    const admin = adminClient(env);
    const loaded = (await buildContext(env, admin, CO, starter.subject, IDS[starter.subject], BASE))!;
    const ctx = { ...(await withEvent(admin, loaded, starter.trigger, 5)), trigger: starter.trigger };
    const action = starter.type === "send_email" ? { type: "send_email" as const, subject: starter.subjectLine!, body: starter.body } : { type: "send_sms" as const, body: starter.body };
    const done = await performAction(env, admin, ctx, action, "A starter", BASE);
    const timeline = calls.filter((c) => c.method === "POST" && c.path === "messages").map((c) => c.body);
    return { done, email: sendEmail.mock.calls.map(([, m]) => ({ subject: m.subject, text: m.text })), sms: sendSms.mock.calls.map(([, m]) => m.body), timeline };
  }

  it("send the English every business has had", async () => {
    // The keys that make a rule are not the same twice (visit_scheduled has an email and a text).
    const out: Record<string, unknown> = {};
    for (const starter of STARTERS) {
      sendEmail.mockClear();
      sendSms.mockClear();
      const result = await sent(starter);
      out[`${starter.key}/${starter.type}`] = { done: result.done, email: result.email, sms: result.sms };
    }
    expect(out).toMatchSnapshot();
  });

  it("keeps the copy on the client's timeline as it went, without a client link", async () => {
    const result = await sent(STARTERS.find((s) => s.key === "invoice_overdue")!);
    expect(result.timeline).toHaveLength(1);
    expect(result.timeline[0]).toMatchObject({ channel: "email", direction: "out", subject: "Reminder: invoice #34 from Acme Lawn is past due" });
    expect(result.timeline[0].body).toContain("has a balance of $650.25.");
  });

  it("greets a client with no name as 'there'", async () => {
    world({ clients: [person({ id: NOBODY_ID, display_name: "", email: "nobody@example.com" })], quotes: [quoteRow({ client_id: NOBODY_ID })] });
    const admin = adminClient(env);
    const ctx = { ...(await buildContext(env, admin, CO, "quote", QUOTE, BASE))!, trigger: "quote.sent" };
    await performAction(env, admin, ctx, { type: "send_email", subject: "Hello {{client.first_name}}", body: "Hi {{client.first_name}}, about {{title}}." }, "Greeting", BASE);
    expect(sendEmail.mock.calls[0]![1].subject).toBe("Hello there");
    expect(sendEmail.mock.calls[0]![1].text).toContain("Hi there, about Spring mulch.");
  });

  it("emails the words of a text, with a subject of its own, when a late text would be old news", async () => {
    // 10:40pm in New York, for a visit at 9am: before the 8am the text would wait for.
    vi.setSystemTime(new Date("2026-10-28T02:40:00Z"));
    world({ activity: [{ id: 5, company_id: CO, verb: "visit.scheduled", data: {} }] });
    const admin = adminClient(env);
    const loaded = (await buildContext(env, admin, CO, "visit", VISIT, BASE))!;
    const ctx = { ...loaded, trigger: "visit.scheduled", visit: { ...loaded.visit!, starts_at: "2026-10-28T10:00:00Z", scheduled_on: "2026-10-28" } };
    const done = await performAction(env, admin, ctx, { type: "send_sms", body: "Hi {{client.first_name}}, your {{title}} visit is booked." }, "Booked", BASE);
    expect(done).toMatch(/^Emailed ana@example.com instead of texting/);
    expect(sendSms).not.toHaveBeenCalled();
    expect(sendEmail.mock.calls[0]![1].subject).toBe("Your visit with Acme Lawn is booked");
    expect(sendEmail.mock.calls[0]![1].text).toContain("Hi Ana, your Fall cleanup visit is booked.");
  });
});

describe("the review request, in English", () => {
  const asking = (settings: Row = {}, client: Row = person()) =>
    serve({ companies: [companyRow({ review_url: "https://g.page/r/acme/review", marketing: { enabled: true }, ...settings })], clients: [client], review_requests: [{ id: "rr-1", company_id: CO, link_token: "AbCdEf123456" }] }, { begin_review_request: () => "rr-1", last_review_ask: () => null });
  const ask = (channel: "email" | "sms" | "both" = "email", client: Row = person()) =>
    sendReviewRequest(env, adminClient(env), { companyId: CO, client: client as never, channel, baseUrl: BASE, automatic: false, createdBy: null });

  it("sends the default message, with its subject, by email and by text", async () => {
    asking();
    expect(await ask("both")).toMatchObject({ sent: true, detail: "Asked for a review by text and email" });
    const email = sendEmail.mock.calls[0]![1];
    expect(email.subject).toBe("How did we do? A quick favor from Acme Lawn");
    expect(email.text).toContain(
      "Hi Ana, thank you for choosing Acme Lawn! If you have a minute, would you leave us a quick review? It really helps a small business like ours.\n\nhttps://ops.example.com/api/public/r/AbCdEf123456",
    );
    expect(sendSms.mock.calls[0]![1].body).toBe(
      "Hi Ana, thank you for choosing Acme Lawn! If you have a minute, would you leave us a quick review? It really helps a small business like ours.\n\nhttps://ops.example.com/api/public/r/AbCdEf123456\n\nReply STOP to opt out.",
    );
  });

  it("sends the business's own message as it wrote it", async () => {
    asking({ review_message: "Thanks {{client.first_name}}! Review {{company.name}}: {{link}}" });
    await ask("sms");
    expect(sendSms.mock.calls[0]![1].body).toBe("Thanks Ana! Review Acme Lawn: https://ops.example.com/api/public/r/AbCdEf123456\n\nReply STOP to opt out.");
  });

  it("greets a client with no name as 'there'", async () => {
    asking({}, person({ display_name: "" }));
    await ask("sms", person({ display_name: "" }));
    expect(sendSms.mock.calls[0]![1].body.startsWith("Hi there, thank you for choosing Acme Lawn!")).toBe(true);
  });

  it("is the same English whatever language a client is saved with, while language choice is off", async () => {
    asking({ locale: "es" }, person({ locale: "es" }));
    await ask("email", person({ locale: "es" }));
    expect(sendEmail.mock.calls[0]![1].subject).toBe("How did we do? A quick favor from Acme Lawn");
    expect(sendEmail.mock.calls[0]![1].text).toContain("Hi Ana, thank you for choosing Acme Lawn!");
  });
});

describe("a new business's starter rules, with language choice off", () => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: "user-1", role: "authenticated", exp: Math.floor(Date.now() / 1000) + 600 })}.c2ln`;

  it("are the database's alone: setup reads and writes no rule, whatever language it was asked in", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/auth/v1/user") return Response.json({ id: "user-1", aud: "authenticated", role: "authenticated" });
      calls.push(`${(init?.method ?? "GET").toUpperCase()} ${url.pathname}`);
      return Response.json(url.pathname === "/rest/v1/rpc/create_company" ? "company-1" : []);
    });
    const body = { name: "Acme Lawn", trade_preset: "lawn_exterior", timezone: "America/Chicago", terms_version: TERMS_VERSION, locale: "es" };
    const res = await app.request("/api/companies", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }, env);
    expect(res.status).toBe(201);
    expect(calls.filter((call) => call.includes("automation_rules"))).toEqual([]);
    expect(calls.filter((call) => call.includes("/rpc/"))).toEqual([
      "POST /rest/v1/rpc/create_company",
      "POST /rest/v1/rpc/texting_starters",
      "POST /rest/v1/rpc/merge_company_settings",
      "POST /rest/v1/rpc/accept_terms",
    ]);
  });
});

describe("the campaign starters through the engine, in English", () => {
  const ruleOf = (key: keyof typeof AUTOMATED_CAMPAIGNS): Row => {
    const { template_key, ...starter } = AUTOMATED_CAMPAIGNS[key].starter;
    return { id: `rule-${key}`, company_id: CO, template_key, ...starter, enabled: true, run_count: 0 };
  };
  const run = (key: string, subject_type: string, subject_id: string) => ({ id: 41, company_id: CO, rule_id: `rule-${key}`, subject_type, subject_id, activity_id: null, result: [], claim_token: "claim-1" });
  const begun = () => [{ id: 501, track_token: "5f0c2b1e-0000-4000-8000-0000000000aa", already_sent: false, in_flight: false }];

  it("send the email of each as it has always read", async () => {
    const out: Record<string, unknown> = {};
    const cases: Array<[keyof typeof AUTOMATED_CAMPAIGNS, string, string, Record<string, Row[]>]> = [
      ["close_quotes", "quote", QUOTE, { quotes: [quoteRow()] }],
      ["reengage", "client", ANA_ID, { visits: [{ company_id: CO, status: "completed", kind: "job", completed_at: "2025-09-01T15:00:00Z" }] }],
      ["win_back", "quote", QUOTE, { quotes: [quoteRow({ status: "lost" })] }],
    ];
    for (const [key, kind, id, rows] of cases) {
      sendEmail.mockClear();
      world({ companies: [companyRow({ marketing: { enabled: true } })], automation_rules: [ruleOf(key)], ...rows }, { begin_campaign_send: begun });
      expect(await executeRun(env, adminClient(env), run(key, kind, id), BASE)).toBe("done");
      out[key] = sendEmail.mock.calls.map(([, m]) => ({ subject: m.subject, text: String(m.text).replace(/https:\/\/ops\.example\.com\/\S+/g, "<link>") }));
    }
    expect(out).toMatchSnapshot();
  });
});

describe("a message that has a Spanish version, with language choice off", () => {
  it("is sent in English to a client and a business saved as Spanish", async () => {
    world({ companies: [companyRow({ locale: "es" })], clients: [person({ locale: "es" })] });
    const admin = adminClient(env);
    const ctx = { ...(await buildContext(env, admin, CO, "visit", VISIT, BASE))!, trigger: "visit.reminder" };
    const action = {
      type: "send_email" as const, subject: "Reminder: {{company.name}} is coming {{date}}", body: "Hi {{client.first_name}}, we are coming{{time}}.",
      es: { subject: "Recordatorio: {{company.name}} va el {{date}}", body: "Hola {{client.first_name}}, vamos{{time}}." },
    };
    await performAction(env, admin, ctx, action, "Reminder", BASE);
    await performAction(env, admin, ctx, { type: "send_sms", body: "Hi {{client.first_name}}{{time}}.", es: { body: "Hola {{client.first_name}}{{time}}." } } as never, "Text", BASE);
    expect(sendEmail.mock.calls[0]![1].subject).toBe("Reminder: Acme Lawn is coming Thursday, October 29");
    expect(sendEmail.mock.calls[0]![1].text).toContain("Hi Ana, we are coming at 9:00 AM.");
    expect(sendSms.mock.calls[0]![1].body.startsWith("Hi Ana at 9:00 AM.")).toBe(true);
  });
});
