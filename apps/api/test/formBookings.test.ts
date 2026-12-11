/**
 * Booking a priced service online and paying a deposit for it, against a stand-in for PostgREST,
 * Stripe and the mail provider: what the form's page is told, a booking with nothing to pay (booked
 * at once) and with a deposit (held, and Stripe's page opened), the page the client comes back to,
 * Stripe's webhook, leaving without paying, and the office's OK. What the database itself holds
 * (the hold, booking it all once, the deposit invoice and its credit) is tested in
 * supabase/tests/book_and_pay_online_test.sql.
 */
import type { IncomingMessage } from "node:http";
import { zonedTimeToUtc } from "@crewtavo/core/time";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";
import { handleStripeEvent } from "../src/integrations/stripe";
import { adminClient } from "../src/lib/supabase";
import { bookAskedTime } from "../src/services/onlineBooking";

const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
  RESEND_API_KEY: "re_test",
  EMAIL_FROM: "Crewtavo <noreply@example.com>",
};
const paying: Env = { ...env, STRIPE_SECRET_KEY: "sk_test_deployment" };

interface Call { method: string; url: URL; path: string; body: any }

function serve(answer: (call: Call) => Response | unknown) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const text = typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "";
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      // Stripe's form bodies stay text
    }
    const call: Call = { method: (init?.method ?? "GET").toUpperCase(), url, path: url.pathname.replace(/^\/rest\/v1\//, ""), body };
    calls.push(call);
    const out = answer(call);
    return out instanceof Response ? out : Response.json(out ?? []);
  });
  return calls;
}
const from = (e: Env = env) => ({ ...e, incoming: { socket: { remoteAddress: "203.0.113.9" } } as unknown as IncomingMessage });

const NY = "America/New_York";
// Monday, Nov 2, 2026, 2 PM in New York: the form books from Tuesday the 3rd.
const NOW = new Date("2026-11-02T19:00:00Z");
const at = (date: string, time: string) => zonedTimeToUtc(date, time, NY).toISOString();
const NINE = at("2026-11-03", "09:00");
const MOW = "00000000-0000-4000-8000-00000000a001";
const CLEAN = "00000000-0000-4000-8000-00000000a002";
const EDGE = "00000000-0000-4000-8000-00000000a003";
const BOOKING = "00000000-0000-4000-8000-00000000b001";
const VISIT = "00000000-0000-4000-8000-00000000c001";
const JOB = "00000000-0000-4000-8000-00000000d001";
const plain = (text: string) => text.replace(/\s/g, " ");

beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ["Date"] }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const SERVICES = [
  { id: MOW, name: "Weekly mowing", description: "Mow, trim and blow off", unit: "visit", unit_price: 45, taxable: true, book_every_weeks: 1, picture: "co-1/services/00000000-0000-4000-8000-0000000000f1.jpg", book_online: true, add_to_every_job: false, formula: null },
  { id: CLEAN, name: "Spring cleanup", description: null, unit: "ea", unit_price: 120, taxable: true, book_every_weeks: null, picture: null, book_online: true, add_to_every_job: false, formula: null },
  { id: EDGE, name: "Edging by the foot", description: null, unit: "ft", unit_price: 1, taxable: true, book_every_weeks: null, picture: null, book_online: true, add_to_every_job: false, formula: "length_ft" },
];

interface Options {
  form?: Record<string, unknown>;
  /** The booking as the database has it now. */
  booking?: Record<string, unknown>;
  /** What Stripe says of the payment page. */
  session?: Record<string, unknown>;
  /** Stripe refuses to open a page. */
  stripeDown?: boolean;
}

function database(options: Options = {}) {
  const company = {
    id: "co-1", name: "Green Acres Lawn", phone: "540-555-0100", email: "office@greenacres.example", timezone: NY, address: {}, currency: "USD",
    settings: { working_hours: { start: "08:00", end: "12:00", days: [0, 1, 2, 3, 4, 5, 6] }, default_tax_rate: 0 },
  };
  const form = {
    id: "form-1", name: "Book mowing", kind: "booking", questions: [{ key: "gate", label: "Gate code", type: "text" }], service_area_zips: [], lead_time_days: 1, slot_minutes: 60,
    max_per_day: null, requires_approval: false, pick_time: true, crew_id: null, offers_services: true, service_ids: [], deposit_kind: "fixed", deposit_value: 20, ...options.form,
  };
  let booking: Record<string, unknown> = {
    id: BOOKING, company_id: "co-1", intake_form_id: "form-1", status: "held", hold_until: new Date(NOW.getTime() + 35 * 60_000).toISOString(), starts_at: NINE, ends_at: at("2026-11-03", "10:00"),
    makes: "job", title: "Weekly mowing", name: "Bob Jones", email: "bob@example.com", phone: null, address: { line1: "12 Main St", city: "Radford" },
    lines: [{ service_id: MOW, name: "Weekly mowing", description: null, unit: "visit", unit_price: 45, taxable: true, every_weeks: 1, every_job: false }],
    every_weeks: 1, subtotal: 45, tax: 0, total: 45, per_visit: 45, deposit: 20, currency: "USD", checkout_id: "cs_test_page1", paid_at: null,
    client_id: null, request_id: null, job_id: null, visit_id: null, ...options.booking,
  };
  const calls = serve((call) => {
    if (call.path === "rpc/rate_limit_hit") return true;
    if (call.path === "companies") return [company];
    if (call.path === "intake_forms") return [form];
    if (call.path === "services") return SERVICES;
    if (call.path === "rpc/booking_busy_times" || call.path === "rpc/booking_day_counts") return [];
    if (call.path === "rpc/hold_form_booking") return { booking_id: BOOKING, starts_at: call.body.p_starts_at, hold_until: booking.hold_until, makes: "job" };
    if (call.method === "GET" && call.path === "form_bookings") return [booking];
    if (call.method === "PATCH" && call.path === "form_bookings") {
      booking = { ...booking, ...call.body };
      return [];
    }
    if (call.path === "rpc/confirm_form_booking") {
      const was = booking.status;
      booking = { ...booking, status: "booked", client_id: "client-2", request_id: "request-2", job_id: JOB, visit_id: VISIT, paid_at: call.body.p_payment ? NOW.toISOString() : null };
      return {
        booking_id: BOOKING, new: was !== "booked", makes: "job", client_id: "client-2", property_id: "property-2", matched: false, new_property: false, request_id: "request-2",
        number: 1042, job_id: JOB, visit_id: VISIT, starts_at: NINE, ends_at: at("2026-11-03", "10:00"), booked: true, every_weeks: booking.every_weeks, deposit: booking.deposit,
      };
    }
    if (call.path === "jobs") return [{ id: JOB, company_id: "co-1", recurrence_rule: null, starts_on: null, company: { timezone: NY } }];
    if (call.method === "GET" && call.path === "clients") return [{ id: "client-2", display_name: "Bob Jones", email: "bob@example.com", phone: null, sms_opt_out_at: null }];
    if (call.url.host === "api.resend.com") return { id: "email-1" };
    if (call.path === "rpc/call_off_visit_notice") return 1;
    if (call.url.host === "api.stripe.com") {
      if (options.stripeDown) return Response.json({ error: { message: "Invalid API Key provided", type: "invalid_request_error" } }, { status: 401 });
      if (call.method === "POST" && call.url.pathname === "/v1/checkout/sessions") return { id: "cs_test_page1", url: "https://checkout.stripe.com/c/pay/cs_test_page1", status: "open" };
      if (call.method === "POST" && call.url.pathname.endsWith("/expire")) return { id: "cs_test_page1", status: "expired" };
      if (call.method === "GET" && call.url.pathname === "/v1/checkout/sessions/cs_test_page1") {
        return {
          id: "cs_test_page1", status: "complete", payment_status: "paid", amount_total: 2000,
          metadata: { crewtavo_kind: "booking", crewtavo_company_id: "co-1", crewtavo_booking_id: BOOKING },
          payment_intent: { id: "pi_deposit", latest_charge: { id: "ch_1", created: 1_793_646_000, balance_transaction: { fee: 88 } } },
          ...options.session,
        };
      }
    }
    return [];
  });
  const rpc = (name: string) => calls.filter((c) => c.path === `rpc/${name}`).map((c) => c.body);
  const stripe = () => calls.filter((c) => c.url.host === "api.stripe.com");
  const emails = () => calls.filter((c) => c.url.host === "api.resend.com").map((c) => c.body as { subject: string; text: string });
  return { calls, rpc, stripe, emails, booking: () => booking };
}

const FORM = "/public/forms/green-acres/mowing";
const get = (path: string, e: Env = env) => app.request(`/api${path}`, {}, from(e));
const post = (path: string, body: unknown, e: Env = env) => app.request(`/api${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, from(e));
const lead = { name: "Bob Jones", email: "bob@example.com", address: { line1: "12 Main St", city: "Radford", postal_code: "24141" }, answers: { gate: "1234" } };

describe("a form that books priced services", () => {
  it("tells the page what can be booked, at what price, with the tax and the deposit, and nothing a service costs", async () => {
    const db = database();
    const view = await (await get(FORM, paying)).json();
    expect(view.menu).toEqual({
      services: [
        { id: MOW, name: "Weekly mowing", description: "Mow, trim and blow off", unit: "visit", price: 45, taxable: true, every_weeks: 1, picture: "/api/public/service/co-1/00000000-0000-4000-8000-0000000000f1.jpg" },
        { id: CLEAN, name: "Spring cleanup", description: null, unit: "ea", price: 120, taxable: true, every_weeks: null, picture: null },
      ],
      every_job: [], tax: { name: "Tax", rate: 0 }, minimum_charge: null, currency: "USD", deposit: { kind: "fixed", value: 20, least: 0.5 }, max: 12,
    });
    // An item priced by a formula isn't offered online.
    expect(JSON.stringify(view.menu)).not.toContain("Edging");
    expect(db.calls.find((c) => c.path === "services")!.url.searchParams.get("select")).not.toContain("unit_cost");
    // With no Stripe to take it, there's no deposit.
    database();
    expect((await (await get(FORM)).json()).menu.deposit).toBeNull();
    // Only the items the form names, when it names some.
    database({ form: { service_ids: [CLEAN] } });
    expect((await (await get(FORM, paying)).json()).menu.services.map((s: { name: string }) => s.name)).toEqual(["Spring cleanup"]);
    // A form that doesn't offer services says nothing of them.
    database({ form: { offers_services: false } });
    expect(await (await get(FORM, paying)).json()).not.toHaveProperty("menu");
  });

  it("with nothing to pay, books it at once at the price list's price and tells the client what it comes to", async () => {
    const db = database({ booking: { deposit: 0, checkout_id: null } });
    const res = await post(FORM, { ...lead, services: [MOW], starts_at: NINE });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, reference: 1042, booking: { status: "booked", starts_at: NINE, emailed: true } });
    expect(body).not.toHaveProperty("pay");
    expect(db.rpc("hold_form_booking")).toMatchObject([{
      p_company: "co-1", p_form: "form-1", p_name: "Bob Jones", p_email: "bob@example.com", p_phone: null, p_starts_at: NINE, p_hold_minutes: 5,
      p_booking: {
        title: "Weekly mowing", notes: "Gate code: 1234", every_weeks: 1, subtotal: 45, tax_rate: 0, tax: 0, total: 45, per_visit: 45, deposit: 0, currency: "USD",
        lines: [{ service_id: MOW, name: "Weekly mowing", unit: "visit", unit_price: 45, taxable: true, every_weeks: 1, every_job: false }],
      },
    }]);
    expect(db.rpc("confirm_form_booking")).toEqual([{ p_booking: BOOKING }]);
    expect(db.stripe()).toEqual([]);
    const [email] = db.emails();
    expect(plain(email!.text)).toContain("You're booked: Weekly mowing on Tue, Nov 3, 9:00 AM.");
    expect(plain(email!.text)).toContain("Total: $45.00. Then $45.00 a visit, every week.");
    expect(db.rpc("call_off_visit_notice")).toEqual([{ p_visit: VISIT }]);
  });

  it("with a deposit, holds the time and opens Stripe's own page for it, by card, in the business's Stripe", async () => {
    const db = database();
    const res = await post(FORM, { ...lead, services: [MOW], starts_at: NINE }, paying);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true, reference: null, pay: { booking_id: BOOKING, checkout_url: "https://checkout.stripe.com/c/pay/cs_test_page1" } });
    expect(db.rpc("hold_form_booking")[0]).toMatchObject({ p_hold_minutes: 35, p_booking: { total: 45, deposit: 20 } });
    // Nothing is booked until it's paid.
    expect(db.rpc("confirm_form_booking")).toEqual([]);
    expect(db.emails()).toEqual([]);
    const [page] = db.stripe();
    expect(page!.url.pathname).toBe("/v1/checkout/sessions");
    const sent = Object.fromEntries(new URLSearchParams(page!.body as string));
    expect(sent).toMatchObject({
      mode: "payment", "payment_method_types[0]": "card", customer_email: "bob@example.com", client_reference_id: BOOKING,
      "line_items[0][price_data][currency]": "usd", "line_items[0][price_data][unit_amount]": "2000", "line_items[0][price_data][product_data][name]": "Deposit: Weekly mowing",
      "metadata[crewtavo_kind]": "booking", "metadata[crewtavo_company_id]": "co-1", "metadata[crewtavo_booking_id]": BOOKING,
      success_url: `https://ops.example.com/book/green-acres/mowing?booking=${BOOKING}&session={CHECKOUT_SESSION_ID}`,
      cancel_url: `https://ops.example.com/book/green-acres/mowing?booking=${BOOKING}&cancelled=1`,
      expires_at: String(Math.floor(NOW.getTime() / 1000) + 31 * 60),
    });
    // Never the metadata the old Checkout handler reads, and nothing about cards on Crewtavo's side.
    expect(sent).not.toHaveProperty("metadata[company_id]");
    expect(db.booking().checkout_id).toBe("cs_test_page1");
  });

  it("prices again from the price list: an item that isn't offered, or two schedules at once, is turned away", async () => {
    const db = database();
    expect((await post(FORM, { ...lead, services: [EDGE], starts_at: NINE }, paying)).status).toBe(409);
    expect((await post(FORM, { ...lead, services: [], starts_at: NINE }, paying)).status).toBe(400);
    expect((await post(FORM, { ...lead, services: [MOW] }, paying)).status).toBe(400);
    expect(db.rpc("hold_form_booking")).toEqual([]);
  });

  it("gives the time back at once when Stripe's page can't be opened", async () => {
    const db = database({ stripeDown: true });
    const res = await post(FORM, { ...lead, services: [MOW], starts_at: NINE }, paying);
    expect(res.status).toBe(502);
    expect((await res.json()).error).toMatch(/couldn't open the payment page/);
    expect(db.booking().status).toBe("released");
  });
});

describe("after Stripe's page", () => {
  it("the page they come back to books it once it's paid, with what Stripe took and its fee", async () => {
    const db = database();
    const res = await get(`${FORM}/bookings/${BOOKING}?session=cs_test_page1`, paying);
    expect(res.status).toBe(200);
    const summary = await res.json();
    expect(summary).toMatchObject({ id: BOOKING, status: "booked", confirmed: true, title: "Weekly mowing", total: 45, deposit: 20, paid: true, per_visit: 45, every_weeks: 1, emailed: true });
    expect(summary.calendar).toContain("BEGIN:VCALENDAR");
    // Who booked it isn't on the page.
    expect(JSON.stringify(summary)).not.toMatch(/bob@example|Bob Jones|12 Main/);
    expect(db.rpc("confirm_form_booking")).toEqual([{ p_booking: BOOKING, p_payment: { amount: 20, fee: 0.88, ref: "pi_deposit", received_at: new Date(1_793_646_000 * 1000).toISOString(), method: "card" } }]);
    expect(plain(db.emails()[0]!.text)).toContain("Deposit paid: $20.00. Then $45.00 a visit, every week.");
  });

  it("shows nothing without the page's own id, and doesn't book what isn't paid", async () => {
    database();
    expect((await get(`${FORM}/bookings/${BOOKING}`, paying)).status).toBe(404);
    expect((await get(`${FORM}/bookings/${BOOKING}?session=cs_test_other`, paying)).status).toBe(404);
    const unpaid = database({ session: { payment_status: "unpaid", status: "open" } });
    expect(await (await get(`${FORM}/bookings/${BOOKING}?session=cs_test_page1`, paying)).json()).toMatchObject({ status: "held", paid: false });
    expect(unpaid.rpc("confirm_form_booking")).toEqual([]);
  });

  it("Stripe's webhook books it too, and only once whichever comes first", async () => {
    const db = database();
    const event = { id: "evt_1", type: "checkout.session.completed", data: { object: { id: "cs_test_page1", metadata: { crewtavo_kind: "booking", crewtavo_company_id: "co-1", crewtavo_booking_id: BOOKING } } } };
    expect(await handleStripeEvent(paying, adminClient(paying), {}, event as never, { baseUrl: "https://ops.example.com" })).toBe("co-1");
    expect(db.rpc("confirm_form_booking")).toHaveLength(1);
    expect(db.emails()).toHaveLength(1);
    // Booked already: the page they come back to (or the event sent again) makes nothing more.
    await handleStripeEvent(paying, adminClient(paying), {}, event as never);
    expect((await (await get(`${FORM}/bookings/${BOOKING}?session=cs_test_page1`, paying)).json()).status).toBe("booked");
    expect(db.rpc("confirm_form_booking")).toHaveLength(1);
    // Another company's webhook can't book this company's booking.
    const other = database();
    expect(await handleStripeEvent(paying, adminClient(paying), { companyId: "co-2" }, event as never)).toBeNull();
    expect(other.rpc("confirm_form_booking")).toEqual([]);
  });

  it("leaving without paying gives the time back and closes Stripe's page", async () => {
    const db = database({ session: { payment_status: "unpaid", status: "open" } });
    const res = await post(`${FORM}/bookings/${BOOKING}/cancel`, { session: "cs_test_page1" }, paying);
    expect(await res.json()).toMatchObject({ status: "released", paid: false });
    expect(db.booking().status).toBe("released");
    expect(db.stripe().some((c) => c.method === "POST" && c.url.pathname === "/v1/checkout/sessions/cs_test_page1/expire")).toBe(true);
    // Paid meanwhile: it stays booked.
    const late = database();
    expect(await (await post(`${FORM}/bookings/${BOOKING}/cancel`, { session: "cs_test_page1" }, paying)).json()).toMatchObject({ status: "booked" });
    expect(late.rpc("confirm_form_booking")).toHaveLength(1);
  });
});

describe("the office books a priced booking that waited for its OK", () => {
  const office = () => ({ db: adminClient(env), companyId: "co-1", role: "office" as const, permissions: ["schedule" as const, "sales" as const], userId: "user-1" });

  it("makes the booking's job at the time asked for, and tells the client with what they paid", async () => {
    const calls = serve((call) => {
      if (call.path === "companies") return [{ id: "co-1", name: "Green Acres Lawn", phone: null, email: null, timezone: NY, address: {}, settings: {} }];
      if (call.method === "GET" && call.path === "requests") {
        return [{ id: "request-2", title: "Spring cleanup", status: "new", client_id: "client-2", property_id: "property-2", assigned_to: null, asked_starts_at: NINE, asked_ends_at: at("2026-11-03", "10:00"), form: { kind: "booking", name: "Book a cleanup", crew_id: null }, visits: [] }];
      }
      if (call.method === "GET" && call.path === "form_bookings") return [{ id: BOOKING, title: "Spring cleanup", phone: null, deposit: 30, total: 120, per_visit: null, every_weeks: null, currency: "USD" }];
      if (call.path === "rpc/book_form_booking_request") return { job_id: JOB, visit_id: VISIT, new: true };
      if (call.method === "GET" && call.path === "clients") return [{ id: "client-2", display_name: "Dee Day", email: "dee@example.com", phone: null, sms_opt_out_at: null }];
      if (call.url.host === "api.resend.com") return { id: "email-1" };
      return [];
    });
    expect(await bookAskedTime(office(), env, "request-2", false, null)).toEqual({ booked: true, visit_id: VISIT, job_id: JOB, emailed: true, texted: false });
    expect(calls.find((c) => c.path === "rpc/book_form_booking_request")!.body).toEqual({ p_booking: BOOKING });
    // Not an assessment: the job the client booked.
    expect(calls.some((c) => c.method === "POST" && c.path === "visits")).toBe(false);
    const email = calls.find((c) => c.url.host === "api.resend.com")!.body;
    expect(plain(email.text)).toContain("You're booked: Spring cleanup on Tue, Nov 3, 9:00 AM.");
    expect(plain(email.text)).toContain("Deposit paid: $30.00.");
  });
});
