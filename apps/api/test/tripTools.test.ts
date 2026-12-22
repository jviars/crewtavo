/**
 * Tavo's mileage tools (assistant-tools/trips.ts), run for real against a small database: whose trips
 * each role sees and logs, the totals and what's owed as Timesheets → Mileage works them out, and
 * what a card says being what's saved. The database's own rules are held by supabase/tests/mileage_test.sql.
 */
import { addDays, LEVEL_PERMISSIONS, localDate, type Role } from "@crewtavo/core";
import { beforeEach, describe, expect, it } from "vitest";
import { tripTools } from "../src/assistant-tools/trips";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

let db: MemoryDb;
let settings: Row;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ME, MIKE, ANA, SUB, CREW] = [id(1), id(2), id(3), id(4), id(5)];
const [TRUCK, VAN, MOWER, OLD] = [id(11), id(12), id(13), id(14)];
const TZ = "America/New_York";
const today = localDate(new Date(), TZ);
const NEW = id(90);

const ctx = (role: Role = "owner", over: Row = {}) =>
  ({ db: cappedClient(() => db), env: {}, userId: ME, companyId: "co1", timezone: TZ, role, permissions: LEVEL_PERMISSIONS[role], access: null, origin: "", assistants: { enabled: true, read_only: false }, ...over }) as never;
const list = (args: Row = {}, c = ctx()) => tripTools.list_trips.run(c, tripTools.list_trips.input.parse(args)) as Promise<Row>;
const run = (args: Row, c = ctx()) => tripTools.save_trip.run(c, tripTools.save_trip.input.parse(args)) as Promise<Row>;
const pin = (args: Row, c = ctx()) => tripTools.save_trip.pin!(c, tripTools.save_trip.input.parse(args)) as Promise<Row>;
/** As it goes after an OK: what the card pinned is written into the call, which is parsed again and run. */
const asked = async (args: Row, c = ctx()) => run({ ...args, ...(await pin(args, c)) }, c);
const trip = (n: number, over: Row = {}): Row => ({
  id: id(100 + n), company_id: "co1", user_id: ME, trip_on: today, purpose: "business", method: "typed", start_odometer: null, end_odometer: null, distance: 10, equipment_id: null, stops: null, note: null,
  pay_period_id: null, equipment_log_id: null, equipment: null, ...over,
});
const trips = () => db.tables.trips!;
const visit = (n: number, over: Row = {}): Row => ({ id: id(200 + n), company_id: "co1", title: `Stop ${n}`, status: "scheduled", scheduled_on: today, starts_at: null, route_order: n, crew_id: CREW, address: null, assignees: [], job: { client: { display_name: `Client ${n}` } }, property: { line1: `${n} Main St`, lat: 37 + n / 10, lng: -79.9 }, ...over });
const truck = (equipment: string, name: string, over: Row = {}): Row => ({ id: equipment, company_id: "co1", name, kind: "truck", status: "active", meter: "miles", meter_reading: null, meter_read_on: null, crew_id: null, ...over });

beforeEach(() => {
  settings = { mileage: { reimburse: true, rate: 0.7 }, depot: { lat: 37, lng: -79.9 } };
  db = memoryDb(
    {
      companies: [{ id: "co1", country: "US", timezone: TZ, currency: "USD" }],
      profiles: [{ user_id: ME, full_name: "Pat" }, { user_id: MIKE, full_name: "Mike" }, { user_id: ANA, full_name: "Ana" }],
      memberships: [[ME, "owner"], [MIKE, "field_crew"], [ANA, "field_crew"], [SUB, "subcontractor"]].map(([user_id, role]) => ({ company_id: "co1", user_id, role, active: true })),
      // Me and Mike are on the crew; Ana isn't.
      crews: [{ id: CREW, company_id: "co1", name: "Blue", lead_user_id: ME, active: true }],
      crew_members: [{ company_id: "co1", crew_id: CREW, user_id: MIKE }],
      equipment: [truck(TRUCK, "F-150", { meter_reading: 48000, meter_read_on: addDays(today, -2) }), truck(VAN, "Van", { kind: "other" }), truck(MOWER, "Scag", { kind: "mower", meter: "hours" }), truck(OLD, "Old Ford", { status: "retired" })],
      equipment_logs: [],
      trips: [],
      visits: [],
    },
    {},
    { trips: { id: NEW, pay_period_id: null } },
  );
  db.rpc.company_settings = () => settings;
});

describe("list_trips", () => {
  const month = { from: addDays(today, -40), to: today };
  beforeEach(() => {
    db.tables.trips = [
      trip(1, { distance: 10.4 }),
      trip(2, { distance: 5.15, trip_on: addDays(today, -1), pay_period_id: "paid", note: "Supply house" }),
      trip(3, { user_id: MIKE, distance: 32, equipment_id: TRUCK, equipment: { name: "F-150" }, method: "odometer", start_odometer: 48000, end_odometer: 48032 }),
      trip(4, { user_id: MIKE, distance: 7, equipment_id: TRUCK, equipment: { name: "F-150" }, purpose: "personal" }),
      trip(5, { user_id: ANA, distance: 21.3 }),
      trip(6, { distance: 99, trip_on: addDays(today, -60) }),
    ];
  });

  it("adds up everyone's for the office, by person and truck, with what's still owed at the rate", async () => {
    const seen = await list(month);
    expect(seen).toMatchObject({ unit: "mi", total: 5, next_offset: null, totals: { trips: 5, company_trucks: 32, personal: 7, rate: 0.7 } });
    // Pat's 10.4 (the 5.15 is paid back already) and Ana's 21.3, each at 70 cents to the cent.
    expect(seen.by_person.map((p: Row) => [p.name, p.company_trucks, p.own_cars, p.personal, p.to_pay_back])).toEqual([["Mike", 32, 0, 7, 0], ["Ana", 0, 21.3, 0, 14.91], ["Pat", 0, 15.6, 0, 7.28]]);
    expect(seen.totals.to_pay_back).toBe(22.19);
    expect(seen.by_truck).toEqual([{ equipment_id: TRUCK, name: "F-150", trips: 2, business: 32, personal: 7 }]);
    expect(seen.trips.find((x: Row) => x.trip_id === id(103))).toMatchObject({ person: "Mike", driven_in: "F-150", odometer: "48000-48032" });
    expect(seen.trips.find((x: Row) => x.trip_id === id(102))).toMatchObject({ paid_back: true, note: "Supply house", driven_in: "own car" });
    expect(seen.note).toBeUndefined();
  });

  it.each([["crew_lead", ["Mike", "Pat"]], ["estimator", ["Pat"]], ["field_crew", ["Pat"]]] as Array<[Role, string[]]>)("shows %s only theirs, says so, and leaves the rate and what's owed out", async (role, who) => {
    const seen = await list(month, ctx(role));
    expect(seen.by_person.map((p: Row) => p.name).sort()).toEqual(who);
    expect(seen.note).toMatch(/own/);
    expect(JSON.stringify(seen)).not.toMatch(/rate|to_pay_back|about_pay/);
    await expect(list({ ...month, user_id: ANA }, ctx(role))).rejects.toThrow(/office sees everyone's/);
  });

  it("says nothing is owed where the business doesn't pay mileage back", async () => {
    settings = {};
    const seen = await list(month);
    expect(seen.about_pay).toMatch(/doesn't pay mileage back/);
    expect(JSON.stringify(seen)).not.toMatch(/to_pay_back/);
  });

  it("adds up more than one request gives, and gives the trips a page at a time", async () => {
    db.tables.trips = Array.from({ length: 1500 }, (_, i) => trip(i, { id: `t${String(i).padStart(5, "0")}`, distance: 1 }));
    const first = await list({ limit: 100 });
    expect([first.total, first.totals.own_cars, first.next_offset, first.trips.length]).toEqual([1500, 1500, 100, 100]);
    const last = await list({ limit: 100, offset: 1400 });
    expect([last.totals, last.next_offset, last.trips.at(-1).trip_id]).toEqual([undefined, null, "t01499"]);
    expect(JSON.stringify(first).length).toBeLessThan(60_000);
  });

  it("starts at this week's Monday, and narrows to a truck", async () => {
    const seen = await list();
    expect(new Date(`${seen.from}T12:00:00Z`).getUTCDay()).toBe(1);
    expect((await list({ ...month, equipment_id: TRUCK })).total).toBe(2);
  });
});

describe("save_trip: logging one", () => {
  it("logs a distance today in their own car, and tells the office what it pays back", async () => {
    const card = await pin({ distance: 32, note: "Supply house" });
    expect(card).toEqual({ date: today, user_id: ME, purpose: "business", distance: 32, unit: "mi", own_car: true, pays_back: "$22.40" });
    expect(await asked({ distance: 32, note: "Supply house" })).toMatchObject({ saved: true, trip_id: NEW, distance: 32, driven_in: "own car", pays_back: 22.4 });
    expect(trips()).toEqual([{ id: NEW, company_id: "co1", user_id: ME, trip_on: today, purpose: "business", method: "typed", start_odometer: null, end_odometer: null, distance: 32, equipment_id: null, stops: null, note: "Supply house", pay_period_id: null }]);
  });

  it("never tells anyone but the office what a mile pays", async () => {
    for (const role of ["crew_lead", "estimator", "field_crew"] as const) {
      expect((await pin({ distance: 32, add_anyway: true }, ctx(role))).pays_back).toBeUndefined();
      expect((await run({ distance: 32, add_anyway: true }, ctx(role))).pays_back).toBeUndefined();
    }
  });

  it("starts in the crew's truck as the form does, from its last reading", async () => {
    db.tables.equipment![0]!.crew_id = CREW;
    expect(await pin({ odometer_end: 48032 })).toMatchObject({ equipment_id: TRUCK, odometer_start: 48000, odometer_end: 48032, how_far: "32 mi" });
    await asked({ odometer_end: 48032, user_id: MIKE });
    expect(trips()[0]).toMatchObject({ user_id: MIKE, method: "odometer", start_odometer: 48000, end_odometer: 48032, distance: 32, equipment_id: TRUCK });
    expect((await run({ distance: 4, own_car: true })).driven_in).toBe("own car");
  });

  it("questions an odometer below the truck's last reading, and warns of a start below it", async () => {
    const low = { equipment_id: TRUCK, odometer_start: 47900, odometer_end: 47950 };
    await expect(pin(low)).rejects.toThrow(/below F-150's last reading, 48,000 miles[\s\S]*reading_is_right/);
    expect(await run({ ...low, reading_is_right: true })).toMatchObject({ saved: true, warnings: [expect.stringMatching(/below the truck's last reading/)] });
    expect((await pin({ equipment_id: TRUCK, odometer_start: 47990, odometer_end: 48020 })).warnings).toHaveLength(1);
  });

  it("works today's drive out from their visits, and saves what the card said even if the day changed since", async () => {
    db.tables.visits = [visit(2), visit(1), visit(3, { property: { line1: "3 Main St", lat: null, lng: null } }), visit(4, { status: "cancelled" }), visit(5, { crew_id: null, assignees: [{ user_id: ANA }] })];
    const args = { from_visits: true, user_id: MIKE };
    const card = await pin(args);
    expect(card).toMatchObject({ from_visits: true, stops: ["Client 1, 1 Main St", "Client 2, 2 Main St"], no_address: ["Client 3, 3 Main St"], own_car: true });
    expect(card.distance).toBeGreaterThan(20);
    db.tables.visits!.push(visit(6));
    await run({ ...args, ...card });
    expect(trips()[0]).toMatchObject({ method: "visits", distance: card.distance });
    expect(trips()[0]!.stops[0]).toEqual({ visit_id: id(201), title: "Client 1, 1 Main St" });
    await expect(run({ from_visits: true, user_id: ANA, date: addDays(today, -1) })).rejects.toThrow(/no visits/);
  });

  it("asks before logging one that looks to be there already", async () => {
    db.tables.trips = [trip(1, { distance: 32 })];
    await expect(run({ distance: 32 })).rejects.toThrow(/already have a trip of 32 mi[\s\S]*add_anyway/);
    expect(await run({ distance: 32, add_anyway: true })).toMatchObject({ saved: true });
  });

  it("lets a crew lead log their own crew's, everyone else their own, and nobody a sub's", async () => {
    await expect(run({ distance: 5, user_id: ANA }, ctx("crew_lead"))).rejects.toThrow(/own crew/);
    await expect(run({ distance: 5, user_id: MIKE }, ctx("estimator"))).rejects.toThrow(/own trips/);
    await expect(run({ distance: 5, user_id: MIKE }, ctx("field_crew"))).rejects.toThrow(/own trips/);
    await expect(run({ distance: 5, user_id: SUB })).rejects.toThrow(/Subs are paid by the job/);
    expect(trips()).toEqual([]);
    await run({ distance: 5, user_id: MIKE }, ctx("crew_lead"));
    await run({ distance: 5 }, ctx("field_crew"));
    expect(trips().map((x) => x.user_id)).toEqual([MIKE, ME]);
  });

  it("turns down what the form does", async () => {
    await expect(run({})).rejects.toThrow(/how far/);
    await expect(run({ distance: 5, date: addDays(today, 1) })).rejects.toThrow(/hasn't come yet/);
    await expect(run({ odometer_start: 10, odometer_end: 5 })).rejects.toThrow(/more than the start/);
    await expect(run({ odometer_end: 50 })).rejects.toThrow(/start and at the end/);
    await expect(run({ odometer_start: 10, odometer_end: 2011 })).rejects.toThrow(/more than 2,000 between the readings/);
    await expect(run({ distance: 5, odometer_end: 5 })).rejects.toThrow(/not both/);
    await expect(run({ distance: 5, equipment_id: MOWER })).rejects.toThrow(/isn't something people drive/);
    await expect(run({ distance: 5, equipment_id: OLD })).rejects.toThrow(/retired/);
    expect(trips()).toEqual([]);
  });
});

describe("save_trip: changing and deleting one", () => {
  const T = id(101);

  it("changes only what it's told to, whichever way it was measured, from the card as without one", async () => {
    const kinds: Row[] = [
      { distance: 12, note: "Bank" },
      { distance: 32, method: "odometer", start_odometer: 47968, end_odometer: 48000, equipment_id: TRUCK, equipment: { name: "F-150" }, equipment_log_id: "l1" },
      { distance: 18.2, method: "visits", stops: [{ visit_id: id(201), title: "Client 1, 1 Main St" }] },
    ];
    for (const kind of kinds)
      for (const go of [run, asked]) {
        db.tables.trips = [trip(1, kind)];
        expect(await go({ trip_id: T, purpose: "personal" })).toMatchObject({ saved: true, purpose: "personal" });
        expect(trips()[0]).toMatchObject({ ...trip(1, kind), purpose: "personal" });
      }
  });

  it("keeps the visits a trip came from when only its distance changes, and reads them again for another day", async () => {
    const stops = [{ visit_id: id(209), title: "Before" }];
    db.tables.trips = [trip(1, { distance: 18.2, method: "visits", stops })];
    await asked({ trip_id: T, distance: 20 });
    expect(trips()[0]).toMatchObject({ method: "visits", distance: 20, stops });
    db.tables.visits = [visit(1, { scheduled_on: addDays(today, -1), assignees: [{ user_id: ME }] })];
    await asked({ trip_id: T, date: addDays(today, -1) });
    expect(trips()[0]).toMatchObject({ method: "visits", trip_on: addDays(today, -1), stops: [{ visit_id: id(201), title: "Client 1, 1 Main St" }] });
    expect(trips()[0]!.distance).not.toBe(20);
    await asked({ trip_id: T, date: today, distance: 9 });
    expect(trips()[0]).toMatchObject({ method: "typed", distance: 9, stops: null });
  });

  it("fixes an odometer it set itself without questioning it against its own reading", async () => {
    db.tables.trips = [trip(1, { distance: 32, method: "odometer", start_odometer: 47968, end_odometer: 48000, equipment_id: TRUCK, equipment: { name: "F-150" }, equipment_log_id: "l1" })];
    db.tables.equipment_logs = [{ id: "l1", company_id: "co1", equipment_id: TRUCK, meter_reading: 48000, done_on: today, created_at: "b" }, { id: "l0", company_id: "co1", equipment_id: TRUCK, meter_reading: 47968, done_on: addDays(today, -4), created_at: "a" }];
    await asked({ trip_id: T, odometer_end: 47990 });
    expect(trips()[0]).toMatchObject({ start_odometer: 47968, end_odometer: 47990, distance: 22 });
    await expect(run({ trip_id: T, odometer_start: 47900, odometer_end: 47950 })).rejects.toThrow(/below/);
  });

  it("leaves one already paid back alone, says why, and one changed since the card too", async () => {
    db.tables.trips = [trip(1, { pay_period_id: "p1" })];
    await expect(pin({ trip_id: T, distance: 5 })).rejects.toThrow(/already paid back/);
    await expect(run({ trip_id: T, delete: true })).rejects.toThrow(/already paid back/);
    db.tables.trips = [trip(1)];
    const card = await pin({ trip_id: T, delete: true });
    expect(card).toEqual({ trip_was: `${today} · 10 mi · Pat` });
    trips()[0]!.distance = 11;
    await expect(run({ trip_id: T, delete: true, ...card })).rejects.toThrow(/changed since/);
    expect(trips()).toHaveLength(1);
  });

  it("deletes one after an OK, never by itself below Full access", async () => {
    db.tables.trips = [trip(1), trip(2)];
    for (const level of ["full_no_money", "areas"]) await expect(run({ trip_id: T, delete: true }, ctx("owner", { access: { level, areas: ["time"] } }))).rejects.toThrow(/needs the person's OK/);
    await expect(run({ trip_id: T, delete: true, note: "x" })).rejects.toThrow(/nothing else/);
    await expect(run({ delete: true })).rejects.toThrow(/which trip/);
    expect(await run({ trip_id: T, delete: true }, ctx("owner", { access: { level: "full", areas: [] } }))).toEqual({ deleted: `${today} · 10 mi · Pat` });
    expect(trips().map((x) => x.id)).toEqual([id(102)]);
  });

  it("keeps everyone to the trips that are theirs to change, and a trip with its driver", async () => {
    db.tables.trips = [trip(1, { user_id: ANA })];
    for (const role of ["crew_lead", "estimator", "field_crew"] as const) await expect(run({ trip_id: T, distance: 5 }, ctx(role))).rejects.toThrow(/isn't yours/);
    await expect(run({ trip_id: T, user_id: MIKE })).rejects.toThrow(/whoever drove it/);
    await expect(run({ trip_id: T })).rejects.toThrow(/what to change/);
    expect(trips()[0]!.distance).toBe(10);
  });
});
