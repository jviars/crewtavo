/**
 * What Tavo and connected assistants find out about jobs (assistant-tools/jobs.ts): a job found by
 * its number, its client or its street however it's written; what's ready to invoice by the
 * Invoices page's rules, with what each would bill; and a job in full, with what each role sees.
 */
import { LEVEL_PERMISSIONS, type Role } from "@crewtavo/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../src/assistant-tools/index";
import { jobMatches, jobTools } from "../src/assistant-tools/jobs";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [CREW, OTHER_CREW] = [id(901), id(902)];
let db: MemoryDb;

/** The memory client, with the two things these reads also use: or() on a visit's state or day, and a function's answer picked from like a table. */
function client() {
  const capped = cappedClient(() => db);
  return {
    ...capped,
    from: (table: string) => {
      const query = capped.from(table);
      query.or = (text: string) => {
        const [, day] = /^status\.eq\.completed,scheduled_on\.lt\.(.+)$/.exec(text)!;
        return query.in("id", db.tables[table]!.filter((v) => v.status === "completed" || v.scheduled_on < day!).map((v) => v.id));
      };
      return query;
    },
    rpc: (fn: string, args: Row = {}) => {
      const answer = capped.rpc(fn, args);
      answer.select = () => answer;
      answer.order = () => answer;
      return answer;
    },
  };
}
const ctx = (role: Role = "owner", access: unknown = null) => ({ db: client(), env: {}, userId: "me", companyId: "co1", timezone: "America/New_York", role, permissions: LEVEL_PERMISSIONS[role], access }) as never;
const list = (input: Row, role: Role = "owner") => jobTools.list_jobs.run(ctx(role), jobTools.list_jobs.input.parse(input)) as Promise<Row>;
const get = (n: number, role: Role = "owner") => jobTools.get_job.run(ctx(role), { job_id: id(n) }) as Promise<Row>;

const job = (n: number, over: Row = {}): Row => ({
  id: id(n), company_id: "co1", number: n, title: "Mowing", kind: "recurring", status: "active", job_state: "upcoming", billing_mode: "per_visit", pricing: "per_visit", invoice_schedule: "after_visit", invoice_day: null,
  recurrence_rule: null, default_crew_id: CREW, client_id: "c1", created_at: `2026-11-01T00:00:${String(n % 60).padStart(2, "0")}Z`, autopay: false, po_number: null, permit_number: null, warranty_until: null, retainage_pct: 0,
  client: { id: "c1", display_name: "Grace Whitaker", company_name: null, email: "grace@example.com" }, property: { id: "p1", line1: "14 Oak St", city: "Rocky Mount" }, financials: { contract_total: 0 }, ...over,
});
const visit = (n: number, jobId: number, over: Row = {}): Row => ({ id: id(n), company_id: "co1", job_id: id(jobId), kind: "job", title: "Mowing", status: "completed", scheduled_on: "2026-12-01", completed_at: "2026-12-01T20:30:00Z", completed_by: null, invoice_id: null, notes: null, crew: { name: "Mowing crew" }, assignees: [], ...over });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-22T15:00:00Z"), toFake: ["Date"] });
  db = memoryDb({ jobs: [], visits: [], job_line_items: [], visit_extras: [], invoices: [], autopay_charges: [], due_invoices: [], quotes: [], job_installments: [], attachments: [], profiles: [] });
  db.rpc.jobs_with_visits_to_invoice = (_a, world) => world.tables.jobs!.filter((j) => j.status === "active" && j.billing_mode === "per_visit" && world.tables.visits!.some((v) => v.job_id === j.id && v.status === "completed" && !v.invoice_id));
  db.rpc.visit_prices = ({ p_visits }) => p_visits.map((v: string) => ({ id: v, price: null, price_note: null }));
  db.rpc.job_scope = () => [];
});

describe("finding a job", () => {
  const found = { number: 1042, title: "Fence repair", client: { display_name: "José García", company_name: "Oak Hill O'Brien LLC" }, property: { line1: "14 N. Oak St.", city: "Rocky Mount" } };
  it.each(["1042", "#1042", "14 oak street", "14 North Oak", "garcia fence", "Garcia's fence", "OBrien", "O'Brien", "rocky mount"])("finds it by %s", (words) => expect(jobMatches(words, found)).toBe(true));
  it.each(["104", "42", "1 oak", "garcia mowing", "15 oak street"])("doesn't find it by %s", (words) => expect(jobMatches(words, found)).toBe(false));

  it("looks through every job the other filters leave, a page at a time, and says how many there are", async () => {
    db.tables.jobs = Array.from({ length: 1205 }, (_, i) => job(i + 1, { property: { id: "p", line1: i % 400 === 3 ? "14 Oak St" : "9 Elm Rd", city: null }, default_crew_id: i % 2 ? CREW : OTHER_CREW }));
    const first = await list({ query: "14 Oak Street", limit: 2 });
    expect(first.total).toBe(4);
    expect(first.jobs).toHaveLength(2);
    expect(first.next_offset).toBe(2);
    const rest = await list({ query: "14 Oak Street", limit: 2, offset: 2 });
    expect(rest.next_offset).toBeNull();
    expect(new Set([...first.jobs, ...rest.jobs].map((j: Row) => j.number)).size).toBe(4);
    expect((await list({ crew_id: OTHER_CREW })).total).toBe(603);
    expect((await list({ crew_id: OTHER_CREW, query: "14 oak" })).total).toBe(0);
  });

  it("says a finished job may be the one when no active one matches", async () => {
    db.tables.jobs = [job(7, { status: "completed", job_state: "completed" })];
    expect(await list({ query: "whitaker" })).toMatchObject({ total: 0, note: expect.stringContaining('status "all"') });
    expect((await list({ query: "whitaker", status: "all" })).total).toBe(1);
  });

  it("gives a late job the day it's been late since, and other jobs nothing new", async () => {
    db.tables.jobs = [job(1, { job_state: "late" }), job(2)];
    db.tables.visits = [visit(11, 1, { status: "scheduled", scheduled_on: "2026-12-15" }), visit(12, 1, { status: "in_progress", scheduled_on: "2026-12-08" }), visit(13, 1, { scheduled_on: "2026-11-01" }), visit(14, 2, { status: "scheduled", scheduled_on: "2026-12-30" })];
    const { jobs } = await list({});
    expect(jobs.map((j: Row) => [j.number, j.late_since])).toEqual([[2, undefined], [1, "2026-12-08"]]);
  });
});

describe("what's ready to invoice", () => {
  beforeEach(() => {
    db.tables.jobs = [
      job(1, { kind: "one_off", status: "requires_invoicing", billing_mode: "on_completion", pricing: null, financials: { contract_total: 1000 }, client: { display_name: "Lee", company_name: null, email: null } }),
      job(2),
      job(3, { billing_mode: "fixed_schedule", pricing: "fixed", financials: { contract_total: 200 } }),
      job(4, { billing_mode: "fixed_schedule", pricing: "per_visit" }),
      job(5),
      job(6),
    ];
    db.tables.visits = [
      visit(11, 1, { scheduled_on: "2026-11-20" }),
      visit(21, 2), visit(22, 2, { scheduled_on: "2026-12-08" }), visit(23, 2, { invoice_id: "i1" }), visit(24, 2, { status: "scheduled" }),
      visit(41, 4, { scheduled_on: "2026-11-05" }), visit(42, 4, { scheduled_on: "2026-12-05" }),
      visit(51, 5),
    ];
    db.tables.job_line_items = [
      { id: "l1", job_id: id(2), quantity: 1, unit_price: 45.5, discount_billing: null }, { id: "l2", job_id: id(2), quantity: 1, unit_price: -5, discount_billing: "every_visit" }, { id: "l3", job_id: id(2), quantity: 1, unit_price: -20, discount_billing: "once" },
      { id: "l4", job_id: id(4), quantity: 2, unit_price: 30, discount_billing: null },
    ];
    db.tables.visit_extras = [{ id: "e1", job_id: id(2), visit_id: id(22), quantity: 3, unit_price: 10, invoice_id: null }, { id: "e2", job_id: id(2), visit_id: id(24), quantity: 1, unit_price: 99, invoice_id: null }];
    db.tables.invoices = [{ id: "i9", job_id: id(1), kind: "deposit", status: "paid", subtotal: 300 }, { id: "i8", job_id: id(1), kind: "progress", status: "void", subtotal: 100 }];
    db.tables.autopay_charges = [{ id: "a1", company_id: "co1", job_id: id(5), status: "waiting", invoice_id: null }];
    db.tables.due_invoices = [
      { id: "d1", company_id: "co1", job_id: id(3), month: "2026-10-01", period_start: "2026-10-01", period_end: "2026-10-31" }, { id: "d2", company_id: "co1", job_id: id(3), month: "2026-11-01", period_start: "2026-11-01", period_end: "2026-11-30" },
      { id: "d3", company_id: "co1", job_id: id(4), month: "2026-11-01", period_start: "2026-11-01", period_end: "2026-11-30" },
    ];
    db.rpc.visit_prices = ({ p_visits }) => p_visits.map((v: string) => ({ id: v, price: v === id(21) ? 120 : null, price_note: null }));
  });

  it("lists what the Invoices page does, with what each would bill, and leaves autopay's own to it", async () => {
    const ready = await list({ status: "ready_to_invoice" });
    expect(ready.jobs.map((j: Row) => [j.number, j.why, j.visits, j.oldest_work, j.amount])).toEqual([
      // The price less the deposit already billed; a voided invoice billed nothing.
      [1, "The work is finished", 1, "2026-11-20", 700],
      // One visit with its own price, one at the job's lines with every visit's discount, and that visit's extra work.
      [2, "Finished visits not invoiced", 2, "2026-12-01", 120 + 40.5 + 30],
      [3, "Due for 2026-10, 2026-11", 0, null, 400],
      // November's visit only: December's waits for its own month.
      [4, "Due for 2026-11", 1, "2026-11-05", 60],
    ]);
    expect(ready).toMatchObject({ total: 4, amount_total: 1350.5, next_offset: null, left_out: expect.stringContaining("1 more is billed") });
    expect(ready.jobs[0].client_has_email).toBe(false);
    expect(ready.jobs[1].note).toMatch(/one-time promo/);
  });

  it("pages and narrows, with the total of all that match", async () => {
    expect(await list({ status: "ready_to_invoice", limit: 1, offset: 1 })).toMatchObject({ total: 4, amount_total: 1350.5, next_offset: 2, jobs: [{ number: 2 }] });
    expect(await list({ status: "ready_to_invoice", query: "lee" })).toMatchObject({ total: 1, amount_total: 700 });
    expect(await list({ status: "ready_to_invoice", kind: "one_off" })).toMatchObject({ total: 1 });
  });

  it("is only for those who see invoices; the rest of list_jobs is as it was", async () => {
    for (const role of ["estimator", "crew_lead", "field_crew"] as const) {
      await expect(list({ status: "ready_to_invoice" }, role)).rejects.toThrow(/role/);
      expect((await list({}, role)).total).toBe(5);
    }
  });
});

describe("a job in full", () => {
  beforeEach(() => {
    db.tables.jobs = [job(1, { po_number: "PO-88", permit_number: "B-12", warranty_until: "2028-12-01", retainage_pct: 10, autopay: true })];
    db.tables.job_line_items = [{ id: "l1", job_id: id(1), name: "Mow", quantity: 1, unit: "ea", unit_price: 45, sort: 1 }];
    db.rpc.job_scope = () => [{ id: "l1", name: "Mow", description: "Front and back", quantity: 1, unit: "ea", sort: 1 }];
    db.tables.visits = [
      ...Array.from({ length: 12 }, (_, i) => visit(100 + i, 1, { scheduled_on: `2026-11-${String(i + 1).padStart(2, "0")}` })),
      visit(120, 1, { scheduled_on: "2026-12-15", notes: "Gate was locked", completed_by: "u1", completed_at: "2026-12-15T20:30:00Z", assignees: [{ user_id: "u1" }, { user_id: "u2" }] }),
      visit(121, 1, { scheduled_on: "2026-12-20", status: "scheduled", completed_at: null }),
      visit(122, 1, { scheduled_on: "2026-12-29", status: "scheduled", completed_at: null }),
    ];
    db.tables.profiles = [{ user_id: "u1", full_name: "Ana Ruiz", email: "ana@example.com" }];
    db.tables.attachments = [{ id: "a1", owner_type: "visit", owner_id: id(120), content_type: "image/jpeg" }, { id: "a2", owner_type: "visit", owner_id: id(120), content_type: "application/pdf" }];
    db.tables.quotes = [{ id: "q1", number: 9, title: "Add edging", status: "converted", total: 80, change_order_for: id(1) }];
    db.tables.job_installments = [
      { id: "s1", job_id: id(1), position: 1, count: 2, due: "approval", due_on: null, amount: 500, problem: null, invoice: { id: "i1", number: 31, status: "paid" } },
      { id: "s2", job_id: id(1), position: 2, count: 2, due: "date", due_on: "2027-01-15", amount: 500, problem: null, invoice: null },
    ];
  });

  it("has its papers, its last ten visits with who went and what they wrote, its change orders and its payments", async () => {
    const full = await get(1);
    expect(full.job).toMatchObject({ po_number: "PO-88", permit_number: "B-12", warranty_until: "2028-12-01", retainage_pct: 10, autopay: true });
    expect(full.past_visits).toBe(14);
    expect(full.last_visits).toHaveLength(10);
    // Never finished, and its day has gone by: neither a visit to come nor left out.
    expect(full.last_visits[0]).toMatchObject({ scheduled_on: "2026-12-20", status: "scheduled", finished: null });
    expect(full.last_visits[1]).toMatchObject({ scheduled_on: "2026-12-15", notes: "Gate was locked", finished: "2026-12-15 15:30", finished_by: "Ana Ruiz", people: ["Ana Ruiz", "Former team member"], crew: "Mowing crew", photos: 1 });
    expect(full.last_visits[2].people).toBeUndefined();
    expect(full.next_visits.map((v: Row) => v.scheduled_on)).toEqual(["2026-12-29"]);
    expect(full.change_orders).toEqual([{ id: "q1", number: 9, title: "Add edging", status: "approved", total: 80, change_order_for: id(1) }]);
    expect(full.payment_schedule).toMatchObject([{ payment: "Payment 1 of 2", state: "On invoice #31 (paid)", amount: 500 }, { payment: "Payment 2 of 2", due: "On 2027-01-15", state: "Not invoiced yet" }]);
    expect(full.not_shown).toBeUndefined();
    db.tables.invoices = [{ id: "i2", job_id: id(1), kind: "standard", status: "sent", number: 40 }];
    expect((await get(1)).payment_schedule[1].state).toBe("On the final invoice #40");
  });

  it("gives an estimator the prices and change orders, and says what isn't shown", async () => {
    const full = await get(1, "estimator");
    expect(full.lines[0].unit_price).toBe(45);
    expect(full.change_orders).toHaveLength(1);
    expect(full.job).not.toHaveProperty("autopay");
    expect(full).not.toHaveProperty("payment_schedule");
    expect(full.not_shown).toMatch(/payment schedule or autopay/);
  });

  it.each(["crew_lead", "field_crew"] as const)("gives a %s the work itself without prices", async (role) => {
    const full = await get(1, role);
    expect(full.lines).toEqual([{ name: "Mow", description: "Front and back", quantity: 1, unit: "ea" }]);
    expect(JSON.stringify(full)).not.toMatch(/unit_price|"total"|"amount"/);
    expect(full.not_shown).toMatch(/prices and extra work, change orders/);
    expect(full.last_visits[1].notes).toBe("Gate was locked");
    expect(db.rpcs).toContainEqual({ fn: "job_scope", args: { p_job: id(1) } });
  });
});

describe("a job's PO, permit, warranty and retainage", () => {
  const update = (input: Row, access: unknown = null) => jobTools.update_job.run(ctx("owner", access), jobTools.update_job.input.parse({ job_id: id(1), ...input }));
  beforeEach(() => void (db.tables.jobs = [job(1, { kind: "one_off", po_number: "OLD", retainage_pct: 0 })]));

  it("saves them, and an emptied one is taken off", async () => {
    await update({ purchase_order: "", permit_number: "B-12", warranty_until: "2028-12-01", retainage_percent: 5 });
    expect(db.tables.jobs![0]).toMatchObject({ po_number: null, permit_number: "B-12", warranty_until: "2028-12-01", retainage_pct: 5 });
  });

  it("needs the Prices area for retainage only", async () => {
    const noMoney = { level: "full_no_money", areas: [] };
    await expect(update({ retainage_percent: 5 }, noMoney)).rejects.toThrow(/money/);
    await update({ purchase_order: "PO-9" }, noMoney);
    expect(db.tables.jobs![0]).toMatchObject({ po_number: "PO-9", retainage_pct: 0 });
  });
});
