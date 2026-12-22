/**
 * What the assistant's invoice tools (assistant-tools/invoices.ts) change on an invoice's own page
 * (a draft's dates, discount and words, marked sent, moved back), which payment or month of a job
 * they bill, the logged work that goes with it, and what the lists say.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { invoiceTools } from "../src/assistant-tools/invoices";
import type { ToolContext } from "../src/assistant-tools/tool";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryClient, memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

installSpanish();

const id = (n: string) => `00000000-0000-4000-8000-0000000000${n}`;
const CO = id("a1");
const [INVOICE, MADE, JOB, LABOR, MULCH] = ["c1", "c9", "b1", "d1", "d2"].map(id) as [string, string, string, string, string];

let db: MemoryDb;
const invoiceRow = (over: Row = {}): Row => ({
  id: INVOICE, company_id: CO, number: 21, kind: "standard", status: "draft", subject: null, notes: null, issued_on: "2026-12-20", due_on: "2027-01-03", total: 500, balance_due: 500, discount_amount: 0,
  tax_rate: 0.07, promo_code_id: null, client: { id: id("e1"), display_name: "Pat Lee", tax_exempt: false }, lines: [{ id: "line" }], payments: [], stripe: [], sent_at: null, created_at: "2026-12-20T12:00:00Z", ...over,
});
const ctx = (over: Row = {}) => ({ db: memoryClient(() => db), env: {}, companyId: CO, timezone: "America/New_York", country: "US", role: "owner", permissions: ["invoices"], access: null, origin: "https://app.example", ...over }) as unknown as ToolContext;
const run = (tool: keyof typeof invoiceTools, args: Row, c = ctx()) => (invoiceTools[tool].run as (c: ToolContext, a: unknown) => Promise<Row>)(c, invoiceTools[tool].input.parse(args));
const card = (tool: "update_invoice" | "invoice_job", args: Row) => (invoiceTools[tool].pin as (c: ToolContext, a: unknown) => Promise<Row>)(ctx(), invoiceTools[tool].input.parse(args));
const invoice = () => db.tables.invoices!.find((i) => i.id === INVOICE)!;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-22T15:00:00Z"), toFake: ["Date"] });
  db = memoryDb({ invoices: [invoiceRow()] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("update_invoice on a draft", () => {
  it("changes its dates, discount, tax, subject and message in one write", async () => {
    const saved = await run("update_invoice", { invoice_id: INVOICE, due_on: "2027-01-15", issued_on: "2026-12-22", discount_amount: 50, sales_tax_percent: 8.25, subject: "Drain", message: "Thank you" });
    expect(invoice()).toMatchObject({ due_on: "2027-01-15", issued_on: "2026-12-22", discount_amount: 50, tax_rate: 0.0825, subject: "Drain", notes: "Thank you", status: "draft" });
    expect(saved).toMatchObject({ saved: true, invoice: { id: INVOICE, due_on: "2027-01-15" } });
  });

  it("makes it due on receipt with no due date", async () => {
    await run("update_invoice", { invoice_id: INVOICE, due_on: null });
    expect(invoice().due_on).toBeNull();
  });

  it.each([
    ["a due date before it's issued", {}, { due_on: "2026-12-01" }, "before it's issued"],
    ["a discount a promo code sets", { promo_code_id: "promo" }, { discount_amount: 50 }, "promo code"],
    ["tax for an exempt client", { client: { tax_exempt: true } }, { sales_tax_percent: 7 }, "tax exempt"],
    ["a due date on one that was sent", { status: "sent" }, { due_on: "2027-01-30" }, "was sent already"],
    ["a message on a void one", { status: "void" }, { message: "Hi" }, "is void"],
    ["marking one with no lines sent", { lines: [] }, { status: "sent" }, "Add at least one line"],
    ["marking one sent again", { status: "overdue" }, { status: "sent" }, "sent already"],
    ["back to draft with a payment on it", { status: "partially_paid", payments: [{ id: "p" }] }, { status: "draft" }, "has payments"],
    ["back to draft when Stripe made it", { status: "sent", stripe: [{ origin: "stripe", status: "open", detached_at: null }] }, { status: "draft" }, "made in Stripe"],
    ["back to draft while the bank pays", { status: "sent", stripe: [{ origin: "crewtavo", status: "processing", detached_at: null }] }, { status: "draft" }, "on its way"],
    ["back to draft once written off", { status: "written_off" }, { status: "draft" }, "Undo that first"],
  ])("refuses %s, on the card and after, and saves nothing", async (_, now, change, why) => {
    db.tables.invoices = [invoiceRow(now)];
    // Something else that could be saved goes with it, and isn't.
    await expect(card("update_invoice", { invoice_id: INVOICE, no_late_fee: true, ...change })).rejects.toThrow(why);
    await expect(run("update_invoice", { invoice_id: INVOICE, no_late_fee: true, ...change })).rejects.toThrow(why);
    expect(invoice()).toEqual(invoiceRow(now));
  });

  it("marks it sent, and takes it back to change it", async () => {
    await run("update_invoice", { invoice_id: INVOICE, status: "sent" });
    expect(invoice().status).toBe("sent");
    db.tables.invoices![0]!.sent_at = "2026-12-22T15:00:00Z";
    await run("update_invoice", { invoice_id: INVOICE, status: "draft", due_on: "2027-01-30" });
    expect(invoice()).toMatchObject({ status: "draft", sent_at: null, due_on: "2027-01-30" });
  });

  it("doesn't mark it sent while the client's card is being charged", async () => {
    db.tables.autopay_charges = [{ id: "charge", invoice_id: INVOICE, status: "charging" }];
    await expect(run("update_invoice", { invoice_id: INVOICE, status: "sent" })).rejects.toThrow("being charged automatically");
  });

  it("changes nothing when it was sent between the look and the write", async () => {
    const inner = memoryClient(() => db);
    const racing = { ...inner, from: (table: string) => {
      const builder = inner.from(table);
      const update = builder.update!;
      builder.update = (value: Row) => ((invoice().status = "sent"), update(value));
      return builder;
    } };
    await expect(run("update_invoice", { invoice_id: INVOICE, discount_amount: 50 }, ctx({ db: racing }))).rejects.toThrow("Nothing was changed");
    expect(invoice().discount_amount).toBe(0);
  });

  it("changes the message of a sent one", async () => {
    db.tables.invoices = [invoiceRow({ status: "sent" })];
    await run("update_invoice", { invoice_id: INVOICE, message: "Thanks again" });
    expect(invoice()).toMatchObject({ notes: "Thanks again", status: "sent" });
  });

  it("says in its description that marking one sent may have the client told", () => {
    expect(invoiceTools.update_invoice.description).toMatch(/automations.*may then message the client/);
  });
});

describe("invoice_job for one payment or one month", () => {
  const payment = (position: number, over: Row = {}): Row => ({ id: `payment-${position}`, company_id: CO, job_id: JOB, position, count: 3, due: "by_hand", due_on: null, amount: 1000 * position, invoice: null, ...over });
  beforeEach(() => {
    db.tables.jobs = [{ id: JOB, company_id: CO, number: 31, kind: "recurring", pricing: "fixed" }];
    db.tables.job_installments = [payment(1, { due: "approval", invoice: { number: 5, status: "paid" } }), payment(2, { due: "date", due_on: "2027-01-10", invoice: { number: 6, status: "void" } }), payment(3, { due: "work_done" })];
    db.rpc.invoice_installment = (a, world) => {
      world.tables.invoices!.push(invoiceRow({ id: MADE, number: 22, total: 2000 }));
      world.tables.job_installments!.find((p) => p.id === a.p_installment)!.invoice = { number: 22, status: "draft" };
      return MADE;
    };
    db.rpc.create_invoice_for_job = (_, world) => (world.tables.invoices!.push(invoiceRow({ id: MADE, number: 22, total: 300 })), MADE);
  });

  it("pins which payment it is to the card, and bills that one", async () => {
    // Its first is paid; the second's invoice was voided, so it's to bill again.
    expect(await card("invoice_job", { job_id: JOB, installment: "next" })).toEqual({ installment: 2, payment: "Payment 2 of 3, 2000.00. On 2027-01-10" });
    expect(await run("invoice_job", { job_id: JOB, installment: 2 })).toMatchObject({ id: MADE, payment: "Payment 2 of 3", still_to_invoice: [{ payment: "Payment 3 of 3", amount: 3000, due: "When the work is done" }] });
    expect(db.rpcs).toEqual([{ fn: "invoice_installment", args: { p_installment: "payment-2" } }]);
  });

  it("names the payment on the card in the person's language, and to the AI in English", async () => {
    const pin = (args: Row) => (invoiceTools.invoice_job.pin as (c: ToolContext, a: unknown) => Promise<Row>)(ctx({ locale: "es" }), invoiceTools.invoice_job.input.parse({ job_id: JOB, ...args }));
    expect(await pin({ installment: "next" })).toEqual({ installment: 2, payment: expect.stringMatching(/^Pago 2 de 3, 2000\.00\. El 10 .*2027$/) });
    expect(await pin({ installment: 3 })).toEqual({ installment: 3, payment: "Pago 3 de 3, 3000.00. Cuando termine el trabajo" });
    await expect(pin({ installment: 1 })).rejects.toThrow("Payment 1 of 3 is on invoice #5 already. Next is Payment 2 of 3.");
    expect(await run("invoice_job", { job_id: JOB, installment: 2 })).toMatchObject({ payment: "Payment 2 of 3", still_to_invoice: [{ payment: "Payment 3 of 3", due: "When the work is done" }] });
  });

  it.each([
    ["a payment that's invoiced", { installment: 1 }, "is on invoice #5 already. Next is Payment 2 of 3"],
    ["a payment that isn't there", { installment: 4 }, "has 3 payments"],
    ["an amount with it", { installment: "next", amount: 5 }, "leave out kind and amount"],
    ["logged work with it", { installment: "next", logged_work: true }, "Logged work goes on an invoice for a job's work"],
    ["logged work on a deposit", { kind: "deposit", amount: 5, logged_work: true }, "Logged work goes on an invoice for a job's work"],
    ["a month that isn't due", { month: "2026-09" }, "Due now: 2026-10, 2026-11"],
  ])("makes nothing for %s", async (_, args, why) => {
    db.tables.due_invoices = [{ company_id: CO, job_id: JOB, month: "2026-10-01" }, { company_id: CO, job_id: JOB, month: "2026-11-01" }];
    await expect(run("invoice_job", { job_id: JOB, ...args })).rejects.toThrow(why);
    expect(db.rpcs).toEqual([]);
  });

  it("tells an assistant from outside, which the database lets look only, where to do it", async () => {
    const inner = memoryClient(() => db);
    const outside = ctx({ db: { ...inner, rpc: async () => ({ data: null, error: { message: "cannot execute UPDATE in a read-only transaction" } }) } });
    await expect(run("invoice_job", { job_id: JOB, installment: "next" }, outside)).rejects.toThrow("Use Invoice now on the job's page");
  });

  it("bills one month the way the job's page does, by its price or its visits", async () => {
    db.tables.due_invoices = [{ company_id: CO, job_id: JOB, month: "2026-10-01" }];
    await run("invoice_job", { job_id: JOB, month: "2026-10" });
    db.tables.jobs![0]!.pricing = "per_visit";
    await run("invoice_job", { job_id: JOB, month: "2026-10" });
    expect(db.rpcs.map((r) => r.args)).toEqual([{ p_job: JOB, p_kind: "standard", p_month: "2026-10-01" }, { p_job: JOB, p_kind: "visits", p_month: "2026-10-01" }]);
  });

  it("leaves a month to autopay when it's about to charge it", async () => {
    db.tables.due_invoices = [{ company_id: CO, job_id: JOB, month: "2026-10-01" }];
    db.tables.autopay_charges = [{ id: "charge", company_id: CO, job_id: JOB, invoice_id: null, status: "waiting" }];
    await expect(run("invoice_job", { job_id: JOB, month: "2026-10" })).rejects.toThrow("charged automatically");
  });
});

describe("invoicing jobs with their logged work", () => {
  beforeEach(() => {
    db.tables.companies = [{ id: CO, timezone: "America/New_York", country: "US" }];
    db.tables.jobs = [{ id: JOB, company_id: CO, number: 31, title: "Beds", kind: "one_off", billing_mode: "on_completion", pricing: null }];
    db.tables.services = [
      { id: LABOR, company_id: CO, name: "Labor", unit: "hr", unit_price: 60, taxable: false, active: true },
      { id: MULCH, company_id: CO, name: "Mulch", unit: "yd", unit_price: 40, taxable: true, active: true },
    ];
    db.tables.time_entries = [{ id: "time", company_id: CO, job_id: JOB, user_id: "u", started_at: "2026-12-21T14:00:00Z", ended_at: "2026-12-21T16:00:00Z", category: "job", approved_at: null }];
    db.tables.job_materials = [
      { id: "m1", company_id: CO, job_id: JOB, name: "Mulch", quantity: 3, unit: "yd", service_id: MULCH, logged_at: "2026-12-21T16:00:00Z" },
      { id: "m2", company_id: CO, job_id: JOB, name: "Odd fitting", quantity: 1, unit: "ea", service_id: null, logged_at: "2026-12-21T16:00:00Z" },
    ];
    db.rpc.create_invoice_for_job = (_, world) => (world.tables.invoices!.push(invoiceRow({ id: MADE, number: 22, job_id: JOB })), MADE);
    // Only what's on an invoice for this job counts as billed.
    db.tables.invoices = [];
  });
  const added = () => (db.tables.invoice_line_items ?? []).map((l) => [l.quantity, l.unit_price, l.invoice_id]);

  it("adds the hours and priced materials, and names what had no price", async () => {
    expect(await run("invoice_job", { job_id: JOB, logged_work: true })).toMatchObject({ id: MADE, not_billed: ["Odd fitting"] });
    expect(added()).toEqual([[2, 60, MADE], [3, 40, MADE]]);
  });

  it("does the same for many jobs, and only when asked", async () => {
    expect(await run("invoice_jobs", { job_ids: [JOB], logged_work: true, rate_service_id: LABOR })).toMatchObject({ results: [{ ok: true, invoice_id: MADE, not_billed: ["Odd fitting"] }] });
    expect(added()).toHaveLength(2);
    db.tables.invoice_line_items = [];
    db.tables.invoices = [];
    await run("invoice_jobs", { job_ids: [JOB] });
    expect(added()).toEqual([]);
  });

  it.each(["invoice_job", "invoice_jobs"] as const)("%s makes nothing with a rate that isn't by the hour", async (tool) => {
    const which = tool === "invoice_job" ? { job_id: JOB } : { job_ids: [JOB] };
    await expect(run(tool, { ...which, logged_work: true, rate_service_id: MULCH })).rejects.toThrow("Mulch isn't sold by the hour");
    expect(db.rpcs).toEqual([]);
  });

  it("still gives the invoice when its logged work can't be added, so it isn't made twice", async () => {
    const inner = memoryClient(() => db);
    const failing = { ...inner, from: (table: string) => {
      const builder = inner.from(table);
      if (table === "invoice_line_items") builder.insert = () => ({ select: () => Promise.resolve({ data: null, error: { code: "22023", message: "That time is on an invoice already" } }) });
      return builder;
    } };
    expect(await run("invoice_job", { job_id: JOB, logged_work: true }, ctx({ db: failing }))).toMatchObject({ id: MADE, note: expect.stringMatching(/That time is on an invoice already.*Don't make it again/) });
  });
});

describe("looking invoices up", () => {
  const listed = (args: Row = {}) => run("list_invoices", args, ctx({ db: cappedClient(() => db) }));

  it("finds what's due in a week, the longest overdue first, and by amount", async () => {
    db.tables.invoices = [
      invoiceRow({ id: "a", status: "sent", due_on: "2026-12-29", total: 200, balance_due: 200 }),
      invoiceRow({ id: "b", status: "overdue", due_on: "2026-11-01", total: 900, balance_due: 100 }),
      invoiceRow({ id: "c", status: "overdue", due_on: "2026-12-01", total: 400, balance_due: 400 }),
      invoiceRow({ id: "d", status: "paid", due_on: "2026-12-30", total: 300, balance_due: 0 }),
    ];
    const ids = async (args: Row) => (await listed(args)).invoices.map((i: Row) => i.id);
    expect(await ids({ due_from: "2026-12-28", due_to: "2027-01-03", status: "unpaid" })).toEqual(["a"]);
    expect(await ids({ status: "overdue", sort: "due" })).toEqual(["b", "c"]);
    expect(await ids({ min_amount: 300, max_amount: 400, sort: "due" })).toEqual(["c", "d"]);
    // What they come to and what's still owed, but never for every status at once: a draft or a void one isn't money.
    expect((await listed({ status: "unpaid" })).amounts).toEqual({ total: 1500, owed: 700 });
    expect((await listed({ status: "paid" })).amounts).toEqual({ total: 300, owed: 0 });
    expect(await listed()).not.toHaveProperty("amounts");
  });

  it("adds up everything that matches, past the page and the 1,000 rows one read gives", async () => {
    db.tables.invoices = Array.from({ length: 1100 }, (_, i) => invoiceRow({ id: `i${String(i).padStart(4, "0")}`, status: "sent", total: 10.1, balance_due: 5 }));
    expect(await listed({ status: "sent", limit: 10 })).toMatchObject({ total: 1100, next_offset: 10, amounts: { total: 11110, owed: 5500 } });
  });

  it("asks for the largest by what's owed only when they're unpaid, always ending in a fixed order", async () => {
    const paths: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => (paths.push(decodeURIComponent(String(input instanceof Request ? input.url : input))), Response.json([])));
    const c = ctx({ db: createClient("http://127.0.0.1:8080", "sb_publishable_test") });
    await run("list_invoices", { sort: "largest", status: "unpaid" }, c);
    await run("list_invoices", { sort: "largest" }, c);
    await run("list_invoices", { search: "1042" }, c);
    expect(paths[0]).toContain("order=balance_due.desc,created_at.desc,id.asc");
    expect(paths[1]).toContain("order=total.desc,created_at.desc,id.asc");
    expect(paths[2]).toContain("number=eq.1042");
  });

  it("says when it was sent and opened, its subject and message, and a bank payment on its way", async () => {
    db.tables.invoices = [invoiceRow({
      status: "sent", subject: "Drain", message: "Thanks", sent_at: "2026-12-20T15:00:00Z", opened: { first_at: "2026-12-20T18:00:00Z", last_at: "2026-12-21T18:00:00Z" }, charges: [],
      stripe: [{ status: "void", amount_due: 1, detached_at: null }, { status: "processing", amount_due: 500, processing_at: "2026-12-22T02:00:00Z", detached_at: null }],
    })];
    const got = await run("get_invoice", { invoice_id: INVOICE });
    expect(got).toMatchObject({ sent_at: "2026-12-20T15:00:00Z", subject: "Drain", message: "Thanks", opened: { last_at: "2026-12-21T18:00:00Z" }, bank_payment_on_its_way: { amount: 500, started_on: "2026-12-21" } });
    expect(got).not.toHaveProperty("stripe");
    db.tables.invoices = [invoiceRow({ stripe: [{ status: "processing", amount_due: 500, processing_at: null, detached_at: "2026-10-01T00:00:00Z" }] })];
    expect(await run("get_invoice", { invoice_id: INVOICE })).not.toHaveProperty("bank_payment_on_its_way");
  });
});
