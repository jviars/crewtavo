/**
 * Tavo's schedule tools (assistant-tools/schedule.ts) and the service under them, run for real
 * against a small database: a crew member finishing their own visit, a rain day leaving the old
 * route's stop numbers behind, on-demand visits asked for twice, an estimate visit moving its
 * request on, and a waiting list that says when there's more of it.
 */
import { LEVEL_PERMISSIONS, type Role } from "@crewtavo/core";
import { beforeEach, describe, expect, it } from "vitest";
import { scheduleTools } from "../src/assistant-tools/schedule";
import { bulkVisits, scheduleRange, shiftDay } from "../src/services/schedule";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const DAY = "2099-06-03";
const NEXT = "2099-06-04";
const CREW = "00000000-0000-4000-8000-0000000000c1";
const ANA = "00000000-0000-4000-8000-0000000000a1";
const REQUEST = "00000000-0000-4000-8000-0000000000e1";

let db: MemoryDb;
let settings: Row;
const ctx = (role: Role = "owner") => ({
  db: cappedClient(() => db), env: {}, userId: "user-1", companyId: "co1", timezone: "America/New_York", role, permissions: LEVEL_PERMISSIONS[role], access: null, origin: "", assistants: { enabled: true, read_only: false },
}) as never;
const scope = (role: Role = "owner") => ({ db: cappedClient(() => db), companyId: "co1", role, permissions: LEVEL_PERMISSIONS[role], userId: "user-1" }) as never;
const visit = (id: string, over: Row = {}): Row => ({ id, company_id: "co1", title: `Visit ${id}`, kind: "job", status: "scheduled", scheduled_on: DAY, starts_at: null, ends_at: null, route_order: null, crew_id: null, property_id: null, series_id: null, assignees: [], ...over });
const byId = (id: string) => db.tables.visits!.find((v) => v.id === id)!;

beforeEach(() => {
  settings = {};
  db = memoryDb({ companies: [{ id: "co1", timezone: "America/New_York" }], visits: [] });
  db.rpc.company_settings = () => settings;
});

describe("update_visit", () => {
  it("lets a crew member finish their visit and write its notes: only what they asked for is sent", async () => {
    const id = "00000000-0000-4000-8000-0000000000d1";
    db.tables.visits = [visit(id, { status: "in_progress" })];
    await scheduleTools.update_visit.run(ctx("field_crew"), scheduleTools.update_visit.input.parse({ visit_id: id, status: "completed", notes: "Gate was locked" }));
    expect(byId(id)).toMatchObject({ status: "completed", notes: "Gate was locked" });
    // Moving it is still the office's.
    await expect(scheduleTools.update_visit.run(ctx("field_crew"), scheduleTools.update_visit.input.parse({ visit_id: id, date: NEXT }))).rejects.toThrow(/Ask the office/);
  });

  it("adds a note under the ones there, and says which notes a rewrite takes off", async () => {
    const id = "00000000-0000-4000-8000-0000000000d1";
    const change = (given: Row, role: Role = "owner") => scheduleTools.update_visit.run(ctx(role), scheduleTools.update_visit.input.parse({ visit_id: id, ...given })) as Promise<Row>;
    const card = (given: Row) => scheduleTools.update_visit.pin!(ctx(), scheduleTools.update_visit.input.parse({ visit_id: id, ...given })) as Promise<Row>;
    db.tables.visits = [visit(id, { notes: "Gate code 4411" })];
    expect(await card({ add_to_notes: "Bring the edger" })).toEqual({});
    expect(await change({ add_to_notes: "Bring the edger" }, "field_crew")).not.toHaveProperty("notes_taken_off");
    expect(byId(id).notes).toBe("Gate code 4411\nBring the edger");
    // A rewrite that keeps them loses nothing.
    expect(await card({ notes: "Gate code 4411\nBring the edger and the blower" })).not.toHaveProperty("warnings");
    const kept = { notes: "Call first. Gate code 4411\nBring the edger" };
    const shown = await card(kept);
    expect(shown).toEqual({ as_shown: [{ version: expect.any(String) }] });
    // One added while the card waits was never on it, so it isn't written over.
    byId(id).notes = "Gate code 4411\nBring the edger\nDog in the yard";
    await expect(change({ ...kept, ...shown })).rejects.toThrow(/changed this visit's notes since the card was made/);
    expect(byId(id).notes).toBe("Gate code 4411\nBring the edger\nDog in the yard");
    byId(id).notes = "Gate code 4411\nBring the edger";
    const lost = { warnings: ["This takes off the notes on the visit now: “Gate code 4411\nBring the edger”"] };
    expect(await card({ notes: "Bring the blower" })).toMatchObject(lost);
    expect(await card({ notes: null })).toMatchObject(lost);
    expect(await change({ notes: "Bring the blower" })).toMatchObject({ notes_taken_off: "Gate code 4411\nBring the edger" });
    expect(byId(id).notes).toBe("Bring the blower");
    for (const both of [card, change]) await expect(both({ notes: "One", add_to_notes: "Two" })).rejects.toThrow(/not both/);
    byId(id).notes = "x".repeat(4999);
    await expect(change({ add_to_notes: "Full" })).rejects.toThrow(/notes are full/);
  });

  it("says the notes were saved when the people after them are refused, so they aren't added twice or lost unseen", async () => {
    const id = "00000000-0000-4000-8000-0000000000d1";
    // Putting Ana on it is refused, after the visit's own fields are saved.
    const client = cappedClient(() => db) as unknown as { from: (table: string) => object };
    const refusing = { from: (table: string) => Object.assign(client.from(table), table === "visit_assignees" && { insert: async () => ({ error: { code: "42501", message: "no" } }) }) };
    const lead = { ...(ctx() as object), db: refusing } as never;
    const change = (given: Row) => scheduleTools.update_visit.run(lead, scheduleTools.update_visit.input.parse({ visit_id: id, assignee_ids: [ANA], ...given })) as Promise<Row>;
    db.tables.visits = [visit(id, { notes: "Gate code 4411" })];
    await expect(change({ add_to_notes: "Bring the edger" })).rejects.toThrow(/your own crew's visits.*saved, so don't add them again/);
    expect(byId(id).notes).toBe("Gate code 4411\nBring the edger");
    await expect(change({ notes: "Bring the blower" })).rejects.toThrow(/took these off: “Gate code 4411\nBring the edger”/);
    await expect(change({ title: "Mow" })).rejects.toThrow(/Ask the office for this one\.$/);
  });

  it("still moves the later days of multi-day work with one of them, unless told not to", async () => {
    const [one, two] = ["00000000-0000-4000-8000-0000000000d1", "00000000-0000-4000-8000-0000000000d2"];
    const days = () => [visit(one, { series_id: "s1", series_day: 1 }), visit(two, { series_id: "s1", series_day: 2, scheduled_on: NEXT })];
    db.tables.visits = days();
    await scheduleTools.update_visit.run(ctx(), scheduleTools.update_visit.input.parse({ visit_id: one, date: NEXT }));
    expect([byId(one).scheduled_on, byId(two).scheduled_on]).toEqual([NEXT, "2099-06-05"]);
    db.tables.visits = days();
    await scheduleTools.update_visit.run(ctx(), scheduleTools.update_visit.input.parse({ visit_id: one, date: NEXT, shift_series: false }));
    expect([byId(one).scheduled_on, byId(two).scheduled_on]).toEqual([NEXT, NEXT]);
  });
});

describe("a visit its crew couldn't do", () => {
  it("says so and why, in a day's look and a longer one, until it's been seen to", async () => {
    db.tables.visits = [visit("locked"), visit("fine"), visit("seen")];
    db.tables.visit_misses = [
      { id: "m1", company_id: "co1", visit_id: "locked", reason: "no_access", note: "Padlock on the side gate", reported_at: "2099-06-03T15:05:00Z", handled_at: null },
      { id: "m2", company_id: "co1", visit_id: "seen", reason: "weather", note: null, reported_at: "2099-06-03T15:05:00Z", handled_at: "2099-06-03T16:00:00Z" },
    ];
    for (const to of [DAY, "2099-06-20"]) {
      const { visits } = (await scheduleTools.get_schedule.run(ctx(), scheduleTools.get_schedule.input.parse({ from: DAY, to }))) as { visits: Row[] };
      expect(Object.fromEntries(visits.map((v) => [v.id ?? v.visit_id, v.couldnt_do]))).toEqual({ locked: "locked gate or no access: Padlock on the side gate (reported 2099-06-03 11:05)", fine: undefined, seen: undefined });
    }
  });
});

describe("a rain day", () => {
  it("takes the visits it moves out of their route, so their stop numbers don't mix with the new day's", async () => {
    db.tables.visits = [visit("a", { route_order: 1 }), visit("b", { route_order: 2, starts_at: "2099-06-03T13:00:00Z", ends_at: "2099-06-03T13:30:00Z" }), visit("there", { scheduled_on: NEXT, route_order: 1 })];
    expect(await shiftDay(scope(), { from_date: DAY, to_date: NEXT })).toEqual({ moved: 2 });
    expect(byId("a")).toMatchObject({ scheduled_on: NEXT, route_order: null });
    expect(byId("b")).toMatchObject({ starts_at: "2099-06-04T13:00:00.000Z", route_order: null });
    expect(byId("there").route_order).toBe(1);
  });

  it("keeps the order of a route moved to a day its crew has none, whatever the other crews have", async () => {
    db.tables.visits = [visit("a", { route_order: 1, crew_id: CREW }), visit("b", { route_order: 2, crew_id: CREW }), visit("c", { route_order: 1 }), visit("there", { scheduled_on: NEXT, route_order: 1 }), visit("off", { scheduled_on: NEXT, route_order: 1, crew_id: CREW, status: "cancelled" })];
    await shiftDay(scope(), { from_date: DAY, to_date: NEXT });
    expect(["a", "b", "c"].map((id) => byId(id).route_order)).toEqual([1, 2, null]);
  });

  it("leaves the route alone when nothing changes day", async () => {
    db.tables.visits = [visit("a", { route_order: 1 })];
    await shiftDay(scope(), { from_date: DAY, to_date: DAY });
    expect(byId("a").route_order).toBe(1);
  });
});

describe("bulk_visits", () => {
  const JOBS = [1, 2, 3].map((n) => `00000000-0000-4000-8000-0000000000f${n}`);
  const run = (role?: Role) => scheduleTools.bulk_visits.run(ctx(role), { job_ids: JOBS, date: DAY }) as Promise<Row>;
  beforeEach(() => {
    db.tables.jobs = JOBS.map((id, i) => ({ id, company_id: "co1", title: `Lot ${i + 1}`, property_id: null, default_crew_id: CREW }));
  });

  it("asked twice, adds nothing the second time and says which jobs were left out", async () => {
    // One has a visit already, one had one that was cancelled, and one has a visit another day.
    db.tables.visits = [visit("a", { job_id: JOBS[0] }), visit("b", { job_id: JOBS[1], status: "cancelled" }), visit("c", { job_id: JOBS[2], scheduled_on: NEXT })];
    expect(await run()).toEqual({ created: 2, skipped: [{ job_id: JOBS[0], title: "Lot 1" }] });
    expect(db.tables.visits).toHaveLength(5);
    expect(await run()).toMatchObject({ created: 0, skipped: [{ title: "Lot 1" }, { title: "Lot 2" }, { title: "Lot 3" }] });
    expect(db.tables.visits).toHaveLength(5);
  });

  it("points to the Snow page for its customers, only while the Snow app is on", async () => {
    db.tables.snow_sites = [{ job_id: JOBS[1], company_id: "co1" }];
    expect((await run()).note).toBeUndefined();
    settings = { snow_app: { enabled: true } };
    expect((await run()).note).toMatch(/^1 of these jobs .*Snow page/);
    db.tables.snow_sites = [];
    expect((await run()).note).toBeUndefined();
  });

  it("adds what's picked on the schedule screen, as it did", async () => {
    db.tables.visits = [visit("a", { job_id: JOBS[0] })];
    expect(await bulkVisits(scope(), { job_ids: JOBS, date: DAY })).toEqual({ created: 3 });
  });
});

describe("an estimate visit", () => {
  const book = (role: Role = "owner", over: Row = {}) => scheduleTools.create_visit.run(ctx(role), scheduleTools.create_visit.input.parse({ title: "Estimate: Daniel", kind: "assessment", request_id: REQUEST, date: DAY, ...over })) as Promise<Row>;

  it("moves its request on from New, and never back from further along", async () => {
    db.tables.requests = [{ id: REQUEST, company_id: "co1", status: "new", property_id: null }];
    expect((await book()).note).toBeUndefined();
    expect(db.tables.requests[0]!.status).toBe("assessment_scheduled");
    db.tables.requests[0]!.status = "quoted";
    expect((await book()).note).toBeUndefined();
    expect(db.tables.requests[0]!.status).toBe("quoted");
  });

  it("leaves the request alone for a task about it", async () => {
    db.tables.requests = [{ id: REQUEST, company_id: "co1", status: "new", property_id: null }];
    await book("owner", { kind: "task" });
    expect(db.tables.requests[0]!.status).toBe("new");
  });

  it("is booked for a crew lead, who may not change the request, and says the request still says New", async () => {
    // Row-level security: the lead reads the request, and changing it reaches nothing.
    const real = cappedClient(() => db);
    const lead = { ...(ctx("crew_lead") as Row), db: { ...real, from: (table: string) => {
      const query = real.from(table);
      if (table === "requests") query.update = () => query.eq("id", "nobody's");
      return query;
    } } } as never;
    db.tables.requests = [{ id: REQUEST, company_id: "co1", status: "new", property_id: null }];
    const made = (await scheduleTools.create_visit.run(lead, scheduleTools.create_visit.input.parse({ title: "Estimate", kind: "assessment", request_id: REQUEST, date: DAY }))) as Row;
    expect(db.tables.visits).toHaveLength(1);
    expect(made.note).toMatch(/still says New/);
    expect(made.request_still_new).toBeUndefined();
  });
});

describe("the visits waiting for a date", () => {
  const waiting = (n: number, over: Row = {}) => Array.from({ length: n }, (_, i) => visit(`w${String(i).padStart(3, "0")}`, { status: "unscheduled", scheduled_on: null, created_at: `2099-01-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z`, ...over }));
  const see = (input: Row = {}) => scheduleTools.get_schedule.run(ctx(), { from: DAY, ...input }) as Promise<Row>;

  it("come longest waiting first, with how many there are when that isn't all of them", async () => {
    db.tables.visits = waiting(230).reverse();
    const seen = await see();
    expect(seen.unscheduled).toHaveLength(200);
    expect(seen.unscheduled[0].id).toBe("w000");
    expect(seen.unscheduled_total).toBe(230);
    expect(seen.unscheduled_note).toMatch(/Only the 200 .* of 230/);
    // Nobody can say how many are one person's when not all were looked at.
    const theirs = await see({ user_id: ANA });
    expect(theirs.unscheduled_note).toMatch(/this person may be on others/);
    expect(theirs.unscheduled_total).toBeUndefined();
  });

  it("say nothing more when they're all there", async () => {
    db.tables.visits = waiting(3);
    const seen = await see();
    expect([seen.unscheduled.length, seen.unscheduled_total, seen.unscheduled_note]).toEqual([3, 3, undefined]);
    db.tables.visits[0]!.assignees = [{ user_id: ANA }];
    expect((await see({ user_id: ANA })).unscheduled_total).toBe(1);
  });

  it("are one crew's when Tavo asks about a crew; the schedule screen keeps everyone's, to drag onto it", async () => {
    db.tables.visits = [visit("ours", { status: "unscheduled", crew_id: CREW }), visit("theirs", { status: "unscheduled", crew_id: "other" }), visit("nobody's", { status: "unscheduled" })];
    const seen = await see({ crew_id: CREW });
    expect(seen.unscheduled.map((v: Row) => v.id)).toEqual(["ours"]);
    expect(seen.unscheduled_total).toBe(1);
    expect((await scheduleRange(scope(), DAY, DAY, CREW)).unscheduled).toHaveLength(3);
  });
});
