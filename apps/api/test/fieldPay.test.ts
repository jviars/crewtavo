/**
 * Getting paid on site (routes/fieldPay.ts), against a small stand-in for PostgREST: fetch is
 * stubbed, tables live in memory, and the database's functions answer what each test gives them.
 * Who may, which visits, what the crew is told about the invoice, the code's link, and cash or a
 * check. What the Client Hub does with the code's link is in hub.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { readClientLink } from "../src/lib/links";

vi.mock("../src/services/autopay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/autopay")>()),
  autopayAvailable: vi.fn(async () => true),
  autopayOffered: vi.fn(async () => true),
}));
const { app } = await import("../src/app");
const autopay = await import("../src/services/autopay");
const { OFF_FOR_YOU, NOT_YOUR_VISIT, ON_A_SCHEDULE } = await import("../src/routes/fieldPay");

const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
  STRIPE_SECRET_KEY: "sk_test_server",
};

const CO = "00000000-0000-4000-8000-0000000000a1";
const OWNER = "00000000-0000-4000-8000-000000000001";
const LEAD = "00000000-0000-4000-8000-000000000002";
const CREW = "00000000-0000-4000-8000-000000000003";
const OTHER = "00000000-0000-4000-8000-000000000004"; // field crew, not on the visit
const ESTIMATOR = "00000000-0000-4000-8000-000000000005";
const SUB = "00000000-0000-4000-8000-000000000006";
const SALES_ONLY = "00000000-0000-4000-8000-000000000007"; // office, without Invoices and payments
const SALES_ROLE = "00000000-0000-4000-8000-0000000000f1";
const CLIENT = "00000000-0000-4000-8000-0000000000b1";
const JOB = "00000000-0000-4000-8000-0000000000c1";
const VISIT = "00000000-0000-4000-8000-0000000000d1";
const INVOICE = "00000000-0000-4000-8000-0000000000e1";
const PAYMENT = "00000000-0000-4000-8000-0000000000e2";

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const tokenFor = (sub: string) => `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub, role: "authenticated", exp: Math.floor(Date.now() / 1000) + 600 })}.c2ln`;

type Row = Record<string, any>;
interface World {
  tables: Record<string, Row[]>;
  rpc?: Record<string, (body: any) => unknown>;
}
/**
 * The database's functions as they're granted: visit_autopay reads the client's agreement through a
 * helper only signed-in people may call, and invoice_visit_on_site is the server's alone.
 */
const PEOPLE_ONLY = new Set(["visit_autopay"]);
const SERVER_ONLY = new Set(["invoice_visit_on_site"]);

/** One PostgREST condition (col=op.value) on a row. */
function test(row: Row, key: string, value: string): boolean {
  const [op, ...rest] = value.split(".");
  const arg = rest.join(".");
  const cell = row[key];
  if (op === "eq") return String(cell) === arg;
  if (op === "neq") return String(cell) !== arg;
  if (op === "in") return arg.slice(1, -1).split(",").includes(String(cell));
  if (op === "is") return arg === "null" ? cell == null : String(cell) === arg;
  return true;
}
const SKIP = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);

function serve(world: World) {
  const calls: Array<{ method: string; path: string; body: any }> = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const headers = new Headers(init?.headers);
    const text = typeof init?.body === "string" ? init.body : "";
    const body = text ? JSON.parse(text) : undefined;
    const method = (init?.method ?? "GET").toUpperCase();
    const path = url.pathname.replace(/^\/rest\/v1\//, "");
    calls.push({ method, path, body });
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "someone", aud: "authenticated", role: "authenticated" });
    if (!url.pathname.startsWith("/rest/v1/")) return Response.json([]);
    if (path.startsWith("rpc/")) {
      const name = path.slice(4);
      const server = headers.get("apikey") === env.SUPABASE_SECRET_KEY;
      if (server ? PEOPLE_ONLY.has(name) : SERVER_ONLY.has(name)) return Response.json({ code: "42501", message: `permission denied for function ${name}` }, { status: 403 });
      const answer = world.rpc?.[name]?.(body);
      if (answer && typeof answer === "object" && "error" in answer) return Response.json((answer as { error: unknown }).error, { status: 400 });
      return Response.json(answer ?? null);
    }
    const rows = (world.tables[path] ??= []);
    const picked = rows.filter((r) => [...url.searchParams].filter(([k]) => !SKIP.has(k)).every(([k, v]) => test(r, k, v)));
    const one = (headers.get("accept") ?? "").includes("vnd.pgrst.object");
    if (method === "POST") {
      const added = (Array.isArray(body) ? body : [body]).map((r: Row) => ({ ...r }));
      if (added.some((r) => r.id && rows.some((x) => x.id === r.id))) return Response.json({ code: "23505", message: "duplicate key" }, { status: 409 });
      rows.push(...added);
      return Response.json(one ? added[0] : added, { status: 201 });
    }
    if (method === "PATCH") {
      for (const r of picked) Object.assign(r, body);
      return Response.json(picked);
    }
    if (one) return picked.length ? Response.json(picked[0]) : Response.json({ code: "PGRST116", message: "no rows" }, { status: 406 });
    return Response.json(picked);
  });
  return { calls, rpcCalls: (name: string) => calls.filter((c) => c.path === `rpc/${name}`).map((c) => c.body) };
}
afterEach(() => vi.unstubAllGlobals());
beforeEach(() => {
  vi.mocked(autopay.autopayAvailable).mockResolvedValue(true);
  vi.mocked(autopay.autopayOffered).mockResolvedValue(true);
});

const invoice = (extra: Row = {}): Row => ({ id: INVOICE, company_id: CO, job_id: JOB, kind: "visits", number: 1042, status: "sent", total: 65, balance_due: 65, client_id: CLIENT, ...extra });
const job = { id: JOB, kind: "recurring", pricing: "per_visit", client_id: CLIENT };

/** Radford Lawn Care: Rae owns it, Lee leads the crew on the visit with Cy, Ola is on another crew. */
function radford({ setting, visit = {}, invoices = [invoice()], onAutopay = false }: { setting?: string; visit?: Row; invoices?: Row[]; onAutopay?: boolean } = {}) {
  const world: World = {
    tables: {
      companies: [{ id: CO, name: "Radford Lawn Care", currency: "USD", settings: setting ? { field_payments: setting } : {} }],
      memberships: [
        { company_id: CO, user_id: OWNER, role: "owner", role_id: null, subcontractor_id: null, active: true },
        { company_id: CO, user_id: LEAD, role: "crew_lead", role_id: null, subcontractor_id: null, active: true },
        { company_id: CO, user_id: CREW, role: "field_crew", role_id: null, subcontractor_id: null, active: true },
        { company_id: CO, user_id: OTHER, role: "field_crew", role_id: null, subcontractor_id: null, active: true },
        { company_id: CO, user_id: ESTIMATOR, role: "estimator", role_id: null, subcontractor_id: null, active: true },
        { company_id: CO, user_id: SUB, role: "subcontractor", role_id: null, subcontractor_id: "00000000-0000-4000-8000-0000000000f9", active: true },
        { company_id: CO, user_id: SALES_ONLY, role: "office", role_id: SALES_ROLE, subcontractor_id: null, active: true },
      ],
      company_roles: [{ id: SALES_ROLE, company_id: CO, permissions: ["sales"] }],
      visits: [{ id: VISIT, company_id: CO, status: "completed", invoice_id: invoices.length ? INVOICE : null, crew_id: null, assignees: [{ user_id: LEAD }, { user_id: CREW }], job, ...visit }],
      invoices,
      payments: [],
    },
    rpc: {
      visit_autopay: () => onAutopay,
      // As the database makes it: a draft billing the visit.
      invoice_visit_on_site: () => {
        world.tables.invoices!.push(invoice({ status: "draft" }));
        world.tables.visits![0]!.invoice_id = INVOICE;
        return INVOICE;
      },
    },
  };
  return serve(world) && world;
}

const as = (who: string, path: string, body?: unknown) =>
  app.request(
    `/api/visits/${VISIT}/get-paid${path}`,
    {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${tokenFor(who)}`, "X-Company-Id": CO, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );

describe("who takes payments on site", () => {
  it("is the office with Invoices and payments, and crews only when the business lets them, on their own visits", async () => {
    radford();
    expect((await as(OWNER, "")).status).toBe(200);
    // Off for crews until the business says so.
    for (const who of [LEAD, CREW]) {
      const res = await as(who, "");
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe(OFF_FOR_YOU);
    }
    radford({ setting: "crew_lead" });
    expect((await as(LEAD, "")).status).toBe(200);
    expect((await as(CREW, "")).status).toBe(403);
    radford({ setting: "crew" });
    expect((await as(CREW, "")).status).toBe(200);
    // Not someone on another crew.
    const other = await as(OTHER, "");
    expect(other.status).toBe(403);
    expect((await other.json()).error).toBe(NOT_YOUR_VISIT);
    // Never an estimator, a sub, or an office role without the money, whatever the setting.
    for (const who of [ESTIMATOR, SUB, SALES_ONLY]) expect((await as(who, "")).status, who).toBe(403);
  });

  it("tells the crew the invoice's number and amounts, never its lines", async () => {
    radford({ setting: "crew" });
    const res = await (await as(CREW, "")).json();
    expect(res).toEqual({ invoice: { number: 1042, total: 65, balance_due: 65, status: "sent" }, bills: true, autopay: false, online: true, cards: true, agreed: false });
  });
});

describe("Get paid", () => {
  it("makes the visit's invoice as the office's Create invoice would, and takes it out of draft", async () => {
    const world = radford({ setting: "crew_lead", invoices: [] });
    const { rpcCalls } = serve(world);
    const res = await as(LEAD, "", { what: "invoice" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ invoice: { number: 1042, total: 65, balance_due: 65, status: "sent" } });
    expect(rpcCalls("invoice_visit_on_site")).toEqual([{ p_visit: VISIT, p_kind: "visits" }]);
    expect(world.tables.invoices![0]!.status).toBe("sent");
  });

  it("takes nothing on a visit autopay bills, one not finished, or a fixed price the office bills by the month", async () => {
    radford({ setting: "crew", onAutopay: true });
    expect((await (await as(CREW, "", { what: "pay" })).json()).error).toMatch(/on autopay/);
    radford({ setting: "crew", visit: { status: "in_progress" } });
    expect((await (await as(CREW, "", { what: "pay" })).json()).error).toBe("Complete the visit first.");
    radford({ setting: "crew", visit: { job: { ...job, pricing: "fixed" } } });
    expect((await (await as(CREW, "", { what: "pay" })).json()).error).toMatch(/fixed price/);
    radford({ setting: "crew", invoices: [invoice({ status: "paid", balance_due: 0 })] });
    expect((await (await as(CREW, "", { what: "pay" })).json()).error).toMatch(/already paid/);
  });
});

describe("Get paid on a job with a payment schedule", () => {
  const PROGRESS = "00000000-0000-4000-8000-0000000000e3";
  const FINAL = "00000000-0000-4000-8000-0000000000e4";
  const oneOff = { id: JOB, kind: "one_off", pricing: null, client_id: CLIENT };
  const payment = (extra: Row): Row => ({ id: `00000000-0000-4000-8000-0000000000${extra.position}0`, company_id: CO, job_id: JOB, count: 3, due_on: null, invoice_id: null, ...extra });

  /**
   * A $1,000 job: $300 at approval (paid), $400 when the work is done, $300 the office invoices by
   * hand. The database's Create invoice, as create_invoice_for_job answers it: the payment due when
   * the work is done gets a progress invoice while a later payment is still to come, and only once
   * that's billed does it make the final invoice for what's left.
   */
  function scheduled() {
    const world = radford({ setting: "crew", invoices: [], visit: { job: oneOff } });
    world.tables.job_installments = [
      payment({ position: 1, due: "approval", amount: 300, invoice_id: "00000000-0000-4000-8000-0000000000e9" }),
      payment({ position: 2, due: "work_done", amount: 400 }),
      payment({ position: 3, due: "by_hand", amount: 300 }),
    ];
    world.rpc!.invoice_visit_on_site = () => {
      const workDone = world.tables.job_installments![1]!;
      if (!workDone.invoice_id) {
        world.tables.invoices!.push(invoice({ id: PROGRESS, kind: "progress", number: 1043, status: "draft", total: 400, balance_due: 400 }));
        workDone.invoice_id = PROGRESS;
        return PROGRESS;
      }
      world.tables.invoices!.push(invoice({ id: FINAL, kind: "standard", number: 1044, status: "draft", total: 300, balance_due: 300 }));
      return FINAL;
    };
    return world;
  }

  it("collects the payment due when the work is done, and doesn't go on to the final invoice", async () => {
    const world = scheduled();
    const { rpcCalls } = serve(world);
    const first = await as(CREW, "", { what: "invoice" });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ invoice: { number: 1043, total: 400, balance_due: 400, status: "sent" } });
    expect(rpcCalls("invoice_visit_on_site")).toEqual([{ p_visit: VISIT, p_kind: "standard" }]);
    // The card, and a second tap: the same invoice, and nothing more is made.
    expect((await (await as(CREW, "")).json()).invoice).toEqual({ number: 1043, total: 400, balance_due: 400, status: "sent" });
    const code = await (await as(CREW, "", { what: "pay" })).json();
    expect(code.invoice.number).toBe(1043);
    expect(await readClientLink(env, code.link.split("/hub/")[1])).toMatchObject({ t: "invoice", id: PROGRESS, site: 1 });
    // Cash goes on it too.
    expect((await as(CREW, "/cash", { id: PAYMENT, amount: 400, method: "cash" })).status).toBe(200);
    expect(world.tables.payments).toEqual([expect.objectContaining({ invoice_id: PROGRESS, amount: 400 })]);
    // Paid: the card says so, and another tap doesn't bill the payment that isn't due yet.
    Object.assign(world.tables.invoices![0]!, { status: "paid", balance_due: 0 });
    expect((await (await as(CREW, "")).json()).invoice).toEqual({ number: 1043, total: 400, balance_due: 0, status: "paid" });
    expect((await (await as(CREW, "", { what: "pay" })).json()).error).toBe("Invoice #1043 is already paid.");
    expect(rpcCalls("invoice_visit_on_site")).toHaveLength(1);
    expect(world.tables.invoices!.map((i) => i.id)).toEqual([PROGRESS]);
  });

  it("collects the final invoice once the office has made it", async () => {
    const world = scheduled();
    world.tables.job_installments![1]!.invoice_id = PROGRESS;
    world.tables.invoices!.push(invoice({ id: PROGRESS, kind: "progress", number: 1043, status: "paid", total: 400, balance_due: 0 }), invoice({ id: FINAL, kind: "standard", number: 1044, status: "sent", total: 300, balance_due: 300 }));
    expect((await (await as(CREW, "")).json()).invoice).toEqual({ number: 1044, total: 300, balance_due: 300, status: "sent" });
  });

  it("tells a crew plainly when no payment is due to collect, and the office the database's reason", async () => {
    const world = scheduled();
    const reason = "Payment 3 of 3 ($300.00) is due on Jan 5, 2027 and is invoiced by itself that day. To bill it sooner, use Invoice now on the job's payment schedule";
    world.rpc!.invoice_visit_on_site = () => ({ error: { code: "22023", message: reason } });
    const crew = await as(CREW, "", { what: "invoice" });
    expect(crew.status).toBe(409);
    expect((await crew.json()).error).toBe(ON_A_SCHEDULE);
    expect((await (await as(OWNER, "", { what: "invoice" })).json()).error).toBe(reason);
    // A job without a schedule: the database's reason, as before.
    world.tables.job_installments = [];
    expect((await (await as(CREW, "", { what: "invoice" })).json()).error).toBe(reason);
  });
});

describe("the code the client scans", () => {
  it("to pay: a link to that invoice that's the office's copy, marked for the site, gone in hours", async () => {
    radford({ setting: "crew" });
    const res = await (await as(CREW, "", { what: "pay" })).json();
    expect(res.invoice).toEqual({ number: 1042, total: 65, balance_due: 65, status: "sent" });
    const link = await readClientLink(env, res.link.split("/hub/")[1]);
    expect(link).toMatchObject({ c: CO, t: "invoice", id: INVOICE, via: "office", site: 1 });
    expect(link?.own).toBeUndefined();
    const hours = (link!.exp - Date.now() / 1000) / 3600;
    expect(hours).toBeGreaterThan(3.9);
    expect(hours).toBeLessThanOrEqual(4);
  });

  it("to save a card: the client's autopay, marked for the site, and only while they aren't on it", async () => {
    radford({ setting: "crew" });
    const res = await (await as(CREW, "", { what: "card" })).json();
    expect(res.link).toMatch(/\?view=autopay$/);
    expect(await readClientLink(env, res.link.split("/hub/")[1].replace("?view=autopay", ""))).toMatchObject({ t: "client", id: CLIENT, via: "office", site: 1 });
    vi.mocked(autopay.autopayOffered).mockResolvedValue(false);
    expect((await (await as(CREW, "", { what: "card" })).json()).error).toBe("This client is already on autopay.");
    vi.mocked(autopay.autopayAvailable).mockResolvedValue(false);
    expect((await (await as(CREW, "", { what: "card" })).json()).error).toMatch(/Autopay isn't on/);
  });

  it("is refused to a crew the business doesn't let take payments", async () => {
    radford();
    expect((await as(CREW, "", { what: "pay" })).status).toBe(403);
    expect((await as(CREW, "", { what: "card" })).status).toBe(403);
  });
});

describe("cash or a check taken on site", () => {
  it("is recorded against the visit's invoice with who took it, once however often it's sent", async () => {
    const world = radford({ setting: "crew" });
    const check = { id: PAYMENT, amount: 65, method: "check", check_number: "1234", note: "Left in the mailbox" };
    const res = await as(CREW, "/cash", check);
    expect(res.status).toBe(200);
    expect(world.tables.payments).toEqual([
      expect.objectContaining({ id: PAYMENT, invoice_id: INVOICE, client_id: CLIENT, amount: 65, method: "check", notes: "1234 · Left in the mailbox", recorded_by: CREW }),
    ]);
    // Sent again after the answer was lost: still one.
    expect((await as(CREW, "/cash", check)).status).toBe(200);
    expect(world.tables.payments).toHaveLength(1);
  });

  it("takes no more than what's owed, and a check needs its number", async () => {
    radford({ setting: "crew" });
    expect((await (await as(CREW, "/cash", { id: PAYMENT, amount: 80, method: "cash" })).json()).error).toMatch(/more than the \$65\.00 balance/);
    expect((await (await as(CREW, "/cash", { id: PAYMENT, amount: 65, method: "check" })).json()).error).toBe("Enter the check number.");
  });
});
