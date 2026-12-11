/**
 * Usage reports on the server: the problems counted for them (lib/problemCounts.ts and app.ts's
 * counting), the daily task that sends them (services/usageReports.ts), the owner's switch and the
 * report as it stands (routes/usageReports.ts), and the answer from setup (routes/account.ts). The
 * database, the sign-in and crewtavo.com are stand-ins.
 */
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEnv, Env } from "../src/env";
import { memoryClient, memoryDb, type MemoryDb } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({
  db: null as unknown as MemoryDb,
  company: "00000000-0000-4000-8000-000000000001",
  role: "owner",
  ai: null as null | { service: "claude" | "chatgpt" },
}));
vi.mock("../src/lib/supabase", async (original) => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return { ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => memoryClient(() => world.db) };
});
vi.mock("../src/services/ai", async (original) => ({ ...(await original<typeof import("../src/services/ai")>()), companyAi: async () => world.ai }));
vi.mock("../src/lib/auth", async (original) => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return {
    ...(await original<typeof import("../src/lib/auth")>()),
    requireUser: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
      c.set("userId", "00000000-0000-4000-8000-0000000000a1");
      await next();
    },
    requireCompany:
      (roles: readonly string[]) =>
      async (c: { set: (k: string, v: unknown) => void; json: (b: unknown, s: number) => Response }, next: () => Promise<void>) => {
        if (!roles.includes(world.role)) return c.json({ error: "You don't have permission to do that. Ask an admin if you need it." }, 403);
        c.set("companyId", world.company);
        c.set("role", world.role);
        c.set("db", memoryClient(() => world.db));
        await next();
      },
  };
});

const { dropProblems, noteScreenProblem, noteServerProblem, takeProblems } = await import("../src/lib/problemCounts");
const { sendUsageReports } = await import("../src/services/usageReports");
const { usageReports } = await import("../src/routes/usageReports");
const { app: wholeApp } = await import("../src/app");
const { reportHour } = await import("@crewtavo/core/usageReport");
const { ownersAllowErrorReports, setOwnersAllowErrorReports } = await import("../src/lib/monitoring");
const { refreshErrorReports } = await import("../src/services/usageReports");

const COMPANY = world.company;
const OWNER = "00000000-0000-4000-8000-0000000000a1";
const ID = "6f1c2b3a-1d2e-4f50-8a9b-0c1d2e3f4a5b";
const env = { CREWTAVO_VERSION: "0.5.75", APP_URL: "https://ops.example.com" } as Env;
/** The hour this business sends at, on the day of the tests. */
const sendingHour = (id: string) => new Date(Date.UTC(2026, 11, 20, reportHour(id), 50));

const routes = new Hono<AppEnv>().route("/api", usageReports);
routes.onError((error, c) => (error instanceof HTTPException ? c.json({ error: error.message }, error.status) : c.json({ error: String(error) }, 500)));
const send = (path: string, body?: unknown) =>
  routes.request(`/api${path}`, { method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, env);

/** merge_company_settings as the database does it: one level deep. */
function mergeSettings(args: Record<string, any>, db: MemoryDb) {
  const company = db.tables.companies!.find((c) => c.id === args.p_company)!;
  const next = { ...(company.settings ?? {}) };
  for (const [key, value] of Object.entries(args.p_settings as Record<string, unknown>)) {
    const before = next[key];
    next[key] = value && typeof value === "object" && before && typeof before === "object" ? { ...before, ...value } : value;
  }
  company.settings = next;
}

function business(settings: Record<string, unknown> = {}) {
  world.db = memoryDb({
    companies: [{ id: COMPANY, settings, trade_preset: "plumbing", country: "US", name: "Helen's Plumbing" }],
    memberships: [
      { company_id: COMPANY, user_id: OWNER, role: "owner", active: true },
      { company_id: COMPANY, user_id: "u2", role: "field_crew", active: true },
      { company_id: COMPANY, user_id: "u3", role: "subcontractor", active: true },
      { company_id: COMPANY, user_id: "u4", role: "office", active: false },
    ],
    integrations: [
      { company_id: COMPANY, provider: "quickbooks", status: "connected" },
      { company_id: COMPANY, provider: "google_calendar", status: "disconnected" },
    ],
    clients: [{ id: "c1", company_id: COMPANY, name: "Helen Miller", created_at: "2026-01-01T00:00:00Z" }],
    quotes: [
      { id: "q1", company_id: COMPANY, sent_at: "2026-12-18T00:00:00Z", created_at: "2026-12-18T00:00:00Z", title: "Repipe the kitchen" },
      { id: "q2", company_id: COMPANY, sent_at: null, created_at: "2026-01-01T00:00:00Z" },
    ],
    jobs: [],
    invoices: [],
    payments: [],
    visits: [{ id: "v1", company_id: COMPANY, status: "completed", completed_at: "2026-12-19T00:00:00Z" }],
    notifications: [],
  });
  world.db.rpc.merge_company_settings = (args, db) => mergeSettings(args, db);
}

const posted: Array<{ url: string; body: any; headers: Record<string, string> }> = [];
let answer: () => Promise<Response> = async () => new Response(null, { status: 204 });

beforeEach(() => {
  dropProblems();
  posted.length = 0;
  answer = async () => new Response(null, { status: 204 });
  world.role = "owner";
  world.ai = { service: "claude" };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    posted.push({ url: String(url), body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
    return answer();
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("problems counted for the report", () => {
  it("are the route as written and the status, not the address asked for", () => {
    noteServerProblem(COMPANY, "post", "/api/quotes/:id/send", 500);
    noteServerProblem(COMPANY, "POST", "/api/quotes/:id/send", 500);
    noteServerProblem(COMPANY, "POST", "/api/quotes/:id/send", 409);
    noteScreenProblem(COMPANY, "/jobs/8b3e6c1d-2f4a-4b5c-9d6e-7f8a9b0c1d2e?tab=visits");
    expect(takeProblems(COMPANY, false)).toEqual({
      server: [
        { route: "POST /api/quotes/:id/send", status: 500, count: 2 },
        { route: "POST /api/quotes/:id/send", status: 409, count: 1 },
      ],
      screens: [{ screen: "/jobs/:id", kind: "crash", count: 1 }],
    });
    // Taken: the next report starts again.
    expect(takeProblems(COMPANY, false)).toEqual({ server: [], screens: [] });
  });

  it("leave out signing out, links to something gone, and what isn't the API", () => {
    noteServerProblem(COMPANY, "GET", "/api/jobs/:id", 401);
    noteServerProblem(COMPANY, "GET", "/api/jobs/:id", 404);
    noteServerProblem(COMPANY, "POST", "/v", 500);
    noteServerProblem(COMPANY, "GET", "/*", 500);
    expect(takeProblems(COMPANY, false).server).toEqual([]);
  });

  it("go with the only business's report when nobody was signed in", () => {
    noteServerProblem(null, "POST", "/api/auth/email-link", 400);
    expect(takeProblems(COMPANY, false).server).toEqual([]);
    expect(takeProblems(COMPANY, true).server).toEqual([{ route: "POST /api/auth/email-link", status: 400, count: 1 }]);
  });

  it("stop at 200 different routes for a business", () => {
    for (let i = 0; i < 300; i++) noteServerProblem(COMPANY, "GET", `/api/x${i}`, 500);
    expect(takeProblems(COMPANY, false).server).toHaveLength(200);
  });

  it("are counted by the API as it answers, by the route it matched", async () => {
    const res = await wholeApp.request("/api/auth/email-link", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, env);
    expect(res.status).toBe(400);
    await wholeApp.request("/api/no/such/thing", {}, env);
    expect(takeProblems(COMPANY, true).server).toEqual([{ route: "POST /api/auth/email-link", status: 400, count: 1 }]);
  });

  it("take a crashed screen from anyone on the team, as its address without ids", async () => {
    business();
    world.role = "field_crew";
    expect((await send("/problems/screen", { screen: "/field/jobs/1042" })).status).toBe(204);
    expect(takeProblems(COMPANY, false).screens).toEqual([{ screen: "/field/jobs/:id", kind: "crash", count: 1 }]);
  });

  it("take a crashed screen only as an address inside the app", async () => {
    business();
    const refused = [
      "helen-miller",
      "Helen Miller",
      "https://evil.example/jobs",
      "//evil.example/jobs",
      "javascript:alert(1)",
      "/jobs\\evil.example",
      "/jobs?client=helen",
      "/jobs#helen",
      "/jobs/\u0000",
      "/jobs\n/quotes",
      "/jobs/helen miller",
      "",
      `/${"a".repeat(200)}`,
    ];
    for (const screen of refused) expect((await send("/problems/screen", { screen })).status, JSON.stringify(screen)).toBe(400);
    expect((await send("/problems/screen", { screen: 5 })).status).toBe(400);
    expect(takeProblems(COMPANY, false).screens).toEqual([]);
    for (const screen of ["/", "/jobs/:id", "/field/visits/:id"]) expect((await send("/problems/screen", { screen })).status, screen).toBe(204);
    expect(takeProblems(COMPANY, false).screens.map((p) => p.screen).sort()).toEqual(["/", "/field/visits/:id", "/jobs/:id"]);
  });
});

describe("the daily usage report", () => {
  it("is sent by a business asked during setup, at its hour, with counts and ranges only", async () => {
    business({ usage_reports: { enabled: true, asked: true, id: ID } });
    noteServerProblem(COMPANY, "POST", "/api/quotes/:id/send", 500);
    const result = await sendUsageReports(env, memoryClient(() => world.db) as never, sendingHour(ID));
    expect(result).toEqual({ companies: 1, sent: 1, failed: 0 });
    expect(posted).toHaveLength(1);
    expect(posted[0]!.url).toBe("https://crewtavo.com/api/usage");
    expect(posted[0]!.headers["User-Agent"]).toBe("Crewtavo/0.5.75");
    expect(posted[0]!.body).toEqual({
      schema: 1,
      id: ID,
      version: "0.5.75",
      platform: "other",
      business: { trade: "plumbing", country: "US", team: "2-5" },
      apps: [],
      connections: { quickbooks: true, stripe: false, texting: false, email: false, ai: "claude" },
      milestones: { first_client: true, first_quote_sent: true, first_job: false, first_invoice_sent: false, first_payment: false },
      activity: { quotes: "1-5", jobs: "0", invoices: "0", visits_done: "1-5" },
      problems: { server: [{ route: "POST /api/quotes/:id/send", status: 500, count: 1 }], screens: [] },
    });
    // Nothing the business wrote goes in it.
    const sent = JSON.stringify(posted[0]!.body);
    for (const words of ["Helen", "Repipe", "ops.example.com", OWNER]) expect(sent).not.toContain(words);
    // Its problems went with it.
    expect(takeProblems(COMPANY, true).server).toEqual([]);
  });

  it("waits for the business's own hour", async () => {
    business({ usage_reports: { asked: true, id: ID } });
    const other = new Date(Date.UTC(2026, 11, 20, (reportHour(ID) + 1) % 24, 50));
    expect(await sendUsageReports(env, memoryClient(() => world.db) as never, other)).toEqual({ companies: 1, sent: 0, failed: 0 });
    expect(posted).toHaveLength(0);
  });

  it("tells the owner of a business that was already here, and waits a week before the first", async () => {
    business({});
    const now = new Date("2026-12-20T00:50:00Z");
    await sendUsageReports(env, memoryClient(() => world.db) as never, now);
    const kept = world.db.tables.companies![0]!.settings.usage_reports;
    expect(kept.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(kept.notice_at).toBe(now.toISOString());
    expect(world.db.tables.notifications).toEqual([
      expect.objectContaining({ company_id: COMPANY, user_id: OWNER, kind: "usage_reports", link: "/settings?tab=data" }),
    ]);
    // Within the week, even at its hour: nothing.
    const day3 = new Date(Date.UTC(2026, 11, 23, reportHour(kept.id), 50));
    await sendUsageReports(env, memoryClient(() => world.db) as never, day3);
    expect(posted).toHaveLength(0);
    // A week on: the first goes, and the owner isn't told again.
    const day8 = new Date(Date.UTC(2026, 11, 28, reportHour(kept.id), 50));
    expect((await sendUsageReports(env, memoryClient(() => world.db) as never, day8)).sent).toBe(1);
    expect(world.db.tables.notifications).toHaveLength(1);
  });

  it("isn't sent by a business whose owner turned it off, and forgets its counts", async () => {
    business({ usage_reports: { enabled: false, asked: true, id: ID } });
    noteServerProblem(COMPANY, "POST", "/api/quotes/:id/send", 500);
    expect(await sendUsageReports(env, memoryClient(() => world.db) as never, sendingHour(ID))).toEqual({ companies: 1, sent: 0, failed: 0 });
    expect(posted).toHaveLength(0);
    expect(takeProblems(COMPANY, true).server).toEqual([]);
  });

  it("isn't sent from a server turned off, the demo or a development copy, which don't even look", async () => {
    business({ usage_reports: { asked: true, id: ID } });
    for (const [extra, reason] of [[{ CREWTAVO_USAGE_REPORTS: "off" }, "off"], [{ CREWTAVO_DEMO: "1" }, "demo"], [{ CREWTAVO_VERSION: undefined }, "dev"]] as const) {
      expect(await sendUsageReports({ ...env, ...extra } as Env, memoryClient(() => world.db) as never, sendingHour(ID))).toEqual({ off: reason });
    }
    expect(posted).toHaveLength(0);
  });

  it("goes where CREWTAVO_USAGE_REPORTS_URL says, to try it", async () => {
    business({ usage_reports: { asked: true, id: ID } });
    await sendUsageReports({ ...env, CREWTAVO_USAGE_REPORTS_URL: "http://localhost:8787/api/usage" } as Env, memoryClient(() => world.db) as never, sendingHour(ID));
    expect(posted[0]!.url).toBe("http://localhost:8787/api/usage");
  });

  it("carries on when crewtavo.com can't be reached", async () => {
    business({ usage_reports: { asked: true, id: ID } });
    answer = async () => {
      throw new TypeError("fetch failed");
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await sendUsageReports(env, memoryClient(() => world.db) as never, sendingHour(ID))).toEqual({ companies: 1, sent: 0, failed: 1 });
    expect(warn).toHaveBeenCalledWith("Usage report: 1 couldn't be sent to crewtavo.com");
    warn.mockRestore();
  });

  it("keeps an owner's choice made while it was running", async () => {
    business({});
    world.db.rpc.merge_company_settings = (args, db) => mergeSettings(args, db);
    // The owner turns it off just as the task gives the business its id.
    const read = world.db.tables.companies![0]!;
    const original = memoryClient(() => world.db);
    const racing = {
      ...original,
      from: (table: string) => {
        if (table === "notifications") read.settings = { usage_reports: { enabled: false } };
        return original.from(table);
      },
    };
    await sendUsageReports(env, racing as never, new Date("2026-12-20T00:50:00Z"));
    expect(world.db.tables.companies![0]!.settings.usage_reports.enabled).toBe(false);
  });

  it("keeps whatever was saved just before it saves the business's id: it saves only what it adds", async () => {
    business({ payment_terms_days: 30 });
    const company = world.db.tables.companies![0]!;
    // The office changes the payment terms and the owner turns reports off, a moment before the task's save lands.
    const meanwhile = () => {
      company.settings = { ...company.settings, payment_terms_days: 15, usage_reports: { ...company.settings.usage_reports, enabled: false } };
    };
    const original = memoryClient(() => world.db);
    const racing = {
      ...original,
      rpc: (fn: string, args: Record<string, unknown>) => {
        if (fn === "merge_company_settings") meanwhile();
        return original.rpc(fn, args);
      },
      from: (table: string) => {
        const builder = original.from(table);
        if (table !== "companies") return builder;
        const update = builder.update;
        builder.update = (value: Record<string, unknown>) => {
          meanwhile();
          return update(value);
        };
        return builder;
      },
    };
    await sendUsageReports(env, racing as never, new Date("2026-12-20T00:50:00Z"));
    const saved = world.db.tables.companies![0]!.settings;
    expect(saved.payment_terms_days).toBe(15);
    expect(saved.usage_reports.enabled).toBe(false);
    expect(saved.usage_reports.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(saved.usage_reports.notice_at).toBe("2026-12-20T00:50:00.000Z");
    // Only its id and when the owners were told: never the settings it read.
    expect(world.db.rpcs.filter((r) => r.fn === "merge_company_settings").map((r) => r.args)).toEqual([
      { p_company: COMPANY, p_settings: { usage_reports: { id: saved.usage_reports.id, notice_at: "2026-12-20T00:50:00.000Z" } } },
    ]);
  });
});

describe("the owner's switch", () => {
  it("shows the report as it would go now, and whether this server sends any", async () => {
    business({ usage_reports: { asked: true, id: ID } });
    noteScreenProblem(COMPANY, "/jobs/1042");
    const res = await send("/usage-reports");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ on: true, server: "on", notice_at: null, docs: "https://crewtavo.com/docs/hosting/usage-reports/" });
    expect(body.preview).toMatchObject({ id: ID, business: { trade: "plumbing", team: "2-5" }, problems: { screens: [{ screen: "/jobs/:id", count: 1 }] } });
    // Showing it doesn't use up what the next report will say.
    expect(takeProblems(COMPANY, true).screens).toHaveLength(1);
  });

  it("says when the server has them off", async () => {
    business({});
    const res = await routes.request("/api/usage-reports", {}, { ...env, CREWTAVO_USAGE_REPORTS: "off" } as Env);
    expect((await res.json()).server).toBe("off");
  });

  it("turns them off and on for the owner", async () => {
    business({ usage_reports: { asked: true, id: ID } });
    noteServerProblem(COMPANY, "GET", "/api/jobs", 500);
    expect(await (await send("/usage-reports", { on: false })).json()).toEqual({ on: false });
    expect(world.db.tables.companies![0]!.settings.usage_reports).toEqual({ asked: true, id: ID, enabled: false });
    expect(takeProblems(COMPANY, true).server).toEqual([]);
    await send("/usage-reports", { on: true });
    expect(world.db.tables.companies![0]!.settings.usage_reports.enabled).toBe(true);
  });

  it("is the owner's alone", async () => {
    business({});
    for (const role of ["admin", "office", "crew_lead", "field_crew", "subcontractor"]) {
      world.role = role;
      expect((await send("/usage-reports")).status).toBe(403);
      expect((await send("/usage-reports", { on: false })).status).toBe(403);
    }
    expect(world.db.rpcs).toEqual([]);
  });
});

describe("error reports to Crewtavo, as the owners chose", () => {
  afterEach(() => setOwnersAllowErrorReports(null));

  it("go once every business was asked or told a week ago, and stop as an owner turns reports off", async () => {
    business({});
    await refreshErrorReports(memoryClient(() => world.db) as never);
    expect(ownersAllowErrorReports()).toBe(false);
    business({ usage_reports: { asked: true, id: ID } });
    await refreshErrorReports(memoryClient(() => world.db) as never);
    expect(ownersAllowErrorReports()).toBe(true);
    await send("/usage-reports", { on: false });
    expect(ownersAllowErrorReports()).toBe(false);
    await send("/usage-reports", { on: true });
    expect(ownersAllowErrorReports()).toBe(true);
  });

  it("are looked at again by the hourly task, which starts them a week after the bell", async () => {
    business({ usage_reports: { id: ID, notice_at: "2026-12-10T00:00:00Z" } });
    await sendUsageReports(env, memoryClient(() => world.db) as never, new Date("2026-12-12T00:50:00Z"));
    expect(ownersAllowErrorReports()).toBe(false);
    await sendUsageReports(env, memoryClient(() => world.db) as never, new Date("2026-12-18T00:50:00Z"));
    expect(ownersAllowErrorReports()).toBe(true);
  });

  it("are shown to the owner as going to Crewtavo, to the server's own tracker, or nowhere", async () => {
    business({ usage_reports: { asked: true, id: ID } });
    expect((await (await send("/usage-reports")).json()).errors).toBe("crewtavo");
    const own = await routes.request("/api/usage-reports", {}, { ...env, CREWTAVO_SENTRY_DSN: "https://public@errors.example.com/1" } as Env);
    expect((await own.json()).errors).toBe("own");
    const off = await routes.request("/api/usage-reports", {}, { ...env, CREWTAVO_USAGE_REPORTS: "off" } as Env);
    expect((await off.json()).errors).toBe("off");
  });
});
