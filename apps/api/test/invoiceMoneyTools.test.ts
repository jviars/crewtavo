/**
 * The assistant's tools that bill, record a payment and remind (assistant-tools/invoices.ts), over the
 * in-memory database: a job isn't billed twice, one call records one payment, a payment the database
 * turns down changes nothing, and a client isn't reminded again every day.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { memoryClient, memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const sent = vi.hoisted(() => [] as Array<{ to: string; subject: string }>);
vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  sendEmail: async (_env: Env, message: { to: string; subject: string }) => {
    sent.push(message);
    return { sent: true, id: `email-${sent.length}` };
  },
}));
vi.mock("../src/integrations/stripe", async (original) => ({ ...(await original<typeof import("../src/integrations/stripe")>()), stripeAccess: async () => null }));
vi.mock("../src/lib/links", async (original) => ({
  ...(await original<typeof import("../src/lib/links")>()),
  clientLink: async (_env: Env, baseUrl: string, link: { id: string }) => `${baseUrl}/u/${link.id}`,
  clientLinks: async (_env: Env, baseUrl: string, link: { id: string }) => ({ own: `${baseUrl}/u/${link.id}`, office: `${baseUrl}/u/${link.id}` }),
}));
const server = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => server.client }));

const { invoiceTools } = await import("../src/assistant-tools/invoices");
const { remindInvoices } = await import("../src/services/sales");
type ToolContext = import("../src/assistant-tools/tool").ToolContext;

const CO = "00000000-0000-4000-8000-0000000000a1";
const JOB = "00000000-0000-4000-8000-0000000000b1";
const INVOICE = "00000000-0000-4000-8000-0000000000c1";
const OTHER = "00000000-0000-4000-8000-0000000000c2";
const client = { display_name: "Pat Lee", email: "pat@example.com", phone: null };
const company = { id: CO, name: "Ridge Paving", currency: "USD", country: "US", timezone: "America/New_York", email: null, phone: null, address: {}, settings: {} };
const invoiceRow = (over: Row = {}): Row => ({ id: INVOICE, company_id: CO, number: 21, kind: "standard", status: "sent", total: 1000, balance_due: 1000, due_on: "2026-12-15", client_id: "client-1", client, company: { currency: "USD" }, created_at: "2026-12-01T15:00:00Z", ...over });

let db: MemoryDb;
/** What the database answers a write with instead of making it, by table and kind of write. */
let refuse: Record<string, { code: string; message: string }>;

/** The person's own client, with the writes in `refuse` turned down as the database would. */
function personClient() {
  const inner = memoryClient(() => db);
  return {
    ...inner,
    from: (table: string) => {
      const builder = inner.from(table);
      for (const write of ["insert", "update"] as const) {
        const answer = refuse[`${table}.${write}`];
        if (!answer) continue;
        const refused: Row = { then: (resolve: (r: unknown) => unknown) => Promise.resolve({ data: null, error: answer }).then(resolve) };
        for (const name of ["select", "eq", "single"]) refused[name] = () => refused;
        builder[write] = () => refused;
      }
      return builder;
    },
  };
}
/** Tavo's own chat, where a call has an id; none for an assistant from outside. */
const chat = (callId: string, answerId = "answer-1") => ({ chatProject: { answerId, callId } }) as unknown as Partial<ToolContext>;
const ctx = (over: Partial<ToolContext> = {}) =>
  ({ db: personClient(), env: { APP_URL: "https://ops.example.com" }, companyId: CO, userId: "user-1", role: "office", permissions: ["invoices"], timezone: "America/New_York", ...over }) as unknown as ToolContext;
const payments = () => db.tables.payments!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 10 PM on December 9 in New York, already December 10 in UTC.
  vi.setSystemTime(new Date("2026-12-10T03:00:00Z"));
  refuse = {};
  db = memoryDb({ companies: [company], invoices: [invoiceRow()], payments: [], stripe_invoices: [], messages: [], clients: [{ id: "client-1", company_id: CO, ...client }] }, {}, { payments: { created_at: "2026-12-10T03:00:00.000Z" } });
  db.unique = { payments: ["id"] };
  server.client = memoryClient(() => db);
});
afterEach(() => {
  sent.length = 0;
  vi.useRealTimers();
});

describe("invoice_job", () => {
  const bill = (args: Row) => invoiceTools.invoice_job.run(ctx(), invoiceTools.invoice_job.input.parse({ job_id: JOB, ...args }));
  beforeEach(() => {
    db.tables.jobs = [{ id: JOB, company_id: CO, kind: "one_off" }];
    db.tables.invoices = [invoiceRow({ job_id: JOB })];
    db.tables.custom_field_definitions = [];
    db.rpc.create_invoice_for_job = () => {
      db.tables.invoices!.push(invoiceRow({ id: OTHER, number: 22, kind: "deposit", status: "draft", custom_fields: {} }));
      return OTHER;
    };
  });
  const made = () => db.rpcs.filter((r) => r.fn === "create_invoice_for_job");

  it("doesn't bill a deposit or part of the job after the final invoice, as the job page doesn't", async () => {
    await expect(bill({ kind: "deposit", amount: 300 })).rejects.toThrow("This job already has its final invoice (#21), which bills everything that was left. Void it first to bill a deposit.");
    await expect(bill({ kind: "progress", amount: 300 })).rejects.toThrow("Void it first to bill part of the job.");
    expect(made()).toEqual([]);
  });

  it("bills one once the final invoice is void, and on a recurring job", async () => {
    db.tables.invoices![0]!.status = "void";
    expect(await bill({ kind: "deposit", amount: 300 })).toMatchObject({ id: OTHER, number: 22, status: "draft" });
    expect(made().map((r) => r.args)).toEqual([{ p_job: JOB, p_kind: "deposit", p_amount: 300 }]);
    db.tables.invoices = [invoiceRow({ job_id: JOB })];
    db.tables.jobs![0]!.kind = "recurring";
    expect(await bill({ kind: "progress", amount: 300 })).toMatchObject({ id: OTHER });
  });

  it("makes no invoice when a custom field can't be set, so trying again doesn't bill twice", async () => {
    db.tables.invoices![0]!.status = "void";
    await expect(bill({ kind: "deposit", amount: 300, custom_fields: { po: "7" } })).rejects.toThrow('There\'s no custom field "po".');
    expect(made()).toEqual([]);
  });
});

describe("record_payment", () => {
  const args = (over: Row = {}) => invoiceTools.record_payment.input.parse({ invoice_id: INVOICE, amount: 400, method: "check", ...over });
  const record = (over: Row = {}, where: Partial<ToolContext> = chat("call-1")) => invoiceTools.record_payment.run(ctx(where), args(over));
  const card = (over: Row = {}, where: Partial<ToolContext> = chat("call-1")) => invoiceTools.record_payment.pin!(ctx(where), args(over));

  it("records one payment when the same call runs again, and another for another call", async () => {
    const first = (await record()) as Row;
    // The balance has it by now, so the same amount would be too much if it were a new payment.
    db.tables.invoices![0]!.balance_due = 100;
    expect(await record()).toMatchObject({ payment_id: first.payment_id, balance_due: 100 });
    expect(payments()).toHaveLength(1);
    // Its card is looked at again when an answer is picked up where it stopped.
    expect(await card()).toEqual({});
    await expect(card({}, chat("call-2"))).rejects.toThrow("$100.00 balance");

    db.tables.invoices![0]!.balance_due = 600;
    expect(((await record({}, chat("call-2"))) as Row).payment_id).not.toBe(first.payment_id);
    // Some AI services count their calls from the start in every answer.
    await record({}, chat("call-1", "answer-2"));
    expect(new Set(payments().map((p) => p.id)).size).toBe(3);
    expect(first.payment_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("takes a payment that's there after all as recorded, when the insert's own answer was an error", async () => {
    const { payment_id } = (await record()) as Row;
    const kept = payments();
    // Not there when it's looked for first, there by the time the insert is refused.
    let looks = 0;
    Object.defineProperty(db.tables, "payments", { configurable: true, get: () => (looks++ ? kept : []) });
    refuse["payments.insert"] = { code: "23505", message: "duplicate key value violates unique constraint" };
    expect(await record()).toMatchObject({ payment_id });
    expect(kept).toHaveLength(1);
  });

  it("leaves a draft a draft when the database turns the payment down", async () => {
    db.tables.invoices![0]!.status = "draft";
    refuse["payments.insert"] = { code: "22023", message: "Autopay is charging this invoice right now." };
    await expect(record()).rejects.toThrow("Autopay is charging this invoice right now.");
    expect(db.tables.invoices![0]!.status).toBe("draft");
    refuse = {};
    expect(await record()).toMatchObject({ invoice_status: "sent" });
  });

  it("says a payment is recorded when only marking the draft sent failed", async () => {
    db.tables.invoices![0]!.status = "draft";
    refuse["invoices.update"] = { code: "57014", message: "canceling statement due to statement timeout" };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const answer = (await record()) as Row;
    log.mockRestore();
    expect(answer).toMatchObject({ invoice_status: "draft", note: expect.stringContaining("Don't record it again") });
    expect(payments()).toHaveLength(1);
  });

  it("refuses a day that hasn't come yet in the company's time zone, before a card too", async () => {
    for (const run of [record, card]) await expect(run({ received_on: "2026-12-10" })).rejects.toThrow("That day hasn't come yet.");
    expect(payments()).toEqual([]);
    await record({ received_on: "2026-12-09" });
    expect(payments()[0]).toMatchObject({ received_at: "2026-12-09T17:00:00.000Z" });
  });

  it("stops at a bank payment on its way, before a card too, unless the person wants it recorded anyway", async () => {
    db.tables.stripe_invoices = [{ company_id: CO, invoice_id: INVOICE, status: "processing", amount_due: 1000, detached_at: null }];
    for (const run of [record, card]) await expect(run()).rejects.toThrow("a bank payment of $1,000.00 for this invoice is already on its way through Stripe");
    expect(payments()).toEqual([]);
    await card({ record_anyway: true });
    await record({ record_anyway: true });
    expect(payments()).toHaveLength(1);
  });

  it("lets go of a bank payment left behind in another Stripe account after 30 days, as the invoice page does", async () => {
    db.tables.stripe_invoices = [{ company_id: CO, invoice_id: INVOICE, status: "processing", amount_due: 1000, detached_at: "2026-12-01T00:00:00Z" }];
    await expect(record()).rejects.toThrow("a Stripe account Crewtavo no longer uses");
    db.tables.stripe_invoices[0]!.detached_at = "2026-11-01T00:00:00Z";
    await record();
    expect(payments()).toHaveLength(1);
  });

  it("asks an assistant from outside about the same payment again within minutes, having no call to tell by", async () => {
    await record({}, {});
    await expect(record({}, {})).rejects.toThrow("a $400.00 check payment was recorded on this invoice in the last few minutes");
    expect(payments()).toHaveLength(1);
    // Another amount is another payment, and so is the same one once they say so, or later on.
    await record({ amount: 100 }, {});
    await record({ record_anyway: true }, {});
    vi.setSystemTime(new Date("2026-12-10T03:11:00Z"));
    await record({}, {});
    expect(payments()).toHaveLength(4);
  });
});

describe("reminders", () => {
  const message = (over: Row = {}): Row => ({ company_id: CO, related_type: "invoice", related_id: INVOICE, direction: "out", channel: "email", status: "sent", created_at: "2026-12-08T15:00:00.000Z", ...over });
  const remind = (over: Row = {}) => invoiceTools.send_reminders.run(ctx(), invoiceTools.send_reminders.input.parse({ invoice_ids: [INVOICE, OTHER], ...over }));
  beforeEach(() => {
    db.tables.invoices = [invoiceRow(), invoiceRow({ id: OTHER, number: 22 })];
    db.tables.messages = [message()];
  });

  it("skips a client emailed or texted about it in the last 3 days, saying when", async () => {
    expect(await remind()).toEqual({ sent: 1, skipped: [{ number: 21, reason: "They were already emailed or texted about it on Dec 8, 2026" }] });
    expect(sent.map((m) => m.subject)).toEqual(["Reminder: invoice #22 from Ridge Paving"]);
  });

  it("reminds them when the person asks for that, and always from the screen's own button", async () => {
    expect(await remind({ remind_again: true })).toEqual({ sent: 2, skipped: [] });
    expect(await remindInvoices({ db: ctx().db, env: {} as Env, companyId: CO, baseUrl: "https://ops.example.com" }, [INVOICE])).toEqual({ sent: 1, skipped: [] });
  });

  it("doesn't count an older message, a failed text, a note, one they sent, or one about something else", async () => {
    db.tables.messages = [
      message({ created_at: "2026-12-06T15:00:00.000Z" }),
      message({ channel: "sms", status: "failed" }),
      message({ channel: "note", direction: "internal" }),
      message({ direction: "in" }),
      message({ related_type: "quote" }),
    ];
    expect(await remind()).toEqual({ sent: 2, skipped: [] });
  });

  it("makes no card when every one of them would be skipped", async () => {
    const card = (over: Row) => invoiceTools.send_reminders.pin!(ctx(), invoiceTools.send_reminders.input.parse(over));
    await expect(card({ invoice_ids: [INVOICE] })).rejects.toThrow("already emailed or texted about this invoice in the last 3 days");
    expect(await card({ invoice_ids: [INVOICE, OTHER] })).toEqual({});
    expect(await card({ invoice_ids: [INVOICE], remind_again: true })).toEqual({});
  });

  it("shows on list_invoices when the client last heard about each", async () => {
    const list = (await invoiceTools.list_invoices.run(ctx(), invoiceTools.list_invoices.input.parse({}))) as { invoices: Row[] };
    expect(list.invoices.map((i) => [i.number, i.last_contacted])).toEqual([[21, "2026-12-08T15:00:00.000Z"], [22, null]]);
  });
});
