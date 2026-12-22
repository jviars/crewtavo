/**
 * Tavo's look over the schedule (assistant-tools/scheduleOverview.ts), run for real against a small
 * database: room by each crew's limit or the working day, double bookings, the driving as it stands and
 * organized, visits that can't be placed named rather than guessed, which day and crew a new address
 * fits, and what each role is shown. It never writes.
 */
import { LEVEL_PERMISSIONS, type Permission, type Role } from "@crewtavo/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { overviewTools } from "../src/assistant-tools/scheduleOverview";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

vi.mock("../src/services/external", async (original) => ({
  ...(await original<typeof import("../src/services/external")>()),
  geocodeAddress: async (address: string) => (/Oak/.test(address) ? { lat: 37.2, lng: -80.41, formatted: "5 OAK ST, RADFORD, VA, 24141", country: "US", source: "census" } : null),
}));

// A Monday to a Friday, far enough ahead that no day is over.
const MON = "2099-06-01";
const TUE = "2099-06-02";
const FRI = "2099-06-05";
const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b1";
const ANA = "00000000-0000-4000-8000-0000000000d1";
const BEN = "00000000-0000-4000-8000-0000000000d2";
const JOB = "00000000-0000-4000-8000-0000000000e1";
const HOME = "00000000-0000-4000-8000-0000000000e2";

let db: MemoryDb;
let settings: Row;
const ctx = (role: Role = "owner", permissions: readonly Permission[] = LEVEL_PERMISSIONS[role]) =>
  ({ db: cappedClient(() => db), env: {}, userId: "user-1", companyId: "co1", timezone: "America/New_York", country: "US", role, permissions, access: null, origin: "", assistants: { enabled: true, read_only: false } }) as never;
const look = (args: Row = {}, who: never = ctx()): Promise<any> => overviewTools.schedule_overview.run(who, overviewTools.schedule_overview.input.parse({ from: MON, to: FRI, ...args }));
/** 9:00 on that day in New York, in June. */
const at = (date: string, time: string) => new Date(`${date}T${time}:00-04:00`).toISOString();
const spot = (n: number, over: Row = {}) => ({ id: `p${n}`, line1: `${n} Main St`, line2: null, city: "Radford", region: "VA", postal_code: "24141", lat: 37.1 + n / 100, lng: -80.5, ...over });
let made = 0;
const visit = (over: Row = {}): Row => {
  const n = ++made;
  return { id: `v${n}`, company_id: "co1", title: `Mow ${n}`, kind: "job", status: "scheduled", scheduled_on: MON, starts_at: null, ends_at: null, route_order: null, time_fixed: false, crew_id: A, address: null, job: { id: `j${n}`, number: n, title: `Mow ${n}`, visit_duration_min: 60, client: { id: `c${n}`, display_name: `Client ${n}` } }, property: spot(n), assignees: [], equipment: [], ...over };
};
const timed = (date: string, start: string, end: string, over: Row = {}) => visit({ scheduled_on: date, starts_at: at(date, start), ends_at: at(date, end), ...over });
const dayOf = (answer: any, date: string) => answer.days.find((d: Row) => d.date === date);
const rowOf = (answer: any, date: string, crew: string) => dayOf(answer, date).crews.find((c: Row) => c.crew === crew);

beforeEach(() => {
  made = 0;
  settings = { depot: { lat: 37.1, lng: -80.5 }, working_hours: { start: "08:00", end: "17:00", days: [1, 2, 3, 4, 5] } };
  db = memoryDb({
    companies: [{ id: "co1", timezone: "America/New_York", country: "US" }],
    crews: [
      { id: A, company_id: "co1", name: "Alpha", active: true, color: null, capacity_hours: 4, capacity_visits: null },
      { id: B, company_id: "co1", name: "Bravo", active: true, color: null, capacity_hours: null, capacity_visits: null },
    ],
    crew_members: [{ company_id: "co1", crew_id: A, user_id: ANA }],
    profiles: [{ user_id: ANA, full_name: "Ana Diaz" }, { user_id: BEN, full_name: "Ben Ito" }],
    visits: [],
  });
  db.rpc.company_settings = () => settings;
  db.rpc.my_crew_ids = () => [A];
});
afterEach(() => vi.useRealTimers());

describe("how full the days are", () => {
  it("counts each crew's hours against its own limit, or with none, what the working day has after the driving", async () => {
    db.tables.visits = [visit(), visit(), visit(), visit({ status: "cancelled" }), visit({ scheduled_on: TUE }), ...[1, 2, 3, 4, 5].map(() => visit({ scheduled_on: TUE })), visit({ crew_id: B })];
    const answer = await look();
    expect(rowOf(answer, MON, "Alpha")).toMatchObject({ visits: 3, hours: 3, room: 1 });
    expect(rowOf(answer, MON, "Alpha").over).toBeUndefined();
    expect(rowOf(answer, TUE, "Alpha")).toMatchObject({ visits: 6, hours: 6, room: 0, over: true });
    const bravo = rowOf(answer, MON, "Bravo");
    // Nine hours' working day, an hour's work, and the drive out and back.
    expect(bravo.room).toBeCloseTo(9 - 1 - bravo.drive_min / 60, 1);
    expect(dayOf(answer, FRI).nothing_on).toEqual(["Alpha", "Bravo"]);
    expect(answer.crews).toMatchObject([{ crew_id: A, crew: "Alpha", limit_hours: 4, visits: 9, hours: 9 }, { crew: "Bravo", visits: 1, hours: 1 }]);
    expect(answer.fullest[0]).toMatchObject({ date: TUE, crew: "Alpha", room: 0 });
    expect(answer.emptiest[0]).toMatchObject({ crew: "Bravo", hours: 0, room: 9 });
  });

  it("goes by a limit in visits too, and leaves out days off with nothing on them", async () => {
    db.tables.crews![0]!.capacity_visits = 2;
    db.tables.visits = [visit(), visit()];
    const answer = await look({ to: "2099-06-07" });
    expect(rowOf(answer, MON, "Alpha")).toMatchObject({ visits: 2, room: 0 });
    expect(answer.days.map((d: Row) => d.date)).toEqual([MON, TUE, "2099-06-03", "2099-06-04", FRI]);
  });

  it("gives a crew under its limit no room the driving has already taken", async () => {
    db.tables.crews![0]!.capacity_hours = 9;
    db.tables.visits = Array.from({ length: 6 }, () => visit({ property: spot(55) }));
    const row = rowOf(await look(), MON, "Alpha");
    expect(row.drive_min).toBeGreaterThan(150);
    expect(row.hours).toBe(6);
    expect(row.room).toBeLessThan(0.5);
  });

  it("takes the time a crew's own calendar blocks off its room", async () => {
    db.tables.calendar_events = [{ company_id: "co1", busy: true, all_day: false, starts_on: MON, ends_on: MON, starts_at: at(MON, "12:00"), ends_at: at(MON, "16:00"), source: { id: "s", name: "Bravo", crew_id: B, user_id: null, blocks_time: true } }];
    db.tables.visits = [timed(MON, "13:00", "14:00", { crew_id: B })];
    const answer = await look();
    expect(rowOf(answer, MON, "Bravo").room).toBeLessThan(4.1);
    expect(answer.clashes).toEqual([expect.objectContaining({ who: "Bravo", problem: "their calendar has them busy", busy: "12:00-16:00" })]);
  });

  it("has a lane for a business with no crews, and no such thing as a visit with no crew there", async () => {
    db.tables.crews = [];
    db.tables.visits = [visit({ crew_id: null })];
    const answer = await look();
    expect(rowOf(answer, MON, "Everyone")).toMatchObject({ visits: 1, room: expect.any(Number), drive_min: expect.any(Number) });
    expect(answer.no_crew).toBeUndefined();
  });

  it("only looks ahead, up to two weeks, and at today counts what's left of it", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(at(MON, "15:00")) });
    db.tables.visits = [visit({ crew_id: B })];
    const answer = await look({ from: "2099-05-28" });
    expect(answer.from).toBe(MON);
    expect(answer.note).toMatch(/Days already over are left out/);
    expect(rowOf(answer, MON, "Bravo").room).toBeLessThan(1.1);
    await expect(look({ from: "2099-05-20", to: "2099-05-21" })).rejects.toThrow(/over/);
    await expect(look({ to: "2099-06-20" })).rejects.toThrow(/14 days/);
  });
});

describe("what's wrong", () => {
  it("finds a crew, a person and a trailer in two places at once, once each, and a start with no time to drive to it", async () => {
    db.tables.equipment = [{ id: "trailer", name: "Trailer 2" }];
    const [one, two] = [timed(MON, "09:00", "10:00"), timed(MON, "09:30", "10:30")];
    const [far, next] = [timed(TUE, "09:00", "10:00", { property: spot(0) }), timed(TUE, "10:00", "11:00", { property: spot(40) })];
    const [ana, too] = [timed(FRI, "09:00", "10:00"), timed(FRI, "09:15", "10:15", { crew_id: B, assignees: [{ user_id: ANA }] })];
    const [hauls, hauled] = [timed(FRI, "13:00", "14:00", { equipment: [{ equipment_id: "trailer" }] }), timed(FRI, "13:30", "14:30", { crew_id: B, equipment: [{ equipment_id: "trailer" }] })];
    db.tables.visits = [one, two, far, next, ana, too, hauls, hauled, timed(FRI, "09:00", "10:00", { status: "completed" })];
    const { clashes } = await look();
    expect(clashes.map((c: Row) => [c.date, c.who, c.problem, c.visits.map((v: Row) => v.visit_id)])).toEqual([
      [MON, "Alpha", "two at once", [one.id, two.id]],
      [TUE, "Alpha", "too little time to drive between", [far.id, next.id]],
      [FRI, "Ana Diaz", "two at once", [ana.id, too.id]],
      [FRI, "Trailer 2", "two at once", [hauls.id, hauled.id]],
    ]);
    expect(clashes[1].short_min).toBeGreaterThan(30);
    // Asked about one crew, a clash with another crew's visit still shows.
    expect((await look({ crew_ids: [B] })).clashes.map((c: Row) => c.who)).toEqual(["Ana Diaz", "Trailer 2"]);
  });

  it("names the visits with no crew, no place on the map and no length", async () => {
    const lost = visit({ property: spot(3, { lat: null, lng: null }) });
    const task = visit({ kind: "task", title: "Yard sale setup", job: null, property: null });
    const loose = visit({ crew_id: null });
    db.tables.visits = [lost, task, loose, visit()];
    const answer = await look();
    expect(answer.no_map_location).toEqual({ total: 1, visits: [{ visit_id: lost.id, date: MON, client: "Client 1", title: "Mow 1" }] });
    expect(answer.no_length).toEqual({ total: 1, visits: [{ visit_id: task.id, date: MON, title: "Yard sale setup" }] });
    expect(answer.no_crew).toMatchObject({ total: 1, visits: [{ visit_id: loose.id }] });
    expect(rowOf(answer, MON, "No crew")).toEqual({ crew: "No crew", visits: 1, hours: 1 });
  });

  it("says how many more there are when it names only some", async () => {
    db.tables.visits = Array.from({ length: 14 }, () => visit({ crew_id: null }));
    const { no_crew } = await look();
    expect([no_crew.total, no_crew.visits.length, no_crew.not_listed]).toEqual([14, 10, 4]);
  });

  it("adds up time sitting idle between set times, less the anytime work that can fill it", async () => {
    const gap = [timed(MON, "08:00", "09:00", { crew_id: B, property: spot(1) }), timed(MON, "13:00", "14:00", { crew_id: B, property: spot(1) })];
    db.tables.visits = gap;
    expect(rowOf(await look(), MON, "Bravo").idle_min).toBe(240);
    db.tables.visits = [...gap, visit({ crew_id: B, property: spot(1) })];
    expect(rowOf(await look(), MON, "Bravo").idle_min).toBe(180);
    // Neither a long visit beside a short one, nor time their calendar has them busy, is idle.
    db.tables.visits = [...gap, timed(MON, "08:00", "11:00", { crew_id: B, property: spot(1) })];
    expect(rowOf(await look(), MON, "Bravo").idle_min).toBe(120);
    db.tables.visits = gap;
    db.tables.calendar_events = [{ company_id: "co1", busy: true, all_day: false, starts_on: MON, ends_on: MON, starts_at: at(MON, "10:00"), ends_at: at(MON, "17:00"), source: { id: "s", name: "Bravo", crew_id: B, user_id: null, blocks_time: true } }];
    expect(rowOf(await look(), MON, "Bravo").idle_min).toBe(60);
  });
});

describe("the driving", () => {
  it("compares the day as it stands with it organized, and names the stops out of the way, writing nothing", async () => {
    // Out and back past each other, with one far off.
    db.tables.visits = [1, 9, 2, 8].map((n, i) => visit({ route_order: i + 1, property: spot(n) }));
    db.tables.visits.push(visit({ scheduled_on: TUE, property: spot(60, { lng: -80.9 }) }), visit({ scheduled_on: TUE, property: spot(1) }));
    db.tables.routes = [{ company_id: "co1", crew_id: A, route_date: MON, by_hand: true }];
    const before = structuredClone([db.tables.visits, db.tables.routes]);
    const answer = await look();
    const mon = rowOf(answer, MON, "Alpha");
    expect(mon.organized_miles).toBeLessThan(mon.miles);
    expect(mon.route).toBe("by hand");
    expect(rowOf(answer, TUE, "Alpha").route).toBeUndefined();
    expect(answer.driving.most_to_save[0]).toMatchObject({ date: MON, crew: "Alpha", saves_min: mon.drive_min - mon.organized_drive_min });
    expect(answer.driving.costliest_stops[0]).toMatchObject({ date: TUE, client: "Client 5", address: "60 Main St, Radford" });
    expect(answer.driving.organized_drive_min).toBeLessThan(answer.driving.drive_min);
    expect([db.tables.visits, db.tables.routes]).toEqual(before);
  });

  it("gives the hours of a day with too many stops to order, and says why there's no driving", async () => {
    db.tables.visits = Array.from({ length: 101 }, () => visit());
    const row = rowOf(await look(), MON, "Alpha");
    expect(row).toMatchObject({ visits: 101, hours: 101, over: true, driving: expect.stringMatching(/101 stops/) });
    expect(row.miles).toBeUndefined();
  });

  it("stays small for six crews over ten working days", async () => {
    const crews = Array.from({ length: 6 }, (_, i) => ({ id: `00000000-0000-4000-8000-0000000000c${i}`, company_id: "co1", name: `Mowing crew ${i + 1}`, active: true, capacity_hours: 9, capacity_visits: 20 }));
    db.tables.crews = crews;
    db.tables.visits = crews.flatMap((c, i) => Array.from({ length: 14 }, (_, d) => `2099-06-${String(d + 1).padStart(2, "0")}`).filter((_, d) => d % 7 < 5).flatMap((scheduled_on) => Array.from({ length: 12 }, (_, n) => visit({ crew_id: c.id, scheduled_on, property: spot((n * 7 + i) % 30, { id: `p${i}-${n}`, lng: -80.5 + ((n * 5) % 11) / 50 }), job: { id: "j", number: 1, visit_duration_min: 30, client: { display_name: `Client ${i}-${n}` } } }))));
    const answer = await look({ to: "2099-06-14" });
    expect(answer.days).toHaveLength(10);
    expect(JSON.stringify(answer).length).toBeLessThan(16_000);
  });

  it("fits in one answer at its most, and asks for less past it", async () => {
    const crews = Array.from({ length: 15 }, (_, i) => ({ id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`, company_id: "co1", name: `Mowing and cleanup crew ${i + 1}`, active: true, capacity_hours: 9, capacity_visits: 20 }));
    const days = Array.from({ length: 14 }, (_, d) => `2099-06-${String(d + 1).padStart(2, "0")}`);
    settings.working_hours = { start: "08:00", end: "17:00", days: [0, 1, 2, 3, 4, 5, 6] };
    db.tables.crews = crews.slice(0, 14);
    // Every day of every crew has something to say: out of order, a double booking, no map spot, and no crew.
    db.tables.visits = db.tables.crews.flatMap((c) => days.flatMap((scheduled_on) => [
      ...[9, 1, 8].map((n, i) => visit({ crew_id: c.id, scheduled_on, route_order: i + 1, property: spot(n) })),
      timed(scheduled_on, "09:00", "10:00", { crew_id: c.id }), timed(scheduled_on, "09:30", "10:30", { crew_id: c.id, property: spot(3, { lat: null }) }), visit({ crew_id: null, scheduled_on }),
    ]));
    // The no-crew row counts as one more, so thirteen days of it.
    const answer = await look({ from: days[0], to: "2099-06-13", fit_for: { address: "5 Oak St, Radford" } });
    expect(answer.clashes).toHaveLength(20);
    expect(answer.clashes_not_listed).toBeGreaterThan(100);
    // The chat cuts an answer past this (services/assistantChat.ts MOST_RESULT_CHARS).
    expect(JSON.stringify(answer).length).toBeLessThan(60_000);
    db.tables.crews = crews;
    await expect(look({ from: days[0], to: days[13] })).rejects.toThrow(/16 crews over 14 days.*crew_ids/);
  });
});

describe("where a new address fits", () => {
  const near = () => [spot(10, { lng: -80.41 }), spot(11, { lng: -80.41 })];

  it("puts the day a crew is already nearby first, with the driving it adds and the room left", async () => {
    // Bravo works by Oak Street on Tuesday; everyone else is across town or not out.
    db.tables.visits = [visit({ crew_id: B, scheduled_on: TUE, property: near()[0] }), visit({ crew_id: B, scheduled_on: TUE, property: near()[1] }), visit({ crew_id: B, property: spot(0) })];
    const { fit } = await look({ fit_for: { address: "5 Oak St, Radford", duration_min: 90 } });
    expect(fit.best[0]).toMatchObject({ date: TUE, day: "Tue", crew: "Bravo", crew_id: B, visits_that_day: 2, nearest_stop: "Client 1, 0 miles" });
    expect(fit.best[0].adds_min).toBeLessThan(fit.best[1].adds_min);
    expect(fit.best.every((b: Row) => !b.problems)).toBe(true);
    expect(fit.minutes).toBe(90);
  });

  it("keeps to the crews' zones, skills and limits, and says which crew doesn't fit and why", async () => {
    db.tables.zones = [{ id: "z1", company_id: "co1", name: "North", zips: ["24060"], area: null }];
    db.tables.crew_zones = [{ company_id: "co1", crew_id: B, zone_id: "z1" }];
    db.tables.skills = [{ id: "s1", company_id: "co1", name: "Irrigation" }];
    db.tables.member_skills = [{ company_id: "co1", user_id: ANA, skill_id: "s1" }];
    db.tables.job_skill_needs = [{ job_id: JOB, skill_id: "s1", source: "job" }];
    db.tables.jobs = [{ id: JOB, company_id: "co1", number: 7, title: "Sprinklers", visit_duration_min: 120, property: spot(2) }];
    // Alpha has three of its four hours on Monday, and this job already on Tuesday.
    db.tables.visits = [visit(), visit(), visit(), visit({ scheduled_on: TUE, job: { id: JOB, number: 7, visit_duration_min: 120, client: null } })];
    const { fit } = await look({ fit_for: { job_id: JOB } });
    expect(fit.minutes).toBe(120);
    expect(fit.best.map((b: Row) => b.crew)).toEqual(["Alpha", "Alpha", "Alpha", "Alpha"]);
    expect(fit.best.map((b: Row) => b.date)).not.toContain(MON);
    expect(fit.crews_that_dont_fit).toEqual([{ crew: "Bravo", why: "outside its zones (North); nobody on it has Irrigation" }]);
    // Its own visit doesn't count as being nearby.
    expect(fit.already_on).toEqual([{ date: TUE, crew: "Alpha" }]);
    expect(fit.best.find((b: Row) => b.date === TUE).visits_that_day).toBe(0);
  });

  it("gives the closest, with what's wrong, when nothing fits", async () => {
    db.tables.crews = [db.tables.crews![0]!];
    db.tables.visits = [visit()];
    const { fit } = await look({ to: MON, fit_for: { address: "5 Oak St, Radford", duration_min: 300 } });
    expect(fit.nothing_fits).toMatch(/closest/);
    expect(fit.best).toEqual([expect.objectContaining({ date: MON, crew: "Alpha", problems: ["only 3 hours left"] })]);
  });

  it("looks a property with no map location up without saving it, and says when an address can't be found", async () => {
    db.tables.properties = [{ company_id: "co1", ...spot(5, { id: HOME, line1: "5 Oak St", lat: null, lng: null }) }];
    const answer = await look({ fit_for: { property_id: HOME } });
    expect(answer.fit.best.length).toBeGreaterThan(0);
    expect(db.tables.properties[0]).toMatchObject({ lat: null, lng: null });
    await expect(look({ fit_for: { address: "Nowhere at all" } })).rejects.toThrow(/couldn't be found on the map/);
    await expect(look({ fit_for: {} })).rejects.toThrow(/address/);
  });
});

describe("who sees what", () => {
  beforeEach(() => {
    db.tables.visits = [visit(), visit(), visit({ crew_id: B })];
  });

  it("shows an estimator without Schedule how full the crews are, and leaves the driving out", async () => {
    db.rpc.my_crew_ids = () => [];
    const answer = await look({ fit_for: { address: "5 Oak St, Radford" } }, ctx("estimator", []));
    expect(rowOf(answer, MON, "Alpha")).toEqual({ crew: "Alpha", visits: 2, hours: 2, room: 2 });
    expect(answer.driving).toBeUndefined();
    expect(answer.note).toMatch(/Driving is left out/);
    expect(answer.fit.best[0].adds_min).toBeUndefined();
  });

  it("shows a crew lead without Schedule the driving of their own crew only, and fits work into it alone", async () => {
    const answer = await look({ fit_for: { address: "5 Oak St, Radford" } }, ctx("crew_lead", []));
    expect(rowOf(answer, MON, "Alpha").miles).toBeGreaterThan(0);
    expect(rowOf(answer, MON, "Bravo").miles).toBeUndefined();
    expect(new Set(answer.fit.best.map((b: Row) => b.crew))).toEqual(new Set(["Alpha"]));
  });

  it("shows field crew the visits they're on, and nothing about room or driving", async () => {
    // Row-level security gives them only theirs.
    db.tables.visits = [visit(), visit()];
    const answer = await look({}, ctx("field_crew"));
    expect(answer.days).toEqual([{ date: MON, day: "Mon", crews: [{ crew: "Alpha", visits: 2, hours: 2 }] }]);
    expect(answer.crews).toEqual([{ crew_id: A, crew: "Alpha", limit_hours: 4, visits: 2, hours: 2 }]);
    expect([answer.driving, answer.fullest, answer.emptiest]).toEqual([undefined, undefined, undefined]);
    expect(answer.note).toMatch(/only the visits they're on/);
    await expect(look({ fit_for: { address: "5 Oak St, Radford" } }, ctx("field_crew"))).rejects.toThrow(/Ask the office/);
  });
});
