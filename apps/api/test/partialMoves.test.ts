/**
 * Moving several visits when the database refuses some: a rain day (services/schedule.ts shiftDay, for
 * the Schedule's dialog and rain_day), the visits Tavo moves (moveVisits), and the later days of
 * multi-day work (updateVisit). One visit's problem is its own: the rest move, and the ones that didn't
 * are named with why. The database going away stops the work, saying what had moved.
 */
import { LEVEL_PERMISSIONS } from "@crewtavo/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => cappedClient(() => world.db) }));
vi.mock("../src/lib/notify", async (original) => ({ ...(await original<typeof import("../src/lib/notify")>()), emailReady: async () => true, smsReady: async () => false }));
const { scheduleTools } = await import("../src/assistant-tools/schedule");
const { visitTools } = await import("../src/assistant-tools/moveVisits");
const { shiftDay } = await import("../src/services/schedule");

const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const [A, B, C, D] = [id(1), id(2), id(3), id(4)];
const DAY = "2099-06-03";
const NEXT = "2099-06-04";
/** What the database really answers: a crew lead's other crew (private.visit_crew_guard), a role's own words, and no database. */
const NOT_THEIRS = { code: "22023", message: "You can change your own crew's visits. Ask the office to move this one." };
const NO_LEAVE = { code: "42501", message: "permission denied for table visits" };
const AWAY = { code: "PGRST001", message: "Could not connect with the database. Retrying the connection." };

/** Which visits the database won't change, and what it answers. */
let refused: Record<string, { code: string; message: string }>;
/** Run just before a visit is written: someone else changing it meanwhile. */
let meanwhile: (ids: string[]) => void;
let writes: string[][];
function client() {
  const capped = cappedClient(() => world.db);
  return {
    ...capped,
    from: (table: string) => {
      const query = capped.from(table);
      if (table !== "visits") return query;
      const { update, eq, in: inside, then } = query;
      let ids: string[] = [];
      query.update = (patch: Row) => {
        // As the database does (private.visit_defaults): a set time says the day.
        update(patch.starts_at ? { ...patch, scheduled_on: patch.starts_at.slice(0, 10) } : patch);
        query.eq = (column: string, value: unknown) => (column === "id" && (ids = [value as string]), eq(column, value), query);
        query.in = (column: string, values: string[]) => (column === "id" && (ids = values), inside(column, values), query);
        query.then = (resolve: (r: Row) => unknown, reject: (e: unknown) => unknown) => {
          writes.push(ids);
          meanwhile(ids);
          const stopped = ids.find((one) => refused[one]);
          return stopped ? Promise.resolve({ data: null, error: refused[stopped] }).then(resolve as never, reject) : then(resolve, reject);
        };
        return query;
      };
      return query;
    },
  };
}
const scope = () => ({ db: client(), companyId: "co1", role: "owner", permissions: LEVEL_PERMISSIONS.owner, userId: "user-1" }) as never;
const ctx = () => ({ db: client(), env: {}, userId: "user-1", companyId: "co1", timezone: "America/New_York", country: "US", role: "owner", permissions: LEVEL_PERMISSIONS.owner, access: null, origin: "", assistants: { enabled: true, read_only: false } }) as never;
const visit = (vid: string, who: string, over: Row = {}): Row => ({
  id: vid, company_id: "co1", title: "Mowing", kind: "job", status: "scheduled", scheduled_on: DAY, starts_at: null, ends_at: null, route_order: null, hold_reason: null, crew_id: null,
  job_id: null, property_id: null, series_id: null, series_day: null, series_total: null, address: null, job: { client_id: `c-${who}`, kind: "one_off", visit_duration_min: 60, client: { display_name: who } },
  request: null, quote: null, property: null, assignees: [], equipment: [], ...over,
});
const dayOf = (vid: string) => world.db.tables.visits!.find((v) => v.id === vid)!.scheduled_on;

beforeEach(() => {
  refused = {};
  meanwhile = () => {};
  writes = [];
  world.db = memoryDb({ companies: [{ id: "co1", timezone: "America/New_York", country: "US", settings: {} }], visits: [visit(A, "Ann"), visit(B, "Bob", { starts_at: `${DAY}T13:00:00.000Z`, ends_at: `${DAY}T14:00:00.000Z` }), visit(C, "Cy")] });
  world.db.rpc.company_settings = () => ({});
  // An outage is written to the log, once for each: not here.
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("a rain day", () => {
  it("goes on past a visit that can't move, and says which and why", async () => {
    refused = { [B]: NOT_THEIRS };
    expect(await scheduleTools.rain_day.run(ctx(), { from_date: DAY, to_date: NEXT })).toEqual({ moved: 2, not_moved: [{ client: "Bob", title: "Mowing", why: NOT_THEIRS.message }] });
    expect([A, B, C].map(dayOf)).toEqual([NEXT, DAY, NEXT]);
  });

  it("leaves one changed meanwhile as it is now: finished, or moved to another day", async () => {
    meanwhile = ([one]) => {
      const row = world.db.tables.visits!.find((v) => v.id === one)!;
      if (one === A) row.status = "completed";
      if (one === C) row.scheduled_on = "2099-06-20";
    };
    const answer = await shiftDay(scope(), { from_date: DAY, to_date: NEXT });
    expect(answer).toMatchObject({ moved: 1, not_moved: [{ client: "Ann", why: expect.stringMatching(/changed just now/) }, { client: "Cy" }] });
    expect([A, B, C].map(dayOf)).toEqual([DAY, NEXT, "2099-06-20"]);
  });

  it("is an error when none could, with the reason in plain words", async () => {
    refused = { [A]: NOT_THEIRS, [B]: NOT_THEIRS, [C]: NOT_THEIRS };
    await expect(shiftDay(scope(), { from_date: DAY, to_date: NEXT })).rejects.toThrow(`No visits were moved. ${NOT_THEIRS.message}`);
    refused = { ...refused, [C]: NO_LEAVE };
    await expect(shiftDay(scope(), { from_date: DAY, to_date: NEXT })).rejects.toThrow(/^No visits were moved\. Ann: Mowing: You can change .* Cy: Mowing: You don't have permission to do that\. Bob: /);
    expect([A, B, C].map(dayOf)).toEqual([DAY, DAY, DAY]);
  });

  it("stops when the database is away, saying how many moved, and moves the rest when it's asked again", async () => {
    refused = { [C]: AWAY };
    await expect(shiftDay(scope(), { from_date: DAY, to_date: NEXT })).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/^1 of 3 visits moved, then something went wrong on our end\. The rest are still on their day/) });
    // The last one wasn't tried.
    expect(writes).toEqual([[A], [C]]);
    refused = {};
    expect(await shiftDay(scope(), { from_date: DAY, to_date: NEXT })).toEqual({ moved: 2 });
    // Nothing moved yet: the plain error, as before.
    refused = { [A]: AWAY };
    await expect(shiftDay(scope(), { from_date: NEXT, to_date: DAY })).rejects.toMatchObject({ status: 503, message: "Something went wrong on our end. Try again in a moment." });
  });
});

describe("move_visits", () => {
  const move = (given: Row = {}) => visitTools.move_visits.run(ctx(), visitTools.move_visits.input.parse({ visit_ids: [A, C, D], to_date: NEXT, ...given })) as Promise<Row>;
  beforeEach(() => void world.db.tables.visits!.push(visit(D, "Dee")));

  it("tries each by itself when a write of several is refused, so only the one stays", async () => {
    refused = { [C]: NOT_THEIRS };
    expect(await move()).toMatchObject({ visits_moved: 2, not_moved: [`Cy: Mowing: ${NOT_THEIRS.message}`] });
    expect([A, C, D].map(dayOf)).toEqual([NEXT, DAY, NEXT]);
    expect(writes).toEqual([[A, C, D], [A], [C], [D]]);
  });

  it("stops when the database is away, naming what had moved and what hadn't", async () => {
    world.db.tables.visits!.push(visit(id(5), "Eve", { starts_at: `${DAY}T15:00:00.000Z`, ends_at: `${DAY}T16:00:00.000Z` }));
    refused = { [B]: AWAY };
    const answer = await move({ visit_ids: [A, B, id(5)] });
    expect(answer).toMatchObject({ visits_moved: 1, moved: [expect.stringMatching(/^Ann/)], not_moved: [expect.stringMatching(/^Bob: Mowing: Something went wrong on our end/), expect.stringMatching(/^Eve/)] });
    expect(writes).toEqual([[A], [B]]);
  });

  it("is an error when none moved", async () => {
    refused = { [A]: NOT_THEIRS, [C]: NOT_THEIRS, [D]: NOT_THEIRS };
    await expect(move()).rejects.toThrow(`Nothing was moved: ${NOT_THEIRS.message}`);
  });
});

describe("the later days of multi-day work", () => {
  it("each follow the one that moved, and a day that can't is said, by its number", async () => {
    world.db.tables.visits = [A, B, C].map((one, i) => visit(one, "Ann", { series_id: "s1", series_day: i + 1, series_total: 3, scheduled_on: `2099-06-0${i + 3}` }));
    refused = { [B]: NOT_THEIRS };
    await expect(scheduleTools.update_visit.run(ctx(), scheduleTools.update_visit.input.parse({ visit_id: A, date: NEXT }))).rejects.toThrow(`This visit moved, but these later days of the same work didn't: 2. ${NOT_THEIRS.message}`);
    // The third still follows, on the work day after (a weekend comes between).
    expect([A, B, C].map(dayOf)).toEqual([NEXT, "2099-06-04", "2099-06-08"]);
  });

  it("names every day that stayed when the connection drops, not only the first", async () => {
    world.db.tables.visits = [A, B, C, id(5), id(6)].map((one, i) => visit(one, "Ann", { series_id: "s1", series_day: i + 1, series_total: 5, scheduled_on: ["2099-06-01", "2099-06-02", "2099-06-03", "2099-06-04", "2099-06-05"][i], ...(i === 3 && { status: "completed" }) }));
    refused = { [C]: AWAY };
    await expect(scheduleTools.update_visit.run(ctx(), scheduleTools.update_visit.input.parse({ visit_id: A, date: "2099-06-02" }))).rejects.toThrow(/didn't: 3, 5\. /);
    // Nothing more is tried after the third.
    expect(writes).toEqual([[A], [B], [C]]);
    expect([A, B, C, id(5), id(6)].map(dayOf)).toEqual(["2099-06-02", "2099-06-03", "2099-06-03", "2099-06-04", "2099-06-05"]);
  });
});
