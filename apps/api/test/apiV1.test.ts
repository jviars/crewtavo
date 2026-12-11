/**
 * /api/v1 with a business's own API key (routes/apiV1.ts, lib/apiKeys.ts, services/apiObjects.ts):
 * a key is checked by its hash, a revoked or unknown one is refused, each key has its own rate limit,
 * a key reads only its company's records and adds only where it may, lists come a page at a time
 * with a cursor and an updated-since filter, and a key is no sign-in for the app's other routes.
 * The database is a small stand-in (fixtures/apiDb.ts); what api_create_* do is tested in supabase/tests.
 */
import { createHash } from "node:crypto";
import { API_KEY_PER_MINUTE } from "@crewtavo/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";
import { apiKeyPrefix, hashApiKey, newApiKey } from "../src/lib/apiKeys";
import { decodeCursor, encodeCursor } from "../src/services/apiObjects";
import { apiDb, type ApiDb } from "./fixtures/apiDb";

type Row = Record<string, any>;

const current = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<typeof import("../src/lib/supabase")>()),
  adminClient: () => current.db,
  userClient: () => current.db,
}));
// Webhooks the API sets off go to the task: none are sent from these tests.
vi.mock("../src/lib/background", async (original) => ({ ...(await original<typeof import("../src/lib/background")>()), kickWebhooks: vi.fn() }));

const env = { SUPABASE_URL: "http://127.0.0.1:8080", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service" } as unknown as Env;

const CO = "0c000000-0000-4000-8000-000000000001";
const OTHER = "0c000000-0000-4000-8000-000000000002";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let db: ApiDb;
const keys = { read: newApiKey(), clients: newApiKey(), full: newApiKey(), revoked: newApiKey(), other: newApiKey() };

async function keyRow(key: string, extra: Row): Promise<Row> {
  return { id: extra.id, company_id: CO, name: "Zapier", prefix: apiKeyPrefix(key), key_hash: await hashApiKey(key), level: "read", areas: [], revoked_at: null, last_used_at: null, ...extra };
}

const client = (n: number, company = CO, updated = `2026-12-0${n}T10:00:00.000000+00:00`): Row => ({
  id: id(n),
  company_id: company,
  display_name: `Client ${n}`,
  company_name: null,
  email: `c${n}@example.test`,
  phone: null,
  status: "active",
  tags: [],
  lead_source: null,
  notes: null,
  billing_address: {},
  custom_fields: {},
  created_at: updated,
  updated_at: updated,
  properties: [],
});

beforeEach(async () => {
  db = apiDb({
    companies: [
      { id: CO, name: "Green Lawn", currency: "USD", timezone: "America/Chicago", country: "US" },
      { id: OTHER, name: "Other Co", currency: "USD", timezone: "America/Chicago", country: "US" },
    ],
    api_keys: [
      await keyRow(keys.read, { id: id(101) }),
      await keyRow(keys.clients, { id: id(102), level: "areas", areas: ["clients", "records"] }),
      await keyRow(keys.full, { id: id(103), level: "full" }),
      await keyRow(keys.revoked, { id: id(104), level: "full", revoked_at: "2026-12-01T00:00:00Z" }),
      await keyRow(keys.other, { id: id(105), company_id: OTHER, level: "full" }),
    ],
    clients: [client(1), client(2), client(3), client(4), client(5), client(9, OTHER, "2026-12-09T10:00:00.000000+00:00")],
    quotes: [
      {
        id: id(30), company_id: CO, is_template: false, number: 7, client_id: id(1), property_id: null, request_id: null, title: "Mowing", status: "sent", message: null,
        subtotal: 80, discount_amount: 0, tax_rate: 0.05, tax_amount: 4, total: 84, deposit_amount: 0, valid_until: "2026-12-24", sent_at: "2026-12-02T00:00:00Z",
        approved_at: null, converted_at: null, custom_fields: {}, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z",
        // What the stand-in returns whatever's asked for: costs the API must leave out.
        quote_line_items: [
          { id: id(32), name: "Edge", description: null, quantity: 1, unit: "each", unit_price: 10, list_price: null, taxable: true, optional: true, selected: false, sort: 1, unit_cost: 3, material_cost: 1 },
          { id: id(31), name: "Mow", description: null, quantity: 2, unit: "each", unit_price: 40, list_price: 45, taxable: true, optional: false, selected: true, sort: 0, unit_cost: 12, material_cost: 0 },
        ],
      },
      { id: id(39), company_id: CO, is_template: true, title: "A template", status: "draft", created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", quote_line_items: [] },
    ],
  }, {
    api_create_client: ({ p_company, p_body }) => {
      const made: Row = { ...client(50, p_company), display_name: p_body.name, email: p_body.email ?? null };
      db.tables.clients!.push(made);
      return { data: { id: made.id, created: true } };
    },
    api_create_payment: ({ p_body }) =>
      p_body.amount > 100 ? { error: { code: "22023", message: "That's more than the 100.00 still owed on that invoice." } } : { error: { code: "P0002", message: "No invoice with that invoice_id." } },
  });
  current.db = db;
});

const call = (path: string, init: RequestInit & { key?: string | null } = {}) => {
  const { key, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (key) headers.set("Authorization", `Bearer ${key}`);
  if (rest.body) headers.set("Content-Type", "application/json");
  return app.request(`/api/v1${path}`, { ...rest, headers }, env);
};

describe("keys", () => {
  it("are made at random, shown with a prefix, and kept only as a SHA-256", async () => {
    const key = newApiKey();
    expect(key).toMatch(/^ctk_[0-9a-f]{48}$/);
    expect(newApiKey()).not.toBe(key);
    expect(apiKeyPrefix(key)).toBe(key.slice(0, 10));
    expect(await hashApiKey(key)).toBe(createHash("sha256").update(key).digest("hex"));
  });

  it("are needed, as a bearer token", async () => {
    const none = await call("/me");
    expect(none.status).toBe(401);
    expect(await none.json()).toEqual({ error: { code: "unauthorized", message: expect.stringContaining("Authorization: Bearer") } });
    // A sign-in's token isn't a key.
    expect((await call("/me", { key: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.sig" })).status).toBe(401);
    expect((await call("/me", { key: newApiKey() })).status).toBe(401);
  });

  it("stop working once revoked", async () => {
    const res = await call("/me", { key: keys.revoked });
    expect(res.status).toBe(401);
    expect((await res.json()).error.message).toMatch(/revoked/);
  });

  it("say whose they are and what they may do, and note when they were last used", async () => {
    const res = await call("/me", { key: keys.clients });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      object: "api_key",
      name: "Zapier",
      access: { level: "areas", areas: ["clients", "records"], description: "Reads everything, adds clients and properties, requests" },
      company: { id: CO, name: "Green Lawn", currency: "USD", timezone: "America/Chicago", country: "US" },
      api_version: "v1",
    });
    expect(db.tables.api_keys!.find((k) => k.id === id(102))!.last_used_at).toEqual(expect.any(String));
  });

  it("each have their own limit a minute", async () => {
    await call("/me", { key: keys.read });
    expect(db.calls.find((c) => c.fn === "rate_limit_hit")!.args).toEqual({ p_key: `api-key:${id(101)}`, p_max: API_KEY_PER_MINUTE, p_window_seconds: 60 });
    db.limited = true;
    const res = await call("/me", { key: keys.read });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect((await res.json()).error.code).toBe("rate_limited");
  });

  it("aren't a sign-in anywhere else in Crewtavo, so they get no client links", async () => {
    // The calendar feed is a link that opens Crewtavo on its own; the client Hub's are made the same way.
    const res = await app.request("/api/calendar-feed", { method: "POST", headers: { Authorization: `Bearer ${keys.full}`, "X-Company-Id": CO } }, env);
    expect(res.status).toBe(401);
  });
});

describe("reading", () => {
  it("lists only the key's company, newest change first, a page at a time", async () => {
    const first = await (await call("/clients?limit=2", { key: keys.read })).json();
    expect(first.object).toBe("list");
    expect(first.data.map((c: Row) => c.name)).toEqual(["Client 5", "Client 4"]);
    expect(first.has_more).toBe(true);
    const second = await (await call(`/clients?limit=2&cursor=${first.next_cursor}`, { key: keys.read })).json();
    expect(second.data.map((c: Row) => c.name)).toEqual(["Client 3", "Client 2"]);
    const last = await (await call(`/clients?limit=2&cursor=${second.next_cursor}`, { key: keys.read })).json();
    expect(last.data.map((c: Row) => c.name)).toEqual(["Client 1"]);
    expect(last).toMatchObject({ has_more: false, next_cursor: null });
    // Another business's key sees only its own.
    const theirs = await (await call("/clients", { key: keys.other })).json();
    expect(theirs.data.map((c: Row) => c.name)).toEqual(["Client 9"]);
  });

  it("catches up on changes since a time, oldest first", async () => {
    const res = await (await call("/clients?order=asc&updated_since=2026-12-03T10:00:00Z&limit=10", { key: keys.read })).json();
    expect(res.data.map((c: Row) => c.name)).toEqual(["Client 3", "Client 4", "Client 5"]);
  });

  it("refuses a cursor it didn't make, or one for the other order", async () => {
    expect((await call("/clients?cursor=nonsense", { key: keys.read })).status).toBe(400);
    const desc = encodeCursor({ t: "2026-12-03T10:00:00.000000+00:00", id: id(3), o: "desc" });
    const res = await call(`/clients?order=asc&cursor=${desc}`, { key: keys.read });
    expect(res.status).toBe(400);
    expect(decodeCursor(desc)).toEqual({ t: "2026-12-03T10:00:00.000000+00:00", id: id(3), o: "desc" });
  });

  it("filters only by what each kind of record has", async () => {
    const res = await call("/clients?job_id=" + id(1), { key: keys.read });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/clients can't be filtered by job_id/);
    db.tables.clients![1]!.email = "C2@Example.test";
    const byEmail = await (await call("/clients?email=c2@example.TEST", { key: keys.read })).json();
    expect(byEmail.data.map((c: Row) => c.name)).toEqual(["Client 2"]);
  });

  it("gets one record, never another business's", async () => {
    const mine = await call(`/clients/${id(1)}`, { key: keys.read });
    expect(mine.status).toBe(200);
    expect(await mine.json()).toMatchObject({ object: "client", id: id(1), name: "Client 1", email: "c1@example.test" });
    const theirs = await call(`/clients/${id(9)}`, { key: keys.read });
    expect(theirs.status).toBe(404);
    expect((await call("/clients/not-an-id", { key: keys.read })).status).toBe(404);
    expect((await call("/widgets", { key: keys.read })).status).toBe(404);
  });

  it("shows a quote's lines in order, with no costs, and no templates", async () => {
    const quote = await (await call(`/quotes/${id(30)}`, { key: keys.read })).json();
    expect(quote.line_items.map((l: Row) => l.name)).toEqual(["Mow", "Edge"]);
    expect(quote.line_items[0]).toEqual({ id: id(31), name: "Mow", description: null, quantity: 2, unit: "each", unit_price: 40, regular_price: 45, taxable: true, optional: false, selected: true });
    expect(JSON.stringify(quote)).not.toMatch(/cost/);
    expect((await call(`/quotes/${id(39)}`, { key: keys.read })).status).toBe(404);
    const list = await (await call("/quotes", { key: keys.read })).json();
    expect(list.data.map((q: Row) => q.id)).toEqual([id(30)]);
  });
});

describe("adding", () => {
  const post = (path: string, key: string, payload: unknown) => call(path, { method: "POST", key, body: JSON.stringify(payload) });

  it("needs a key that may add that kind of record", async () => {
    const read = await post("/clients", keys.read, { name: "Ann" });
    expect(read.status).toBe(403);
    expect(await read.json()).toEqual({ error: { code: "forbidden", message: expect.stringContaining("can't add clients") } });
    expect((await post("/quotes", keys.clients, { client_id: id(1), title: "Mowing" })).status).toBe(403);
    expect(db.calls.some((c) => c.fn.startsWith("api_create_"))).toBe(false);
  });

  it("adds for the key's own company, and answers with the record", async () => {
    const res = await post("/clients", keys.clients, { name: "Ann Api", email: "ann@example.test" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ object: "client", name: "Ann Api", email: "ann@example.test" });
    expect(db.calls.find((c) => c.fn === "api_create_client")!.args).toEqual({ p_company: CO, p_body: { name: "Ann Api", email: "ann@example.test" } });
  });

  it("says what's wrong with a body, and where", async () => {
    const res = await post("/clients", keys.full, { name: "" });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/^name: /);
    const lines = await post("/invoices", keys.full, { client_id: id(1), line_items: [{ name: "Mow", unit_price: "forty" }] });
    expect((await lines.json()).error.message).toMatch(/^line_items\.0\.unit_price: /);
    const notJson = await call("/clients", { method: "POST", key: keys.full, body: "name=Ann" });
    expect(notJson.status).toBe(400);
  });

  it("passes on the database's own refusals", async () => {
    const tooMuch = await post("/payments", keys.full, { invoice_id: id(70), amount: 150, method: "cash" });
    expect(tooMuch.status).toBe(400);
    expect((await tooMuch.json()).error.message).toMatch(/more than the 100\.00/);
    const missing = await post("/payments", keys.full, { invoice_id: id(70), amount: 50, method: "cash" });
    expect(missing.status).toBe(404);
    // Card payments come through Stripe, not the API.
    expect((await post("/payments", keys.full, { invoice_id: id(70), amount: 50, method: "card" })).status).toBe(400);
  });
});
