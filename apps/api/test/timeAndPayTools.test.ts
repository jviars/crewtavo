/**
 * list_time and pay_summary (assistant-tools/time.ts, pay.ts), run for real against a small database
 * that gives 1,000 rows a request as the real one does: hours added up over all of a long period and
 * the entries a page at a time, and the rule breaks are paid by.
 */
import { LEVEL_PERMISSIONS } from "@crewtavo/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => cappedClient(() => world.db) }));
// The figures themselves are services/pay.ts's (jobPay.test.ts).
vi.mock("../src/services/pay", async (original) => ({ ...(await original<typeof import("../src/services/pay")>()), payPeriodSummary: async (_scope: unknown, from: string, to: string) => ({ from, to, people: [] }) }));
const { timeTools } = await import("../src/assistant-tools/time");
const { payTools } = await import("../src/assistant-tools/pay");

const ANA = "00000000-0000-4000-8000-0000000000a1";
const BO = "00000000-0000-4000-8000-0000000000b1";
const SOME_ID = "00000000-0000-4000-8000-0000000000e1";
let settings: Row;
const ctx = () => ({ db: cappedClient(() => world.db), env: {}, userId: ANA, companyId: "co1", timezone: "America/New_York", role: "owner", permissions: LEVEL_PERMISSIONS.owner, access: null }) as never;
/** An entry of `minutes`, the i-th hour of October. */
const entry = (i: number, over: Row = {}, minutes = 30): Row => {
  const at = Date.parse("2026-10-01T04:00:00Z") + i * 3_600_000 * 0.4;
  return { id: `t${String(i).padStart(5, "0")}`, company_id: "co1", user_id: ANA, job_id: null, category: "visit", started_at: new Date(at).toISOString(), ended_at: new Date(at + minutes * 60_000).toISOString(), approved_at: null, auto_stopped_at: null, notes: null, visit: null, job: null, ...over };
};
const list = (input: Row = {}) => timeTools.list_time.run(ctx(), timeTools.list_time.input.parse({ from: "2026-10-01", to: "2026-10-31", ...input })) as Promise<Row>;

beforeEach(() => {
  settings = {};
  world.db = memoryDb({ companies: [{ id: "co1", timezone: "America/New_York", country: "US" }], profiles: [{ user_id: ANA, full_name: "Ana" }, { user_id: BO, full_name: "Bo" }], memberships: [{ company_id: "co1", user_id: ANA, role: "owner" }] });
  world.db.rpc.company_settings = () => settings;
});

describe("list_time", () => {
  it("adds up every entry of a long period, past the 1,000 a request gives, and says where the next page starts", async () => {
    world.db.tables.time_entries = Array.from({ length: 1500 }, (_, i) => entry(i, i % 3 ? {} : { user_id: BO }));
    const first = await list();
    expect(first.total).toBe(1500);
    expect(first.totals.hours).toBe(750);
    expect(first.totals.by_person.map((p: Row) => [p.name, p.total])).toEqual([["Ana", 500], ["Bo", 250]]);
    expect(first.totals.by_person[0].cost).toBeUndefined();
    expect([first.entries.length, first.next_offset]).toEqual([50, 50]);
    const last = await list({ offset: 1450 });
    expect(last.entries.at(-1).id).toBe("t01499");
    expect(last.next_offset).toBeNull();
    // The totals come once, and a later page reads only its own entries.
    expect([last.total, last.totals]).toEqual([1500, undefined]);
  });

  it("fits the longest page whole in what the chat reads of an answer, so none is lost between pages", async () => {
    const people = Array.from({ length: 20 }, (_, i) => `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`);
    world.db.tables.profiles = people.map((user_id, i) => ({ user_id, full_name: `Marco Hernandez ${i}` }));
    world.db.tables.time_entries = Array.from({ length: 300 }, (_, i) => entry(i, { id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, user_id: people[i % 20], approved_at: "2026-11-02T15:22:10.123Z", visit: { id: SOME_ID, title: "Weekly mowing and edging" }, job: { id: SOME_ID, number: 1234, title: "Weekly mowing and edging" }, notes: i % 4 ? null : "Gate was locked, so the back was left for Thursday." }));
    const page = await list({ limit: 80 });
    expect(page.entries).toHaveLength(80);
    expect(JSON.stringify(page).length).toBeLessThan(60_000);
  });

  it("shows each entry as before: who, when, how long, its visit and job, and a clock still running", async () => {
    world.db.tables.time_entries = [entry(0, { visit: { id: "v1", title: "Mow" }, job: { id: "j1", number: 7, title: "Lawn" }, notes: "Hot" }), entry(5, { user_id: BO, ended_at: null })];
    const seen = await list();
    expect(seen.entries[0]).toMatchObject({ id: "t00000", name: "Ana", category: "visit", date: "2026-10-01", start_time: "00:00", end_time: "00:30", hours: 0.5, running: false, visit: { title: "Mow" }, job: { number: 7 }, notes: "Hot" });
    expect(seen.entries[1]).toMatchObject({ name: "Bo", end_time: null, hours: null, running: true, visit: null });
    expect(seen.next_offset).toBeNull();
    expect((await list({ user_id: BO })).total).toBe(1);
  });

  it("counts breaks as the company pays them", async () => {
    world.db.tables.time_entries = [entry(0), entry(5, { category: "break" }, 15), entry(10, { category: "break" }, 30)];
    expect((await list()).totals).toMatchObject({ hours: 0.75, unpaid_break_hours: 0.5 });
    settings = { clock: { breaks: "unpaid" } };
    expect((await list()).totals).toMatchObject({ hours: 0.5, unpaid_break_hours: 0.75 });
  });
});

describe("pay_summary", () => {
  it("says the rule breaks are paid by", async () => {
    const pay = () => payTools.pay_summary.run(ctx(), { from: "2026-10-05", to: "2026-10-11" }) as Promise<Row>;
    expect(await pay()).toMatchObject({ breaks: "Paid if 20 minutes or less", from: "2026-10-05" });
    settings = { clock: { breaks: "paid" } };
    expect((await pay()).breaks).toBe("Always paid");
  });
});
