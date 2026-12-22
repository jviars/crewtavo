/**
 * Tavo's look at money coming in (assistant-tools/expenses.ts list_payments): payments and refunds
 * by the business's own days, deposits with what's in them, automatic charges in the order they need
 * someone, who has no card, and nobody but the office with Invoices.
 */
import { LEVEL_PERMISSIONS, type Role } from "@crewtavo/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expenseTools } from "../src/assistant-tools/expenses";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ANN, BOB, INVOICE] = [id(1), id(2), id(3)];
let db: MemoryDb;
const ctx = (role: Role = "owner", permissions: readonly string[] = LEVEL_PERMISSIONS[role]) =>
  ({ db: cappedClient(() => db), env: {}, userId: id(9), companyId: "co1", timezone: "America/New_York", country: "US", role, permissions, access: null, origin: "", assistants: { enabled: true, read_only: false } }) as never;
const list = async (args: Row, c = ctx()) => (await expenseTools.list_payments.run(c, expenseTools.list_payments.input.parse(args))) as Row;

const payment = (n: number, over: Row = {}): Row => ({ id: id(100 + n), company_id: "co1", client_id: ANN, invoice_id: INVOICE, amount: 100, tip_amount: 0, fee_amount: 0, method: "check", received_at: "2026-12-18T17:00:00Z", notes: null, payout_id: null, client: { id: ANN, display_name: "Ann" }, invoice: { id: INVOICE, number: 7 }, ...over });
const charge = (n: number, status: string, over: Row = {}): Row => ({ id: id(200 + n), company_id: "co1", client_id: ANN, invoice_id: INVOICE, status, due_at: "2026-12-20T05:00:00Z", last_error: null, charged_amount: null, charged_at: null, invoice: { id: INVOICE, number: 7, balance_due: 60 }, client: { id: ANN, display_name: "Ann" }, job: null, ...over });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T15:00:00Z") });
  db = memoryDb({ payments: [], payouts: [], autopay_charges: [], autopay_authorizations: [], client_payment_methods: [], clients: [] });
  db.rpc.company_settings = () => ({ autopay: { enabled: true } });
});
afterEach(() => vi.useRealTimers());

describe("list_payments", () => {
  it("is only for the office with Invoices", async () => {
    for (const c of [ctx("estimator"), ctx("crew_lead"), ctx("field_crew"), ctx("office", ["job_costs"])]) {
      for (const show of ["received", "deposits", "autopay", "no_card"]) await expect(list({ show }, c)).rejects.toThrow(/Your role/);
    }
    expect(await list({}, ctx("office", ["invoices"]))).toMatchObject({ total: 0, payments: [] });
  });

  it("adds up what came in by the business's own days, with refunds and tips apart", async () => {
    db.tables.payments = [
      // 11 PM on Dec 18 in New York is Dec 19 in UTC.
      payment(1, { received_at: "2026-12-19T04:00:00Z", notes: "Check 1042" }),
      payment(2, { method: "card", amount: 50, tip_amount: 5, fee_amount: 1.75 }),
      payment(3, { method: "card", amount: -20, notes: "Refunded in Stripe" }),
      payment(4, { received_at: "2026-12-17T12:00:00Z" }),
    ];
    const day = await list({ from: "2026-12-18", to: "2026-12-18" });
    expect(day.totals).toEqual({ received: 150, payments: 2, refunded: 20, refunds: 1, received_less_refunds: 130, tips_on_top: 5, card_fees: 1.75, by_method: [{ method: "check", amount: 100, payments: 1 }, { method: "card", amount: 50, payments: 1 }] });
    expect(day.payments[0]).toEqual({ payment_id: id(101), date: "2026-12-18", client: { id: ANN, display_name: "Ann" }, invoice: { id: INVOICE, number: 7 }, amount: 100, method: "check", notes: "Check 1042" });
    expect(await list({ method: "check" })).toMatchObject({ from: "2026-12-01", total: 2 });
  });

  it("looks at one client from the start, and pages without losing any", async () => {
    db.tables.payments = [...Array.from({ length: 1100 }, (_, i) => payment(i, { received_at: "2026-02-03T12:00:00Z", amount: 1 })), payment(5000, { client_id: BOB })];
    const first = await list({ client_id: ANN, limit: 100 });
    expect(first).toMatchObject({ from: null, total: 1100, next_offset: 100, totals: { received: 1100 } });
    expect(await list({ client_id: ANN, limit: 100, offset: 1000 })).toMatchObject({ next_offset: null, totals: { received: 1100 } });
  });

  it("shows deposits by the page's words, and what's in one when it's looked at by its day", async () => {
    const payout = (n: number, over: Row): Row => ({ id: id(300 + n), company_id: "co1", amount: 97, gross_amount: 100, fee_amount: 3, status: "paid", arrival_on: "2026-12-15", failure_message: null, ...over });
    db.tables.payouts = [payout(1, {}), payout(2, { status: "in_transit", arrival_on: "2026-12-24" }), payout(3, { status: "failed", arrival_on: "2026-12-10", failure_message: "Account closed" }), payout(4, { status: "pending", arrival_on: "2026-12-26" }), payout(5, { arrival_on: "2026-10-01" })];
    db.tables.payments = [payment(1, { payout_id: id(301), method: "card", tip_amount: 10, fee_amount: 3 })];
    const recent = await list({ show: "deposits" });
    expect(recent).toMatchObject({ from: "2026-11-22", total: 4, totals: { deposited: 97, deposits: 1, on_the_way: 194, next_on_the_way: "2026-12-24" }, note: expect.stringContaining("one day") });
    expect(recent.deposits.map((d: Row) => [d.status, d.payment_count])).toEqual([["Pending", 0], ["On the way", 0], ["Deposited", 1], ["Failed", 0]]);
    expect(recent.deposits[3].why_it_failed).toBe("Account closed");
    const one = await list({ show: "deposits", from: "2026-12-15", to: "2026-12-15" });
    expect(one.deposits[0].payments).toEqual([{ client: "Ann", invoice: 7, date: "2026-12-18", amount: 110, fee: 3, method: "card" }]);
    await expect(list({ show: "deposits", client_id: ANN })).rejects.toThrow(/looked up by day/);
  });

  it("lists automatic charges with what needs someone first, and the paid ones of the last 30 days", async () => {
    db.tables.autopay_charges = [
      charge(1, "paid", { charged_amount: 80, charged_at: "2026-12-19T12:00:00Z" }), charge(2, "paid", { charged_amount: 1, charged_at: "2026-09-19T12:00:00Z" }),
      charge(3, "waiting", { due_at: "2026-12-23T05:00:00Z" }), charge(4, "waiting", { invoice_id: null, invoice: null, job: { id: id(8), number: 12, title: "Lee yard" }, due_at: "2026-12-29T17:00:00Z" }),
      charge(5, "needs_approval"), charge(6, "failed", { last_error: "The card was declined" }), charge(7, "called_off"),
    ];
    const all = await list({ show: "autopay" });
    expect(all.autopay_is_on).toBe(true);
    expect(all.totals).toEqual([
      { status: "Failed", charges: 1, amount: 60 }, { status: "Needs your OK", charges: 1, amount: 60 },
      { status: "Waiting", charges: 2, amount: 60, not_billed_yet: 1 }, { status: "Paid", charges: 1, amount: 80 },
    ]);
    expect(all.charges[0]).toMatchObject({ status: "Failed", why: "The card was declined", amount: 60 });
    expect(all.charges[2]).toMatchObject({ goes: "tonight" });
    expect(all.charges[3]).toMatchObject({ amount: null, goes: "on Dec 29", job: { number: 12 } });
    expect(all.charges[4]).toMatchObject({ status: "Paid", charged_on: "2026-12-19", amount: 80 });
  });

  it("says how one client's card stands: only the one they agreed to counts", async () => {
    db.tables.client_payment_methods = [{ id: "m1", company_id: "co1", type: "card", brand: "visa", last4: "4242", exp_month: 8, exp_year: 2028, status: "active" }];
    expect((await list({ show: "autopay", client_id: ANN })).client).toEqual({ autopay: expect.stringContaining("Not on autopay") });
    const agreed = { id: "g1", company_id: "co1", client_id: ANN, payment_method_id: "m1", accepted_at: "2026-10-31T16:00:00Z", paused_at: null, revoked_at: null };
    db.tables.autopay_authorizations = [agreed];
    expect((await list({ show: "autopay", client_id: ANN })).client).toEqual({ autopay: "On", card: "Visa ending 4242", card_expires: "08/28", agreed_on: "2026-10-31" });
    db.tables.client_payment_methods[0]!.status = "needs_update";
    expect((await list({ show: "autopay", client_id: ANN })).client.autopay).toMatch(/add another/);
  });

  it("lists active clients with no card that can be charged, as the Clients page counts them", async () => {
    const client = (n: number, name: string, status = "active") => ({ id: id(n), company_id: "co1", display_name: name, email: null, phone: null, status });
    db.tables.clients = [client(1, "Ann"), client(2, "Bob"), client(3, "Cy"), client(4, "Dee"), client(5, "Eve", "lead")];
    const agreed = (n: number, status: string, revoked_at: string | null = null) => ({ id: `g${n}`, company_id: "co1", client_id: id(n), revoked_at, method: { status } });
    db.tables.autopay_authorizations = [agreed(1, "active"), agreed(2, "needs_update"), agreed(3, "active", "2026-12-01T00:00:00Z")];
    expect(await list({ show: "no_card" })).toMatchObject({ active_clients: 4, with_a_card: 1, total: 3, clients: [{ display_name: "Bob" }, { display_name: "Cy" }, { display_name: "Dee" }] });
  });
});
