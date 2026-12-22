/**
 * Tavo putting clients on a plan, stopping or ending one, and the plans themselves
 * (assistant-tools/membershipChanges.ts), run for real against a small database: who may, what's
 * refused before there's a card, what the card says about money (whose card is charged by itself,
 * when, and what waits), and that what runs is what the card said. The database functions are acted
 * out; supabase/tests/memberships_test.sql holds them to account.
 */
import { LEVEL_PERMISSIONS, type Role } from "@crewtavo/core";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { membershipTools } from "../src/assistant-tools/membershipChanges";
import { changeDetails } from "../src/services/assistantChat";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

installSpanish();

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb, fail: {} as Record<string, { message: string; code: string }>, broken: false, made: [] as Array<{ job: string; prune: boolean }> }));
vi.mock("../src/lib/supabase", async (original) => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return { ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => memoryClient(() => world.db) };
});
vi.mock("../src/tasks", async (original) => ({
  ...(await original<typeof import("../src/tasks")>()),
  recurringJob: async (_admin: unknown, job: string) => ({ id: job }),
  materializeJob: async (_admin: unknown, job: { id: string }, prune = false) => {
    if (world.broken) throw new Error("The database is busy");
    world.made.push({ job: job.id, prune });
    return { created: 12, removed: 5, updated: 0 };
  },
}));
vi.mock("../src/lib/monitoring", async (original) => ({ ...(await original<typeof import("../src/lib/monitoring")>()), reportError: () => undefined }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ME, ANN, HOME, CABIN, PLAN, TERM, JOB, MEMBERSHIP, MOW, EDGE, QUOTE, CREW, CARD] = Array.from({ length: 13 }, (_, i) => id(i + 1)) as [string, string, string, string, string, string, string, string, string, string, string, string, string];
const THEN = "2026-12-01T15:00:00Z";

/** The person's client, whose upserts and functions can be made to fail. */
const db = () => {
  const client = cappedClient(() => world.db);
  return {
    ...client,
    rpc: (fn: string, args: Row = {}) => (world.fail[fn] ? (world.db.rpcs.push({ fn, args }), Promise.resolve({ data: null, error: world.fail[fn] })) : client.rpc(fn, args)),
    from: (table: string) => {
      const query = client.from(table);
      if (world.fail[table]) query.upsert = async () => ({ data: null, error: world.fail[table] });
      return query;
    },
  };
};
const ctx = (role: Role = "owner", over: Row = {}) =>
  ({ db: db(), env: {}, userId: ME, companyId: "co1", timezone: "America/New_York", role, permissions: LEVEL_PERMISSIONS[role], access: null, origin: "", assistants: { enabled: true, read_only: false }, ...over }) as never;
type Name = keyof typeof membershipTools;
const run = async (name: Name, args: Row, c = ctx()) => await (membershipTools[name].run as (c: never, a: unknown) => Promise<Row>)(c, membershipTools[name].input.parse(args));
const pin = async (name: Name, args: Row, c = ctx()) => ({ ...args, ...(await (membershipTools[name].pin as (c: never, a: unknown) => Promise<Row>)(c, membershipTools[name].input.parse(args))) });
const called = (fn: string) => world.db.rpcs.filter((r) => r.fn === fn);

const plan = (over: Row = {}): Row => ({
  id: PLAN, company_id: "co1", name: "Gold", description: null, price: 45, billing: "monthly", term_months: 12, renewal: "auto", remind_days: 30, discount_percent: 10, client_can_cancel: true, taxable: false,
  archived_at: null, updated_at: THEN, sort: 1, items: [{ service_id: MOW, included: 12, member_price: null, sort: 0, service: { name: "Mowing" } }, { service_id: EDGE, included: 0, member_price: 30, sort: 1, service: { name: "Edging" } }], ...over,
});
const membership = (over: Row = {}): Row => ({
  id: MEMBERSHIP, company_id: "co1", client_id: ANN, status: "active", starts_on: "2026-06-15", term_ends_on: "2027-06-14", renews: true, price: 45, billing: "monthly", job_id: JOB, client_cancelled_at: null, created_at: THEN,
  client: { display_name: "Ann Miller", tax_exempt: false }, plan: { id: PLAN, name: "Gold", term_months: 12 },
  job: { id: JOB, status: "active", autopay: true, pricing: "fixed", invoice_schedule: "monthly", invoice_day: 14, lines: [{ quantity: 1, unit_price: 45, taxable: false }] }, plan_id: PLAN, ...over,
});
/** Ann's own autopay, on before any of this: her agreement and her saved card, and the business's switch. */
const autopayOn = (terms = "I agree to be charged for each visit and for a monthly plan.", max_amount: number | null = 500, type = "card") => {
  world.db.tables.autopay_authorizations = [{ company_id: "co1", client_id: ANN, payment_method_id: CARD, terms, paused_at: null, revoked_at: null, accepted_at: THEN }];
  world.db.tables.client_payment_methods = [{ id: CARD, company_id: "co1", client_id: ANN, type, brand: "visa", last4: "4242", bank_name: null, wallet: null, status: "active" }];
  world.db.rpc.company_settings = () => ({ autopay: { enabled: true, max_amount } });
};
const ADD = { change: "add to plan", client_id: ANN, plan: "gold" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T15:00:00Z"));
  Object.assign(world, { fail: {}, broken: false, made: [] });
  world.db = memoryDb(
    {
      companies: [{ id: "co1", currency: "USD" }],
      clients: [{ id: ANN, company_id: "co1", display_name: "Ann Miller", tax_exempt: false, properties: [{ id: HOME, line1: "1 Oak St", city: "Salem" }] }],
      properties: [{ id: HOME, company_id: "co1", client_id: ANN }, { id: CABIN, company_id: "co1", client_id: id(99) }],
      membership_plans: [plan(), plan({ id: TERM, name: "Yearly", price: 540, billing: "term", discount_percent: null, items: [], sort: 2 })],
      membership_plan_services: [],
      services: [{ id: MOW, company_id: "co1", name: "Mowing", active: true }, { id: EDGE, company_id: "co1", name: "Edging", active: true }],
      client_memberships: [],
      quotes: [{ id: QUOTE, company_id: "co1", number: 7, client_id: ANN, status: "approved", total: 600, tax_rate: 0 }],
      crews: [{ id: CREW, company_id: "co1" }],
      invoices: [],
      visits: [],
      due_invoices: [],
    },
    { membership_plan_services: ["plan_id", "service_id"] },
    { membership_plans: { id: id(200) } },
  );
  world.db.rpc.company_settings = () => ({});
  world.db.rpc.enroll_membership = (args, w) => {
    const billing = args.p_plan === TERM ? "term" : "monthly";
    w.tables.client_memberships!.push({ id: MEMBERSHIP, company_id: "co1", client_id: ANN, plan_id: args.p_plan, job_id: JOB, billing, status: "active" });
    if (billing === "term") w.tables.invoices!.push({ id: id(300), company_id: "co1", job_id: JOB, number: 31, total: 540 });
    return MEMBERSHIP;
  };
  world.db.rpc.set_membership_renews = () => null;
  world.db.rpc.end_membership = () => JOB;
});
afterEach(() => {
  // No tool here ever writes what charges a card, whatever was asked.
  const touched = world.db.rpcs.filter((r) => /autopay|charge|payment/.test(r.fn));
  expect(touched).toEqual([]);
  vi.useRealTimers();
});

describe("change_membership: who may", () => {
  it("is the office's with Invoices, before anything is read", async () => {
    world.db.tables.client_memberships = [membership()];
    for (const c of [ctx("estimator"), ctx("crew_lead"), ctx("field_crew"), ctx("office", { permissions: ["sales", "schedule"] })]) {
      for (const args of [ADD, { change: "end today", client_id: ANN }, { change: "stop renewing", client_id: ANN }]) {
        await expect(pin("change_membership", args, c)).rejects.toThrow();
        await expect(run("change_membership", args, c)).rejects.toThrow();
      }
    }
    expect(world.db.rpcs).toEqual([]);
  });
});

describe("change_membership: add to plan", () => {
  it("fills in the property and start, says what it costs and when, and puts them on it", async () => {
    const card = await pin("change_membership", { ...ADD, repeat: { every_months: 1 } });
    expect(card).toMatchObject({ plan: "Gold", property_id: HOME, starts_on: "2026-12-22", price: "$45.00 a month" });
    expect(card.what_happens).toEqual([
      "The term runs to Dec 21, 2027, then renews.",
      "No card is charged by itself as things are: the office is told to invoice $45.00 a month, first on Jan 21, 2027. If the client's autopay is turned on later, it charges this plan too.",
      "12 visits go on the schedule, the first on Dec 22, 2026.",
      "Members get 10% off other work.",
    ]);
    const made = await run("change_membership", card);
    expect(called("enroll_membership")[0]!.args).toMatchObject({ p_plan: PLAN, p_client: ANN, p_property: HOME, p_starts_on: "2026-12-22" });
    expect(made).toMatchObject({ saved: true, client: "Ann Miller", plan: "Gold", job_id: JOB, visits_scheduled: 12, term_ends: "2027-12-21" });
    // The AI is told the same, with days as they're kept.
    expect((made.what_happens as string[])[0]).toBe("The term runs to 2027-12-21, then renews.");
    expect(world.made).toEqual([{ job: JOB, prune: false }]);
  });

  it("says when the visits aren't as many as the plan includes", async () => {
    expect((await pin("change_membership", { ...ADD, repeat: { every_weeks: 1 }, season_months: [4, 5] })).what_happens).toEqual(expect.arrayContaining([expect.stringMatching(/^8 visits go on the schedule, the first on Apr 6, 2027\./), "The plan includes 12 a term."]));
  });

  it("says when their autopay was already on: how much, to what, when first, and that the first waits", async () => {
    autopayOn();
    const today = (await pin("change_membership", ADD)).what_happens as string[];
    expect(today[1]).toBe("Autopay was already on for this client, so $45.00 a month is charged to their Visa ending 4242 by itself, first on Jan 21, 2027.");
    expect(today[2]).toBe("The first charge waits for the office's OK, since that month has already begun.");
    // Starting later, nothing waits.
    const later = (await pin("change_membership", { ...ADD, starts_on: "2027-01-01" })).what_happens as string[];
    expect(later[1]).toMatch(/by itself, first on Jan 31, 2027\.$/);
    expect(later.join(" ")).not.toMatch(/waits/);
  });

  it("says when every charge waits: terms without a monthly plan, or over the business's limit", async () => {
    autopayOn("I agree to be charged after each visit.");
    expect((await pin("change_membership", ADD)).what_happens).toContain("Each charge waits for the office's OK: their autopay terms don't mention a monthly plan.");
    autopayOn(undefined, 40);
    expect((await pin("change_membership", ADD)).what_happens).toContain("Each charge waits for the office's OK: it's over the $40.00 limit in Settings.");
    autopayOn(undefined, 40, "us_bank_account");
    expect((await pin("change_membership", ADD)).what_happens).toContain("It's over the $40.00 limit for a bank account, so the client is sent each invoice to pay instead.");
  });

  it("isn't charged by itself when their autopay is paused, their card is gone, or the business's is off", async () => {
    const off = async () => expect(((await pin("change_membership", ADD)).what_happens as string[])[1]).toMatch(/^No card is charged by itself/);
    autopayOn();
    world.db.tables.autopay_authorizations![0]!.paused_at = THEN;
    await off();
    autopayOn();
    world.db.tables.client_payment_methods![0]!.status = "removed";
    await off();
    autopayOn();
    world.db.rpc.company_settings = () => ({ autopay: { enabled: false } });
    await off();
  });

  it("refuses to run when autopay was turned on after the card", async () => {
    const card = await pin("change_membership", ADD);
    autopayOn();
    await expect(run("change_membership", card)).rejects.toThrow(/changed after the person OK'd this, so nothing was done/);
    expect(called("enroll_membership")).toEqual([]);
  });

  it("won't put a plan on a client whose card is charged by itself without a card that said so", async () => {
    autopayOn();
    // As with Full access, where a change can run with nobody asked.
    await expect(run("change_membership", ADD)).rejects.toThrow(/Nothing was done: this client's autopay is on/);
    expect(called("enroll_membership")).toEqual([]);
    // Paid by the term charges nothing, so it isn't held; nor is ending one.
    expect(await run("change_membership", { ...ADD, plan: "Yearly" })).toMatchObject({ saved: true });
    world.db.tables.client_memberships = [membership({ renews: false })];
    await expect(run("change_membership", { change: "renew again", client_id: ANN })).rejects.toThrow(/autopay is on/);
    expect(await run("change_membership", { change: "end today", client_id: ANN })).toMatchObject({ saved: true });
  });

  it("makes a draft invoice for a plan paid by the term, with tax said, and never a charge", async () => {
    autopayOn();
    world.db.rpc.company_settings = () => ({ autopay: { enabled: true }, default_tax_rate: 0.07 });
    world.db.tables.membership_plans![1]!.taxable = true;
    const card = await pin("change_membership", { ...ADD, plan: "Yearly" });
    expect(card.price).toBe("$540.00 a year plus sales tax");
    expect(card.what_happens).toEqual(expect.arrayContaining(["An invoice for $540.00 a year plus sales tax is made now, ready to send.", "No card is charged for it by itself.", "No visits scheduled: add them on the plan's job."]));
    expect(await run("change_membership", card)).toMatchObject({ draft_invoice: { number: 31, total: 540 } });
    expect(world.made).toEqual([]);
  });

  it("says a month that's already over isn't billed by itself", async () => {
    const card = await pin("change_membership", { ...ADD, starts_on: "2026-11-21" });
    expect(card.what_happens).toEqual(expect.arrayContaining([expect.stringMatching(/first on Jan 20, 2027\./), "The month to Dec 20, 2026 is over already, so it isn't billed by itself: invoice it from the plan's job."]));
  });

  it("starts a monthly plan on the next 1st from the 29th on, as the page does", async () => {
    vi.setSystemTime(new Date("2026-12-30T15:00:00Z"));
    expect(await pin("change_membership", ADD)).toMatchObject({ starts_on: "2027-01-01" });
    expect(await pin("change_membership", { ...ADD, plan: "Yearly" })).toMatchObject({ starts_on: "2026-12-30" });
  });

  it("takes the quote it was sold on, and says what's billed", async () => {
    const card = await pin("change_membership", { ...ADD, quote_id: QUOTE });
    expect(card.what_happens).toContain("Quote #7 ($600.00) becomes this plan's job. What's billed is the plan's price, not the quote's.");
    await run("change_membership", card);
    expect(called("enroll_membership")[0]!.args.p_quote).toBe(QUOTE);
  });

  it("turns down before the card what the database would, in plain words", async () => {
    const no = async (over: Row, words: RegExp) => {
      await expect(pin("change_membership", { ...ADD, ...over })).rejects.toThrow(words);
      await expect(run("change_membership", { ...ADD, ...over })).rejects.toThrow(words);
    };
    await no({ plan: undefined }, /which plan/);
    await no({ plan: "Silver" }, /no plan called "Silver".*Gold \(\$45\.00 a month · 12-month term, renews · Mowing × 12 · Edging at \$30\.00 · 10% off other work\); Yearly/);
    await no({ starts_on: "2026-11-01" }, /31 days back/);
    await no({ starts_on: "2027-01-29" }, /1st to the 28th/);
    await no({ property_id: CABIN }, /another client's/);
    await no({ start_time: "09:00" }, /give repeat too/);
    await no({ repeat: { every_weeks: 1, times: 4 } }, /end with its term/);
    await no({ repeat: {} }, /how often/);
    await no({ job_id: JOB }, /on already/);
    await no({ crew_id: id(98), repeat: { every_weeks: 1 } }, /That crew not found/);
    world.db.tables.quotes![0]!.status = "sent";
    await no({ quote_id: QUOTE }, /Only an approved quote.*quote #7 is sent/);
    world.db.tables.clients![0]!.properties.push({ id: CABIN, line1: "9 Lake Rd", city: null });
    await no({}, /which property.*1 Oak St, Salem.*9 Lake Rd/);
    world.db.tables.clients![0]!.properties = [];
    world.db.tables.client_memberships = [membership()];
    await no({}, /Ann Miller is already on Gold/);
    world.db.tables.client_memberships = [];
    world.db.tables.membership_plans![0]!.archived_at = THEN;
    await no({}, /archived/);
    expect(called("enroll_membership")).toEqual([]);
  });

  it("says so when the visits couldn't be made just now, and passes on the database's own words", async () => {
    world.broken = true;
    expect(await run("change_membership", { ...ADD, repeat: { every_months: 1 } })).toMatchObject({ saved: true, visits_scheduled: 0, note: expect.stringMatching(/made overnight/) });
    world.db.tables.client_memberships = [];
    world.fail.enroll_membership = { code: "25006", message: "cannot execute INSERT in a read-only transaction" };
    await expect(run("change_membership", ADD)).rejects.toThrow(/connected assistant can't change who's on a plan/);
  });
});

describe("change_membership: a plan they're on", () => {
  beforeEach(() => {
    world.db.tables.client_memberships = [membership()];
  });

  it("stops its renewal, saying until when it's billed, and starts it again", async () => {
    autopayOn();
    const stop = await pin("change_membership", { change: "stop renewing", client_id: ANN });
    expect(stop).toMatchObject({ plan: "Gold", job_id: JOB, ends_on: "2027-06-14", price: "$45.00 a month", what_happens: ["It's still billed each month until then.", "Autopay was already on for this client, so it's charged to their Visa ending 4242 by itself."] });
    await run("change_membership", stop);
    expect(called("set_membership_renews")[0]!.args).toEqual({ p_membership: MEMBERSHIP, p_renews: false });
    await expect(pin("change_membership", { change: "renew again", client_id: ANN })).rejects.toThrow(/renews already, on 2027-06-15/);
    world.db.tables.client_memberships = [membership({ renews: false, client_cancelled_at: "2026-12-10T15:00:00Z" })];
    const again = await pin("change_membership", { change: "renew again", client_id: ANN });
    expect(again).toMatchObject({ renews_on: "2027-06-15", what_happens: expect.arrayContaining(["The client chose on Dec 10, 2026 not to renew it. This turns that around."]) });
    await expect(pin("change_membership", { change: "stop renewing", client_id: ANN })).rejects.toThrow(/already won't renew: it ends 2027-06-14/);
  });

  it("says what's on the job now, which is what a month and a new term bill", async () => {
    const lines = [{ quantity: 2, unit_price: 30, taxable: false }];
    world.db.tables.client_memberships = [membership({ job: { ...membership().job, lines } })];
    expect(await pin("change_membership", { change: "stop renewing", client_id: ANN })).toMatchObject({ price: "$60.00 a month" });
    lines[0]!.unit_price = 290;
    world.db.tables.client_memberships = [membership({ billing: "term", price: 540, renews: false, job: { ...membership().job, autopay: false, invoice_schedule: "as_needed", lines } })];
    expect(await pin("change_membership", { change: "renew again", client_id: ANN })).toMatchObject({ price: "$580.00 a year", what_happens: ["A draft invoice for the new term is made that day. No card is charged for it by itself."] });
  });

  it("ends it today: the visits that come off, and what's still billed or owed", async () => {
    const visit = (n: number, over: Row = {}) => ({ id: id(400 + n), job_id: JOB, status: "scheduled", recurrence_key: `2027-01-0${n}`, scheduled_on: `2027-01-0${n}`, ...over });
    world.db.tables.visits = [visit(1), visit(2), visit(3, { status: "completed" }), visit(4, { recurrence_key: null }), visit(5, { recurrence_key: "2026-12-22", scheduled_on: "2026-12-22" }), visit(6, { scheduled_on: "2026-12-20" })];
    world.db.tables.invoices = [
      { company_id: "co1", job_id: JOB, number: 20, status: "sent", balance_due: 45, billing_month: "2026-12-01" },
      { company_id: "co1", job_id: JOB, number: 18, status: "paid", balance_due: 0, billing_month: "2026-11-01" },
      { company_id: "co1", job_id: JOB, number: 19, status: "void", balance_due: 45, billing_month: null },
    ];
    world.db.tables.due_invoices = [{ company_id: "co1", job_id: JOB, month: "2026-10-01" }];
    const card = await pin("change_membership", { change: "end today", client_id: ANN });
    expect(card).toMatchObject({ ends_on: "2026-12-22", visits_coming_off: 2 });
    expect(card.what_happens).toEqual(["The month to Jan 14, 2027 is still billed that day: $45.00.", "1 earlier month still waits to be invoiced.", "Still owed or in draft, and stays as it is: #20 ($45.00)."]);
    expect(await run("change_membership", card)).toMatchObject({ visits_removed: 5, client: "Ann Miller", plan: "Gold" });
    expect(called("end_membership")).toHaveLength(1);
    expect(world.made).toEqual([{ job: JOB, prune: true }]);
  });

  it("says nothing more is billed for one that hasn't started or is paid by the term, and when visits couldn't come off", async () => {
    world.db.tables.client_memberships = [membership({ starts_on: "2027-01-05" })];
    expect((await pin("change_membership", { change: "end today", client_id: ANN })).what_happens).toEqual(["Nothing more is billed for it."]);
    world.db.tables.client_memberships = [membership({ billing: "term", job: { ...membership().job, autopay: false, invoice_schedule: "as_needed" } })];
    expect((await pin("change_membership", { change: "end today", client_id: ANN })).what_happens).toEqual(["Nothing more is billed for it."]);
    world.broken = true;
    expect(await run("change_membership", { change: "end today", client_id: ANN })).toMatchObject({ visits_removed: null, note: expect.stringMatching(/couldn't be taken off/) });
  });

  it("refuses the end when the day or the schedule changed since the card, and asks which of two plans", async () => {
    const card = await pin("change_membership", { change: "end today", client_id: ANN });
    vi.setSystemTime(new Date("2026-12-23T15:00:00Z"));
    await expect(run("change_membership", card)).rejects.toThrow(/changed after the person OK'd this/);
    world.db.tables.client_memberships!.push(membership({ id: id(50), job_id: id(51), plan: { id: TERM, name: "Yearly", term_months: 12 } }));
    await expect(pin("change_membership", { change: "end today", client_id: ANN })).rejects.toThrow(/Say which plan.*Gold.*Yearly/);
    expect(await pin("change_membership", { change: "end today", client_id: ANN, plan: "yearly" })).toMatchObject({ job_id: id(51) });
    await expect(pin("change_membership", { change: "end today", client_id: ANN, plan: "Silver" })).rejects.toThrow(/not on that plan/);
    await expect(pin("change_membership", { change: "end today", client_id: ANN, crew_id: CREW })).rejects.toThrow(/Only add to plan takes crew_id/);
    expect(called("end_membership")).toEqual([]);
  });
});

describe("what the card shows", () => {
  it("names everything, and shows none of its workings", async () => {
    const card = await pin("change_membership", { ...ADD, repeat: { every_months: 1 } });
    const shown = changeDetails(card, new Map([[ANN, "Ann Miller"], [HOME, "1 Oak St"]]));
    expect(shown.map(([label]) => label)).toEqual(["Change", "Client", "Plan", "Repeat", "Property", "Starts on", "Price", "What happens"]);
    expect(JSON.stringify(shown)).not.toMatch(/Not found|version/i);
  });

  it("is in Spanish for someone who uses it, and still the same card", async () => {
    const card = await pin("change_membership", { ...ADD, plan: "Yearly" }, ctx("office", { locale: "es" }));
    expect(card.price).toMatch(/al año$/);
    expect((card.what_happens as string[])[0]).toMatch(/^El plazo corre hasta el/);
    expect(await run("change_membership", card, ctx("office"))).toMatchObject({ saved: true, price: "$540.00 a year" });
  });
});

describe("save_membership_plan", () => {
  const plans = () => world.db.tables.membership_plans!;
  const items = () => world.db.tables.membership_plan_services!;

  it("is the office's who manage Settings", async () => {
    for (const c of [ctx("estimator"), ctx("field_crew"), ctx("office", { permissions: ["prices", "invoices"] })]) {
      await expect(pin("save_membership_plan", { name: "Basic", price: 20 }, c)).rejects.toThrow();
      await expect(run("save_membership_plan", { name: "Basic", price: 20 }, c)).rejects.toThrow();
    }
    expect(plans()).toHaveLength(2);
  });

  it("adds one with the form's own choices on the card, and what's on it", async () => {
    const card = await pin("save_membership_plan", { name: "Basic", price: 19.999, services: [{ service_id: MOW, times: 4 }, { service_id: EDGE, member_price: 25 }] });
    expect(card).toMatchObject({ billing: "monthly", term_months: 12, renews: true, remind_days: 30, client_can_cancel: true, taxable: false, it_will_say: "$20.00 a month · 12-month term, renews · Mowing × 4 · Edging at $25.00", what_happens: [] });
    expect(await run("save_membership_plan", card)).toMatchObject({ saved: true, plan: "Basic", members_on_it: 0 });
    expect(plans()[2]).toMatchObject({ company_id: "co1", name: "Basic", price: 20, billing: "monthly", term_months: 12, renewal: "auto", remind_days: 30, sort: 3 });
    expect(items()).toEqual([expect.objectContaining({ plan_id: plans()[2]!.id, service_id: MOW, included: 4, member_price: null, sort: 0 }), expect.objectContaining({ service_id: EDGE, included: 0, member_price: 25, sort: 1 })]);
  });

  it("changes a price without touching who's on it, and says so", async () => {
    world.db.tables.client_memberships = [membership(), membership({ id: id(60), client_id: id(61) })];
    const card = await pin("save_membership_plan", { plan: "gold", price: 55 });
    expect(card).toMatchObject({ plan: "Gold", what_happens: ["The 2 members on it now keep the price they joined at."] });
    expect(card.it_says_now).toMatch(/^\$45\.00 a month/);
    expect(card.it_will_say).toMatch(/^\$55\.00 a month/);
    await run("save_membership_plan", card);
    expect(plans()[0]).toMatchObject({ price: 55, name: "Gold", term_months: 12 });
    expect(world.db.tables.client_memberships!.map((m) => m.price)).toEqual([45, 45]);
    expect(items()).toEqual([]);
  });

  it("says what does reach the people on it, and what comes off", async () => {
    world.db.tables.client_memberships = [membership()];
    const { what_happens } = await pin("save_membership_plan", { plan: "Gold", billing: "term", term_months: 6, services: [{ service_id: EDGE, member_price: 30 }] });
    expect(what_happens).toEqual([
      "Comes off the plan: Mowing × 12.",
      "How it's billed, renewed and taxed changes only for who joins from now on.",
      "The 1 member on it now gets the new term length from their next term.",
      "What's included, members' prices and whether they can cancel online change for the 1 member on it now too. Their visits on the schedule stay as they are.",
    ]);
  });

  it("says who a longer notice reaches at once, and nothing for a shorter one or a plan with nobody on it", async () => {
    const said = async (remind_days: number) => ((await pin("save_membership_plan", { plan: "Gold", remind_days })) as Row).what_happens;
    expect(await said(60)).toEqual([]);
    world.db.tables.client_memberships = [membership()];
    expect(await said(60)).toEqual([expect.stringMatching(/^Within the hour \(from 8 AM\), the office is reminded of members whose term ends within 60 days, .*automations/)]);
    expect(await said(7)).toEqual([]);
  });

  it("archives and brings back, and never deletes", async () => {
    const card = await pin("save_membership_plan", { plan: "Gold", archived: true });
    expect(card).toMatchObject({ archived: true, what_happens: ["Not offered to new members. Members already on one keep it until it ends."] });
    expect(card).not.toHaveProperty("it_will_say");
    expect(await run("save_membership_plan", card)).toMatchObject({ archived: true });
    expect(plans()).toHaveLength(2);
    expect(plans()[0]!.archived_at).toBeTruthy();
    await expect(pin("save_membership_plan", { plan: "Gold", price: 50 })).rejects.toThrow(/Bring it back first/);
    await run("save_membership_plan", { plan: "Gold", archived: false });
    expect(plans()[0]!.archived_at).toBeNull();
  });

  it("turns down what the form does, and a change that changes nothing", async () => {
    const no = (args: Row, words: RegExp) => expect(pin("save_membership_plan", args)).rejects.toThrow(words);
    await no({ name: "Basic" }, /needs a name and a price/);
    await no({ name: " yearly ", price: 10 }, /already a plan called "yearly"/);
    await no({ plan: "Gold", name: "Yearly" }, /already a plan called/);
    await no({ plan: "Silver", price: 10 }, /no plan called "Silver"/);
    await no({ plan: "Gold", price: 45 }, /Nothing would change/);
    await no({ plan: "Gold", archived: false }, /offered already/);
    await no({ plan: "Gold", services: [{ service_id: MOW }] }, /how many times Mowing is included/);
    await no({ plan: "Gold", services: [{ service_id: MOW, times: 1 }, { service_id: MOW, times: 2 }] }, /once/);
    await no({ plan: "Gold", services: [{ service_id: id(97), times: 1 }] }, /no price list item/);
    expect(() => membershipTools.save_membership_plan.input.parse({ name: "Basic", price: 0 })).toThrow();
    expect(() => membershipTools.save_membership_plan.input.parse({ name: "Basic", price: 5, discount_percent: 100 })).toThrow();
  });

  it("leaves nothing half done when its items can't be saved", async () => {
    world.fail.membership_plan_services = { code: "XX000", message: "Try again." };
    await expect(run("save_membership_plan", { name: "Basic", price: 20, services: [{ service_id: MOW, times: 4 }] })).rejects.toThrow(/Nothing was saved/);
    expect(plans()).toHaveLength(2);
    await expect(run("save_membership_plan", { plan: "Gold", price: 99, services: [{ service_id: MOW, times: 4 }] })).rejects.toThrow(/Nothing was saved/);
    expect(plans()[0]).toMatchObject({ name: "Gold", price: 45 });
  });

  it("refuses when somebody changed the plan after the card", async () => {
    const card = await pin("save_membership_plan", { plan: "Gold", price: 55 });
    plans()[0]!.updated_at = "2026-12-22T14:59:00Z";
    await expect(run("save_membership_plan", card)).rejects.toThrow(/changed after the person OK'd this/);
    expect(plans()[0]!.price).toBe(45);
  });
});
