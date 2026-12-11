/**
 * Memberships (routes/memberships.ts, services/memberships.ts, the Hub's cancel in routes/public.ts;
 * docs/memberships.md): putting a client on a plan, turning its renewal off or on, ending it now,
 * what the Client Hub shows of a client's plans and its cancel. The database functions are acted out
 * here; supabase/tests/memberships_test.sql holds them, and who may call them, to account.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { clientLink } from "../src/lib/links";
import { memoryClient, memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const COMPANY = "00000000-0000-4000-8000-0000000000c1";
const CLIENT = "00000000-0000-4000-8000-0000000000c2";
const OTHER_CLIENT = "00000000-0000-4000-8000-0000000000c9";
const PLAN = "00000000-0000-4000-8000-0000000000c3";
const MEMBERSHIP = "00000000-0000-4000-8000-0000000000c4";
const JOB = "00000000-0000-4000-8000-0000000000c5";

/** The world both clients read, who's signed in, and the errors a database function answers with. */
const world = vi.hoisted(() => ({
  db: null as unknown as MemoryDb,
  role: "office",
  permissions: ["sales", "invoices", "settings", "schedule"] as string[],
  fail: {} as Record<string, { message: string; code: string }>,
}));
vi.mock("../src/lib/supabase", async (original) => {
  const { memoryClient: client } = await import("./fixtures/memoryDb");
  const make = () => {
    const c = client(() => world.db);
    return {
      ...c,
      rpc: async (fn: string, args: Record<string, unknown> = {}) => {
        const failure = world.fail[fn];
        if (!failure) return c.rpc(fn, args);
        world.db.rpcs.push({ fn, args });
        return { data: null, error: failure };
      },
    };
  };
  return { ...(await original<typeof import("../src/lib/supabase")>()), adminClient: make, userClient: make };
});
vi.mock("../src/lib/limit", async (original) => ({ ...(await original<typeof import("../src/lib/limit")>()), allow: async () => true }));
vi.mock("../src/lib/auth", async (original) => ({
  ...(await original<typeof import("../src/lib/auth")>()),
  requireUser: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    const { userClient } = await import("../src/lib/supabase");
    c.set("userId", "00000000-0000-4000-8000-0000000000a1");
    c.set("db", userClient({} as Env, "token"));
    await next();
  },
  requireCompany: (roles: readonly string[], area?: string) => async (c: { set: (k: string, v: unknown) => void; json: (b: unknown, s: number) => Response }, next: () => Promise<void>) => {
    if (!roles.includes(world.role) || (area && !world.permissions.includes(area))) return c.json({ error: "You don't have permission to do that. Ask an admin if you need it." }, 403);
    c.set("companyId", COMPANY);
    c.set("role", world.role);
    c.set("permissions", world.permissions);
    await next();
  },
}));
// Making a job's visits is the nightly run's (tasks.ts, tested with it): here, only that it's asked.
const visits = vi.hoisted(() => ({ made: [] as Array<{ job: string; prune: boolean }>, broken: false }));
vi.mock("../src/tasks", async (original) => ({
  ...(await original<typeof import("../src/tasks")>()),
  recurringJob: async (_admin: unknown, id: string) => ({ id }),
  materializeJob: async (_admin: unknown, job: { id: string }, prune = false) => {
    if (visits.broken) throw new Error("The database is busy");
    visits.made.push({ job: job.id, prune });
    return { created: 7, removed: 0, updated: 0 };
  },
}));
vi.mock("../src/lib/monitoring", async (original) => ({ ...(await original<typeof import("../src/lib/monitoring")>()), reportError: () => undefined }));

const { app } = await import("../src/app");
const { hubMemberships } = await import("../src/services/memberships");

const env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
} as Env;

const office = (path: string, body: unknown) =>
  app.request(`/api${path}`, { method: "POST", headers: { Authorization: "Bearer token", "X-Company-Id": COMPANY, "Content-Type": "application/json" }, body: JSON.stringify(body) }, env);

const ENROLL = { plan_id: PLAN, client_id: CLIENT, property_id: null, starts_on: "2027-03-15", rule: "FREQ=WEEKLY;INTERVAL=6;BYDAY=MO", active_months: [10, 3, 4, 3] };

function lawn(billing: "monthly" | "term" = "monthly") {
  world.db = memoryDb({ client_memberships: [], invoices: [], clients: [{ id: CLIENT, company_id: COMPANY, links_reset_at: null }, { id: OTHER_CLIENT, company_id: COMPANY, links_reset_at: null }] });
  world.db.rpc.enroll_membership = (_args, db) => {
    db.tables.client_memberships!.push({ id: MEMBERSHIP, company_id: COMPANY, job_id: JOB, billing });
    if (billing === "term") db.tables.invoices!.push({ id: "inv-1", company_id: COMPANY, job_id: JOB, created_at: "2027-03-15T10:00:00Z" });
    return MEMBERSHIP;
  };
  world.db.rpc.set_membership_renews = () => null;
  world.db.rpc.end_membership = () => JOB;
  world.db.rpc.hub_cancel_membership = () => "2028-03-14";
}

beforeEach(() => {
  world.role = "office";
  world.permissions = ["sales", "invoices", "settings", "schedule"];
  world.fail = {};
  visits.made = [];
  visits.broken = false;
  lawn();
});

describe("putting a client on a plan", () => {
  it("makes the membership as the person, with its season in order, then the year's visits", async () => {
    const res = await office("/memberships", ENROLL);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: MEMBERSHIP, job_id: JOB, invoice_id: null, visits: 7 });
    expect(world.db.rpcs).toEqual([
      {
        fn: "enroll_membership",
        args: expect.objectContaining({ p_plan: PLAN, p_client: CLIENT, p_property: null, p_starts_on: "2027-03-15", p_rule: "FREQ=WEEKLY;INTERVAL=6;BYDAY=MO", p_active_months: [3, 4, 10] }),
      },
    ]);
    expect(visits.made).toEqual([{ job: JOB, prune: false }]);
  });

  it("hands back the term's invoice for a plan paid up front, and makes no visits without a schedule", async () => {
    lawn("term");
    const res = await office("/memberships", { plan_id: PLAN, client_id: CLIENT, starts_on: "2027-03-15" });
    expect(await res.json()).toEqual({ id: MEMBERSHIP, job_id: JOB, invoice_id: "inv-1", visits: 0 });
    expect(world.db.rpcs[0]!.args).toMatchObject({ p_rule: undefined, p_active_months: undefined });
    expect(visits.made).toEqual([]);
  });

  it("still enrols when the visits can't be made now (the nightly run makes them)", async () => {
    visits.broken = true;
    const res = await office("/memberships", ENROLL);
    expect(res.status).toBe(201);
    expect((await res.json()).visits).toBe(0);
  });

  it("refuses a schedule Crewtavo can't repeat before asking the database", async () => {
    const res = await office("/memberships", { ...ENROLL, rule: "every so often" });
    expect(res.status).toBe(400);
    expect(world.db.rpcs).toEqual([]);
  });

  it("says the database's own words: already on the plan, or not the office's to do", async () => {
    world.fail.enroll_membership = { code: "23505", message: "Pat Lee is already on this plan" };
    let res = await office("/memberships", ENROLL);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("Pat Lee is already on this plan");
    world.fail.enroll_membership = { code: "22023", message: "A plan billed monthly starts on the 1st to the 28th, so each month has its billing day" };
    res = await office("/memberships", ENROLL);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/1st to the 28th/);
    world.fail.enroll_membership = { code: "42501", message: "Only the office with the invoices area can put a client on a plan" };
    res = await office("/memberships", ENROLL);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Only the office with the invoices area can put a client on a plan");
  });

  it("is the office's with the invoices area: an estimator, a crew lead or the office without it can't", async () => {
    for (const [role, permissions] of [["estimator", ["sales"]], ["crew_lead", ["schedule"]], ["office", ["sales", "settings"]]] as const) {
      world.role = role;
      world.permissions = [...permissions];
      const res = await office("/memberships", ENROLL);
      expect(res.status, role).toBe(403);
    }
    expect(world.db.rpcs).toEqual([]);
  });
});

describe("renewing and ending", () => {
  it("turns renewal off and on", async () => {
    const res = await office(`/memberships/${MEMBERSHIP}/renews`, { renews: false });
    expect(await res.json()).toEqual({ ok: true, renews: false });
    expect(world.db.rpcs).toEqual([{ fn: "set_membership_renews", args: { p_membership: MEMBERSHIP, p_renews: false } }]);
    expect((await office(`/memberships/${MEMBERSHIP}/renews`, {})).status).toBe(400);
  });

  it("ends it today and takes its job's waiting visits off", async () => {
    const res = await office(`/memberships/${MEMBERSHIP}/end`, {});
    expect(res.status).toBe(200);
    expect(world.db.rpcs).toEqual([{ fn: "end_membership", args: { p_membership: MEMBERSHIP } }]);
    expect(visits.made).toEqual([{ job: JOB, prune: true }]);
  });

  it("an ended one says so", async () => {
    world.fail.end_membership = { code: "22023", message: "This membership has ended already" };
    const res = await office(`/memberships/${MEMBERSHIP}/end`, {});
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("This membership has ended already");
    expect(visits.made).toEqual([]);
  });
});

describe("the Client Hub", () => {
  const plan: Row = {
    name: "6-Step Fertilizer Program",
    description: "  Six applications a year  ",
    discount_percent: "10.00",
    client_can_cancel: true,
    items: [
      { included: 0, member_price: "99.00", sort: 1, service: { name: "Core aeration" } },
      { included: 6, member_price: null, sort: 0, service: { name: "Fertilizer application" } },
    ],
  };
  const member = (values: Row = {}): Row => ({
    id: MEMBERSHIP, company_id: COMPANY, client_id: CLIENT, status: "active", renews: true, term_starts_on: "2027-03-15", term_ends_on: "2028-03-14",
    price: "45.00", billing: "monthly", created_at: "2027-03-01T00:00:00Z", plan, ...values,
  });

  it("shows what's included, used and left this term, and when it renews", async () => {
    world.db.tables.client_memberships = [member(), member({ id: "lapsed", status: "lapsed" }), member({ id: "theirs", client_id: OTHER_CLIENT })];
    world.db.tables.client_membership_usage = [{ membership_id: MEMBERSHIP, included: 6, used: 2, next_visit: "2027-06-07" }];
    const shown = await hubMemberships(memoryClient(world.db) as never, COMPANY, CLIENT, true);
    expect(shown).toEqual([
      {
        id: MEMBERSHIP, plan: "6-Step Fertilizer Program", description: "Six applications a year",
        included: [{ name: "Fertilizer application", count: 6 }],
        visits: { included: 6, used: 2, left: 4 }, next_visit: "2027-06-07",
        term_starts_on: "2027-03-15", term_ends_on: "2028-03-14", renews: true,
        discount_percent: 10, member_prices: [{ name: "Core aeration", price: 99 }], price: 45, billing: "monthly", can_cancel: true,
      },
    ]);
  });

  it("leaves the money out of an office copy without it, never shows a negative count, and offers no cancel once it won't renew", async () => {
    world.db.tables.client_memberships = [member({ renews: false })];
    world.db.tables.client_membership_usage = [{ membership_id: MEMBERSHIP, included: 6, used: 7, next_visit: null }];
    const [shown] = await hubMemberships(memoryClient(world.db) as never, COMPANY, CLIENT, false);
    expect(shown).toMatchObject({ visits: { included: 6, used: 7, left: 0 }, price: null, billing: null, discount_percent: null, member_prices: [], can_cancel: false, renews: false });
  });

  it("offers no cancel when the plan doesn't let clients", async () => {
    world.db.tables.client_memberships = [member({ plan: { ...plan, client_can_cancel: false } })];
    const [shown] = await hubMemberships(memoryClient(world.db) as never, COMPANY, CLIENT, true);
    expect(shown!.can_cancel).toBe(false);
  });

  const hubLink = async (link: Row) => (await clientLink(env, "https://ops.example.com", { c: COMPANY, t: "client", id: CLIENT, own: 1, ...link } as never)).split("/hub/")[1]!;
  const cancel = async (link: Row = {}) =>
    app.request(`/api/hub/${await hubLink(link)}/memberships/${MEMBERSHIP}/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, env);

  it("cancels for the client their link is for, as the server", async () => {
    const res = await cancel();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ends_on: "2028-03-14" });
    expect(world.db.rpcs.filter((r) => r.fn === "hub_cancel_membership")).toEqual([{ fn: "hub_cancel_membership", args: { p_company: COMPANY, p_client: CLIENT, p_membership: MEMBERSHIP } }]);
  });

  it("not from a preview, an office copy without the money, or a quote's link", async () => {
    expect((await cancel({ pv: 1 })).status).toBe(400);
    expect((await cancel({ nm: 1, via: "office", own: undefined })).status).toBe(403);
    expect((await cancel({ t: "quote" })).status).toBe(404);
    expect(world.db.rpcs.filter((r) => r.fn === "hub_cancel_membership")).toEqual([]);
  });

  it("says when the business doesn't take cancels online", async () => {
    world.fail.hub_cancel_membership = { code: "42501", message: "Call or message us to change your plan" };
    const res = await cancel();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Call or message us to change your plan");
  });
});
