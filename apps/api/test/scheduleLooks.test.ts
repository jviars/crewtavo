/**
 * get_schedule over many days or picked by client, job or status, and what create_visit and
 * update_visit warn of (assistant-tools/schedule.ts, services/schedule.ts visitWarnings), run for real
 * against a small database.
 */
import { LEVEL_PERMISSIONS, type Role } from "@crewtavo/core";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scheduleTools } from "../src/assistant-tools/schedule";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

installSpanish();

const id = (n: string) => `00000000-0000-4000-8000-0000000000${n}`;
const [ONE, TWO, ANA, LUIS, ANN, BOB, JOB, TRAILER] = ["c1", "c2", "a1", "a2", "b1", "b2", "f1", "e1"].map(id) as [string, string, string, string, string, string, string, string];
const TODAY = "2026-12-22";
const day = (n: number) => new Date(Date.parse(`${TODAY}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let db: MemoryDb;
let settings: Row;
const ctx = (role: Role = "owner") => ({ db: cappedClient(() => db), env: {}, userId: ANA, companyId: "co1", timezone: "America/New_York", country: "US", role, permissions: LEVEL_PERMISSIONS[role], access: null, origin: "", assistants: { enabled: true, read_only: false } }) as never;
const look = (given: Row = {}, role?: Role) => scheduleTools.get_schedule.run(ctx(role), scheduleTools.get_schedule.input.parse(given)) as Promise<Row>;
let made = 0;
const visit = (date: string | null, over: Row = {}): Row => ({
  id: id(`${++made}`.padStart(2, "0")), company_id: "co1", title: "Mowing", kind: "job", status: date ? "scheduled" : "unscheduled", scheduled_on: date, starts_at: date && `${date}T14:00:00.000Z`, ends_at: date && `${date}T15:00:00.000Z`,
  route_order: null, hold_reason: null, crew_id: ONE, job_id: JOB, property_id: null, series_id: null, series_day: null, series_total: null, notes: "Long notes", address: null,
  job: { client_id: ANN, kind: "one_off", visit_duration_min: 60, client: { display_name: "Ann" } }, request: null, quote: null, property: { client_id: ANN, line1: "12 Oak St", city: "Radford" }, assignees: [], equipment: [], ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(`${TODAY}T15:00:00Z`), toFake: ["Date"] });
  made = 0;
  settings = {};
  db = memoryDb({
    companies: [{ id: "co1", timezone: "America/New_York", country: "US" }],
    crews: [{ id: ONE, company_id: "co1", name: "Crew 1", active: true, capacity_hours: null, capacity_visits: null }, { id: TWO, company_id: "co1", name: "Crew 2", active: true, capacity_hours: null, capacity_visits: null }],
    crew_members: [{ company_id: "co1", crew_id: ONE, user_id: ANA }],
    profiles: [{ user_id: ANA, full_name: "Ana" }, { user_id: LUIS, full_name: "Luis" }],
    visits: [],
  });
  db.rpc.company_settings = () => settings;
});
afterEach(() => vi.useRealTimers());

describe("get_schedule over many days", () => {
  it("gives a day or three whole, as it always has", async () => {
    db.tables.visits = [visit(TODAY), visit(null)];
    for (const given of [{}, { from: TODAY, to: day(2) }]) {
      const seen = await look(given);
      expect(seen.visits[0]).toMatchObject({ notes: "Long notes", start_time: "09:00", end_time: "10:00" });
      expect(seen).toMatchObject({ unscheduled: [{ title: "Mowing" }], crews: [{ name: "Crew 1" }, { name: "Crew 2" }], crew_members: [{ user_id: ANA }] });
    }
  });

  it("gives a week as each visit's basics, with each day's count and what's left out said", async () => {
    db.tables.visits = [visit(TODAY), visit(day(1), { crew_id: null, starts_at: null, ends_at: null, assignees: [{ user_id: LUIS }], hold_reason: "Rain" }), visit(day(6)), visit(day(7)), visit(null)];
    const seen = await look({ from: TODAY, to: day(6) });
    expect(seen).toMatchObject({ from: TODAY, to: day(6), total: 3, next_offset: null, unscheduled_total: 1, days: { [TODAY]: "Crew 1: 1", [day(1)]: "No crew: 1", [day(6)]: "Crew 1: 1" }, crew_people: { "Crew 1": "Ana" }, note: expect.stringMatching(/basics only.*notes, equipment/) });
    expect(seen.visits[0]).toEqual({ visit_id: id("01"), date: TODAY, time: "09:00-10:00", title: "Mowing", client: "Ann", address: "12 Oak St, Radford", crew: "Crew 1", status: "scheduled" });
    expect(seen.visits[1]).toMatchObject({ time: "anytime", crew: "No crew", people: "Luis", hold: "Rain" });
  });

  it("gives a busy two months a page at a time, each fitting in one answer, and none twice", async () => {
    db.tables.visits = Array.from({ length: 1300 }, (_, i) => visit(day(Math.floor(i / 25)), { id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, title: "Weekly mowing, edging and blowing", assignees: [{ user_id: LUIS }, { user_id: ANA }] }));
    const found: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page: Row = await look({ from: TODAY, to: day(60), offset });
      expect(JSON.stringify(page).length).toBeLessThan(60_000);
      expect(page.total).toBe(1300);
      // The days are counted once, over all of them.
      expect(Object.keys(page.days ?? {})).toHaveLength(offset ? 0 : 52);
      found.push(...page.visits.map((v: Row) => v.visit_id));
      offset = page.next_offset;
    }
    expect([found.length, new Set(found).size]).toEqual([1300, 1300]);
  });

  it("gives a very full day as basics too, rather than one that's cut", async () => {
    db.tables.visits = Array.from({ length: 51 }, () => visit(TODAY));
    expect(await look()).toMatchObject({ total: 51, next_offset: null, note: expect.stringMatching(/basics/) });
  });

  it("finds one client's, by the job, the request or the property it's for, one job's, or one status", async () => {
    db.tables.visits = [
      visit(TODAY),
      visit(day(1), { job_id: null, job: null, request: { client_id: BOB, client: { display_name: "Bob" } }, property: null }),
      visit(day(2), { job_id: null, job: null, property: { client_id: BOB, line1: "9 Elm", city: null, client: { display_name: "Bob" } }, status: "cancelled" }),
    ];
    const seen = await look({ from: TODAY, to: day(30), client_id: BOB });
    expect(seen.visits.map((v: Row) => [v.client, v.status])).toEqual([["Bob", "scheduled"], ["Bob", "cancelled"]]);
    expect(seen.unscheduled_total).toBeUndefined();
    expect((await look({ job_id: JOB })).total).toBe(1);
    expect((await look({ from: TODAY, to: day(30), status: "cancelled" })).total).toBe(1);
    expect((await look({ from: TODAY, to: day(2), user_id: LUIS, client_id: BOB })).total).toBe(0);
  });

  it("finds what was missed: open on a day gone by, never today's or later", async () => {
    db.tables.visits = [visit(day(-80)), visit(day(-8)), visit(day(-3), { status: "completed" }), visit(day(-2), { status: "in_progress" }), visit(TODAY), visit(day(3)), visit(null)];
    expect((await look({ status: "missed" })).visits.map((v: Row) => v.date)).toEqual([day(-8), day(-2)]);
    expect((await look({ status: "missed", from: day(-10), to: day(-5) })).total).toBe(1);
    expect((await look({ status: "missed", from: day(-3), to: day(5) })).total).toBe(1);
    await expect(look({ status: "missed", from: TODAY })).rejects.toThrow(/day gone by/);
    expect((await look({ status: "unscheduled" })).visits).toMatchObject([{ date: null, status: "unscheduled" }]);
  });

  it("works the same for sales and for field crew, who see what the database lets them", async () => {
    db.tables.visits = [visit(TODAY)];
    for (const role of ["estimator", "field_crew"] as Role[]) expect((await look({ from: TODAY, to: day(6) }, role)).total, role).toBe(1);
  });
});

describe("what a visit being scheduled warns of", () => {
  const book = (given: Row) => scheduleTools.create_visit.input.parse({ title: "Cleanup", date: TODAY, start_time: "09:30", crew_id: ONE, ...given });
  const change = (given: Row) => scheduleTools.update_visit.input.parse({ visit_id: id("01"), ...given });

  it("a crew or a person on two at once, on the card and in the answer, and it's booked anyway", async () => {
    db.defaults.visits = { id: "made", assignees: [], equipment: [] };
    db.tables.visits = [visit(TODAY)];
    const clash = "Crew 1 is on two visits at once on Tue, Dec 22: Cleanup (9:30 AM to 10:30 AM) and Mowing for Ann (9:00 AM to 10:00 AM).";
    expect(await scheduleTools.create_visit.pin!(ctx(), book({}))).toEqual({ warnings: [clash] });
    expect(await scheduleTools.create_visit.run(ctx(), book({}))).toMatchObject({ ids: ["made"], warnings: [clash] });
    db.tables.visits = [visit(TODAY, { id: id("01") })];
    // By name: Ana's on the other through her crew.
    expect(await scheduleTools.create_visit.pin!(ctx(), book({ crew_id: TWO, assignee_ids: [ANA] }))).toEqual({ warnings: [expect.stringMatching(/^Ana is on two visits at once/)] });
    // Back to back, another day, anytime, waiting for a date, or with one that's done: nothing to say.
    for (const given of [{ start_time: "10:00" }, { date: day(1) }, { start_time: undefined }, { date: undefined }, { crew_id: TWO }]) expect(await scheduleTools.create_visit.pin!(ctx(), book(given)), JSON.stringify(given)).toEqual({});
    db.tables.visits[0]!.status = "completed";
    expect(await scheduleTools.create_visit.pin!(ctx(), book({}))).toEqual({});
  });

  it("each day of multi-day work, its zone, its skills and its equipment", async () => {
    settings = { working_hours: { days: [1, 2, 3, 4, 5] } };
    db.tables.jobs = [{ id: JOB, company_id: "co1", property_id: "p1", visit_duration_min: 90 }];
    db.tables.properties = [{ id: "p1", company_id: "co1", lat: null, lng: null, postal_code: "24141" }];
    db.tables.zones = [{ id: "z1", company_id: "co1", name: "North", zips: ["24060"], area: null }];
    db.tables.crew_zones = [{ company_id: "co1", crew_id: ONE, zone_id: "z1" }];
    db.tables.skills = [{ id: "s1", company_id: "co1", name: "Spraying license" }];
    db.tables.job_skill_needs = [{ company_id: "co1", job_id: JOB, skill_id: "s1" }];
    db.tables.equipment = [{ id: TRAILER, company_id: "co1", name: "Dump trailer" }];
    db.tables.equipment_paperwork = [{ equipment_id: TRAILER, equipment_name: "Dump trailer", kind: "registration", name: null, expires_on: "2026-12-26" }];
    db.rpc.equipment_conflicts = (args) => (args.p_day === "2026-12-28" ? [{ equipment_id: TRAILER, visit_id: "other", title: "Hauling", starts_at: null, ends_at: null }] : []);
    // Thursday, Friday and, with the weekend off, Monday.
    const { warnings } = (await scheduleTools.create_visit.pin!(ctx(), book({ job_id: JOB, date: "2026-12-24", days: 3, equipment_ids: [TRAILER] }))) as Row;
    expect(warnings).toEqual([
      "Cleanup is outside Crew 1's zone (North).",
      "Nobody on Cleanup has Spraying license.",
      "Dump trailer is also booked on Hauling on Mon, Dec 28.",
      expect.stringMatching(/^Dump trailer: Registration.* is good only through Dec 26, 2026\.$/),
    ]);
    // One of its people having the skill is enough.
    db.tables.member_skills = [{ company_id: "co1", user_id: ANA, skill_id: "s1" }];
    expect(((await scheduleTools.create_visit.pin!(ctx(), book({ job_id: JOB, date: "2026-12-24" }))) as Row).warnings).toEqual(["Cleanup is outside Crew 1's zone (North)."]);
  });

  it("a visit that's moved, with its new crew's people; a change of notes or status alone says nothing", async () => {
    db.tables.crews![1]!.capacity_visits = 1;
    db.tables.visits = [visit(TODAY), visit(day(1), { crew_id: TWO, title: "Trim" })];
    expect(await scheduleTools.update_visit.pin!(ctx(), change({ date: day(1), crew_id: TWO }))).toEqual({ warnings: [
      "Crew 2 is on two visits at once on Wed, Dec 23: Mowing for Ann (9:00 AM to 10:00 AM) and Trim for Ann (9:00 AM to 10:00 AM).",
      "Over Crew 2's day on Wed, Dec 23: 2 visits of 1.",
    ] });
    for (const given of [{ add_to_notes: "Gate" }, { status: "completed" }, { date: null }]) expect(await scheduleTools.update_visit.pin!(ctx(), change(given)), JSON.stringify(given)).toEqual({});
    const saved = (await scheduleTools.update_visit.run(ctx(), change({ date: day(1), crew_id: TWO }))) as Row;
    expect(saved).toMatchObject({ crew_id: TWO, warnings: [expect.stringMatching(/two visits at once/), expect.stringMatching(/Over Crew 2's day/)] });
  });

  it("a rewrite of its notes that drops what they say now, in the reader's language", async () => {
    db.tables.visits = [visit(TODAY)];
    expect(await scheduleTools.update_visit.pin!({ ...(ctx() as object), locale: "es" } as never, change({ notes: "Gate" }))).toMatchObject({ warnings: ["Esto quita las notas que tiene la visita ahora: “Long notes”"] });
  });

  it("in the language of whoever reads the card, and in English in the answer", async () => {
    db.defaults.visits = { id: "made", assignees: [], equipment: [] };
    db.tables.crews![0]!.capacity_visits = 1;
    db.tables.zones = [{ id: "z1", company_id: "co1", name: "North", zips: ["24060"], area: null }, { id: "z2", company_id: "co1", name: "South", zips: ["24061"], area: null }];
    db.tables.crew_zones = [{ company_id: "co1", crew_id: ONE, zone_id: "z1" }, { company_id: "co1", crew_id: ONE, zone_id: "z2" }];
    db.tables.properties = [{ id: id("d1"), company_id: "co1", lat: null, lng: null, postal_code: "24141" }];
    db.tables.equipment = [{ id: TRAILER, company_id: "co1", name: "Dump trailer" }];
    db.tables.equipment_paperwork = [{ equipment_id: TRAILER, equipment_name: "Dump trailer", kind: "registration", name: null, expires_on: "2026-12-21" }, { equipment_id: TRAILER, equipment_name: "Dump trailer", kind: "other", name: "Registration", expires_on: "2026-12-20" }];
    db.rpc.equipment_conflicts = () => [{ equipment_id: TRAILER, visit_id: "other", title: "Hauling", starts_at: null, ends_at: null }];
    db.tables.visits = [visit(TODAY)];
    const given = book({ property_id: id("d1"), equipment_ids: [TRAILER] });
    const { warnings } = (await scheduleTools.create_visit.pin!({ ...(ctx() as Row), locale: "es" } as never, given)) as Row;
    expect(warnings).toEqual([
      expect.stringMatching(/^Crew 1 tiene dos visitas a la vez el mar.*: Cleanup \(9:30.a\.m\. a 10:30.a\.m\.\) y Mowing para Ann \(9:00.a\.m\. a 10:00.a\.m\.\)\.$/),
      expect.stringMatching(/^Supera la jornada de Crew 1 el mar.*: 2 visitas de 1\.$/),
      "Cleanup está fuera de las zonas de Crew 1 (North o South).",
      expect.stringMatching(/^Dump trailer también se usa en Hauling el mar.*\.$/),
      expect.stringMatching(/^Dump trailer: Registro solo es válido hasta el 21 .*2026\.$/),
      // What someone called their own paperwork isn't translated.
      expect.stringMatching(/^Dump trailer: Registration solo es válido hasta el 20 .*2026\.$/),
    ]);
    expect(((await scheduleTools.create_visit.run(ctx(), given)) as Row).warnings).toEqual([
      "Crew 1 is on two visits at once on Tue, Dec 22: Cleanup (9:30 AM to 10:30 AM) and Mowing for Ann (9:00 AM to 10:00 AM).",
      "Over Crew 1's day on Tue, Dec 22: 2 visits of 1.",
      "Cleanup is outside Crew 1's zones (North or South).",
      "Dump trailer is also booked on Hauling on Tue, Dec 22.",
      "Dump trailer: Registration is good only through Dec 21, 2026.",
      "Dump trailer: Registration is good only through Dec 20, 2026.",
    ]);
  });

  it("never stops a booking when it can't look", async () => {
    db.defaults.visits = { id: "made", assignees: [], equipment: [] };
    db.rpc.company_settings = () => { throw new Error("down"); };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const client = ctx() as { db: { from: (table: string) => unknown } };
    const from = client.db.from;
    client.db.from = (table: string) => { if (table === "crews") throw new Error("down"); return from(table); };
    db.rpc.company_settings = () => settings;
    expect(await scheduleTools.create_visit.run(client as never, book({}))).toMatchObject({ ids: ["made"], warnings: [expect.stringMatching(/Couldn't check/)] });
  });
});
