/**
 * Tavo's equipment tools (assistant-tools/equipmentLogs.ts), run for real against a small database:
 * who sees what machines cost, which are free, a log with its schedule, reading and cost, adding and
 * changing a machine, and booking one. The database's own policies are held by supabase/tests; the
 * schedule's clash check and its write by their own tests, so both are stood in for here.
 */
import { addDays, LEVEL_PERMISSIONS, localDate, type Role } from "@crewtavo/core";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

installSpanish();

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb, saved: [] as unknown[], checked: [] as unknown[], warnings: [] as string[] }));
vi.mock("../src/services/schedule", async (original) => ({
  ...(await original<typeof import("../src/services/schedule")>()),
  lookAtVisits: async () => world.db.tables.visits!,
  visitWarnings: async (_scope: unknown, planned: unknown[]) => (world.checked.push(...planned), world.warnings),
  updateVisit: async (_scope: unknown, id: string, body: unknown) => void world.saved.push({ id, body }),
}));
const { equipmentTools } = await import("../src/assistant-tools/equipmentLogs");

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ME, MIKE, CREW, OTHER_CREW] = [id(1), id(2), id(3), id(4)];
const [TRUCK, MOWER, SKID, OLD] = [id(11), id(12), id(13), id(14)];
const VISIT = id(21);
const TZ = "America/New_York";
const today = localDate(new Date(), TZ);

const ctx = (role: Role = "owner", over: Row = {}) =>
  ({ db: cappedClient(() => world.db), env: {}, userId: ME, companyId: "co1", timezone: TZ, role, permissions: LEVEL_PERMISSIONS[role], access: null, origin: "", assistants: { enabled: true, read_only: false }, ...over }) as never;
type Name = keyof typeof equipmentTools;
const run = async (name: Name, args: Row = {}, c = ctx()) => (await (equipmentTools[name].run as (c: never, a: unknown) => Promise<Row>)(c, equipmentTools[name].input.parse(args)));
/** What the card shows, then the same call run as it was OK'd: the pinned input, parsed again. */
const pin = (name: Exclude<Name, "list_equipment">, args: Row, c = ctx()) => (equipmentTools[name].pin as (c: never, a: unknown) => Promise<Row>)(c, equipmentTools[name].input.parse(args));
const asked = async (name: Exclude<Name, "list_equipment">, args: Row, c = ctx()) => run(name, { ...args, ...(await pin(name, args, c)) }, c);

const machine = (n: string, name: string, over: Row = {}): Row => ({
  id: n, company_id: "co1", name, kind: "mower", status: "active", crew_id: null, make: null, model: null, year: null, serial: null, plate: null,
  meter: "hours", meter_reading: null, meter_read_on: null, purchased_on: null, notes: null, ...over,
});
const due = (equipment_id: string, name: string, over: Row = {}): Row => ({
  plan_id: `plan-${name}`, company_id: "co1", equipment_id, name, state: "ok", days_left: 100, meter_left: null, meter: "hours", every_count: 1, every_unit: "year", every_meter: null,
  last_done_on: null, last_done_meter: null, next_due_on: null, next_due_meter: null, notes: null, ...over,
});
const table = (name: string) => world.db.tables[name] ?? [];

beforeEach(() => {
  world.saved = [];
  world.checked = [];
  world.warnings = [];
  world.db = memoryDb(
    {
      companies: [{ id: "co1", currency: "USD" }],
      profiles: [{ user_id: ME, full_name: "Pat", locale: "en" }, { user_id: MIKE, full_name: "Mike", locale: "en" }],
      memberships: [{ company_id: "co1", user_id: ME, role: "owner", active: true }],
      crews: [{ id: CREW, company_id: "co1", name: "Blue crew", lead_user_id: ME }, { id: OTHER_CREW, company_id: "co1", name: "Red crew", lead_user_id: MIKE }],
      crew_members: [{ company_id: "co1", crew_id: CREW, user_id: ME }],
      equipment: [
        machine(TRUCK, "Ford F-250", { kind: "truck", meter: "miles", meter_reading: 84210, meter_read_on: addDays(today, -3), crew_id: CREW, plate: "ABC 123" }),
        machine(MOWER, "Scag 61", { meter_reading: 500, meter_read_on: addDays(today, -1) }),
        machine(SKID, "Skid steer", { kind: "machine", status: "in_shop" }),
        machine(OLD, "Old mower", { status: "retired" }),
      ],
      equipment_plans: [{ id: "p-oil", company_id: "co1", equipment_id: TRUCK, name: "Oil change", active: true }, { id: "p-tires", company_id: "co1", equipment_id: TRUCK, name: "Rotate tires", active: true }],
      equipment_due: [
        due(TRUCK, "Oil change", { plan_id: "p-oil", meter: "miles", state: "due_soon", days_left: 60, meter_left: 390, every_meter: 5000 }),
        due(MOWER, "Sharpen blades", { state: "overdue", days_left: null, meter_left: -4, every_meter: 25 }),
      ],
      equipment_paperwork: [{ id: "doc1", company_id: "co1", equipment_id: TRUCK, kind: "registration", name: null, expires_on: addDays(today, 9), days_left: 9, state: "due_soon", notes: null }],
      equipment_documents: [{ id: "doc1", company_id: "co1", equipment_id: TRUCK, kind: "registration", name: null, expires_on: addDays(today, 9) }],
      equipment_logs: [],
      equipment_financials: [{ company_id: "co1", equipment_id: TRUCK, purchase_price: 41000 }],
      expenses: [{ id: "e1", company_id: "co1", user_id: ME, equipment_id: TRUCK, amount: 640, incurred_on: today, vendor: "Brake Shop", logs: [{ kind: "repair" }] }, { id: "e2", company_id: "co1", user_id: MIKE, equipment_id: TRUCK, amount: 60.5, incurred_on: today, logs: [] }],
      visits: [],
    },
    {},
    { equipment: { id: id(50) }, equipment_logs: { id: id(60) }, expenses: { id: id(70) } },
  );
  world.db.rpc.equipment_conflicts = () => [];
});

describe("list_equipment", () => {
  it("lists every machine in use with what's due next, and what each cost to keep for the office", async () => {
    const seen = await run("list_equipment");
    expect(seen).toMatchObject({ total: 3, next_offset: null });
    expect(seen.note).toBeUndefined();
    const [truck, mower, skid] = seen.equipment;
    expect(truck).toMatchObject({ equipment_id: TRUCK, name: "Ford F-250", status: "in service", crew: "Blue crew", reading: "84,210 miles", upkeep_this_year: { repairs: 640, service: 60.5 } });
    // Both due soon: the sooner date, the tags', before the oil.
    expect(truck.next).toEqual({ what: "Registration", when: "Runs out in 9 days", state: "due_soon" });
    expect(mower.next).toEqual({ what: "Sharpen blades", when: "4 hours over", state: "overdue" });
    expect(skid).toMatchObject({ status: "in the shop", next: null, reading: null });
    expect((await run("list_equipment", { status: "retired" })).equipment.map((e: Row) => e.name)).toEqual(["Old mower"]);
    expect((await run("list_equipment", { search: "abc" })).equipment.map((e: Row) => e.name)).toEqual(["Ford F-250"]);
  });

  it("pages in a fixed order with the true total", async () => {
    const first = await run("list_equipment", { limit: 2 });
    expect([first.total, first.next_offset, first.equipment.length]).toEqual([3, 2, 2]);
    expect((await run("list_equipment", { limit: 2, offset: 2 })).equipment.map((e: Row) => e.name)).toEqual(["Skid steer"]);
  });

  it.each(["estimator", "crew_lead", "field_crew"] as const)("leaves what they cost out for %s, their own expenses too, and says so", async (role) => {
    for (const args of [{}, { equipment_id: TRUCK }]) {
      const seen = await run("list_equipment", args, ctx(role));
      expect(seen.note).toMatch(/cost is left out/);
      expect(JSON.stringify(seen)).not.toMatch(/640|41000|60\.5|upkeep/);
    }
  });

  it("leaves it out for the office without Job costs too", async () => {
    expect((await run("list_equipment", {}, ctx("office", { permissions: [] }))).note).toMatch(/cost is left out/);
  });

  it("says which are free on a day, and never that one in the shop is", async () => {
    world.db.rpc.equipment_conflicts = (args) => (args.p_day === "2026-12-24" ? [{ equipment_id: MOWER, visit_id: VISIT, title: "Ramirez cleanup", starts_at: "2026-12-24T14:00:00Z", ends_at: "2026-12-24T16:30:00Z" }] : []);
    const seen = await run("list_equipment", { free_on: "2026-12-24" });
    expect(seen.equipment.map((e: Row) => [e.name, e.free])).toEqual([["Ford F-250", true], ["Scag 61", false], ["Skid steer", false]]);
    expect(seen.equipment[1].booked_on).toEqual([{ visit_id: VISIT, title: "Ramirez cleanup", time: "09:00-11:30" }]);
    expect(world.db.rpcs.at(-1)!.args).toMatchObject({ p_equipment: [TRUCK, MOWER, SKID], p_starts: null, p_ends: null });
    await run("list_equipment", { free_on: "2026-12-24", start_time: "08:00", end_time: "10:00", equipment_id: MOWER });
    expect(world.db.rpcs.at(-1)!.args).toMatchObject({ p_equipment: [MOWER], p_starts: "2026-12-24T13:00:00.000Z", p_ends: "2026-12-24T15:00:00.000Z" });
    await expect(run("list_equipment", { start_time: "08:00" })).rejects.toThrow(/day/);
  });

  it("doesn't tell field crew a machine is free, since they see only their own visits' bookings", async () => {
    const seen = await run("list_equipment", { free_on: "2026-12-24" }, ctx("field_crew"));
    expect(seen.equipment.map((e: Row) => e.free)).toEqual([undefined, undefined, false]);
    expect(seen.note).toMatch(/visits you're on/);
  });

  it("gives one machine in full, its log a page at a time", async () => {
    world.db.tables.equipment_logs = Array.from({ length: 12 }, (_, i) => ({ id: `l${String(i).padStart(2, "0")}`, company_id: "co1", equipment_id: TRUCK, kind: "reading", title: null, done_on: addDays(today, -i), created_at: "x", meter_reading: 84210 - i * 10, notes: null, user_id: MIKE, expense: null }));
    world.db.tables.visits = [{ id: VISIT, company_id: "co1", title: "Haul mulch", status: "scheduled", scheduled_on: addDays(today, 1), starts_at: null, ends_at: null, "visit_equipment.equipment_id": TRUCK }];
    const seen = await run("list_equipment", { equipment_id: TRUCK });
    expect(seen).toMatchObject({ name: "Ford F-250", plate: "ABC 123", cost: { bought_for: 41000, upkeep_in_all: { repairs: 640, service: 60.5 } }, log_total: 12, next_offset: 10 });
    expect(seen.schedules).toEqual([expect.objectContaining({ schedule: "Oil change", every: "Every 5,000 miles or 1 year", state: "due_soon" })]);
    expect(seen.paperwork).toEqual([expect.objectContaining({ paper: "Registration", good_through: addDays(today, 9) })]);
    expect(seen.booked).toEqual([{ visit_id: VISIT, title: "Haul mulch", date: addDays(today, 1), time: "anytime" }]);
    expect(seen.log).toHaveLength(10);
    expect(seen.log[0]).toMatchObject({ date: today, reading: "84,210 miles", by: "Mike" });
    expect((await run("list_equipment", { equipment_id: TRUCK, offset: 10 })).next_offset).toBeNull();
  });
});

describe("log_equipment", () => {
  it("settles the schedule it's on, under the schedule's name, for field crew as for anyone", async () => {
    const card = await pin("log_equipment", { equipment_id: TRUCK, kind: "service", title: "Changed the oil, 10W-30", schedule: "oil", reading: 84300 }, ctx("field_crew"));
    expect(card).toMatchObject({ date: today, title: "Oil change", schedule: "Oil change", notes: "Changed the oil, 10W-30" });
    expect(card.last_reading).toMatch(/^84,210 miles · /);
    const made = await asked("log_equipment", { equipment_id: TRUCK, kind: "service", title: "Changed the oil, 10W-30", schedule: "oil", reading: 84300 }, ctx("field_crew"));
    expect(made).toMatchObject({ saved: true, title: "Oil change", reading: "84,300 miles", next: { schedule: "Oil change", when: "Due in 390 miles" } });
    expect(table("equipment_logs")).toEqual([expect.objectContaining({ company_id: "co1", equipment_id: TRUCK, kind: "service", plan_id: "p-oil", title: "Oil change", done_on: today, meter_reading: 84300, notes: "Changed the oil, 10W-30" })]);
    expect(table("expenses")).toHaveLength(2);
  });

  it("asks which schedule a service settles when the machine has some, and takes none for an answer", async () => {
    await expect(run("log_equipment", { equipment_id: TRUCK, kind: "service", title: "Greased it" })).rejects.toThrow(/Oil change, Rotate tires/);
    await asked("log_equipment", { equipment_id: TRUCK, kind: "service", title: "Greased it", schedule: null });
    expect(table("equipment_logs")[0]).toMatchObject({ plan_id: null, title: "Greased it" });
    await run("log_equipment", { equipment_id: MOWER, kind: "service", title: "Greased it" });
    expect(table("equipment_logs")).toHaveLength(2);
  });

  it("questions a reading below the last one, and saves it only once told it's right", async () => {
    const low = { equipment_id: MOWER, kind: "reading", reading: 480 };
    await expect(pin("log_equipment", low)).rejects.toThrow(/480 hours is below Scag 61's last reading, 500 hours/);
    await expect(run("log_equipment", low)).rejects.toThrow(/reading_is_right/);
    expect(table("equipment_logs")).toEqual([]);
    await asked("log_equipment", { ...low, reading_is_right: true });
    expect(table("equipment_logs")[0]).toMatchObject({ kind: "reading", meter_reading: 480, title: null });
  });

  it("holds a reading for an earlier day to the ones around that day", async () => {
    world.db.tables.equipment_logs = [{ id: "l1", company_id: "co1", equipment_id: MOWER, meter_reading: 450, done_on: addDays(today, -20), created_at: "x" }];
    const then = (reading: number) => ({ equipment_id: MOWER, kind: "reading", reading, date: addDays(today, -10) });
    await expect(run("log_equipment", then(440))).rejects.toThrow(/below/);
    await expect(run("log_equipment", then(520))).rejects.toThrow(/above/);
    expect(await run("log_equipment", then(470))).toMatchObject({ saved: true });
  });

  it("adds the cost as the person's own upkeep expense on the machine, tied to the log", async () => {
    const card = await pin("log_equipment", { equipment_id: MOWER, kind: "repair", title: "New belt", cost: 88.504, vendor: "Mower Mart", to_pay_back: true }, ctx("field_crew", { locale: "es" }));
    expect(card.expense_category).not.toBe("Equipment upkeep");
    const made = await asked("log_equipment", { equipment_id: MOWER, kind: "repair", title: "New belt", cost: 88.504, vendor: "Mower Mart", to_pay_back: true }, ctx("field_crew"));
    expect(made.cost).toMatchObject({ amount: 88.5, category: "Equipment upkeep", to_pay_back: true });
    expect(table("expenses").at(-1)).toMatchObject({ user_id: ME, equipment_id: MOWER, category: "Equipment upkeep", description: "New belt: Scag 61", vendor: "Mower Mart", amount: 88.5, incurred_on: today, reimbursable: true });
    expect(table("equipment_logs")[0]).toMatchObject({ kind: "repair", title: "New belt", expense_id: id(70) });
  });

  it("asks about a cost that looks to be in already, and saves neither", async () => {
    world.db.tables.expenses![0] = { ...world.db.tables.expenses![0], receipt_total: null, invoice_number: null, category: "Equipment upkeep", job: null };
    const again = { equipment_id: TRUCK, kind: "repair", title: "Brakes", cost: 640, vendor: "Brake Shop" };
    await expect(run("log_equipment", again)).rejects.toThrow(/already in[\s\S]*log the work without the cost/);
    expect([table("equipment_logs").length, table("expenses").length]).toEqual([0, 2]);
    await run("log_equipment", { ...again, add_anyway: true });
    expect([table("equipment_logs").length, table("expenses").length]).toEqual([1, 3]);
  });

  it("keeps nothing when the cost can't be added", async () => {
    world.db.unique = { expenses: ["company_id"] };
    await expect(run("log_equipment", { equipment_id: MOWER, kind: "repair", title: "New belt", cost: 90 })).rejects.toThrow(/Nothing was saved/);
    expect(table("equipment_logs")).toEqual([]);
  });

  it("doesn't say nothing was saved when the work couldn't be taken back out", async () => {
    world.db.unique = { expenses: ["company_id"] };
    const c = ctx() as Row;
    const from = c.db.from;
    c.db.from = (name: string) => (name === "equipment_logs" ? { ...from(name), delete: () => from("nothing").delete() } : from(name));
    await expect(run("log_equipment", { equipment_id: MOWER, kind: "repair", title: "New belt", cost: 90 }, c as never)).rejects.toThrow(/The work was saved, but its cost wasn't/);
    expect(table("equipment_logs")).toHaveLength(1);
  });

  it("is one log and one cost when the same call runs again, and finishes one cut short", async () => {
    const call = ctx("owner", { chatProject: { chatId: "c", answerId: "a", callId: "k" } });
    const args = { equipment_id: MOWER, kind: "repair", title: "New belt", cost: 90, reading: 510 };
    await run("log_equipment", args, call);
    world.db.tables.equipment!.find((m) => m.id === MOWER)!.meter_reading = 600;
    const [log] = table("equipment_logs");
    log!.expense_id = null;
    expect(await run("log_equipment", args, call)).toMatchObject({ saved: true, cost: { amount: 90 } });
    expect([table("equipment_logs").length, table("expenses").length]).toEqual([1, 3]);
    expect(log!.expense_id).toBe(table("expenses").at(-1)!.id);
  });

  it("won't put a cost in by itself where the assistant may change machines but not money", async () => {
    const access = { level: "areas", areas: ["stock"] };
    await expect(run("log_equipment", { equipment_id: MOWER, kind: "repair", title: "New belt", cost: 90 }, ctx("owner", { access }))).rejects.toThrow(/save_expense/);
    expect(await run("log_equipment", { equipment_id: MOWER, kind: "repair", title: "New belt" }, ctx("owner", { access }))).toMatchObject({ saved: true });
  });

  it("keeps a reading's or a note's words once, from the card as without one", async () => {
    for (const go of [run, asked]) {
      world.db.tables.equipment_logs = [];
      await go("log_equipment", { equipment_id: MOWER, kind: "reading", reading: 510, title: "After the Lee job", notes: "Runs rough" });
      await go("log_equipment", { equipment_id: MOWER, kind: "note", title: "Seat is torn" });
      expect(table("equipment_logs").map((l) => [l.title, l.notes])).toEqual([[null, "After the Lee job. Runs rough"], [null, "Seat is torn"]]);
    }
  });

  it("turns down what the form does", async () => {
    await expect(run("log_equipment", { equipment_id: MOWER, kind: "repair" })).rejects.toThrow(/what was done/);
    await expect(run("log_equipment", { equipment_id: MOWER, kind: "reading" })).rejects.toThrow(/Give the reading/);
    await expect(run("log_equipment", { equipment_id: MOWER, kind: "note" })).rejects.toThrow(/note/);
    await expect(run("log_equipment", { equipment_id: MOWER, kind: "note", notes: "Loud", date: addDays(today, 1) })).rejects.toThrow(/hasn't come yet/);
    await expect(run("log_equipment", { equipment_id: id(99), kind: "note", notes: "Loud" })).rejects.toThrow(/not found/);
    expect(table("equipment_logs")).toEqual([]);
  });
});

describe("save_equipment", () => {
  it.each([["field_crew", {}], ["estimator", { permissions: [] }], ["office", { permissions: [] }]] as Array<[Role, Row]>)("is refused to %s without Equipment, before any card", async (role, over) => {
    for (const go of [pin, run] as const) await expect(go("save_equipment", { equipment_id: MOWER, status: "in_shop" }, ctx(role, over))).rejects.toThrow(/role/);
    expect(table("equipment")[1]!.status).toBe("active");
  });

  it("adds one as the form does, with the schedules it ticks, said on the card", async () => {
    const args = { name: "Big Tex trailer", kind: "trailer", paperwork: { kind: "registration", good_through: "2027-03-31" } };
    const crewLead = ctx("crew_lead", { permissions: ["equipment"] });
    expect(await pin("save_equipment", args, crewLead)).toEqual({ tracks: "none", status: "active", maintenance_schedules: ["Check tires, lights and brakes", "Grease wheel bearings"] });
    const made = await asked("save_equipment", args, crewLead);
    expect(made).toMatchObject({ saved: true, status: "in service", paperwork: "Registration" });
    expect(table("equipment").at(-1)).toMatchObject({ company_id: "co1", name: "Big Tex trailer", kind: "trailer", meter: "none", status: "active" });
    expect(table("equipment_plans").slice(2)).toEqual([expect.objectContaining({ equipment_id: id(50), name: "Check tires, lights and brakes", every_count: 3, every_unit: "month", every_meter: null }), expect.objectContaining({ name: "Grease wheel bearings" })]);
    expect(table("equipment_documents").at(-1)).toMatchObject({ equipment_id: id(50), kind: "registration", expires_on: "2027-03-31" });
  });

  it("names the schedules in the language of whoever adds it", async () => {
    world.db.tables.profiles![0]!.locale = "es";
    await run("save_equipment", { name: "Remolque", kind: "trailer" });
    expect(table("equipment_plans").at(-1)!.name).not.toBe("Grease wheel bearings");
  });

  it("asks about one by the same name, and what's missing", async () => {
    await expect(run("save_equipment", { name: "scag 61", kind: "mower" })).rejects.toThrow(/already one called Scag 61/);
    await expect(run("save_equipment", { kind: "mower" })).rejects.toThrow(/name/);
    await expect(run("save_equipment", { name: "New one" })).rejects.toThrow(/kind/);
    await run("save_equipment", { name: "scag 61", kind: "mower", add_anyway: true });
    expect(table("equipment")).toHaveLength(5);
  });

  it("marks one in the shop, saying which visits it's still booked on", async () => {
    world.db.tables.visits = [{ id: VISIT, company_id: "co1", title: "Lee mowing", status: "scheduled", scheduled_on: addDays(today, 1), starts_at: null, ends_at: null, "visit_equipment.equipment_id": MOWER }];
    const args = { equipment_id: MOWER, status: "in_shop" };
    expect((await pin("save_equipment", args)).still_booked_on).toEqual([expect.stringMatching(/^Lee mowing · /)]);
    expect(await asked("save_equipment", args)).toMatchObject({ saved: true, changed: ["status"], still_booked_on: [{ visit_id: VISIT }] });
    expect(table("equipment")[1]).toMatchObject({ status: "in_shop", name: "Scag 61" });
  });

  it("clears what it's told to and keeps the rest", async () => {
    await run("save_equipment", { equipment_id: TRUCK, crew_id: null, plate: "" });
    expect(table("equipment")[0]).toMatchObject({ crew_id: null, plate: null, name: "Ford F-250", meter_reading: 84210 });
    await expect(run("save_equipment", { equipment_id: TRUCK })).rejects.toThrow(/what to change/);
    await expect(run("save_equipment", { equipment_id: TRUCK, reading: 90000 })).rejects.toThrow(/log_equipment/);
    await expect(run("save_equipment", { equipment_id: TRUCK, crew_id: id(98) })).rejects.toThrow(/crew not found/);
  });

  it("renews tags with the database's own function, and adds a paper that isn't there", async () => {
    world.db.rpc.renew_equipment_document = (args, db) => ((db.tables.equipment_documents!.find((d) => d.id === args.p_document)!.expires_on = args.p_expires_on), "log");
    const tags = { equipment_id: TRUCK, paperwork: { kind: "registration", good_through: "2027-12-31" } };
    expect((await pin("save_equipment", tags)).good_through_now).toBeTruthy();
    expect(await asked("save_equipment", tags)).toMatchObject({ saved: true, paperwork: "Registration", good_through: "2027-12-31", was_good_through: addDays(today, 9) });
    expect(world.db.rpcs.at(-1)).toMatchObject({ fn: "renew_equipment_document", args: { p_document: "doc1", p_expires_on: "2027-12-31" } });
    // Run again, it's already so: no second line in the log.
    await expect(run("save_equipment", tags)).rejects.toThrow(/already down as good through 2027-12-31/);
    await run("save_equipment", { equipment_id: TRUCK, paperwork: { kind: "inspection", good_through: "2027-06-30" } });
    expect(table("equipment_documents").at(-1)).toMatchObject({ kind: "inspection", expires_on: "2027-06-30" });
    await expect(run("save_equipment", { equipment_id: TRUCK, paperwork: { kind: "inspection", good_through: null } })).rejects.toThrow(/good through/);
    await expect(run("save_equipment", { ...tags, name: "New name" })).rejects.toThrow(/change of its own/);
  });
});

describe("book_equipment", () => {
  const visit = (over: Row = {}): Row => ({ id: VISIT, title: "Ramirez cleanup", status: "scheduled", scheduled_on: "2026-12-24", starts_at: null, ends_at: null, crew_id: OTHER_CREW, job_id: "j", property_id: "pr", assignees: [{ user_id: MIKE }], equipment: [{ equipment_id: TRUCK }], ...over });
  beforeEach(() => {
    world.db.tables.visits = [visit()];
  });

  it("adds a machine beside what's on the visit, warning only of what the machine brings", async () => {
    world.warnings = ["Skid steer is also booked on Lee patio."];
    const args = { visit_id: VISIT, equipment_ids: [SKID] };
    expect(await pin("book_equipment", args)).toEqual({ warnings: ["Skid steer is in the shop.", "Skid steer is also booked on Lee patio."] });
    expect(world.checked).toEqual([expect.objectContaining({ id: VISIT, crew_id: null, job_id: null, assignees: [], equipment: [{ equipment_id: SKID }] })]);
    expect(await asked("book_equipment", args)).toMatchObject({ saved: true, visit: "Ramirez cleanup", date: "2026-12-24", equipment_on_it: ["Ford F-250", "Skid steer"], warnings: [expect.any(String), expect.any(String)] });
    expect(world.saved).toEqual([{ id: VISIT, body: { equipment_ids: [TRUCK, SKID] } }]);
  });

  it("takes one off and leaves the rest", async () => {
    world.db.tables.visits = [visit({ equipment: [{ equipment_id: TRUCK }, { equipment_id: MOWER }] })];
    await asked("book_equipment", { visit_id: VISIT, equipment_ids: [TRUCK], take_off: true });
    expect(world.saved).toEqual([{ id: VISIT, body: { equipment_ids: [MOWER] } }]);
    await expect(run("book_equipment", { visit_id: VISIT, equipment_ids: [SKID], take_off: true })).rejects.toThrow(/not on that visit/);
  });

  it("refuses a retired machine, one already on it, one that isn't there, and a cancelled visit", async () => {
    const book = (equipment_ids: string[]) => run("book_equipment", { visit_id: VISIT, equipment_ids });
    await expect(book([OLD])).rejects.toThrow(/retired/);
    await expect(book([TRUCK])).rejects.toThrow(/already on that visit/);
    await expect(book([id(99)])).rejects.toThrow(/isn't there/);
    world.db.tables.visits = [visit({ status: "cancelled" })];
    await expect(book([MOWER])).rejects.toThrow(/cancelled/);
    expect(world.saved).toEqual([]);
  });

  it("holds a crew lead without Schedule to their own crew's visits, and turns field crew down", async () => {
    const lead = ctx("crew_lead", { permissions: [] });
    const args = { visit_id: VISIT, equipment_ids: [MOWER] };
    await expect(pin("book_equipment", args, lead)).rejects.toThrow(/own crew/);
    await expect(run("book_equipment", args, ctx("field_crew"))).rejects.toThrow(/role/);
    await expect(run("book_equipment", args, ctx("estimator", { permissions: [] }))).rejects.toThrow(/role/);
    world.db.tables.visits = [visit({ crew_id: CREW })];
    expect(await run("book_equipment", args, lead)).toMatchObject({ saved: true });
  });
});
