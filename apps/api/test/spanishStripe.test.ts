/**
 * What is sent to Stripe for a Spanish client, with the language choice on: the customer's preferred
 * language, the labels on the invoice Stripe shows, a tip's, and a booking's deposit on Stripe's page
 * (and that none of it changes without a Spanish client or while the choice is off: englishPrint.test.ts
 * has the English word for word). Stripe and the database are stand-ins.
 */
import { setLanguageChoice } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { memoryDb, type MemoryDb } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb }));
vi.mock("../src/lib/supabase", async (original) => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return { ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => memoryClient(() => world.db) };
});
vi.mock("../src/integrations/tokens", async (original) => ({
  ...(await original<typeof import("../src/integrations/tokens")>()),
  loadSecret: async () => ({ api_key: "sk_test_pin", extra: { account_id: "acct_pin" } }),
}));

const { adminClient } = await import("../src/lib/supabase");
const { bookingCheckout, chargeTip, syncStripeInvoice } = await import("../src/integrations/stripe");

const CO = "00000000-0000-4000-8000-000000000001";
const CLIENT = "00000000-0000-4000-8000-0000000000c1";
const INV = "00000000-0000-4000-8000-0000000000e1";
const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_test", APP_URL: "https://crew.example.com" } as Env;

interface Sent {
  method: string;
  path: string;
  body: URLSearchParams;
}
const sent: Sent[] = [];
/** The customers Stripe already has, by their email. */
const known: Array<{ id: string; email: string }> = [];

const fakeStripe = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
  const url = new URL(String(input));
  const method = init.method ?? "GET";
  const body = new URLSearchParams(method === "POST" ? String(init.body) : url.searchParams.toString());
  sent.push({ method, path: url.pathname, body });
  const json = (value: unknown) => new Response(JSON.stringify(value));
  if (url.pathname === "/v1/customers" && method === "GET") return json({ data: known.filter((c) => c.email === url.searchParams.get("email")), has_more: false });
  if (url.pathname === "/v1/customers") return json({ id: "cus_new" });
  if (url.pathname === "/v1/invoices") return json({ id: "in_pin", livemode: false });
  if (url.pathname === "/v1/invoiceitems") return json({ id: "ii_pin" });
  if (url.pathname === "/v1/invoices/in_pin/finalize") return json({ id: "in_pin", status: "open", number: "N-1", hosted_invoice_url: "https://invoice.stripe.com/i/pin", livemode: false, amount_due: 0, total: 0 });
  if (url.pathname === "/v1/checkout/sessions") return json({ id: "cs_pin", url: "https://checkout.stripe.com/c/pin" });
  return new Response(JSON.stringify({ error: { message: `unexpected ${method} ${url.pathname}` } }), { status: 404 });
});
const to = (path: string) => sent.filter((c) => c.path === path);
const items = () => to("/v1/invoiceitems").map((c) => c.body.get("description"));

/** A client and a business with the languages given (null for none saved), and an invoice for the client. */
function world_(client: string | null, business: string | null) {
  world.db = memoryDb({
    companies: [{ id: CO, name: "Green Lawn", timezone: "America/Chicago", currency: "USD", country: "US", tax_name: "VAT", tax_number: "GB123456789", locale: business, settings: { hub_tips: true, locale: business } }],
    clients: [{ id: CLIENT, company_id: CO, display_name: "Pat Client", email: "pat@example.com", phone: "+15405550123", locale: client }],
    invoices: [{
      id: INV, company_id: CO, client_id: CLIENT, number: 42, status: "sent", subject: "Spring cleanup", notes: "Gate code 4411", due_on: "2030-01-01",
      subtotal: 160, discount_amount: 10, credit_amount: 0, tax_rate: 0.0825, tax_amount: 12, retainage_pct: 0, retainage_amount: 0, amount_paid: 20, balance_due: 142,
      promo: { code: "SPRING" }, credits: [], lines: [{ name: "Weekly mowing", quantity: 4, unit: "visit", unit_price: 40, sort: 1 }],
    }],
  });
}

installSpanish();
beforeEach(() => {
  sent.length = 0;
  known.length = 0;
  fakeStripe.mockClear();
  vi.stubGlobal("fetch", fakeStripe);
  setLanguageChoice(true);
});
afterEach(() => {
  setLanguageChoice(false);
  vi.unstubAllGlobals();
});

const sync = () => syncStripeInvoice(env, adminClient(env) as never, CO, INV);

describe("a Spanish client's Stripe customer", () => {
  it("prefers Spanish, with the rest of what is sent as it was", async () => {
    world_("es", null);
    expect(await sync()).toBe("created");
    expect(to("/v1/customers").filter((c) => c.method === "POST").map((c) => c.body.toString())).toEqual([
      "name=Pat+Client&email=pat%40example.com&phone=%2B15405550123&metadata%5Bcrewtavo_client_id%5D=00000000-0000-4000-8000-0000000000c1&preferred_locales%5B0%5D=es",
    ]);
  });

  it("follows the business's language when the client has none, and the client's own when they have one", async () => {
    world_(null, "es");
    await sync();
    expect(to("/v1/customers").find((c) => c.method === "POST")!.body.get("preferred_locales[0]")).toBe("es");
    sent.length = 0;
    world_("en", "es");
    await sync();
    expect(to("/v1/customers").find((c) => c.method === "POST")!.body.has("preferred_locales[0]")).toBe(false);
  });

  it("is made with nothing about language for an English client, for one with no language saved anywhere, and while the choice is off", async () => {
    for (const [client, business, on] of [["en", "en", true], [null, null, true], ["es", "es", false]] as const) {
      sent.length = 0;
      setLanguageChoice(on);
      world_(client, business);
      await sync();
      const made = to("/v1/customers").find((c) => c.method === "POST")!;
      expect(made.body.toString(), `${client} ${business} ${on}`).toBe("name=Pat+Client&email=pat%40example.com&phone=%2B15405550123&metadata%5Bcrewtavo_client_id%5D=00000000-0000-4000-8000-0000000000c1");
    }
  });

  it("isn't asked about, or made again, for a customer Stripe already has by their email", async () => {
    known.push({ id: "cus_known", email: "pat@example.com" });
    world_("es", "es");
    await sync();
    expect(to("/v1/customers").filter((c) => c.method === "POST")).toEqual([]);
  });

  it("asks nothing about languages while the choice is off", async () => {
    setLanguageChoice(false);
    world_("es", "es");
    const asked: string[] = [];
    const real = world.db;
    const db = adminClient(env) as unknown as { from: (t: string) => unknown };
    const from = db.from.bind(db);
    vi.spyOn(db, "from").mockImplementation((t: string) => (asked.push(t), from(t)));
    expect(real).toBe(world.db);
    await syncStripeInvoice(env, db as never, CO, INV);
    expect(to("/v1/customers").find((c) => c.method === "POST")!.body.has("preferred_locales[0]")).toBe(false);
    // Each time with its own column: the client's language is only read while it can be used.
    expect(asked.filter((t) => t === "clients")).toHaveLength(1);
  });
});

describe("the invoice Stripe shows a Spanish client", () => {
  it("says its fixed labels in Spanish, with the business's tax name and its number's label", async () => {
    world_("es", null);
    await sync();
    const [made] = to("/v1/invoices");
    expect([0, 1].map((i) => [made!.body.get(`custom_fields[${i}][name]`), made!.body.get(`custom_fields[${i}][value]`)])).toEqual([["Factura", "n.º 42"], ["Número de VAT", "GB123456789"]]);
    // What the business typed (its notes, a line's name) stays as typed.
    expect(made!.body.get("description")).toBe("Gate code 4411");
    expect(items()).toEqual(["Weekly mowing (4 visit × $40.00)", "Descuento (SPRING)", "VAT (8.25%)", "Ya pagado"]);
  });

  it("calls a tax with no name of its own by the Spanish word, and a tax number's label as a document does", async () => {
    world_("es", null);
    Object.assign(world.db.tables.companies![0]!, { tax_name: undefined, tax_number: "12-3456789", settings: { tax_number: "12-3456789", locale: null } });
    await sync();
    const [made] = to("/v1/invoices");
    expect(made!.body.get("custom_fields[1][name]")).toBe("Número de identificación fiscal");
    expect(items()).toContain("Impuestos (8.25%)");
  });

  it("names a tip on a saved card, and the invoice it is for, in Spanish", async () => {
    world_("es", null);
    const method = { stripe_customer_id: "cus_pin", stripe_payment_method_id: "pm_pin", livemode: false, stripe_account: null };
    await chargeTip(env, adminClient(env) as never, CO, INV, 675, method as never, { ip: null, userAgent: null }).catch(() => undefined);
    expect(items()).toEqual(["Propina para la cuadrilla, factura n.º 42"]);
    expect([to("/v1/invoices")[0]!.body.get("custom_fields[0][name]"), to("/v1/invoices")[0]!.body.get("custom_fields[0][value]")]).toEqual(["Factura", "n.º 42"]);
  });

  it("is in English for an English client, with Spanish saved on the business", async () => {
    world_("en", "es");
    await sync();
    expect(items()).toEqual(["Weekly mowing (4 visit × $40.00)", "Discount (SPRING)", "VAT (8.25%)", "Already paid"]);
    expect(to("/v1/invoices")[0]!.body.get("custom_fields[0][name]")).toBe("Invoice");
  });
});

describe("a booking's deposit on Stripe's page", () => {
  const book = (title = "Limpieza de primavera") => bookingCheckout(env, adminClient(env) as never, CO, { id: "b1", title, deposit: 50, email: "pat@example.com", expiresAt: new Date("2030-01-01T12:00:00Z") }, { successUrl: "https://crew.example.com/ok", cancelUrl: "https://crew.example.com/no" });
  const named = () => to("/v1/checkout/sessions")[0]!.body;

  it("is named in the business's language, with what the booking is called as typed", async () => {
    world_(null, "es");
    await book();
    expect(named().get("line_items[0][price_data][product_data][name]")).toBe("Anticipo: Limpieza de primavera");
    expect(named().get("payment_intent_data[description]")).toBe("Anticipo: Limpieza de primavera");
  });

  it("is in English for a business with no language saved, or while the choice is off", async () => {
    world_(null, null);
    await book("Spring cleanup");
    expect(named().get("payment_intent_data[description]")).toBe("Deposit: Spring cleanup");
    sent.length = 0;
    setLanguageChoice(false);
    world_(null, "es");
    await book("Spring cleanup");
    expect(named().get("payment_intent_data[description]")).toBe("Deposit: Spring cleanup");
  });
});
