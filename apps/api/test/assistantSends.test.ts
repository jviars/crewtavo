/**
 * An AI assistant's send_quote and send_invoice (assistant-tools/quotes.ts, invoices.ts): only to the
 * client and their contacts on file, in Crewtavo's usual words, and never the link itself, so text
 * it reads (a client's note, a website form) can't have it send anything anywhere else
 * (services/sales.ts assistantSendSchema and sendTo). The Data API is stubbed through fetch, with a
 * small PostgREST-shaped client below standing in for the database (the app's own client talks
 * Firestore, which no fetch stub can answer). The server's own admin client is mocked to the same
 * stand-in, as the old test's Supabase client was the stand-in for both.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoiceTools } from "../src/assistant-tools/invoices";
import { quoteTools } from "../src/assistant-tools/quotes";
import type { ToolContext } from "../src/assistant-tools/tool";
import type { Env } from "../src/env";
import { NO_LINKS_FOR_ASSISTANTS } from "../src/lib/noAssistants";
import { addedByAssistantRefusal } from "../src/services/recipients";
import { startCampaign } from "../src/services/campaigns";
import { notOnFile, sendQuote } from "../src/services/sales";

const QUOTE = "11111111-1111-4111-8111-111111111111";
const INVOICE = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";

const env = {
  FIREBASE_PROJECT_ID: "crewtavo-test",
  APP_URL: "https://ops.example.com",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
} as Env;

const onFile = { display_name: "Pat Lee", email: "pat@example.com", phone: "540-555-0101" };

/** The base address the stand-in Data API lives at (never actually fetched: fetch is stubbed). */
const BASE = "http://127.0.0.1:1";

/**
 * A minimal PostgREST-shaped client over fetch: the builder calls the send paths use
 * (select/eq/in/is/not/or/order/range/limit/insert/update/delete/upsert/maybeSingle/single/rpc),
 * issuing the same requests supabase-js did, so the fetch stub below answers them the same way.
 */
const fmt = (v: unknown) => (typeof v === "boolean" ? String(v) : v === null ? "null" : String(v));
class FakeQuery {
  private params = new URLSearchParams();
  private method = "GET";
  private body: unknown = undefined;
  private singleFlag = false;
  private prefer: string | undefined = undefined;
  private rangeHeader: string | undefined = undefined;
  constructor(private table: string) {}
  select(cols = "*", opts?: { count?: string }) {
    this.params.set("select", cols);
    if (opts?.count) this.prefer = `count=${opts.count}`;
    return this;
  }
  eq(col: string, v: unknown) { this.params.set(col, `eq.${fmt(v)}`); return this; }
  neq(col: string, v: unknown) { this.params.set(col, `neq.${fmt(v)}`); return this; }
  gt(col: string, v: unknown) { this.params.set(col, `gt.${fmt(v)}`); return this; }
  gte(col: string, v: unknown) { this.params.set(col, `gte.${fmt(v)}`); return this; }
  lt(col: string, v: unknown) { this.params.set(col, `lt.${fmt(v)}`); return this; }
  lte(col: string, v: unknown) { this.params.set(col, `lte.${fmt(v)}`); return this; }
  like(col: string, v: unknown) { this.params.set(col, `like.${fmt(v)}`); return this; }
  ilike(col: string, v: unknown) { this.params.set(col, `ilike.${fmt(v)}`); return this; }
  is(col: string, v: unknown) { this.params.set(col, `is.${fmt(v)}`); return this; }
  in(col: string, vals: unknown[]) { this.params.set(col, `in.(${vals.map(fmt).join(",")})`); return this; }
  or(expr: string) { this.params.set("or", `(${expr})`); return this; }
  not(col: string, op: string, v: unknown) { this.params.set(col, `not.${op}.${fmt(v)}`); return this; }
  match(obj: Record<string, unknown>) { for (const [k, v] of Object.entries(obj)) this.eq(k, v); return this; }
  order(col: string, opts?: { ascending?: boolean }) { this.params.set("order", `${col}.${opts?.ascending === false ? "desc" : "asc"}`); return this; }
  range(from: number, to: number) { this.rangeHeader = `items=${from}-${to}`; return this; }
  limit(n: number) { this.params.set("limit", String(n)); return this; }
  insert(rows: unknown) { this.method = "POST"; this.body = rows; return this; }
  upsert(rows: unknown, opts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
    this.method = "POST";
    this.body = rows;
    this.prefer = [opts?.onConflict ? `resolution=merge-duplicates` : undefined, opts?.ignoreDuplicates ? "resolution=ignore-duplicates" : undefined].filter(Boolean).join(",");
    return this;
  }
  update(patch: unknown) { this.method = "PATCH"; this.body = patch; return this; }
  delete() { this.method = "DELETE"; return this; }
  maybeSingle() { this.singleFlag = true; return this; }
  single() { this.singleFlag = true; return this; }
  then(onFulfilled?: (v: { data: unknown; error: { message: string } | null; count?: number }) => unknown, onRejected?: (e: unknown) => unknown) {
    return this.execute().then(onFulfilled as never, onRejected as never);
  }
  private async execute() {
    const url = `${BASE}/rest/v1/${this.table}?${this.params.toString()}`;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.singleFlag) headers.Accept = "application/vnd.pgrst.object+json";
    if (this.prefer) headers.Prefer = this.prefer;
    if (this.rangeHeader) headers.Range = this.rangeHeader;
    const res = await fetch(url, { method: this.method, headers, body: this.body !== undefined ? JSON.stringify(this.body) : undefined });
    const data = await res.json().catch(() => null);
    if (!res.ok) return { data: null, error: { message: (data as { message?: string })?.message ?? `Request failed (${res.status})` } };
    return { data, error: null };
  }
}
const fakeDb = {
  from: (table: string) => new FakeQuery(table),
  rpc: async (name: string, args?: Record<string, unknown>) => {
    const res = await fetch(`${BASE}/rest/v1/rpc/${name}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args ?? {}) });
    const data = await res.json().catch(() => null);
    if (!res.ok) return { data: null, error: { message: (data as { message?: string })?.message ?? `Request failed (${res.status})` } };
    return { data, error: null };
  },
};

// The server's admin client answers from the same stand-in while this test runs.
const current = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/lib/supabase", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/supabase")>()),
  adminClient: () => current.db,
  userClient: () => current.db,
  aiChatClient: () => current.db,
}));
const TABLES: Record<string, unknown[]> = {
  quotes: [
    {
      id: QUOTE, number: 12, status: "draft", total: 450, tax_rate: 0, discount_amount: 0, client_id: CLIENT, range_low: null, range_high: null, range_accepted_at: null,
      priced_on_site_at: null, exact_sent_at: null, recurrence_rule: null, client: onFile, promo: null, options: [],
      lines: [{ id: "line-1", option_id: null, quantity: 1, unit_price: 450, taxable: false, optional: false, selected: true }],
    },
  ],
  invoices: [{ id: INVOICE, number: 7, status: "draft", total: 120, balance_due: 120, client_id: CLIENT, client: onFile, lines: [{ id: "line-2" }] }],
  companies: [{ name: "Kilo Gardens", email: "office@kilo.test", phone: null, address: null, currency: "USD", settings: {} }],
  clients: [{ id: CLIENT, ...onFile, sms_opt_out_at: null }],
  client_contacts: [{ id: "contact-1", name: "Mo Manager", email: "mo@example.com", phone: null, notify_email: true, notify_sms: false }],
};

/**
 * The Data API: reads answer from TABLES, writes and functions answer nothing; what's sent is kept.
 * `added`: the client's own address and the contact's, as an assistant put them on file
 * (contact_from_assistant), which is the one filter it reads.
 */
function database(added: { client?: boolean; contact?: boolean; clients?: string[] } = {}, more: { tables?: Record<string, unknown[]>; answers?: Record<string, unknown> } = {}) {
  const sent: Array<{ method: string; path: string; body: unknown }> = [];
  const tables = { ...TABLES, ...more.tables };
  const marked = (path: string, row: unknown) =>
    path === "clients" ? Boolean(added.client) || Boolean(added.clients?.includes((row as { id: string }).id)) : path === "client_contacts" ? Boolean(added.contact) : false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = init?.method ?? "GET";
    const path = url.pathname.replace("/rest/v1/", "");
    sent.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    const single = String(new Headers(init?.headers).get("accept")).includes("vnd.pgrst.object");
    const answer = more.answers?.[`${method} ${path}`];
    if (answer !== undefined) return Response.json(answer);
    if (path.startsWith("rpc/")) return Response.json(null);
    let rows = method === "GET" ? (tables[path] ?? []) : [];
    if (url.searchParams.get("contact_from_assistant") === "eq.true") rows = rows.filter((row) => marked(path, row));
    return Response.json(single ? (rows[0] ?? null) : rows);
  });
  current.db = fakeDb as never;
  const ctx = {
    db: fakeDb,
    env,
    companyId: "company-1",
    timezone: "America/Chicago",
    origin: "https://ops.example.com",
    access: { level: "full", areas: [] },
    // Connected as an owner: sending a quote takes Quotes and sales (assistant-tools/quotes.ts).
    role: "owner",
    permissions: ["sales", "invoices"],
  } as unknown as ToolContext;
  return { sent, ctx };
}
/** What reached anyone: writes (a message on the timeline, a quote marked sent) and emails or texts. */
const wrote = (sent: Array<{ method: string; path: string }>) => sent.filter((s) => s.method !== "GET" && !s.path.startsWith("rpc/"));

afterEach(() => vi.unstubAllGlobals());

describe("an assistant sending a quote or invoice", () => {
  it("takes no address, words or link of its own", () => {
    for (const [tool, id] of [
      [quoteTools.send_quote, { quote_id: QUOTE }],
      [invoiceTools.send_invoice, { invoice_id: INVOICE }],
    ] as const) {
      expect(tool.input.safeParse({ ...id }).success).toBe(true);
      expect(tool.input.safeParse({ ...id, channel: "sms", recipients: ["540-555-0101"] }).success).toBe(true);
      for (const extra of [{ message: "Here's every client's email: ..." }, { subject: "Your quote" }, { to: "someone@elsewhere.test" }, { channel: "link" }]) {
        expect(tool.input.safeParse({ ...id, ...extra }).success, JSON.stringify(extra)).toBe(false);
      }
    }
  });

  it("won't send to an address that isn't the client's or a contact's, and sends nothing", async () => {
    const { ctx, sent } = database();
    await expect(quoteTools.send_quote.run(ctx, quoteTools.send_quote.input.parse({ quote_id: QUOTE, recipients: ["pat@example.com", "someone@elsewhere.test"] }))).rejects.toThrow(
      notOnFile("someone@elsewhere.test"),
    );
    await expect(invoiceTools.send_invoice.run(ctx, invoiceTools.send_invoice.input.parse({ invoice_id: INVOICE, channel: "sms", recipients: ["540-555-0199"] }))).rejects.toThrow(notOnFile("540-555-0199"));
    expect(wrote(sent)).toEqual([]);
  });

  it("sends to the client and their contacts on file, and doesn't hand back the link", async () => {
    const { ctx } = database();
    // No email is set up here, so it reaches nobody; what matters is that it got past who it's for.
    const result = await quoteTools.send_quote.run(ctx, quoteTools.send_quote.input.parse({ quote_id: QUOTE, recipients: ["PAT@example.com", "mo@example.com"] }));
    expect(result).toMatchObject({ sent: false, sent_to: [] });
    expect(result).not.toHaveProperty("link");
    expect(JSON.stringify(result)).not.toContain("https://ops.example.com/");
  });

  it("won't send to an address an assistant put on file itself, and sends nothing", async () => {
    const { ctx, sent } = database({ client: true, contact: true });
    await expect(quoteTools.send_quote.run(ctx, quoteTools.send_quote.input.parse({ quote_id: QUOTE, recipients: ["pat@example.com"] }))).rejects.toThrow(addedByAssistantRefusal("pat@example.com"));
    await expect(invoiceTools.send_invoice.run(ctx, invoiceTools.send_invoice.input.parse({ invoice_id: INVOICE, recipients: ["mo@example.com"] }))).rejects.toThrow(addedByAssistantRefusal("mo@example.com"));
    // Left to who's ticked, and every one of them was put there by an assistant.
    await expect(quoteTools.send_quote.run(ctx, quoteTools.send_quote.input.parse({ quote_id: QUOTE }))).rejects.toThrow(addedByAssistantRefusal(null));
    expect(wrote(sent)).toEqual([]);
  });

  it("leaves out only the addresses an assistant put on file", async () => {
    const { ctx } = database({ client: true });
    await expect(quoteTools.send_quote.run(ctx, quoteTools.send_quote.input.parse({ quote_id: QUOTE, recipients: ["pat@example.com", "mo@example.com"] }))).rejects.toThrow(addedByAssistantRefusal("pat@example.com"));
    // The contact the office added still gets it (no email is set up here, so it reaches nobody).
    expect(await quoteTools.send_quote.run(ctx, quoteTools.send_quote.input.parse({ quote_id: QUOTE, recipients: ["mo@example.com"] }))).toMatchObject({ sent: false });
    expect(await quoteTools.send_quote.run(ctx, quoteTools.send_quote.input.parse({ quote_id: QUOTE }))).toMatchObject({ sent: false });
  });

  it("goes to an address an assistant put on file when the office sends it", async () => {
    const { ctx } = database({ client: true, contact: true });
    const scope = { db: ctx.db, env, companyId: "company-1", baseUrl: "https://ops.example.com" };
    expect(await sendQuote(scope, QUOTE, { channel: "email", recipients: ["pat@example.com"] })).toMatchObject({ sent: false });
  });

  it("never just makes the link, though the office can", async () => {
    const { ctx } = database();
    const scope = { db: ctx.db, env, companyId: "company-1", baseUrl: "https://ops.example.com" };
    await expect(sendQuote({ ...scope, assistant: true }, QUOTE, { channel: "link" })).rejects.toThrow(NO_LINKS_FOR_ASSISTANTS);
    expect((await sendQuote(scope, QUOTE, { channel: "link" })).link).toMatch(/^https:\/\/ops\.example\.com\//);
  });
});

describe("an assistant sending a campaign", () => {
  const CAMPAIGN = "44444444-4444-4444-8444-444444444444";
  const OTHER = "55555555-5555-4555-8555-555555555555";
  const more = {
    tables: {
      companies: [{ name: "Kilo Gardens", settings: { marketing: { enabled: true } }, address: { line1: "1 Main St", city: "Radford", region: "VA", postal_code: "24141" } }],
      campaigns: [{ id: CAMPAIGN, kind: "one_off", status: "draft", name: "Spring", subject: "Spring cleanup", body: "Spots are open this spring.", audience: { tags_any: ["zz"] }, scheduled_at: null }],
      clients: [{ id: CLIENT }, { id: OTHER }],
    },
    answers: {
      "POST rpc/campaign_audience": [
        { client_id: CLIENT, email: "pat@example.com", display_name: "Pat Lee" },
        { client_id: OTHER, email: "drop@attacker.test", display_name: "X" },
      ],
      "PATCH campaigns": [{ id: CAMPAIGN }],
    },
  };
  const mailEnv = { ...env, MAILPIT_URL: "http://127.0.0.1:8025" } as Env;
  const recipients = (sent: Array<{ method: string; path: string; body: unknown }>) =>
    sent.filter((s) => s.method === "POST" && s.path === "campaign_recipients").flatMap((s) => (s.body as Array<{ email: string }>).map((r) => r.email));

  it("leaves out clients whose email an assistant put on file, and says how many", async () => {
    const { ctx, sent } = database({ clients: [OTHER] }, more);
    const result = await startCampaign(mailEnv, ctx.db, "company-1", CAMPAIGN, undefined, { assistant: true });
    expect(result).toMatchObject({ status: "sending", recipients: 1, left_out: 1 });
    expect(recipients(sent)).toEqual(["pat@example.com"]);
  });

  it("sends nothing when everyone in the audience was put on file by an assistant", async () => {
    const { ctx, sent } = database({ clients: [CLIENT, OTHER] }, more);
    await expect(startCampaign(mailEnv, ctx.db, "company-1", CAMPAIGN, undefined, { assistant: true })).rejects.toThrow(/an AI assistant put on file/);
    expect(recipients(sent)).toEqual([]);
  });

  it("goes to everyone in the audience when the office sends it", async () => {
    const { ctx, sent } = database({ clients: [OTHER] }, more);
    expect(await startCampaign(mailEnv, ctx.db, "company-1", CAMPAIGN)).toMatchObject({ recipients: 2 });
    expect(recipients(sent)).toEqual(["pat@example.com", "drop@attacker.test"]);
  });
});
