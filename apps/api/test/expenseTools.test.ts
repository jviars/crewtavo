/**
 * Tavo's expense tools (assistant-tools/expenses.ts), run for real against a small database: who may
 * add, see and change what, one that's already in, the receipt from the chat, paid back, and a
 * period longer than one request. The database's own policies are held by supabase/tests; here it's
 * what the tools themselves check.
 */
import { LEVEL_PERMISSIONS, localDate, type Role } from "@crewtavo/core";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { expenseTools } from "../src/assistant-tools/expenses";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

installSpanish();

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb }));
vi.mock("../src/lib/supabase", async (original) => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return { ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => memoryClient(() => world.db) };
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ME, MIKE, JOB, OTHER_JOB] = [id(1), id(2), id(3), id(4)];
const TZ = "America/New_York";
const today = () => localDate(new Date(), TZ);
const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const CHAT_PHOTO = { path: `co1/ai-chat/${ME}/a.jpg`, name: "receipt.jpg", type: "image/jpeg", size: 7 };

const ctx = (role: Role = "owner", over: Row = {}) =>
  ({ db: cappedClient(() => world.db), env: {}, userId: ME, companyId: "co1", timezone: TZ, role, permissions: LEVEL_PERMISSIONS[role], access: null, origin: "", assistants: { enabled: true, read_only: false }, ...over }) as never;
const call = (callId: string) => ({ chatProject: { chatId: "c", answerId: "a", callId } });
const run = async (name: keyof typeof expenseTools, args: Row, c = ctx()) => (await (expenseTools[name].run as (c: never, a: unknown) => Promise<Row>)(c, expenseTools[name].input.parse(args)));
const pin = (args: Row, c = ctx()) => expenseTools.save_expense.pin!(c, expenseTools.save_expense.input.parse(args));
const expense = (n: number, over: Row = {}): Row => ({
  id: id(100 + n), company_id: "co1", user_id: ME, vendor: "Shell", description: null, category: "Fuel", amount: 84, tax_amount: null, receipt_total: null, incurred_on: today(), job_id: null, job: null,
  reimbursable: false, reimbursed_at: null, receipt_path: null, invoice_number: null, equipment_id: null, in_line_costs: false, ...over,
});
const kept = () => world.db.tables.expenses!;

beforeEach(() => {
  world.db = memoryDb(
    {
      companies: [{ id: "co1", currency: "USD" }],
      profiles: [{ user_id: ME, full_name: "Pat" }, { user_id: MIKE, full_name: "Mike" }],
      memberships: [{ company_id: "co1", user_id: ME, role: "owner", active: true }, { company_id: "co1", user_id: MIKE, role: "field_crew", active: true }],
      jobs: [{ id: JOB, company_id: "co1", number: 9, title: "Miller lot" }, { id: OTHER_JOB, company_id: "co1", number: 12, title: "Lee yard" }],
      expenses: [],
      expense_drafts: [],
    },
    {},
    { expenses: { id: id(99) } },
  );
  world.db.files[CHAT_PHOTO.path] = PHOTO;
  world.db.rpc.storage_snapshot = () => ({});
});

describe("save_expense: adding one", () => {
  it("saves it as the form does, for the person asking, on the job, today unless told", async () => {
    const made = await run("save_expense", { amount: 84.004, vendor: "Shell", category: "Fuel", job_id: JOB });
    expect(made).toMatchObject({ added: true, amount: 84, job: { number: 9 }, receipt_saved: false });
    expect(kept()).toEqual([expect.objectContaining({ company_id: "co1", user_id: ME, job_id: JOB, vendor: "Shell", category: "Fuel", amount: 84, tax_amount: null, incurred_on: today(), reimbursable: false, receipt_path: null })]);
  });

  it("turns down what the form turns down, and saves nothing", async () => {
    await expect(run("save_expense", { vendor: "Shell" })).rejects.toThrow(/how much/);
    await expect(run("save_expense", { amount: 10, tax: 11 })).rejects.toThrow(/tax can't be more/);
    await expect(run("save_expense", { amount: 10, date: "2199-01-01" })).rejects.toThrow(/hasn't come yet/);
    await expect(run("save_expense", { amount: 10, job_id: id(77) })).rejects.toThrow(/That job not found/);
    await expect(run("save_expense", { amount: 10, user_id: id(77) })).rejects.toThrow(/isn't on your team/);
    expect(kept()).toEqual([]);
  });

  it("lets a crew add their own, and only the office with job costs someone else's", async () => {
    await run("save_expense", { amount: 20, vendor: "Lowe's", to_pay_back: true }, ctx("field_crew"));
    expect(kept()[0]).toMatchObject({ user_id: ME, reimbursable: true });
    for (const role of ["field_crew", "estimator"] as Role[]) await expect(run("save_expense", { amount: 30, user_id: MIKE }, ctx(role))).rejects.toThrow(/your own expenses/);
    await expect(run("save_expense", { amount: 30, user_id: MIKE }, ctx("office", { permissions: [] }))).rejects.toThrow(/your own expenses/);
    await run("save_expense", { amount: 30, vendor: "Ace", user_id: MIKE });
    expect(kept()[1]).toMatchObject({ user_id: MIKE, amount: 30 });
  });

  it("says one like it is already in, before a card and again before saving, and adds it when told it's another", async () => {
    world.db.tables.expenses = [expense(1, { incurred_on: today(), user_id: MIKE })];
    const again = { amount: 84, vendor: "shell " };
    await expect(pin(again)).rejects.toThrow(/Nothing was added.*Shell, \$84\.00.*expense_id/);
    await expect(run("save_expense", again)).rejects.toThrow(/already in/);
    // The same amount by the same person counts too; another amount, another store and person, or another week doesn't.
    world.db.tables.expenses = [expense(1, { vendor: null })];
    await expect(run("save_expense", again)).rejects.toThrow(/already in/);
    world.db.tables.expenses = [expense(1, { amount: 85 }), expense(2, { user_id: MIKE, vendor: "Ace" }), expense(3, { incurred_on: "2026-01-05" })];
    await run("save_expense", again);
    await run("save_expense", { ...again, add_anyway: true });
    expect(kept()).toHaveLength(5);
  });

  it("knows a supplier's invoice by its number, whatever the day and amount", async () => {
    world.db.tables.expenses = [expense(1, { invoice_number: "INV-7", amount: 500, incurred_on: "2026-01-05" })];
    await expect(run("save_expense", { amount: 20, vendor: "Shell", invoice_number: "inv-7" })).rejects.toThrow(/number INV-7/);
    // Another supplier's own number 7 is another invoice.
    expect(await run("save_expense", { amount: 20, vendor: "Ace", invoice_number: "inv-7" })).toMatchObject({ added: true });
  });

  it("the same call run again is the same expense", async () => {
    const args = { amount: 84, vendor: "Shell", category: "Fuel" };
    const pinned = { ...args, ...(await pin(args, ctx("owner", call("c1")))) };
    const first = await run("save_expense", pinned, ctx("owner", call("c1")));
    expect(await run("save_expense", pinned, ctx("owner", call("c1")))).toMatchObject({ added: true, expense_id: first.expense_id });
    expect(await pin(args, ctx("owner", call("c1")))).toEqual({ date: today(), category: "Fuel" });
    expect(kept()).toHaveLength(1);
    await expect(run("save_expense", args, ctx("owner", call("c2")))).rejects.toThrow(/already in/);
  });
});

describe("save_expense: the receipt", () => {
  const withPhoto = (role: Role = "owner", files: Row[] = [CHAT_PHOTO]) => ctx(role, { chatFiles: files });
  const receipts = () => Object.keys(world.db.files).filter((p) => p.startsWith("co1/receipts/"));

  it("keeps a photo from this chat as the expense's receipt, and the chat's own copy", async () => {
    expect(await run("save_expense", { amount: 84, vendor: "Shell", receipt_file: "Receipt.jpg" }, withPhoto("field_crew"))).toMatchObject({ receipt_saved: true });
    expect(receipts()).toEqual([kept()[0]!.receipt_path]);
    expect(kept()[0]!.receipt_path).toMatch(/^co1\/receipts\/[0-9a-f-]{36}\.jpg$/);
    expect(world.db.files[CHAT_PHOTO.path]).toBeDefined();
  });

  it("only the person's own files, only a photo or PDF, never one made with AI, and nothing is saved without it", async () => {
    const args = { amount: 84, receipt_file: "receipt.jpg" };
    await expect(run("save_expense", args)).rejects.toThrow(/own AI chat/);
    await expect(run("save_expense", args, withPhoto("owner", [{ ...CHAT_PHOTO, path: `co1/ai-chat/${MIKE}/a.jpg` }]))).rejects.toThrow(/No file called receipt.jpg/);
    world.db.files[CHAT_PHOTO.path] = new Uint8Array([1, 2, 3, 4]);
    await expect(pin(args, withPhoto())).rejects.toThrow(/isn't a photo or a PDF/);
    world.db.files["co1/ai-chat/x"] = PHOTO;
    const made = { ...CHAT_PHOTO, path: `co1/ai-chat/${ME}/b.jpg`, name: "slip (AI).jpg" };
    world.db.files[made.path] = PHOTO;
    await expect(run("save_expense", { amount: 84, receipt_file: made.name }, withPhoto("owner", [made]))).rejects.toThrow(/made with AI/);
    expect(kept()).toEqual([]);
    expect(receipts()).toEqual([]);
  });

  it("leaves no receipt behind when the expense isn't saved", async () => {
    world.db.unique = { expenses: ["company_id"] };
    world.db.tables.expenses = [expense(1, { amount: 5, vendor: "Ace" })];
    await expect(run("save_expense", { amount: 84, vendor: "Shell", receipt_file: "receipt.jpg" }, withPhoto())).rejects.toThrow();
    expect(kept()).toHaveLength(1);
    expect(receipts()).toEqual([]);
  });

  it("goes on an expense that's there, for the office", async () => {
    world.db.tables.expenses = [expense(1)];
    expect(await run("save_expense", { expense_id: id(101), receipt_file: "receipt.jpg" }, withPhoto())).toMatchObject({ saved: true, receipt_saved: true });
    expect(kept()[0]).toMatchObject({ amount: 84, receipt_path: receipts()[0] });
  });
});

describe("save_expense: changing one and paying it back", () => {
  it("changes only what's given, for the office only", async () => {
    world.db.tables.expenses = [expense(1, { job: { id: JOB, number: 9, title: "Miller lot" }, job_id: JOB, in_line_costs: true })];
    for (const role of ["field_crew", "crew_lead", "estimator"] as Role[]) await expect(run("save_expense", { expense_id: id(101), amount: 90 }, ctx(role))).rejects.toThrow(/Only the office/);
    expect(await pin({ expense_id: id(101), amount: 90 })).toEqual({ it_says_now: `Shell, $84.00 on ${today()}, job #9` });
    await run("save_expense", { expense_id: id(101), amount: 90 });
    expect(kept()[0]).toMatchObject({ amount: 90, vendor: "Shell", category: "Fuel", job_id: JOB, in_line_costs: true });
    // On another job, the old job's line item costs don't have it.
    expect(await run("save_expense", { expense_id: id(101), job_id: OTHER_JOB })).toMatchObject({ job: { number: 12 }, note: expect.stringContaining("counts as a cost") });
    expect(kept()[0]).toMatchObject({ job_id: OTHER_JOB, in_line_costs: false });
    await expect(run("save_expense", { expense_id: id(101) })).rejects.toThrow(/what to change/);
    await expect(run("save_expense", { expense_id: id(101), tax: 91 })).rejects.toThrow(/tax can't be more/);
  });

  it("marks what's owed paid back, says to whom, and names what it left alone", async () => {
    world.db.tables.expenses = [
      expense(1, { user_id: MIKE, reimbursable: true, amount: 40 }),
      expense(2, { user_id: MIKE, reimbursable: true, amount: 2.5, vendor: "Ace" }),
      expense(3, { user_id: MIKE, vendor: "Lowe's" }),
      expense(4, { user_id: MIKE, reimbursable: true, reimbursed_at: "2026-11-02T15:00:00Z", vendor: "Depot" }),
    ];
    const paid_back_ids = [101, 102, 103, 104, 199].map(id);
    await expect(run("save_expense", { paid_back_ids }, ctx("field_crew"))).rejects.toThrow(/Only the office/);
    await expect(run("save_expense", { paid_back_ids, amount: 3 })).rejects.toThrow(/nothing else/);
    const card = await pin({ paid_back_ids });
    expect(card).toEqual({ paid_back_to: ["Mike: $42.50"], left_alone: [expect.stringMatching(/isn't there/), expect.stringMatching(/^Lowe's, \$84\.00.*to_pay_back/), expect.stringMatching(/^Depot.*Already marked/)] });
    // After the OK it runs with what the card pinned, and still says what it left alone.
    const done = await run("save_expense", { paid_back_ids, ...card });
    expect(done).toMatchObject({ marked_paid_back: 2, to: [{ name: "Mike", amount: 42.5 }] });
    expect(done.not_changed.map((n: Row) => n.why)).toEqual([expect.stringMatching(/isn't there/), expect.stringMatching(/to_pay_back/), "Already marked paid back on 2026-11-02."]);
    expect(kept().map((e) => Boolean(e.reimbursed_at))).toEqual([true, true, false, true]);
    expect(kept()[3]!.reimbursed_at).toBe("2026-11-02T15:00:00Z");
    await expect(run("save_expense", { paid_back_ids })).rejects.toThrow(/Nothing was marked/);
  });
});

describe("save_expense: the card in Spanish", () => {
  const spanish = () => ctx("owner", { locale: "es" });

  it("says what one is now, and what's left alone and why, in the person's language, and answers the AI in English", async () => {
    const on = { incurred_on: "2026-11-02" };
    world.db.tables.expenses = [
      expense(1, { ...on, job: { id: JOB, number: 9, title: "Miller lot" }, job_id: JOB }),
      expense(2, { ...on, user_id: id(77), reimbursable: true, amount: 40 }),
      expense(3, { ...on, vendor: null }),
      expense(4, { ...on, reimbursable: true, reimbursed_at: "2026-11-05T15:00:00Z" }),
    ];
    expect(await pin({ expense_id: id(101), amount: 90 }, spanish())).toEqual({ it_says_now: expect.stringMatching(/^Shell, \$84\.00 el 2 .*2026, trabajo #9$/) });
    const paid_back_ids = [102, 103, 104, 199].map(id);
    expect(await pin({ paid_back_ids }, spanish())).toEqual({
      paid_back_to: ["Antiguo miembro del equipo: $40.00"],
      left_alone: [
        `${id(199)}: No está, o no lo puedes ver.`,
        expect.stringMatching(/^Combustible, \$84\.00 el 2 .*2026: No está marcado como pagado con dinero propio\. Si lo fue, márcalo primero como por reembolsar\.$/),
        expect.stringMatching(/^Shell, \$84\.00 el 2 .*2026: Ya se marcó como reembolsado el 5 .*2026\.$/),
      ],
    });
    // With nothing to pay back there's no card, and the AI is told why.
    await expect(pin({ paid_back_ids: [id(104)] }, spanish())).rejects.toThrow("Nothing was marked paid back. Shell, $84.00 on 2026-11-02: Already marked paid back on 2026-11-05.");
    expect((await run("save_expense", { paid_back_ids })).not_changed).toEqual([
      { expense: id(199), why: "It isn't there, or you can't see it." },
      { expense: "Fuel, $84.00 on 2026-11-02", why: "It isn't marked as paid with someone's own money. Set to_pay_back on it first, if they did." },
      { expense: "Shell, $84.00 on 2026-11-02", why: "Already marked paid back on 2026-11-05." },
    ]);
  });
});

describe("list_expenses", () => {
  const at = (day: string, over: Row = {}) => ({ incurred_on: day, ...over });

  it("adds up everything that matches, however long, and gives a page of it", async () => {
    world.db.tables.expenses = Array.from({ length: 1234 }, (_, i) => expense(i, { ...at(i % 2 ? "2026-11-03" : "2026-11-20"), amount: 1.1, category: i % 2 ? "Fuel" : "Materials" }));
    const first = await run("list_expenses", { from: "2026-11-01", to: "2026-11-30" });
    expect(first).toMatchObject({ total: 1234, next_offset: 50, totals: { amount: 1357.4, expenses: 1234, without_a_receipt: 1234 }, by_category: [{ name: "Fuel", amount: 678.7, expenses: 617 }, { name: "Materials", amount: 678.7, expenses: 617 }] });
    expect(first.expenses).toHaveLength(50);
    const last = await run("list_expenses", { from: "2026-11-01", to: "2026-11-30", offset: 1200 });
    expect(last).toMatchObject({ total: 1234, next_offset: null, totals: { amount: 1357.4 } });
    expect(last.expenses).toHaveLength(34);
    expect(last).not.toHaveProperty("by_category");
  });

  it("narrows by vendor, category, person, no job, not paid back and no receipt", async () => {
    world.db.tables.expenses = [
      expense(1, { vendor: "The Home Depot", category: "materials", job_id: JOB, job: { id: JOB, number: 9, title: "Miller lot" }, receipt_path: "co1/receipts/x.jpg" }),
      expense(2, { user_id: MIKE, reimbursable: true, incurred_on: "2026-01-05" }),
      expense(3, { equipment_id: id(50), vendor: "Napa" }),
    ];
    const ids = async (args: Row) => (await run("list_expenses", args)).expenses.map((e: Row) => e.expense_id);
    expect(await ids({ vendor: "home depot" })).toEqual([id(101)]);
    expect(await ids({ category: "Materials" })).toEqual([id(101)]);
    expect(await ids({ job_id: JOB })).toEqual([id(101)]);
    expect(await ids({ no_receipt: true })).toEqual([id(103)]);
    // What someone is owed doesn't stop at the 1st of the month; a machine's upkeep isn't a cost that lost its job.
    expect(await ids({ not_paid_back: true })).toEqual([id(102)]);
    expect(await ids({ no_job: true, from: "2026-01-01" })).toEqual([id(102)]);
    expect(await run("list_expenses", { from: "2026-01-01", group_by: "person" })).toMatchObject({ by_person: [{ name: "Pat", amount: 168 }, { name: "Mike", amount: 84 }], totals: { still_to_pay_back: 84 } });
  });

  it("shows the office with job costs everyone's, and everyone else only their own, saying so", async () => {
    world.db.tables.expenses = [expense(1), expense(2, { user_id: MIKE })];
    world.db.tables.expense_drafts = [{ id: "d1", company_id: "co1" }];
    expect(await run("list_expenses", {})).toMatchObject({ total: 2, receipts_waiting_to_be_checked: 1 });
    for (const c of [ctx("field_crew"), ctx("estimator"), ctx("office", { permissions: ["invoices"] })]) {
      const mine = await run("list_expenses", {}, c);
      expect(mine).toMatchObject({ total: 1, totals: { amount: 84 }, note: expect.stringContaining("only your own") });
      expect(mine).not.toHaveProperty("receipts_waiting_to_be_checked");
      await expect(run("list_expenses", { user_id: MIKE }, c)).rejects.toThrow(/only your own/);
    }
  });
});
