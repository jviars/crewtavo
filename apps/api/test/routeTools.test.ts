/**
 * organize_route (assistant-tools/routes.ts), run for real against a small database: one crew's day as
 * before, and several days and crews at once, planned before the card and saved as they were OK'd, with
 * the days that changed since, or that someone ordered by hand, left alone and named.
 */
import { LEVEL_PERMISSIONS, type Permission, type Role } from "@crewtavo/core";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeTools } from "../src/assistant-tools/routes";
import { changeDetails, namesFor } from "../src/services/assistantChat";
import { saveRoute, undoRoute } from "../src/services/routes";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const lookups = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock("../src/services/external", async (original) => ({
  ...(await original<typeof import("../src/services/external")>()),
  geocodeAddress: async (address: string) => (lookups.asked.push(address), { lat: 37.15, lng: -80.5, formatted: address, country: "US", source: "census" }),
}));

installSpanish();

const MON = "2099-06-01";
const TUE = "2099-06-02";
const WED = "2099-06-03";
const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b1";

let db: MemoryDb;
let client: ReturnType<typeof cappedClient>;
const ctx = (role: Role = "owner", permissions: readonly Permission[] = LEVEL_PERMISSIONS[role]) =>
  ({ db: client, env: {}, userId: "user-1", companyId: "co1", timezone: "America/New_York", country: "US", role, permissions, access: null, origin: "", assistants: { enabled: true, read_only: false } }) as never;
const tool = routeTools.organize_route;
const run = (args: Row, who = ctx()): Promise<any> => tool.run(who, tool.input.parse(args));
/** What the chat does: pin, write that into the call, and after the OK run what the call says. */
const card = async (args: Row, who = ctx()): Promise<Row> => ({ ...args, ...(await tool.pin!(who, tool.input.parse(args))) });
const at = (date: string, time: string) => new Date(`${date}T${time}:00-04:00`).toISOString();
let made = 0;
/** Out of order on purpose: the farthest first. */
const visit = (over: Row = {}, north = 10 - made): Row => {
  const n = ++made;
  return { id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, company_id: "co1", title: `Mow ${n}`, kind: "job", status: "scheduled", scheduled_on: MON, starts_at: null, ends_at: null, route_order: null, time_fixed: false, crew_id: A, property: { id: `p${n}`, line1: `${n} Main St`, city: "Radford", lat: 37.1 + north / 100, lng: -80.5 }, job: { number: n, visit_duration_min: 30, client: { display_name: `Client ${n}` } }, ...over };
};
const order = (date: string, crew: string | null) => db.tables.visits!.filter((v) => v.scheduled_on === date && v.crew_id === crew).map((v) => v.route_order);

beforeEach(() => {
  made = 0;
  lookups.asked = [];
  db = memoryDb({
    companies: [{ id: "co1", timezone: "America/New_York", country: "US" }],
    crews: [{ id: A, company_id: "co1", name: "Alpha", active: true }, { id: B, company_id: "co1", name: "Bravo", active: true }],
    visits: [],
    routes: [],
  });
  db.rpc.company_settings = () => ({ depot: { lat: 37.1, lng: -80.5 }, working_hours: { start: "08:00", end: "17:00" } });
  db.rpc.my_crew_ids = () => [A];
  client = cappedClient(() => db);
});
afterEach(() => vi.useRealTimers());

describe("one crew's day", () => {
  it("is organized as before, with the visits with no crew when crew_id is null", async () => {
    db.tables.visits = [visit(), visit(), visit({ crew_id: null }), visit({ crew_id: null })];
    const answer = await run({ date: MON, crew_id: A });
    expect(answer).toMatchObject({ saved: true, changed: 2, stops: [{ order: 1, client: "Client 2" }, { order: 2, client: "Client 1" }] });
    expect(order(MON, A)).toEqual([2, 1]);
    expect(order(MON, null)).toEqual([null, null]);
    expect((await run({ date: MON, crew_id: null })).changed).toBe(2);
    expect(db.tables.routes).toMatchObject([{ crew_id: A, by_hand: false }, { crew_id: null }]);
  });

  it("asks which crew when none is said and crews are out, on the card and off it, and saves nothing", async () => {
    db.tables.visits = [visit(), visit({ crew_id: B }), visit({ crew_id: null })];
    for (const go of [run, card]) await expect(go({ date: MON })).rejects.toThrow("which crews? With visits then: Alpha (1 visit), Bravo (1 visit), and 1 visit has no crew.");
    expect(order(MON, null)).toEqual([null]);
    // Nobody's crew is out: the visits with no crew, said so.
    db.tables.visits = [visit({ crew_id: null })];
    expect(await run({ date: MON })).toMatchObject({ saved: true, note: expect.stringMatching(/visits with no crew/) });
    db.tables.visits = [visit({ crew_id: null }), visit({ crew_id: null, scheduled_on: TUE })];
    expect(await run({ date: MON, last_date: TUE })).toMatchObject({ days: [{ date: MON, crew: "No crew" }, { date: TUE }], note: "Miles are an estimate." });
  });

  it("doesn't say it saved a day with nothing on it, nor mark it organized", async () => {
    expect(await run({ date: MON, crew_id: A })).toMatchObject({ saved: false, note: "There are no open visits to organize that day." });
    await expect(card({ date: MON, crew_id: A })).rejects.toThrow(/nothing to organize/);
    expect(db.tables.routes).toEqual([]);
  });

  it("keeps an order given by hand through its card, and remembers it was", async () => {
    db.tables.visits = [visit(), visit()];
    const ids = db.tables.visits.map((v) => v.id);
    const okd = await card({ date: MON, crew_id: A, order: ids });
    // Stop by stop, as without a card.
    expect(await run(okd)).toMatchObject({ saved: true, changed: 2, date: MON, stops: [{ order: 1, client: "Client 1", start_time: expect.any(String) }, { order: 2, client: "Client 2" }] });
    expect(order(MON, A)).toEqual([1, 2]);
    expect(db.tables.routes).toMatchObject([{ crew_id: A, by_hand: true }]);
    await expect(run({ date: MON, last_date: TUE, crew_id: A, order: ids })).rejects.toThrow(/one crew on one day/);
  });
});

describe("a look at one crew's day, and a save while someone else moves a visit", () => {
  it("looks up a property's spot on the map without keeping it", async () => {
    const lost = visit({ property: { id: "p-lost", line1: "9 Oak St", city: "Radford", lat: null, lng: null } });
    db.tables.visits = [visit(), lost];
    db.tables.properties = [{ id: "p-lost", company_id: "co1", lat: null, lng: null }];
    expect(await run({ date: MON, crew_id: A, save: false })).toMatchObject({ saved: false });
    expect(lookups.asked).toHaveLength(1);
    expect(db.tables.properties).toMatchObject([{ lat: null, lng: null }]);
  });

  it("doesn't count one moved off the day, and Undo leaves it where it went", async () => {
    db.tables.visits = [visit(), visit(), visit()];
    const [first] = db.tables.visits;
    const scope = { db: client, companyId: "co1", role: "owner", permissions: LEVEL_PERMISSIONS.owner, userId: "user-1" } as never;
    const saved = await saveRoute(scope, { date: MON, crew_id: A });
    expect(saved.saved).toBe(3);
    first!.scheduled_on = TUE;
    const moved = { ...first };
    expect(await undoRoute(scope, { date: MON, crew_id: A, visits: saved.previous })).toEqual({ restored: 2 });
    expect(db.tables.visits![0]).toEqual(moved);
  });
});

describe("several days and crews", () => {
  const week = () => [visit(), visit(), visit({ crew_id: B }), visit({ crew_id: B }), visit({ scheduled_on: TUE }), visit({ scheduled_on: TUE }), visit({ crew_id: null })];

  it("puts the whole plan on the card without writing, then saves exactly that", async () => {
    db.tables.visits = week();
    const before = structuredClone(db.tables.visits);
    const okd = await card({ date: MON, last_date: WED, all_crews: true });
    expect(db.tables.visits).toEqual(before);
    expect(okd.plan).toMatchObject([{ date: MON, crew_id: A, given_a_time: 2 }, { date: MON, crew_id: B }, { date: TUE, crew_id: A }]);
    expect(okd).toMatchObject({ visits_given_a_time: 6, miles_before: expect.any(Number), miles_after: expect.any(Number) });
    const shown = new Map(changeDetails(okd, await namesFor(client as never, okd)));
    expect(shown.get("Plan")!.split("\n")[0]).toMatch(/^Date: 2099-06-01 · Crew: Alpha · Miles before: [\d.]+ · Miles after: [\d.]+ · Given a time: 2$/);

    const answer = await run(okd);
    expect(answer).toMatchObject({ saved: true, miles_after: okd.miles_after });
    expect(answer.days.map((d: Row) => [d.date, d.crew])).toEqual([[MON, "Alpha"], [MON, "Bravo"], [TUE, "Alpha"]]);
    expect(answer.note).toMatch(/1 visit has no crew, so it's in no route/);
    expect([order(MON, A), order(MON, B), order(TUE, A), order(MON, null)]).toEqual([[2, 1], [2, 1], [2, 1], [null]]);
    expect(db.tables.routes).toHaveLength(3);
    // Again: nothing left to do, and nobody is asked.
    await expect(card({ date: MON, last_date: WED, all_crews: true })).rejects.toThrow(/3 crews' days are in a good order already/);
  });

  it("leaves a day whose visits changed since the OK alone, and says which", async () => {
    db.tables.visits = week();
    const okd = await card({ date: MON, last_date: TUE, crew_ids: [A, B] });
    // The office moves one of Bravo's to a time, and takes Alpha's Tuesday away, before the OK.
    Object.assign(db.tables.visits[2]!, { starts_at: at(MON, "13:00"), ends_at: at(MON, "13:30") });
    for (const v of db.tables.visits.slice(4, 6)) v.scheduled_on = WED;
    const answer = await run(okd);
    expect(answer.days.map((d: Row) => [d.date, d.crew])).toEqual([[MON, "Alpha"]]);
    expect(answer.changed_since_the_ok).toEqual([{ date: MON, crew: "Bravo" }, { date: TUE, crew: "Alpha" }]);
    expect(order(MON, B)).toEqual([null, null]);
    expect(db.tables.visits[2]!.starts_at).toBe(at(MON, "13:00"));
  });

  it("leaves days ordered by hand alone unless told otherwise, and names them", async () => {
    db.tables.visits = week();
    db.tables.routes = [{ company_id: "co1", crew_id: B, route_date: MON, by_hand: true }];
    const okd = await card({ date: MON, last_date: TUE, all_crews: true });
    expect(okd.left_alone).toEqual([`${MON} · Bravo · its order was set by hand`]);
    expect((await run({ date: MON, last_date: TUE, all_crews: true })).left_alone).toEqual([{ date: MON, crew: "Bravo", why: "its order was set by hand" }]);
    expect(order(MON, B)).toEqual([null, null]);
    expect((await card({ date: MON, all_crews: true, include_by_hand: true })).plan).toMatchObject([{ crew_id: B, by_hand: true }]);
  });

  it("says on the card in the person's language why a day is left alone, its day as the page reads it", async () => {
    db.tables.visits = [...week(), visit({ crew_id: null, starts_at: at(MON, "08:01"), ends_at: at(MON, "08:31"), time_fixed: true }, 30)];
    db.tables.routes = [{ company_id: "co1", crew_id: B, route_date: MON, by_hand: true }];
    const spanish = { ...(ctx() as Row), locale: "es" } as never;
    const okd = await card({ date: MON, last_date: TUE, crew_ids: [A, B], crew_id: null }, spanish);
    expect(okd.left_alone).toEqual([`${MON} · Bravo · su orden se puso a mano`]);
    expect(okd.late_for).toEqual([`${MON} · Sin cuadrilla · 08:01 · Client 8 · Mow 8`]);
    expect(okd.plan.find((r: Row) => r.crew_id === null)).toMatchObject({ crew: "Sin cuadrilla" });
    // With nothing to organize there's no card, and the AI is told why.
    await expect(card({ date: MON, last_date: TUE, crew_id: B }, spanish)).rejects.toThrow(`There's nothing to organize: ${MON}, Bravo: its order was set by hand.`);
    const answer = await run(okd);
    expect(answer.left_alone).toEqual([{ date: MON, crew: "Bravo", why: "its order was set by hand" }]);
    expect(answer.days.map((d: Row) => d.crew)).toContain("No crew");
  });

  it("counts what changes time, who may hear of it, and whom they'd be late for", async () => {
    const [early, late] = [visit({ starts_at: at(MON, "15:00"), ends_at: at(MON, "15:30") }, 1), visit({ starts_at: at(MON, "08:01"), ends_at: at(MON, "08:31"), time_fixed: true }, 30)];
    db.tables.visits = [early, late];
    const okd = await card({ date: MON, all_crews: true });
    expect(okd).toMatchObject({ visits_retimed: 1, moved_an_hour_or_more: 1, late_for: [`${MON} · Alpha · 08:01 · Client 2 · Mow 2`] });
    expect(okd.plan[0]).toMatchObject({ retimed: 1, late: 1 });
  });

  it("saves nothing when one crew's day changed since its OK, and says so", async () => {
    db.tables.visits = [visit(), visit(), visit({ crew_id: null })];
    const okd = await card({ date: MON, crew_id: A });
    db.tables.visits.push(visit());
    expect(await run(okd)).toMatchObject({ saved: false, days: [], changed_since_the_ok: [{ date: MON, crew: "Alpha" }], note: expect.stringMatching(/organize them again/) });
    expect(order(MON, A)).toEqual([null, null, null]);
    // The visits with no crew are named on the card too.
    expect((await card({ date: MON, crew_id: null })).plan).toMatchObject([{ crew_id: null, crew: "No crew" }]);
  });

  it("only shows the plan with save false", async () => {
    db.tables.visits = week();
    const before = structuredClone(db.tables.visits);
    expect(await run({ date: MON, all_crews: true, save: false })).toMatchObject({ saved: false, days: [{ crew: "Alpha" }, { crew: "Bravo" }] });
    expect([db.tables.visits, db.tables.routes]).toEqual([before, []]);
  });

  it("keeps the order of a day that's as good as any, and only puts right times that are off", async () => {
    db.tables.visits = [visit(), visit()];
    await run({ date: MON, all_crews: true });
    // Someone gives the first stop twice as long.
    const first = db.tables.visits.find((v) => v.route_order === 1)!;
    first.ends_at = new Date(Date.parse(first.ends_at) + 30 * 60_000).toISOString();
    const answer = await run({ date: MON, all_crews: true });
    expect(answer.days).toMatchObject([{ crew: "Alpha", retimed: 1 }]);
    expect(order(MON, A)).toEqual([2, 1]);
  });

  it("saves a crew's day whole or not at all, and goes on with the others", async () => {
    db.tables.visits = week();
    const from = client.from;
    let writes = 0;
    client.from = (table: string) => {
      const query = from(table);
      const update = query.update;
      // The third visit to be written, Bravo's first, goes through, and its second is refused.
      query.update = (fields: Row) => (table === "visits" && ++writes === 4 ? { ...update({}), eq() { return this; }, select() { return this; }, then: (done: (r: unknown) => unknown) => done({ data: null, error: { code: "42501", message: "Not yours to change." } }) } : update(fields));
      return query;
    };
    const answer = await run({ date: MON, last_date: TUE, all_crews: true });
    expect(answer.not_saved).toEqual([{ date: MON, crew: "Bravo", why: "Not yours to change." }]);
    expect(answer.days.map((d: Row) => [d.date, d.crew])).toEqual([[MON, "Alpha"], [TUE, "Alpha"]]);
    expect(order(MON, B)).toEqual([null, null]);
    expect(db.tables.routes!.map((r) => r.crew_id)).toEqual([A, A]);
  });

  it("finds a stop with no map location for the plan, and saves it only when it runs", async () => {
    db.tables.visits = [visit(), visit()];
    db.tables.properties = db.tables.visits.map((v) => ({ ...v.property, company_id: "co1" }));
    for (const row of [db.tables.visits[0]!.property, db.tables.properties[0]!]) Object.assign(row, { lat: null, lng: null });
    const okd = await card({ date: MON, all_crews: true });
    expect(lookups.asked).toEqual(["1 Main St, Radford"]);
    expect(db.tables.properties[0]!.lat).toBeNull();
    // memoryDb hands out rows whose nested property is the table's own, which a real read isn't.
    Object.assign(db.tables.visits[0]!.property, { lat: null, lng: null });
    expect(await run(okd)).toMatchObject({ saved: true });
    expect(db.tables.properties[0]!.lat).toBe(37.15);
  });

  it("leaves today alone for a crew already out, in an ask for several days, and past days out", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(at(MON, "11:00")) });
    db.tables.visits = [visit({ status: "completed" }), visit(), visit(), visit({ scheduled_on: TUE }), visit({ scheduled_on: TUE })];
    expect(await run({ date: MON, last_date: TUE, all_crews: true })).toMatchObject({ days: [{ date: TUE }], left_alone: [{ date: MON, crew: "Alpha", why: "the crew has started today's route" }] });
    // Asked for today alone, it's what they mean, and the OK holds a while later.
    const okd = await card({ date: MON, all_crews: true });
    vi.setSystemTime(new Date(at(MON, "11:20")));
    expect(await run(okd)).toMatchObject({ saved: true, days: [{ date: MON }] });
    await expect(run({ date: "2099-05-30", all_crews: true })).rejects.toThrow(/over/);
  });

  it("keeps a crew lead without Schedule to their own crew, and everyone else out", async () => {
    db.tables.visits = week();
    const lead = ctx("crew_lead", []);
    await expect(run({ date: MON, crew_ids: [A, B] }, lead)).rejects.toThrow("You can plan your own crew's route. Pick your crew.");
    await expect(run({ date: MON }, lead)).rejects.toThrow("With visits then: Alpha (2 visits)");
    expect(await run({ date: MON, all_crews: true }, lead)).toMatchObject({ days: [{ crew: "Alpha" }], note: expect.stringMatching(/Only the person's own crew/) });
    expect(order(MON, B)).toEqual([null, null]);
    for (const who of [ctx("field_crew"), ctx("subcontractor")]) await expect(run({ date: MON, all_crews: true }, who)).rejects.toThrow("Your role can't plan routes.");
  });

  it("takes no more crews' days than its card can list", async () => {
    db.tables.crews = Array.from({ length: 10 }, (_, i) => ({ id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`, company_id: "co1", name: `Crew ${i}`, active: true }));
    db.tables.visits = db.tables.crews.flatMap((c) => [1, 2, 3, 4, 5, 6].map((d) => visit({ crew_id: c.id, scheduled_on: `2099-06-0${d}` }, 3)));
    for (const go of [run, card]) await expect(go({ date: MON, last_date: "2099-06-06", all_crews: true })).rejects.toThrow(/60 crews' days.*up to 50/);
    expect(db.tables.visits.every((v) => v.route_order === null)).toBe(true);
  });
});
