/**
 * Tavo deleting a draft quote or invoice, or an expense (assistant-tools/deletes.ts), run for real
 * against a small database: who may, what's refused and what to do instead, what the card says, and
 * that what the card said is still so when it's deleted. The database's own guards are held by
 * supabase/tests; here it's what the tools check and say.
 */
import { LEVEL_PERMISSIONS, type Role } from "@crewtavo/core";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { beforeEach, describe, expect, it } from "vitest";
import { deleteTools } from "../src/assistant-tools/deletes";
import { changeDetails } from "../src/services/assistantChat";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

installSpanish();

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ME, QUOTE, INVOICE, EXPENSE, JOB] = [id(1), id(2), id(3), id(4), id(5)];
const THEN = "2026-12-20T15:00:00Z";
let db: MemoryDb;

const ctx = (role: Role = "owner", over: Row = {}) =>
  ({ db: cappedClient(() => db), env: {}, userId: ME, companyId: "co1", timezone: "America/New_York", role, permissions: LEVEL_PERMISSIONS[role], access: null, origin: "", assistants: { enabled: true, read_only: false }, ...over }) as never;
type Name = keyof typeof deleteTools;
const run = async (name: Name, args: Row, c = ctx()) => await (deleteTools[name].run as (c: never, a: unknown) => Promise<Row>)(c, deleteTools[name].input.parse(args));
const pin = async (name: Name, args: Row, c = ctx()) => ({ ...args, ...(await (deleteTools[name].pin as (c: never, a: unknown) => Promise<Row>)(c, deleteTools[name].input.parse(args))) });

const quote = (over: Row = {}): Row => ({ id: QUOTE, company_id: "co1", number: 7, title: "Mowing", status: "draft", is_template: false, total: 540, approved_at: null, request_id: null, deposit_invoice_id: null, updated_at: THEN, client: { id: id(9), display_name: "Ann Miller" }, jobs: [], ...over });
const invoice = (over: Row = {}): Row => ({
  id: INVOICE, company_id: "co1", number: 12, status: "draft", kind: "standard", total: 300, amount_paid: 0, billing_month: null, updated_at: THEN, client: { id: id(9), display_name: "Ann Miller" },
  job: { id: JOB, number: 4, status: "completed", kind: "one_off" }, payments: [], stripe: [], charges: [], visits: [], extras: [], installments: [], deposit_of: [], credits: [], ...over,
});
const expense = (over: Row = {}): Row => ({
  id: EXPENSE, company_id: "co1", vendor: "Shell", category: "Fuel", description: null, amount: 84, incurred_on: "2026-12-19", user_id: ME, reimbursable: false, reimbursed_at: null,
  receipt_path: "co1/r.jpg", updated_at: THEN, job: { id: JOB, number: 4, title: "Miller lot" }, logs: [], ...over,
});

beforeEach(() => {
  db = memoryDb({ companies: [{ id: "co1", currency: "USD" }], profiles: [{ user_id: ME, full_name: "Pat" }], quotes: [quote()], invoices: [invoice()], expenses: [expense()] });
  db.rpc.job_promo_discounts = () => [];
});

describe("delete_draft: a quote", () => {
  it("says which one, whose and how much, and deletes it", async () => {
    db.tables.quotes = [quote({ request_id: id(8) }), quote({ id: id(6), number: 8 })];
    const card = await pin("delete_draft", { quote_id: QUOTE });
    expect(card).toMatchObject({ client: "Ann Miller", total: "$540.00", status: "draft", what_happens: ["Its line items are deleted too. This can't be undone.", "The request it was made for stays."] });
    expect(await run("delete_draft", card)).toMatchObject({ deleted: "Quote #7", client: "Ann Miller" });
    expect(db.tables.quotes!.map((q) => q.number)).toEqual([8]);
  });

  it("keeps one that was sent, approved or became a job, and says what to do instead", async () => {
    for (const [over, words] of [
      [{ status: "sent" }, /was sent.*archive it/],
      [{ status: "changes_requested" }, /asked for changes.*archive it/],
      [{ status: "approved" }, /is approved.*archive it/],
      [{ status: "converted" }, /became a job, so it can't be deleted/],
      [{ status: "archived", jobs: [{ id: JOB, number: 4 }] }, /has a job made from it \(#4\)/],
      [{ status: "archived", deposit_invoice_id: INVOICE }, /has a deposit invoice, so it stays on record\. Archived, it's out of the way\./],
      [{ status: "lost", deposit_invoice_id: INVOICE }, /has a deposit invoice.*archived/],
    ] as Array<[Row, RegExp]>) {
      db.tables.quotes = [quote(over)];
      await expect(pin("delete_draft", { quote_id: QUOTE })).rejects.toThrow(words);
      await expect(run("delete_draft", { quote_id: QUOTE })).rejects.toThrow(words);
    }
    expect(db.tables.quotes).toHaveLength(1);
  });

  it("takes a lost or archived one, saying an approval goes with it, and a template", async () => {
    db.tables.quotes = [quote({ status: "archived", approved_at: "2026-12-02T03:00:00Z" })];
    // Approved at 10 at night on the 1st, where the business is.
    expect((await pin("delete_draft", { quote_id: QUOTE })).what_happens).toContain("It was approved on Dec 1, 2026. That approval is deleted with it.");
    db.tables.quotes = [quote({ is_template: true, number: null, title: "Spring cleanup", client: null })];
    expect(await pin("delete_draft", { quote_id: QUOTE })).toMatchObject({ template: "Spring cleanup", what_happens: ["Quotes made from it stay as they are. This can't be undone."] });
    expect(await run("delete_draft", { quote_id: QUOTE })).toMatchObject({ deleted: 'The template "Spring cleanup"' });
    expect(db.tables.quotes).toEqual([]);
  });

  it("is for who can sell: an estimator, not the crew or the office without sales", async () => {
    for (const c of [ctx("field_crew"), ctx("crew_lead"), ctx("office", { permissions: ["invoices"] })]) {
      await expect(pin("delete_draft", { quote_id: QUOTE }, c)).rejects.toThrow();
      await expect(run("delete_draft", { quote_id: QUOTE }, c)).rejects.toThrow();
    }
    await run("delete_draft", { quote_id: QUOTE }, ctx("estimator"));
    expect(db.tables.quotes).toEqual([]);
  });
});

describe("delete_draft: an invoice", () => {
  it("says what can be invoiced again, and deletes it", async () => {
    db.tables.invoices = [
      invoice({ visits: [{ id: id(20) }, { id: id(21) }], extras: [{ id: id(22) }], installments: [{ position: 2, count: 3 }], deposit_of: [{ id: QUOTE, number: 7 }], charges: [{ status: "waiting" }], credits: [{ id: id(23) }] }),
    ];
    const card = await pin("delete_draft", { invoice_id: INVOICE });
    expect(card).toMatchObject({ client: "Ann Miller", total: "$300.00", can_be_undone: false });
    expect(card.what_happens).toEqual([
      "What it bills on job #4 isn't invoiced anymore, until it's invoiced again.",
      "2 visits it covers can be invoiced again.",
      "The extra work on it can be invoiced again.",
      expect.stringMatching(/on the job's payment schedule can be invoiced again\.$/),
      "Quote #7's deposit isn't invoiced anymore.",
      "Job #4 stays marked completed, so it isn't listed with the jobs to invoice.",
      "The automatic charge waiting on it is called off.",
      "The referral credit on it can be used on another invoice.",
    ]);
    expect(await run("delete_draft", card)).toMatchObject({ deleted: "Invoice #12", client: "Ann Miller" });
    expect(db.tables.invoices).toEqual([]);
  });

  it("says what becomes of the month a monthly one bills", async () => {
    db.tables.invoices = [invoice({ billing_month: "2026-12-01", job: { id: JOB, number: 4, status: "active", kind: "recurring" } })];
    expect((await pin("delete_draft", { invoice_id: INVOICE })).what_happens).toContain("The month it bills is still to be invoiced on its day, and is charged by itself then if the client's autopay is on.");
    db.tables.invoice_reminders = [{ id: id(60), company_id: "co1", job_id: JOB, month: "2026-12-01" }];
    expect((await pin("delete_draft", { invoice_id: INVOICE })).what_happens).toContain("The month it bills waits to be invoiced again.");
  });

  it("keeps one that was sent, paid or is being charged, and says what to do instead", async () => {
    for (const [over, words] of [
      [{ status: "sent" }, /was sent.*void it/],
      [{ status: "void" }, /is void already/],
      [{ amount_paid: 50, payments: [{ id: id(30) }] }, /has a payment on it/],
      // A payment refunded since still happened.
      [{ payments: [{ id: id(30) }] }, /has a payment on it/],
      [{ charges: [{ status: "charging" }] }, /being charged automatically right now/],
      [{ charges: [{ status: "processing" }] }, /bank payment for invoice #12 is on its way/],
      [{ stripe: [{ status: "open", detached_at: null }] }, /Stripe still has invoice #12 open/],
    ] as Array<[Row, RegExp]>) {
      db.tables.invoices = [invoice(over)];
      await expect(pin("delete_draft", { invoice_id: INVOICE })).rejects.toThrow(words);
      await expect(run("delete_draft", { invoice_id: INVOICE })).rejects.toThrow(words);
    }
    db.tables.invoices = [invoice({ stripe: [{ status: "open", detached_at: THEN }] })];
    await run("delete_draft", { invoice_id: INVOICE });
    expect(db.tables.invoices).toEqual([]);
  });

  it("is only the office's with Invoices, though the tool is offered to who can sell", async () => {
    for (const c of [ctx("estimator"), ctx("estimator", { permissions: ["sales", "invoices"] }), ctx("office", { permissions: ["sales"] }), ctx("field_crew")]) {
      await expect(pin("delete_draft", { invoice_id: INVOICE }, c)).rejects.toThrow();
      await expect(run("delete_draft", { invoice_id: INVOICE }, c)).rejects.toThrow();
    }
    expect(db.tables.invoices).toHaveLength(1);
  });
});

describe("what the card said still holds", () => {
  it("refuses one that changed after the OK, and one that's another business's", async () => {
    const card = await pin("delete_draft", { invoice_id: INVOICE });
    db.tables.invoices![0]!.total = 900;
    await expect(run("delete_draft", card)).rejects.toThrow(/Invoice #12 changed after the person OK'd this, so nothing was done/);
    db.tables.invoices![0]!.company_id = "co2";
    await expect(run("delete_draft", { invoice_id: INVOICE })).rejects.toThrow(/That invoice not found/);
    expect(db.tables.invoices).toHaveLength(1);
  });

  it("wants one thing, and the card shows no working fields", async () => {
    await expect(pin("delete_draft", {})).rejects.toThrow(/one of quote_id or invoice_id/);
    await expect(run("delete_draft", { quote_id: QUOTE, invoice_id: INVOICE })).rejects.toThrow(/one of quote_id or invoice_id/);
    const shown = changeDetails(await pin("delete_draft", { invoice_id: INVOICE }), new Map([[INVOICE, "Invoice #12"]]));
    expect(shown.map(([label]) => label)).toEqual(["Invoice", "Client", "Total", "What happens", "Can be undone"]);
  });
});

describe("delete_expense", () => {
  it("says what it is and where its receipt goes, and deletes it", async () => {
    const card = await pin("delete_expense", { expense_id: EXPENSE });
    expect(card).toMatchObject({ vendor: "Shell", amount: "$84.00", date: "2026-12-19", job: "Job #4 · Miller lot", receipt: "Its receipt photo goes to the Trash for 30 days.", can_be_undone: false });
    expect(card).not.toHaveProperty("what_happens");
    expect(await run("delete_expense", card)).toMatchObject({ vendor: "Shell", amount: "$84.00" });
    expect(db.tables.expenses).toEqual([]);
  });

  it("says when it was paid back, or is still owed, and that its equipment work stays", async () => {
    db.tables.expenses = [expense({ reimbursable: true, reimbursed_at: "2026-12-21T17:00:00Z", logs: [{ id: id(40) }], job: null, receipt_path: null })];
    expect(await pin("delete_expense", { expense_id: EXPENSE })).toMatchObject({ job: null, receipt: null, what_happens: ["It was marked paid back to Pat on Dec 21, 2026. That goes with it.", "The equipment work it paid for stays, without its cost."] });
    db.tables.expenses = [expense({ reimbursable: true })];
    expect((await pin("delete_expense", { expense_id: EXPENSE })).what_happens).toEqual(["Pat paid for it and hasn't been paid back: it comes off what they're owed."]);
  });

  it("is only the office's, and refuses one changed since the OK", async () => {
    for (const role of ["estimator", "crew_lead", "field_crew"] as Role[]) {
      await expect(pin("delete_expense", { expense_id: EXPENSE }, ctx(role))).rejects.toThrow();
      await expect(run("delete_expense", { expense_id: EXPENSE }, ctx(role))).rejects.toThrow();
    }
    const card = await pin("delete_expense", { expense_id: EXPENSE });
    db.tables.expenses![0]!.amount = 8.4;
    await expect(run("delete_expense", card)).rejects.toThrow(/changed after the person OK'd this/);
    expect(db.tables.expenses).toHaveLength(1);
  });

  it("is in Spanish on the card of someone who uses it, and the same delete", async () => {
    const card = await pin("delete_expense", { expense_id: EXPENSE }, ctx("office", { locale: "es" }));
    expect(card.receipt).toMatch(/Papelera/);
    db.tables.expenses = [expense({ reimbursable: true, reimbursed_at: "2026-12-21T17:00:00Z" })];
    const paid = await pin("delete_expense", { expense_id: EXPENSE }, ctx("office", { locale: "es" }));
    db.tables.expenses = [expense()];
    expect(JSON.stringify(paid.what_happens)).toMatch(/2026/);
    expect(await run("delete_expense", card, ctx("office"))).toMatchObject({ date: "2026-12-19" });
  });
});
