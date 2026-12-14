/**
 * Rain day's list of whom to call (POST /schedule/shift/preview, services/schedule.ts previewShift):
 * the same visits Move visits moves, each with whether the "visit moved" message reaches its client.
 * core/test/rainDay.test.ts has the rules; this has the records read for them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";

const world = vi.hoisted(() => ({
  tables: {} as Record<string, unknown>,
  queries: [] as Array<{ table: string; calls: unknown[][] }>,
  email: true,
  sms: false,
}));
vi.mock("../src/lib/supabase", () => {
  const query = (table: string) => {
    const calls: unknown[][] = [];
    world.queries.push({ table, calls });
    const result = () =>
      table === "memberships" ? { data: { role: "owner", role_id: null }, error: null }
      : table === "companies" ? { data: { timezone: "America/New_York", settings: {} }, error: null }
      : calls.some((c) => c[0] === "update") ? { data: null, error: null }
      : { data: world.tables[table] ?? [], error: null };
    const builder: Record<string, unknown> = {};
    for (const name of ["select", "eq", "neq", "is", "not", "in", "update", "order", "limit"]) {
      builder[name] = (...args: unknown[]) => (calls.push([name, ...args]), builder);
    }
    builder.maybeSingle = () => Promise.resolve(result());
    builder.then = (resolve: (r: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(result()).then(resolve, reject);
    return builder;
  };
  const db = { auth: { getClaims: async () => ({ data: { claims: { sub: "user-1" } }, error: null }) }, from: query, rpc: async () => ({ data: [], error: null }) };
  return { userClient: () => db, adminClient: () => db, publishableKey: () => "key" };
});
vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  emailReady: async () => world.email,
  smsReady: async () => world.sms,
}));
const { app } = await import("../src/app");

const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" } as Env;
const post = (path: string, body: unknown) =>
  app.request(`/api${path}`, {
    method: "POST",
    headers: { Authorization: "Bearer token", "X-Company-Id": "00000000-0000-4000-8000-000000000001", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, env);

const CREW = "00000000-0000-4000-8000-0000000000c1";
const visit = (id: string, over: Record<string, unknown> = {}) => ({
  id, title: "Weekly mowing", kind: "job", status: "scheduled", starts_at: "2099-06-03T13:00:00Z", ends_at: "2099-06-03T13:30:00Z", property_id: `p-${id}`,
  job: { client_id: `c-${id}`, kind: "recurring" }, request: null, quote: null, property: { client_id: `c-${id}`, line1: "12 Oak St", city: "Radford" }, ...over,
});
const client = (id: string, over: Record<string, unknown> = {}) => ({
  id: `c-${id}`, display_name: `Client ${id}`, email: `${id}@example.com`, phone: "+15405550100", sms_opt_out_at: null, status: "active", tags: [], lead_source: null, ...over,
});
const MOVED = { conditions: [], actions: [{ type: "send_email" }, { type: "send_sms" }] };
const visitsQuery = () => world.queries.find((q) => q.table === "visits")!.calls.filter((c) => c[0] !== "select");

afterEach(() => {
  world.tables = {};
  world.queries = [];
  world.email = true;
  world.sms = false;
});

describe("a rain day's call list", () => {
  it("lists the visits Move visits moves: the same day, crew and open visits", async () => {
    world.tables.visits = [visit("a")];
    const body = { from_date: "2099-06-03", to_date: "2099-06-04", crew_id: CREW };
    expect((await post("/schedule/shift/preview", body)).status).toBe(200);
    const listed = visitsQuery();
    world.queries = [];
    expect((await post("/schedule/shift", body)).status).toBe(200);
    expect(visitsQuery()).toEqual(listed);
    expect(listed).toEqual(expect.arrayContaining([["eq", "scheduled_on", "2099-06-03"], ["not", "status", "in", "(completed,cancelled)"], ["eq", "crew_id", CREW]]));
  });

  it("says who hears by the message and whom to call, and why", async () => {
    world.tables.visits = [visit("a"), visit("b"), visit("c", { status: "en_route" }), visit("d", { kind: "task", job: null, property: null, property_id: null })];
    world.tables.clients = [client("a"), client("b", { email: null }), client("c")];
    world.tables.automation_rules = [MOVED];
    world.tables.property_access = [{ property_id: "p-b", instructions: "Has to be home to open the gate " }];
    const res = await post("/schedule/shift/preview", { from_date: "2099-06-03", to_date: "2099-06-04" });
    expect(res.status).toBe(200);
    const { visits } = (await res.json()) as { visits: Array<Record<string, unknown>> };
    expect(visits.map((v) => [v.id, v.heard, v.miss])).toEqual([
      ["a", ["email"], null],
      // Texts can't be sent (no texting set up), and there's no email.
      ["b", null, "no_email"],
      ["c", null, "started"],
      ["d", null, "not_client_visit"],
    ]);
    expect(visits[1]).toMatchObject({ client: "Client b", phone: "+15405550100", address: "12 Oak St, Radford", note: "Has to be home to open the gate" });
    // Only the message's rules, that are on.
    const rules = world.queries.find((q) => q.table === "automation_rules")!.calls;
    expect(rules).toEqual(expect.arrayContaining([["eq", "trigger", "visit.rescheduled"], ["eq", "enabled", true]]));
  });

  it("has everyone to call while the message is off", async () => {
    world.tables.visits = [visit("a")];
    world.tables.clients = [client("a")];
    const { visits } = (await (await post("/schedule/shift/preview", { from_date: "2099-06-03", to_date: "2099-06-04" })).json()) as { visits: Array<Record<string, unknown>> };
    expect(visits[0]).toMatchObject({ heard: null, miss: "notices_off" });
  });

  it("finds a contact's number to call when the client has none", async () => {
    world.tables.visits = [visit("a")];
    world.tables.clients = [client("a", { email: null, phone: null })];
    world.tables.client_contacts = [{ id: "k1", client_id: "c-a", name: "Sam", email: null, phone: "+15405550199", notify_email: false, notify_sms: false }];
    world.tables.automation_rules = [MOVED];
    const { visits } = (await (await post("/schedule/shift/preview", { from_date: "2099-06-03", to_date: "2099-06-04" })).json()) as { visits: Array<Record<string, unknown>> };
    // Only email can be sent here, and nobody has an address.
    expect(visits[0]).toMatchObject({ miss: "no_email", phone: "+15405550199" });
  });

  it("is empty, reading nothing more, on a day with no open visits", async () => {
    const res = await post("/schedule/shift/preview", { from_date: "2099-06-03", to_date: "2099-06-04" });
    expect(await res.json()).toEqual({ visits: [] });
    expect(world.queries.some((q) => q.table === "automation_rules")).toBe(false);
  });
});
