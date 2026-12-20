/**
 * Metrics → Scorecards (routes/metrics.ts, services/scorecards.ts) against rows in memory: who may
 * see the team, one person or money, and that the figures are read from the right rows. What each
 * figure counts is tested in packages/core/test/scorecards.test.ts.
 */
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEnv, Env } from "../src/env";
import { memoryDb, type MemoryDb } from "./fixtures/memoryDb";
import { isLocale, translator } from "@crewtavo/core/i18n";
import { requestTranslator } from "../src/lib/http";

const world = vi.hoisted(() => ({
  db: null as unknown as MemoryDb,
  company: "00000000-0000-4000-8000-000000000001",
  role: "owner",
  permissions: [] as string[],
}));
vi.mock("../src/lib/supabase", async (original) => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return { ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => memoryClient(() => world.db) };
});
vi.mock("../src/lib/auth", async (original) => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return {
    ...(await original<typeof import("../src/lib/auth")>()),
    requireUser: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
      c.set("userId", "00000000-0000-4000-8000-0000000000a1");
      await next();
    },
    requireCompany:
      (roles: readonly string[], permission?: string) =>
      async (c: { set: (k: string, v: unknown) => void; json: (b: unknown, s: number) => Response }, next: () => Promise<void>) => {
        if (!roles.includes(world.role) || (permission && !world.permissions.includes(permission))) {
          return c.json({ error: "You don't have permission to do that. Ask an admin if you need it." }, 403);
        }
        c.set("companyId", world.company);
        c.set("role", world.role);
        c.set("permissions", world.permissions);
        c.set("db", memoryClient(() => world.db));
        await next();
      },
  };
});

const { metrics } = await import("../src/routes/metrics");
const { every, TOO_MUCH } = await import("../src/services/scorecards");
// Every request the server answers has its language set first (app.ts); these routes read it.
const app = new Hono<AppEnv>();
app.use(async (c, next) => {
  const asked = c.req.header("x-crewtavo-locale");
  const t = translator(isLocale(asked) ? asked : null);
  c.set("locale", t.locale);
  c.set("t", requestTranslator(c.req.path, t));
  await next();
});
app.route("/api", metrics);
app.onError((error, c) => (error instanceof HTTPException ? c.json({ error: error.message }, error.status) : c.json({ error: String(error) }, 500)));
const env = {} as Env;
const get = (query: string) => app.request(`/api/metrics/scorecards?${query}`, {}, env);

const ANN = "00000000-0000-4000-8000-0000000000b1";
const BEN = "00000000-0000-4000-8000-0000000000b2";
const SUB = "00000000-0000-4000-8000-0000000000b3";
const co = world.company;
const job = { kind: "one_off", title: "Patio", property_id: "p1", client: { display_name: "Dana Diaz" }, financials: { contract_total: 1200 }, lines: [{ quantity: 1, unit_price: 1200, discount_billing: null, service_id: "patio" }] };

beforeEach(() => {
  world.role = "owner";
  world.permissions = ["reports", "invoices"];
  world.db = memoryDb({
    companies: [{ id: co, timezone: "America/New_York", country: "US", settings: { arrival_window_min: 60 } }],
    memberships: [
      { company_id: co, user_id: ANN, role: "field_crew", active: true },
      { company_id: co, user_id: BEN, role: "crew_lead", active: true },
      { company_id: co, user_id: SUB, role: "subcontractor", active: true },
    ],
    profiles: [{ user_id: ANN, full_name: "Ann Lee" }, { user_id: BEN, full_name: "Ben Ortiz" }, { user_id: SUB, full_name: "Sid Sub" }],
    visits: [
      // Day 1 of 2 of a $1,200 patio, Ann and Ben on it; day 2 Ann alone, in the crew.
      { id: "v1", company_id: co, kind: "job", status: "completed", title: "Patio day 1", job_id: "j1", property_id: null, price: null, starts_at: "2026-10-05T13:00:00Z", scheduled_on: "2026-10-05", completed_at: "2026-10-05T20:00:00Z", created_at: "2026-09-20T12:00:00Z", crew_id: null, job },
      { id: "v2", company_id: co, kind: "job", status: "completed", title: "Patio day 2", job_id: "j1", property_id: null, price: null, starts_at: null, scheduled_on: "2026-10-06", completed_at: "2026-10-06T20:00:00Z", created_at: "2026-09-20T12:00:00Z", crew_id: "c1", job },
      // Booked again for the same patio a week later, as its own job: a callback.
      { id: "v3", company_id: co, kind: "job", status: "scheduled", title: "Patio repair", job_id: "j2", property_id: null, price: null, starts_at: null, scheduled_on: "2026-10-20", completed_at: null, created_at: "2026-10-13T12:00:00Z", crew_id: null, job: { ...job, title: "Patio repair" } },
    ],
    visit_assignees: [{ visit_id: "v1", user_id: ANN }, { visit_id: "v1", user_id: BEN }],
    crew_members: [{ company_id: co, crew_id: "c1", user_id: ANN }],
    time_entries: [
      { id: "t1", company_id: co, user_id: ANN, visit_id: "v1", category: "visit", started_at: "2026-10-05T13:30:00Z", ended_at: "2026-10-05T19:30:00Z" },
      { id: "t2", company_id: co, user_id: BEN, visit_id: "v1", category: "visit", started_at: "2026-10-05T14:30:00Z", ended_at: "2026-10-05T19:30:00Z" },
      { id: "t3", company_id: co, user_id: ANN, visit_id: "v2", category: "visit", started_at: "2026-10-06T13:00:00Z", ended_at: "2026-10-06T19:00:00Z" },
    ],
    quotes: [{ id: "q1", company_id: co, is_template: false, status: "approved", total: 1200, salesperson_id: BEN, created_by: null, sent_at: "2026-10-02T12:00:00Z" }],
    reviews: [{ id: "r1", company_id: co, deleted_at: null, comment: "Ann did beautiful work", rating: 5, reviewer_name: "Kim", posted_at: "2026-10-09T12:00:00Z" }],
  });
});

describe("scorecards", () => {
  it("compares the whole team for an owner, from the visits, time, quotes and reviews in the range", async () => {
    const res = await get("from=2026-10-01&to=2026-10-31");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.team_view).toBe(true);
    expect(body.members.map((m: any) => m.name)).toEqual(["Ann Lee", "Ben Ortiz"]);
    const ann = body.people.find((p: any) => p.user_id === ANN);
    const ben = body.people.find((p: any) => p.user_id === BEN);
    // Each day is $600 of the $1,200 job: Ann has half of day 1 and all of day 2.
    expect(ann).toMatchObject({ visits: 2, revenue: 900, avg_ticket: 600, hours: 12, revenue_per_hour: 75 });
    expect(ben).toMatchObject({ visits: 1, revenue: 300, quotes_won: 1, won_value: 1200 });
    // v1 starts at 13:00 with an hour's window: Ann at 13:30 is on time, Ben at 14:30 isn't. v2 has no start time.
    expect(ann).toMatchObject({ timed_arrivals: 1, on_time: 1 });
    expect(ben.late).toEqual([{ visit_id: "v1", minutes_late: 30 }]);
    // v1 and v2 both called back by v3, booked 7 and 8 days after they finished.
    expect(ann.callbacks.map((c: any) => c.visit_id).sort()).toEqual(["v1", "v2"]);
    expect(ann.review_mentions.map((r: any) => r.id)).toEqual(["r1"]);
    expect(body.people.some((p: any) => p.user_id === SUB)).toBe(false);
    expect(body.team).toMatchObject({ visits: 2, revenue: 1200, callbacks: 2 });
    expect(body.visits.v3).toMatchObject({ title: "Patio repair", client: "Dana Diaz", date: "2026-10-20" });
  });

  it("counts callbacks within the window asked for", async () => {
    const body = (await (await get("from=2026-10-01&to=2026-10-31&callback_days=7")).json()) as any;
    expect(body.callback_days).toBe(7);
    // Within a week, only the second day (finished 6 days and 16 hours before it was booked).
    expect(body.team.callbacks).toBe(1);
    const narrow = (await (await get("from=2026-10-01&to=2026-10-31&callback_days=3")).json()) as any;
    expect(narrow.callback_days).toBe(30);
  });

  it("shows office staff one person at a time, never the team", async () => {
    world.role = "office";
    const team = (await (await get("from=2026-10-01&to=2026-10-31")).json()) as any;
    expect(team).toMatchObject({ team_view: false, people: [], team: null });
    expect(team.members.length).toBe(2);
    const one = (await (await get(`from=2026-10-01&to=2026-10-31&user_id=${BEN}`)).json()) as any;
    expect(one.people.map((p: any) => p.user_id)).toEqual([BEN]);
    expect(one.team).toBeNull();
  });

  it("gives an empty card for someone with nothing in the range", async () => {
    const body = (await (await get(`from=2026-11-01&to=2026-11-30&user_id=${BEN}`)).json()) as any;
    expect(body.people).toEqual([expect.objectContaining({ user_id: BEN, visits: 0, quotes_sent: 0 })]);
  });

  it("adds up every row of a long range, not only the first 25,000", async () => {
    // Ben clocks an hour 25,500 more times in the month: with his 5 hours on the patio, 25,505.
    const more = Array.from({ length: 25_500 }, (_, i) => ({ id: `x${i}`, company_id: co, user_id: BEN, visit_id: null, category: "shop", started_at: "2026-10-07T13:00:00Z", ended_at: "2026-10-07T14:00:00Z" }));
    world.db.tables.time_entries!.push(...more);
    const body = (await (await get("from=2026-10-01&to=2026-10-31")).json()) as any;
    expect(body.people.find((p: any) => p.user_id === BEN).hours).toBe(25_505);
    expect(body.team.hours).toBe(25_517);
  });

  it("refuses a range with more than can be added up, saying so, rather than adding up a part of it", async () => {
    const rows = (n: number) => (from: number, to: number) => Promise.resolve({ data: Array.from({ length: Math.max(0, Math.min(to + 1, n) - from) }, (_, i) => from + i), error: null });
    // As many as the most allowed are all read; one more is refused.
    expect(await every(rows(2000), 2000)).toHaveLength(2000);
    await expect(every(rows(2001), 2000)).rejects.toThrow(TOO_MUCH);
    await expect(every(rows(5000), 2000)).rejects.toMatchObject({ status: 400 });
  });

  it("leaves money out for those who don't see invoices", async () => {
    world.permissions = ["reports"];
    const body = (await (await get("from=2026-10-01&to=2026-10-31")).json()) as any;
    expect(body.money).toBe(false);
    for (const p of body.people) expect(p).toMatchObject({ revenue: 0, avg_ticket: null, revenue_per_hour: null, won_value: 0 });
    expect(body.team).toMatchObject({ revenue: 0, avg_ticket: null });
  });

  it("is for owners, admins and office staff with reports, about their own team", async () => {
    world.role = "field_crew";
    expect((await get("from=2026-10-01&to=2026-10-31")).status).toBe(403);
    world.role = "office";
    world.permissions = ["invoices"];
    expect((await get("from=2026-10-01&to=2026-10-31")).status).toBe(403);
    world.role = "owner";
    world.permissions = ["reports"];
    expect((await get(`from=2026-10-01&to=2026-10-31&user_id=${SUB}`)).status).toBe(404);
    expect((await get("from=2026-10&to=2026-10-31")).status).toBe(400);
  });
});
