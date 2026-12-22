/**
 * undo_route (assistant-tools/undoRoute.ts) and what organize_route answers for it, run for real
 * against a small database: a day goes back exactly as it was, one moved to another day or crew since
 * or already started is left alone and named, the card says whose time goes back and what runs is what
 * it said, and the Schedule's own Undo (undoRoute) goes on past a visit the database refuses.
 */
import { LEVEL_PERMISSIONS, type Permission, type Role } from "@crewtavo/core";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeTools } from "../src/assistant-tools/routes";
import { undoOf, undoRouteTools } from "../src/assistant-tools/undoRoute";
import { changeDetails, namesFor } from "../src/services/assistantChat";
import { saveRoute, undoRoute } from "../src/services/routes";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

vi.mock("../src/services/external", async (original) => ({ ...(await original<typeof import("../src/services/external")>()), geocodeAddress: async () => null }));
installSpanish();

const MON = "2099-06-01";
const TUE = "2099-06-02";
const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b1";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let db: MemoryDb;
/** Visits the database won't change, by id, and what it answers. */
let refused: Record<string, { code: string; message: string }>;
function client() {
  const capped = cappedClient(() => db);
  return {
    ...capped,
    from: (table: string) => {
      const query = capped.from(table);
      if (table !== "visits") return query;
      const { update, eq } = query;
      query.update = (patch: Row) => {
        update(patch);
        query.eq = (column: string, value: string) => {
          eq(column, value);
          if (column === "id" && refused[value]) query.then = (resolve: (r: Row) => unknown) => Promise.resolve({ data: null, error: refused[value] }).then(resolve);
          return query;
        };
        return query;
      };
      return query;
    },
  };
}
/** Tavo's own chat, with its beta on. */
const ctx = (role: Role = "owner", over: Row = {}, permissions: readonly Permission[] = LEVEL_PERMISSIONS[role]) =>
  ({ db: client(), env: { CREWTAVO_TAVO_BETA: "1" }, chatFiles: [], userId: "user-1", companyId: "co1", timezone: "America/New_York", country: "US", role, permissions, access: null, origin: "", assistants: { enabled: true, read_only: false }, ...over }) as never;
const organize = (given: Row, who = ctx()) => routeTools.organize_route.run(who, routeTools.organize_route.input.parse(given)) as Promise<Row>;
const input = (given: Row) => undoRouteTools.undo_route.input.parse(given);
const undo = (given: Row, who = ctx()) => undoRouteTools.undo_route.run(who, input(given)) as Promise<Row>;
/** The card, as assistantChat pinnedInput makes it. */
const card = async (given: Row, who = ctx()) => ({ ...given, ...(await undoRouteTools.undo_route.pin!(who, input(given))) }) as Row;

const at = (date: string, time: string) => new Date(`${date}T${time}:00-04:00`).toISOString();
/** The farther `n`, the nearer the shop: in the order 1, 2, 3 the crew drives past the last to the first. */
const visit = (n: number, over: Row = {}): Row => ({
  id: id(n), company_id: "co1", title: `Mow ${n}`, kind: "job", status: "scheduled", scheduled_on: MON, starts_at: null, ends_at: null, route_order: null, time_fixed: false, crew_id: A,
  property: { id: `p${n}`, line1: `${n} Main St`, city: "Radford", lat: 37.2 - n / 100, lng: -80.5 }, job: { number: n, visit_duration_min: 30, client: { display_name: `Client ${n}` } }, ...over,
});
const timed = (n: number, start: string, end: string, over: Row = {}) => visit(n, { starts_at: at(MON, start), ends_at: at(MON, end), route_order: n, ...over });
const row = (n: number) => db.tables.visits!.find((v) => v.id === id(n))!;

beforeEach(() => {
  refused = {};
  db = memoryDb({
    companies: [{ id: "co1", timezone: "America/New_York", country: "US" }],
    crews: [{ id: A, company_id: "co1", name: "Alpha", active: true }, { id: B, company_id: "co1", name: "Bravo", active: true }],
    // The first at 1 PM, and the nearest one last with no time at all.
    visits: [timed(1, "13:00", "13:45"), timed(2, "14:00", "14:30"), visit(3)],
    routes: [],
  });
  db.rpc.company_settings = () => ({ depot: { lat: 37.1, lng: -80.5 }, working_hours: { start: "08:00", end: "17:00" }, schedule: { route_times: true } });
  db.rpc.my_crew_ids = () => [A];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("what organize_route answers", () => {
  it("has what puts the day back, through its card or not, and only for Tavo with its beta on", async () => {
    const before = structuredClone(db.tables.visits!);
    const direct = await organize({ date: MON, crew_id: A });
    expect(direct.undo_route).toEqual([{ date: MON, crew_id: A, version: expect.stringMatching(new RegExp(`${id(1)} 1 13:00 45 3 \\d\\d:\\d\\d 45`)) }]);
    db.tables.visits = structuredClone(before);
    const given = { date: MON, crew_id: A };
    const pinned = await routeTools.organize_route.pin!(ctx(), routeTools.organize_route.input.parse(given));
    expect((await organize({ ...given, ...(pinned as Row) })).undo_route).toEqual(direct.undo_route);
    // An assistant from outside, or the beta off: as it was.
    for (const over of [{ chatFiles: undefined }, { env: {} }]) {
      db.tables.visits = structuredClone(before);
      expect(await organize(given, ctx("owner", over))).not.toHaveProperty("undo_route");
    }
    expect(await organize({ ...given, save: false })).not.toHaveProperty("undo_route");
  });

  it("carries whole days up to what an answer should hold, and says how many it left out", () => {
    const day = (date: string, visits: number) => ({ date, crew_id: A, visits: Array.from({ length: visits }, (_, i) => ({ id: id(i), route_order: 1, starts_at: null, ends_at: null })) });
    const { undo_route: kept, undo_note: note } = undoOf([day(MON, 120), day(TUE, 100), day("2099-06-03", 0)], "America/New_York");
    expect(kept!.map((d) => d.date)).toEqual([MON]);
    expect(note).toMatch(/leaves out 1 of the 2 crews' days/);
    expect(undoOf([], "UTC")).toEqual({});
  });
});

describe("undo_route", () => {
  it("puts a day back exactly as it was: stop numbers, times, and none where there was none", async () => {
    const before = structuredClone(db.tables.visits!);
    const { undo_route: days } = await organize({ date: MON, crew_id: A });
    expect(db.tables.visits).not.toEqual(before);
    const answer = await undo({ days });
    expect(db.tables.visits).toEqual(before);
    expect(answer).toMatchObject({ visits_put_back: 3, days: [{ date: MON, crew: "Alpha", visits: 3 }], moved_an_hour_or_more: 2 });
    expect(answer).not.toHaveProperty("left_alone");
    // Left as someone's own order from then on, so nothing organizes it again by itself.
    expect(db.tables.routes).toMatchObject([{ crew_id: A, route_date: MON, by_hand: true }]);
    await expect(undo({ days })).rejects.toThrow("There's nothing to put back: those visits are as they were before already.");
  });

  it("puts back only the days asked for, of several organized at once", async () => {
    db.tables.visits!.push(visit(4, { crew_id: B }), visit(5, { crew_id: B }), visit(6, { scheduled_on: TUE }), visit(7, { scheduled_on: TUE }));
    const { undo_route: days } = await organize({ date: MON, last_date: TUE, all_crews: true });
    expect(days).toHaveLength(3);
    const theirs = (days as Row[]).filter((d) => d.crew_id === B);
    expect(await undo({ days: theirs })).toMatchObject({ visits_put_back: 2, days: [{ crew: "Bravo" }] });
    expect(row(4).route_order).toBeNull();
    expect(row(6).route_order).not.toBeNull();
  });

  it("says on the card where each goes back to and who's left alone, by name, and runs just that", async () => {
    const { undo_route: days } = await organize({ date: MON, crew_id: A });
    const organized = structuredClone(row(2));
    row(2).status = "in_progress";
    db.tables.visits!.splice(2, 1);
    const pinned = await card({ days });
    expect(pinned).toMatchObject({
      visits_put_back: [expect.stringMatching(/^2099-06-01 · Alpha · Client 1: Mow 1: \d+:\d\d AM → 1:00 PM$/)],
      moved_an_hour_or_more: 1,
      left_alone: ["2099-06-01 · Client 2: Mow 2: it's under way", "1 visit that isn't there any more"],
    });
    // On the card: the crew by name, no id and nothing only a computer reads.
    const shown = changeDetails(pinned, await namesFor(client() as never, pinned));
    expect(shown.find(([label]) => label === "Days")![1]).toBe("Date: 2099-06-01 · Crew: Alpha");
    expect(JSON.stringify(shown)).not.toMatch(/Not found|0000-4000|Version/);

    // One that comes free before the OK isn't on the card, so it stays where it is.
    Object.assign(row(2), organized);
    expect(await undo(pinned)).toMatchObject({ visits_put_back: 1 });
    expect(row(1).starts_at).toBe(at(MON, "13:00"));
    expect(row(2)).toEqual(organized);
  });

  it("leaves one moved to another day or crew since, and refuses when that's all of them", async () => {
    const { undo_route: days } = await organize({ date: MON, crew_id: A });
    Object.assign(row(1), { scheduled_on: TUE, starts_at: at(TUE, "09:00") });
    row(2).crew_id = B;
    const answer = await undo({ days });
    expect(answer.visits_put_back).toBe(1);
    expect([...answer.left_alone].sort()).toEqual(["2099-06-01 · Client 1: Mow 1: it's on another day now", "2099-06-01 · Client 2: Mow 2: another crew has it now"]);
    expect(row(1).starts_at).toBe(at(TUE, "09:00"));
    row(3).status = "completed";
    row(3).route_order = 9;
    await expect(undo({ days })).rejects.toThrow(/^There's nothing to put back: (?=.*Mow 1: it's on another day now)(?=.*Mow 2: another crew has it now).*Mow 3: it's done/);
  });

  it("says nobody's told when no client's time goes back by an hour, and leaves one changed since the OK as it is", async () => {
    db.tables.visits = [visit(1), visit(2)];
    const { undo_route: days } = await organize({ date: MON, crew_id: A });
    const pinned = await card({ days });
    expect(pinned).toMatchObject({ moved_an_hour_or_more: 0, clients_told: expect.stringMatching(/^Nobody: /) });
    // Then someone gives one another time before the OK: it isn't what the card said, so theirs stays.
    db.tables.visits = [timed(1, "08:10", "08:40"), timed(2, "08:50", "09:20")];
    const { undo_route: other } = await organize({ date: MON, crew_id: A });
    const near = await card({ days: other });
    expect(near.moved_an_hour_or_more).toBe(0);
    row(1).starts_at = at(MON, "15:00");
    const answer = await undo(near);
    expect(answer).toMatchObject({ visits_put_back: 1, left_alone: ["2099-06-01 · Client 1: Mow 1: its time or place in the route was changed since"] });
    expect(answer).not.toHaveProperty("moved_an_hour_or_more");
    expect(row(1).starts_at).toBe(at(MON, "15:00"));
    expect(row(2).starts_at).toBe(at(MON, "08:50"));
  });

  it("leaves a time somebody set after it was organized, with a card or without, and puts the rest back", async () => {
    const before = structuredClone(db.tables.visits!);
    const { undo_route: days } = await organize({ date: MON, crew_id: A });
    Object.assign(row(1), { starts_at: at(MON, "15:30"), ends_at: at(MON, "16:15") });
    const theirs = structuredClone(row(1));
    const pinned = await card({ days });
    expect(pinned.left_alone).toEqual(["2099-06-01 · Client 1: Mow 1: its time or place in the route was changed since"]);
    expect(pinned.visits_put_back).toHaveLength(2);
    expect(await undo({ days })).toMatchObject({ visits_put_back: 2, left_alone: pinned.left_alone });
    expect(row(1)).toEqual(theirs);
    expect([row(2), row(3)]).toEqual([before[1], before[2]]);
    // Several crews' days organized at once say it the same way.
    db.tables.visits = structuredClone(before);
    db.tables.visits.push(visit(4, { crew_id: B }), visit(5, { crew_id: B }));
    const { undo_route: both } = await organize({ date: MON, all_crews: true, include_by_hand: true });
    Object.assign(row(4), { starts_at: at(MON, "15:30"), ends_at: at(MON, "16:00") });
    expect(await undo({ days: both })).toMatchObject({ left_alone: [expect.stringMatching(/Mow 4: its time or place/)] });
    expect(row(4).starts_at).toBe(at(MON, "15:30"));
  });

  it("refuses one that isn't what organize_route wrote, a day that's over, and the same day twice", async () => {
    const { undo_route: days } = await organize({ date: MON, crew_id: A });
    const [day] = days as [Row];
    for (const wrong of [{ ...day, version: day.version.replace("13:00", "15:00") }, { ...day, date: TUE }, { ...day, crew_id: B }, { ...day, version: "" }]) await expect(undo({ days: [wrong] })).rejects.toThrow(/isn't what organize_route answered .* nothing was put back/);
    await expect(undo({ days: [day, day] })).rejects.toThrow(/same crew's day twice/);
    vi.useFakeTimers({ now: new Date("2099-06-02T15:00:00Z"), toFake: ["Date"] });
    await expect(undo({ days })).rejects.toThrow("2099-06-01 is over, so its route can't change. Nothing was put back: leave it out to put the other days back.");
    vi.useRealTimers();
  });

  it("goes on past a visit the database refuses, and stops when it's away, naming what didn't go back", async () => {
    const { undo_route: days } = await organize({ date: MON, crew_id: A });
    refused = { [id(1)]: { code: "22023", message: "You can change your own crew's visits. Ask the office to change this one." } };
    expect(await undo({ days })).toMatchObject({ visits_put_back: 2, days: [{ visits: 2 }], left_alone: [expect.stringMatching(/Mow 1: You can change your own crew's visits/)] });
    refused = { [id(1)]: { code: "PGRST001", message: "no connection" } };
    await expect(undo({ days })).rejects.toThrow(/^Nothing was put back\. .*Mow 1: Something went wrong on our end/);
  });

  it("is for whoever plans that crew's route", async () => {
    const { undo_route: days } = await organize({ date: MON, crew_id: A });
    db.tables.visits!.push(visit(4, { crew_id: B }), visit(5, { crew_id: B }));
    const { undo_route: theirs } = await organize({ date: MON, crew_id: B });
    await expect(undo({ days }, ctx("field_crew"))).rejects.toThrow("Your role can't plan routes.");
    // A crew lead who schedules only their own crew.
    const lead = () => ctx("crew_lead", {}, LEVEL_PERMISSIONS.crew_lead.filter((p) => p !== "schedule"));
    await expect(undo({ days: theirs }, lead())).rejects.toThrow(/your own crew's route/);
    expect(await undo({ days }, lead())).toMatchObject({ visits_put_back: 3 });
    expect(await undo({ days: theirs }, ctx("estimator"))).toMatchObject({ visits_put_back: 2 });
    expect(undoRouteTools.undo_route.area).toBe("schedule");
  });

  it("writes its card in the person's language", async () => {
    const { undo_route: days } = await organize({ date: MON, crew_id: A });
    row(2).status = "completed";
    const pinned = await card({ days }, ctx("owner", { locale: "es" }));
    expect(pinned.left_alone).toEqual(["2099-06-01 · Client 2: Mow 2: ya está terminada"]);
  });
});

describe("the Schedule's own Undo", () => {
  const scope = () => ({ db: client(), companyId: "co1", role: "owner", permissions: LEVEL_PERMISSIONS.owner, userId: "user-1" }) as never;

  it("goes on past a visit that's refused, and says how many went back and why the rest didn't", async () => {
    const saved = await saveRoute(scope(), { date: MON, crew_id: A });
    refused = { [id(1)]: { code: "42501", message: "no" } };
    await expect(undoRoute(scope(), { date: MON, crew_id: A, visits: saved.previous })).rejects.toThrow("2 of 3 visits went back as they were, and the rest didn't. You don't have permission to do that.");
    expect(row(3).route_order).toBeNull();
    // Automatic routes leave the ones that went back as they are.
    expect(db.tables.routes).toMatchObject([{ route_date: MON, by_hand: true }]);
    refused = {};
    expect(await undoRoute(scope(), { date: MON, crew_id: A, visits: saved.previous })).toEqual({ restored: 3 });
  });
});
