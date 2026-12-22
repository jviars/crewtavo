/**
 * What the money reports learned to answer (assistant-tools/reports.ts): one job's profit at any
 * stage, the jobs still going, repeating jobs by the work done in a period, only the ones under a
 * margin, every page of them, and in money_report who pays slowly, what's written off and what's kept.
 */
import type { Role } from "@crewtavo/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";
import { cappedClient } from "./fixtures/cappedDb";
import { personClient } from "./fixtures/personDb";

const world = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<object>()), adminClient: () => cappedClient(() => world.db as MemoryDb) }));
const { reportTools } = await import("../src/assistant-tools/reports");

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const COMPANY = { company_id: "co1" };
let db: MemoryDb;
let settings: Row;

const ctx = (role: Role = "owner", permissions = ["reports", "invoices", "job_costs"]) =>
  ({ db: personClient(() => db), env: {}, userId: "me", companyId: "co1", timezone: "America/Chicago", country: "US", role, permissions, access: null }) as never;
const profit = (input: Row = {}, who = ctx()) => reportTools.job_profit.run(who, reportTools.job_profit.input.parse(input)) as Promise<Row>;
const money = (input: Row = {}, who = ctx()) => reportTools.money_report.run(who, reportTools.money_report.input.parse(input)) as Promise<Row>;

/** A one-off job priced at `price` whose lines cost `cost`. */
const oneOff = (n: number, price: number, cost: number, over: Row = {}): Row => ({
  ...COMPANY, id: uuid(n), number: n, title: `Job ${n}`, kind: "one_off", status: "active", updated_at: "2026-12-10T12:00:00Z", client: { display_name: "Ann" },
  financials: { contract_total: price }, lines: [{ quantity: 1, unit_cost: cost, unit_labor_cost: 0, unit: "ea", service_id: null }], ...over,
});
/** A repeating job at `price` a visit. */
const repeating = (n: number, price: number, over: Row = {}): Row => ({
  ...COMPANY, id: uuid(n), number: n, title: `Mowing ${n}`, kind: "recurring", status: "active", billing_mode: "per_visit", pricing: "per_visit", invoice_schedule: "after_visit", invoice_day: null,
  client: { id: `client-${n}`, display_name: `Client ${n}` }, financials: { contract_total: price }, lines: [{ quantity: 1, unit_price: price, unit_cost: 0, unit_labor_cost: 0, unit: "ea", service_id: null }], ...over,
});
const done = (id: string, job: number, day: string, over: Row = {}): Row => ({ ...COMPANY, id, job_id: uuid(job), kind: "job", status: "completed", scheduled_on: day, completed_at: `${day}T18:00:00Z`, price: null, invoice_id: null, ...over });
const worked = (id: string, job: number, day: string, minutes: number, over: Row = {}): Row => ({
  ...COMPANY, id, job_id: uuid(job), user_id: "ana", labor_rate: null, category: "visit", started_at: `${day}T16:00:00Z`, ended_at: new Date(Date.parse(`${day}T16:00:00Z`) + minutes * 60_000).toISOString(), ...over,
});

/** What the finished list also filters on inside its embedded rows, which this database keeps as columns of the row. */
const EMBEDDED = { "visits.kind": "job", "visits.status": "completed", "job.status": "completed" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T15:00:00Z") });
  settings = {};
  world.db = db = memoryDb({ memberships: [{ ...COMPANY, user_id: "ana", labor_rate: 30 }, { ...COMPANY, user_id: "new", labor_rate: null }] });
  db.rpc.company_settings = () => settings;
  db.rpc.job_pay_costs = () => [];
  db.rpc.visit_prices = ({ p_visits }) => (db.tables.visits ?? []).filter((v) => p_visits.includes(v.id)).map((v) => ({ id: v.id, price: v.price, price_note: null }));
});
afterEach(() => vi.useRealTimers());

describe("job_profit for one job", () => {
  it("costs a job still going as its page does, says it's so far, and needs job costs alone", async () => {
    settings = { profit_alert_percent: 25 };
    db.tables.jobs = [oneOff(1, 1000, 300)];
    db.tables.time_entries = [worked("t1", 1, "2026-12-15", 600)];
    db.tables.expenses = [{ ...COMPANY, id: "e1", job_id: uuid(1), amount: 50, in_line_costs: false }];
    const result = await profit({ job_id: uuid(1) }, ctx("office", ["job_costs"]));
    expect(result.job).toMatchObject({ number: 1, status: "active", revenue: 1000, materials: 300, labor: 300, expenses: 50, profit: 350, margin_percent: 35, hours: 10 });
    expect(result.alert_below_percent).toBe(25);
    expect(result.note).toContain("So far");
    // Lists of jobs are Finance's: they need its area too.
    await expect(profit({}, ctx("office", ["job_costs"]))).rejects.toThrow(/role/);
    await expect(profit({ show: "open" }, ctx("office", ["job_costs"]))).rejects.toThrow(/role/);
    for (const who of [ctx("office", ["reports"]), ctx("estimator", ["job_costs", "reports"]), ctx("crew_lead", []), ctx("field_crew", [])]) await expect(profit({ job_id: uuid(1) }, who)).rejects.toThrow(/role/);
  });

  it("says when nothing's been spent yet, or the hours have no pay rate, and won't look in another company", async () => {
    db.tables.jobs = [oneOff(1, 1000, 300), oneOff(2, 1000, 300, { status: "completed" }), oneOff(3, 1000, 300, { company_id: "co2" })];
    db.tables.time_entries = [worked("t1", 2, "2026-12-15", 60, { user_id: "new" })];
    expect((await profit({ job_id: uuid(1) })).note).toContain("Nothing has been spent on it yet");
    const finished = await profit({ job_id: uuid(2) });
    expect(finished.note).toContain("no pay rate");
    expect(finished.note).not.toContain("So far");
    await expect(profit({ job_id: uuid(3) })).rejects.toThrow(/not found/);
  });

  it("goes by the period for a repeating job, whose price is for one visit", async () => {
    db.tables.jobs = [repeating(1, 50)];
    db.tables.visits = [done("v1", 1, "2026-12-04"), done("v2", 1, "2026-12-11"), done("old", 1, "2026-10-02")];
    db.tables.time_entries = [worked("t1", 1, "2026-12-04", 60, { visit_id: "v1" }), worked("t2", 1, "2026-12-11", 60, { visit_id: "v2" }), worked("t3", 1, "2026-10-02", 600, { visit_id: "old" })];
    const result = await profit({ job_id: uuid(1) });
    expect(result.job).toMatchObject({ visits: 2, revenue: 100, labor: 60, profit: 40, margin_percent: 40, revenue_per_hour: 50, profit_per_hour: 20, work_minutes_per_visit: 60 });
    expect((await profit({ job_id: uuid(1), from: "2026-08-01", to: "2026-08-31" })).note).toContain("longer range");
  });
});

describe("job_profit for jobs still going", () => {
  it("lists only the ones something was spent on, worst first, and counts the rest apart", async () => {
    db.tables.jobs = [oneOff(1, 1000, 200), oneOff(2, 1000, 900), oneOff(3, 1000, 100), oneOff(4, 500, 0, { status: "completed" }), repeating(5, 50)];
    db.tables.expenses = [1, 2].map((n) => ({ ...COMPANY, id: `e${n}`, job_id: uuid(n), amount: 200, in_line_costs: false }));
    const result = await profit({ show: "open" });
    expect(result.jobs.map((j: Row) => [j.number, j.margin_percent])).toEqual([[2, -10], [1, 60]]);
    expect(result).toMatchObject({ total: 2, next_offset: null, open_jobs: 3, nothing_spent_yet: 1, revenue: 2000, profit_so_far: 500 });
    expect(result.note).toContain("so far");
    const losing = await profit({ show: "open", below_margin: 0 });
    expect(losing.jobs.map((j: Row) => j.number)).toEqual([2]);
    expect(losing).toMatchObject({ total: 1, under_margin: { percent: 0, revenue: 1000, profit: -100 }, revenue: 2000 });
  });
});

describe("job_profit for repeating jobs", () => {
  it("sets each period's visits against what was logged in it, by job and by client", async () => {
    db.tables.jobs = [
      repeating(1, 60, { lines: [{ quantity: 1, unit_price: 60, unit_cost: 5, unit_labor_cost: 0, unit: "ea", service_id: null }] }),
      repeating(2, 40),
      repeating(3, 100, { client: { id: "client-1", display_name: "Client 1" } }),
      oneOff(4, 5000, 0),
    ];
    db.tables.visits = [done("a1", 1, "2026-12-03"), done("a2", 1, "2026-12-10", { price: 90 }), done("b1", 2, "2026-12-03"), done("c1", 3, "2026-12-03"), done("d1", 4, "2026-12-03")];
    db.tables.time_entries = [worked("t1", 1, "2026-12-03", 60, { visit_id: "a1" }), worked("t2", 1, "2026-12-10", 60, { visit_id: "a2" }), worked("t3", 2, "2026-12-03", 90, { visit_id: "b1" }), worked("t4", 1, "2026-11-03", 900, { visit_id: "old" })];
    db.tables.expenses = [{ ...COMPANY, id: "e1", job_id: uuid(1), amount: 20, in_line_costs: false, incurred_on: "2026-12-05" }, { ...COMPANY, id: "e2", job_id: uuid(1), amount: 500, in_line_costs: false, incurred_on: "2026-11-05" }];
    db.tables.visit_extras = [{ id: "x1", job_id: uuid(1), visit_id: "a1", name: "Mulch", quantity: 1, unit: "ea", unit_price: 50, unit_cost: 10, unit_labor_cost: null, invoice_id: null }, { id: "x2", job_id: uuid(1), visit_id: "old", name: "Mulch", quantity: 1, unit: "ea", unit_price: 500, unit_cost: 10, unit_labor_cost: null, invoice_id: null }];
    const result = await profit({ show: "repeating" });
    // $40 for an hour and a half at $30 an hour loses money; the one-off job isn't one of these.
    expect(result.jobs.map((j: Row) => [j.number, j.profit])).toEqual([[2, -5], [1, 100], [3, 100]]);
    // $60 a visit, one at its own $90, $50 of extra work; two visits' materials and the extra's.
    expect(result.jobs[1]).toMatchObject({ visits: 2, revenue: 200, labor: 60, materials: 20, expenses: 20, hours: 2, revenue_per_hour: 100, visits_without_time: 0 });
    expect(result.jobs[2]).toMatchObject({ visits_without_time: 1, revenue_per_hour: null });
    expect(result.note).toContain("1 finished visits have no time logged");
    const clients = await profit({ show: "repeating", by: "client" });
    expect(clients.clients.map((c: Row) => [c.client_id, c.jobs, c.profit])).toEqual([["client-2", 1, -5], ["client-1", 2, 200]]);
    expect((await profit({ show: "repeating", below_margin: 0 })).jobs).toHaveLength(1);
    // The database gives visits' own prices to those who see invoices alone.
    db.rpc.visit_prices = () => [];
    expect((await profit({ show: "repeating" }, ctx("office", ["reports", "job_costs"]))).note).toContain("job's usual price");
    expect(result.note).not.toContain("job's usual price");
  });

  it("shares a monthly price over the month's visits, and leaves out a fixed price nobody can place", async () => {
    const fixed = { billing_mode: "fixed_schedule", pricing: "fixed" };
    db.tables.jobs = [repeating(1, 200, { ...fixed, invoice_schedule: "monthly" }), repeating(2, 900, { ...fixed, invoice_schedule: "as_needed" })];
    db.tables.visits = [
      done("a1", 1, "2026-12-03"), done("a2", 1, "2026-12-10"),
      { ...done("a3", 1, "2026-12-24"), status: "scheduled", completed_at: null }, { ...done("a4", 1, "2026-12-31"), status: "scheduled", completed_at: null }, { ...done("a5", 1, "2026-12-17"), status: "cancelled", completed_at: null },
      done("b1", 2, "2026-12-03"),
    ];
    const result = await profit({ show: "repeating" });
    expect(result.jobs.map((j: Row) => [j.number, j.revenue])).toEqual([[1, 100]]);
    expect(result.note).toContain("invoiced as needed");
  });

  it("says which jobs have sub or crew pay it can't place in the period", async () => {
    db.tables.jobs = [repeating(1, 50)];
    db.tables.visits = [done("a1", 1, "2026-12-03")];
    db.rpc.job_pay_costs = () => [{ job_id: uuid(1), amount: 400, payees: 1 }];
    const result = await profit({ show: "repeating" });
    expect(result.jobs[0].pay_not_counted).toBe(true);
    expect(result.note).toContain("sub or crew pay");
  });
});

describe("job_profit's pages", () => {
  it("give every job once, following next_offset, with ties settled", async () => {
    db.tables.jobs = Array.from({ length: 250 }, (_, i) => oneOff(i + 1, 100, i % 3 ? 40 : 90));
    db.tables.expenses = db.tables.jobs.map((j) => ({ ...COMPANY, id: `e${j.number}`, job_id: j.id, amount: 1, in_line_costs: false }));
    const seen: string[] = [];
    let next: number | null = 0;
    while (next !== null) {
      const page: Row = await profit({ show: "open", limit: 100, offset: next });
      expect(page.total).toBe(250);
      seen.push(...page.jobs.map((j: Row) => j.id));
      next = page.next_offset;
    }
    expect(new Set(seen).size).toBe(250);
    expect(seen).toHaveLength(250);
  });

  it("mark a finished repeating job, whose price is only one visit's", async () => {
    db.tables.jobs = [repeating(1, 50, { ...EMBEDDED, status: "completed", updated_at: "2026-12-03T12:00:00Z" })];
    const result = await profit();
    expect(result).toMatchObject({ total: 1, total_jobs: 1, next_offset: null });
    expect(result.jobs[0].repeating).toBe(true);
    expect(result.note).toContain("show repeating");
  });
});

describe("money_report", () => {
  const client = (n: number) => ({ id: `client-${n}`, display_name: `Client ${n}` });
  const paid = (id: string, n: number, issued: string, due: string, day: string, over: Row = {}): Row => ({
    ...COMPANY, id: `p-${id}`, amount: 100, fee_amount: 3, tip_amount: 0, method: "card", received_at: `${day}T18:00:00Z`, invoice_id: id, invoice: { id, status: "paid", issued_on: issued, due_on: due, client: client(n) }, ...over,
  });

  it("says what was kept, written off, and how long clients take, slowest first", async () => {
    db.tables.payments = [
      paid("i1", 1, "2026-10-01", "2026-10-31", "2026-12-01"), paid("i2", 1, "2026-11-01", "2026-11-30", "2026-12-10"),
      paid("i3", 2, "2026-12-01", "2026-12-31", "2026-12-02"), paid("i4", 2, "2026-12-08", "2026-12-31", "2026-12-11"),
      // Paid in two: the second is the day it was done. One slow check from one client isn't a habit.
      paid("i5", 3, "2026-09-01", "2026-09-30", "2026-12-03", { id: "p-i5a" }), paid("i5", 3, "2026-09-01", "2026-09-30", "2026-12-20", { id: "p-i5b" }),
      { ...paid("i6", 2, "2026-01-01", "2026-01-31", "2026-12-04"), invoice: { id: "i6", status: "partially_paid", issued_on: "2026-01-01", due_on: null, client: client(2) } },
    ];
    db.tables.invoices = [
      { ...COMPANY, id: "w1", status: "written_off", balance_due: 250, written_off_at: "2026-12-05T12:00:00Z", issued_on: "2026-06-01" },
      { ...COMPANY, id: "w2", status: "written_off", balance_due: 999, written_off_at: "2026-08-05T12:00:00Z", issued_on: "2026-06-01" },
      { ...COMPANY, id: "o1", status: "overdue", balance_due: 80, issued_on: "2026-11-01", due_on: "2026-11-30", client: client(1) },
    ];
    const result = await money({ slow_payers: true });
    expect(result).toMatchObject({ collected: 700, card_fees: 21, kept_after_fees: 679, written_off: 250 });
    expect(result.days_to_pay).toEqual({ invoices_paid: 5, usual: 39, average: 42.8, paid_late: 3 });
    expect(result.slow_payers).toEqual([
      { client_id: "client-1", client: "Client 1", invoices_paid: 2, average_days: 50, longest_days: 61, paid_late: 2, owes_now: 80 },
      { client_id: "client-2", client: "Client 2", invoices_paid: 2, average_days: 2, longest_days: 3, paid_late: 0, owes_now: 0 },
    ]);
    expect(await money()).not.toHaveProperty("slow_payers");
  });

  it("doesn't call an invoice finished in a past period when the rest came later", async () => {
    db.tables.payments = [paid("i1", 1, "2026-11-01", "2026-11-30", "2026-11-05", { id: "a" }), paid("i1", 1, "2026-11-01", "2026-11-30", "2026-12-20", { id: "b" }), paid("i2", 1, "2026-11-01", "2026-11-30", "2026-11-11")];
    expect((await money({ range: "last_month" })).days_to_pay).toMatchObject({ invoices_paid: 1, usual: 10 });
  });
});
