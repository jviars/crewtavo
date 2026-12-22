/**
 * Tavo moving visits that were picked (assistant-tools/moveVisits.ts move_visits, services/schedule.ts
 * planMove and moveVisits) and a person marking their own (mark_my_visit), run for real against a small
 * database: which move and which stay, who hears and whom to call, what it warns of, who may, and that
 * the card and the answer say the same.
 */
import { LEVEL_PERMISSIONS, localDate, type Permission, type Role } from "@crewtavo/core";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb, email: true, served: 0 }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => ((world.served += 1), cappedClient(() => world.db)) }));
vi.mock("../src/lib/notify", async (original) => ({ ...(await original<typeof import("../src/lib/notify")>()), emailReady: async () => world.email, smsReady: async () => false }));
const { visitTools } = await import("../src/assistant-tools/moveVisits");
installSpanish();

const id = (n: number | string) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const FRI = "2099-06-05";
const MON = "2099-06-08";
const SAT = "2099-06-06";
const [ONE, TWO] = [id("c1"), id("c2")];
const [MARCO, LUIS, ANA, ME] = [id("a1"), id("a2"), id("a3"), id("a9")];
const [V1, V2, V3, V4] = [id("d1"), id("d2"), id("d3"), id("d4")];

let settings: Row;
const ctx = (role: Role = "owner", permissions: readonly Permission[] = LEVEL_PERMISSIONS[role]) => ({
  db: cappedClient(() => world.db), env: {}, userId: ME, companyId: "co1", timezone: "America/New_York", country: "US", role, permissions, access: null, origin: "", assistants: { enabled: true, read_only: false },
}) as never;
/** A client's visit at 9 on Friday with the first crew, an hour long. */
const visit = (vid: string, who: string, over: Row = {}): Row => ({
  id: vid, company_id: "co1", title: "Mowing", kind: "job", status: "scheduled", scheduled_on: FRI, starts_at: `${FRI}T13:00:00.000Z`, ends_at: `${FRI}T14:00:00.000Z`,
  route_order: null, hold_reason: null, crew_id: ONE, job_id: `job-${who}`, property_id: `p-${who}`, series_id: null, series_day: null, series_total: null, notes: null, address: null,
  job: { client_id: `client-${who}`, kind: "one_off", visit_duration_min: 60, client: { display_name: who } }, request: null, quote: null,
  property: { client_id: `client-${who}`, line1: "12 Oak St", city: "Radford", client: { display_name: who } }, assignees: [], equipment: [], ...over,
});
const at = (day: string, hour: number, minutes = 60) => ({ scheduled_on: day, starts_at: `${day}T${String(hour + 4).padStart(2, "0")}:00:00.000Z`, ends_at: new Date(Date.parse(`${day}T${String(hour + 4).padStart(2, "0")}:00:00.000Z`) + minutes * 60_000).toISOString() });
const client = (who: string, over: Row = {}): Row => ({ id: `client-${who}`, company_id: "co1", display_name: who, email: `${who}@example.com`, phone: "+15405550100", sms_opt_out_at: null, status: "active", tags: [], lead_source: null, ...over });
const row = (vid: string) => world.db.tables.visits!.find((v) => v.id === vid)!;
const listed = (vid: string) => world.db.tables.visit_assignees!.filter((a) => a.visit_id === vid).map((a) => a.user_id).sort();

const input = (given: Row) => visitTools.move_visits.input.parse(given);
const move = (given: Row, who = ctx()) => visitTools.move_visits.run(who, input(given)) as Promise<Row>;
const card = (given: Row, who = ctx()) => visitTools.move_visits.pin!(who, input(given)) as Promise<Row>;

beforeEach(() => {
  world.email = true;
  world.served = 0;
  settings = {};
  world.db = memoryDb({
    companies: [{ id: "co1", timezone: "America/New_York", country: "US", settings: {} }],
    crews: [{ id: ONE, company_id: "co1", name: "Crew 1", active: true, lead_user_id: MARCO, capacity_hours: null, capacity_visits: null }, { id: TWO, company_id: "co1", name: "Crew 2", active: true, lead_user_id: null, capacity_hours: null, capacity_visits: null }],
    crew_members: [{ company_id: "co1", crew_id: ONE, user_id: MARCO }, { company_id: "co1", crew_id: ONE, user_id: LUIS }, { company_id: "co1", crew_id: TWO, user_id: ANA }],
    memberships: [MARCO, LUIS, ANA, ME].map((user_id) => ({ company_id: "co1", user_id, role: "field_crew", active: true })),
    profiles: [{ user_id: MARCO, full_name: "Marco" }, { user_id: LUIS, full_name: "Luis" }, { user_id: ANA, full_name: "Ana" }],
    automation_rules: [{ company_id: "co1", trigger: "visit.rescheduled", enabled: true, conditions: [], actions: [{ type: "send_email" }] }],
    clients: [client("Ann"), client("Bob", { email: null }), client("Cy")],
    property_access: [{ company_id: "co1", property_id: "p-Bob", instructions: "Ring the bell" }],
    visit_assignees: [],
    visits: [visit(V1, "Ann"), visit(V2, "Bob", at(FRI, 11)), visit(V3, "Cy", { ...at(FRI, 13), crew_id: TWO })],
  }, { visit_assignees: ["visit_id", "user_id"] });
  world.db.rpc.company_settings = () => settings;
  world.db.rpc.my_crew_ids = () => [ONE];
});

describe("move_visits", () => {
  it("moves the picked ones to another day at their own times, names who hears and whom to call, and leaves the rest", async () => {
    const answer = await move({ visit_ids: [V1, V2], to_date: MON });
    expect([row(V1), row(V2)].map((v) => [v.scheduled_on, v.starts_at, v.ends_at])).toEqual([[MON, `${MON}T13:00:00.000Z`, `${MON}T14:00:00.000Z`], [MON, `${MON}T15:00:00.000Z`, `${MON}T16:00:00.000Z`]]);
    expect(row(V3).scheduled_on).toBe(FRI);
    expect(answer).toMatchObject({ saved: true, visits_moved: 2, moved: ["Ann: Mowing (Mon, Jun 8, 9:00 AM)", "Bob: Mowing (Mon, Jun 8, 11:00 AM)"], clients_told: ["Ann: email"] });
    expect(answer.clients_to_call).toEqual(["Bob, +15405550100 · Mowing, 11:00 AM, 12 Oak St, Radford · no email on file · getting in: Ring the bell"]);
    expect(answer.warnings).toBeUndefined();
  });

  it("pins exactly the visits that move, with the same words as the answer, and what runs from the card is those", async () => {
    world.db.tables.visits!.push(visit(V4, "Ann", { ...at(FRI, 15), status: "completed" }));
    const given = { from_date: FRI, crew_id: ONE, except_visit_ids: [V2], to_date: MON };
    const pinned = await card(given);
    expect(pinned).toMatchObject({ visit_ids: [V1], except_visit_ids: undefined, visits_moving: 1, clients_told: ["Ann: email"], staying_put: ["Ann: Mowing: it's done"] });
    // The day's as it was: a card changes nothing.
    expect(row(V1).scheduled_on).toBe(FRI);
    // One more turns up after the card was made: it isn't on it, so it stays.
    world.db.tables.visits!.push(visit(id("d5"), "Cy", at(FRI, 16)));
    const answer = await visitTools.move_visits.run(ctx(), input({ ...given, ...pinned })) as Row;
    expect(answer.visits_moved).toBe(1);
    expect(row(id("d5")).scheduled_on).toBe(FRI);
  });

  it("writes the card in the person's language, names and notes as typed, and the answer the AI reads in English", async () => {
    settings = { working_hours: { days: [1, 2, 3, 4, 5] } };
    world.db.tables.visits!.push(visit(V4, "Cy", { ...at(FRI, 15), status: "completed" }));
    const spanish = { ...(ctx() as Row), locale: "es" } as never;
    const given = { visit_ids: [V1, V2, V4, id("ee")], to_date: SAT };
    const pinned = await card(given, spanish);
    expect(pinned).toMatchObject({ clients_told: ["Ann: correo"], staying_put: ["Cy: Mowing: ya está terminada", "1 más que no se encontró o ya no coincide"] });
    expect(pinned.clients_to_call).toEqual([expect.stringMatching(/^Bob, \+15405550100 · Mowing, 11:00.a\.m\., 12 Oak St, Radford · sin correo guardado · para entrar: Ring the bell$/)]);
    expect(pinned.warnings).toEqual([expect.stringMatching(/^El negocio no trabaja el sáb/)]);
    expect((await card({ visit_ids: [V1], to_crew_id: TWO }, spanish)).clients_told).toMatch(/^Ninguno: /);
    // With nothing to move there's no card, and the AI is told why.
    await expect(card({ visit_ids: [V4], to_date: SAT }, spanish)).rejects.toThrow("None of those can move. Mowing: it's done.");
    world.db.tables.automation_rules = [];
    expect((await card(given, spanish)).clients_to_call[0]).toBe("Crewtavo no le avisa a ninguno de estos: a los clientes no se les avisa cuando se mueve una visita.");
    expect(await move(given)).toMatchObject({ staying_put: ["Cy: Mowing: it's done", "1 more that weren't found, or no longer match"], warnings: ["Sat, Jun 6 is a day the business is off."] });
  });

  it("only shows it all with save false", async () => {
    const answer = await move({ from_date: FRI, to_date: MON, save: false });
    expect(answer).toMatchObject({ saved: false, visits_moving: 3 });
    expect(answer.clients_to_call).toHaveLength(1);
    expect(world.db.tables.visits!.every((v) => v.scheduled_on === FRI)).toBe(true);
  });

  it("says once that the message is off, with everyone to call", async () => {
    world.db.tables.automation_rules = [];
    const { clients_to_call: call, clients_told: told } = await move({ visit_ids: [V1, V3], to_date: MON, save: false });
    expect(told).toBeUndefined();
    expect(call).toHaveLength(3);
    expect(call[0]).toBe("Crewtavo tells none of these: clients aren't told when a visit moves.");
    expect(call[1]).toBe("Ann, +15405550100 · Mowing, 9:00 AM, 12 Oak St, Radford");
  });

  it("starts them later or earlier, telling only clients whose time changes by more than their arrival window", async () => {
    world.db.tables.visits![1]!.starts_at = null;
    expect(await move({ from_date: FRI, crew_id: ONE, minutes_later: 45 })).toMatchObject({ visits_moved: 1, clients_told: expect.stringMatching(/^Nobody/), staying_put: ["Bob: Mowing: it has no set time"] });
    expect(row(V1)).toMatchObject({ starts_at: `${FRI}T13:45:00.000Z`, ends_at: `${FRI}T14:45:00.000Z`, scheduled_on: FRI });
    expect((await move({ visit_ids: [V1], minutes_later: -105 })).clients_told).toEqual(["Ann: email"]);
    expect(row(V1).starts_at).toBe(`${FRI}T12:00:00.000Z`);
    settings = { arrival_window_min: 120 };
    expect((await move({ visit_ids: [V1], minutes_later: 90 })).clients_told).toMatch(/^Nobody/);
    await expect(move({ visit_ids: [V1], minutes_later: 900 })).rejects.toThrow(/start on another day/);
  });

  it("hands someone's visits to another crew: his are found by crew or by name, he comes off, and nobody's told", async () => {
    // One he's on through his crew, one he was put on by hand with no crew, and one he isn't on.
    world.db.tables.visits = [visit(V1, "Ann"), visit(V2, "Bob", { ...at(FRI, 11), crew_id: null, assignees: [{ user_id: MARCO }] }), visit(V3, "Cy", { ...at(FRI, 13), assignees: [{ user_id: LUIS }] })];
    world.db.tables.visit_assignees = [{ visit_id: V2, user_id: MARCO, company_id: "co1" }, { visit_id: V3, user_id: LUIS, company_id: "co1" }];
    const answer = await move({ from_date: FRI, user_id: MARCO, to_crew_id: TWO });
    expect(answer).toMatchObject({ visits_moved: 2, clients_told: expect.stringMatching(/^Nobody/) });
    expect([V1, V2, V3].map((v) => row(v).crew_id)).toEqual([TWO, TWO, ONE]);
    expect(listed(V2)).toEqual([]);
    expect(row(V1).starts_at).toBe(`${FRI}T13:00:00.000Z`);
  });

  it("puts one person on in another's place, keeping the crewmates, or on alone when nobody's named", async () => {
    await move({ from_date: FRI, user_id: MARCO, to_user_id: ANA });
    expect([listed(V1), listed(V2), listed(V3)]).toEqual([[LUIS, ANA], [LUIS, ANA], []]);
    world.db.tables.visit_assignees = [{ visit_id: V1, user_id: LUIS, company_id: "co1" }];
    world.db.tables.visits![0]!.assignees = [{ user_id: LUIS }];
    await move({ visit_ids: [V1], to_user_id: ANA });
    expect(listed(V1)).toEqual([ANA]);
    expect(row(V1)).toMatchObject({ crew_id: ONE, scheduled_on: FRI });
    await expect(move({ visit_ids: [V1], to_user_id: id("ff") })).rejects.toThrow(/isn't on the team/);
  });

  it("warns, and still moves: a crew on two at once, a day off, a full day, and days of a longer job left behind", async () => {
    settings = { working_hours: { days: [1, 2, 3, 4, 5] } };
    world.db.tables.crews![1]!.capacity_hours = 1.5;
    Object.assign(row(V1), { series_id: "s1", series_day: 1, series_total: 3 });
    world.db.tables.visits!.push(visit(V4, "Bob", { ...at(SAT, 9), crew_id: TWO, title: "Cleanup" }));
    const { warnings, visits_moved } = await move({ visit_ids: [V1], to_date: SAT, to_crew_id: TWO });
    expect(visits_moved).toBe(1);
    expect(warnings).toEqual([
      "Sat, Jun 6 is a day the business is off.",
      "Crew 2 is on two visits at once on Sat, Jun 6: Mowing for Ann (9:00 AM to 10:00 AM) and Cleanup for Bob (9:00 AM to 10:00 AM).",
      "Over Crew 2's day on Sat, Jun 6: 2 hours of 1.5.",
      "Mowing is day 1 of 3, and its other days stay where they are.",
    ]);
  });

  it("doesn't call it news when two that already clashed move together", async () => {
    Object.assign(row(V2), at(FRI, 9));
    expect((await move({ visit_ids: [V1, V2], to_date: MON })).warnings).toBeUndefined();
  });

  it("keeps a whole route's stop numbers when it moves as one, and drops them where they'd mix", async () => {
    Object.assign(row(V1), { route_order: 1 });
    Object.assign(row(V2), { route_order: 2 });
    await move({ from_date: FRI, crew_id: ONE, to_date: MON });
    expect([row(V1).route_order, row(V2).route_order]).toEqual([1, 2]);
    Object.assign(row(V3), { route_order: 1 });
    await move({ from_date: MON, to_date: FRI, to_crew_id: TWO });
    expect([row(V1).route_order, row(V2).route_order, row(V3).route_order]).toEqual([null, null, 1]);
  });

  it("says what's missing or can't be, before anything moves", async () => {
    await expect(move({ to_date: MON })).rejects.toThrow(/which visits/);
    await expect(move({ from_date: FRI })).rejects.toThrow(/where they go/);
    await expect(move({ visit_ids: [V1], to_crew_id: TWO, to_user_id: ANA })).rejects.toThrow(/not both/);
    await expect(move({ from_date: MON, to_date: FRI })).rejects.toThrow(/No visits match/);
    world.db.tables.crews![1]!.active = false;
    await expect(move({ visit_ids: [V1], to_crew_id: TWO })).rejects.toThrow(/no crew like that/);
    await expect(move({ visit_ids: [V1], to_date: FRI })).rejects.toThrow(/already there/);
    row(V1).status = "in_progress";
    await expect(move({ visit_ids: [V1], to_date: MON })).rejects.toThrow(/under way/);
    world.db.tables.visits = Array.from({ length: 101 }, (_, i) => visit(`v${i}`, "Ann"));
    await expect(move({ from_date: FRI, to_date: MON })).rejects.toThrow(/101 visits/);
    expect(world.db.tables.visits.every((v) => v.scheduled_on === FRI)).toBe(true);
    expect((await move({ visit_ids: [V1, V2], to_date: MON }).catch((e) => e)).message).toMatch(/No visits match/);
  });

  it("counts the ids that aren't there", async () => {
    expect((await move({ visit_ids: [V1, id("ee")], to_date: MON })).staying_put).toEqual(["1 more that weren't found, or no longer match"]);
  });

  it("is refused to those who don't schedule, before a client is read with the server's key", async () => {
    for (const [role, permissions] of [["field_crew", LEVEL_PERMISSIONS.field_crew], ["estimator", LEVEL_PERMISSIONS.estimator.filter((p) => p !== "schedule")]] as Array<[Role, readonly Permission[]]>) {
      await expect(card({ from_date: FRI, to_date: MON }, ctx(role, permissions)), role).rejects.toThrow(/Your role can't move visits/);
    }
    expect(world.served).toBe(0);
    // Sales may change a visit's crew and day, not who's listed on it (visit_assignees' policies).
    const sales = ctx("estimator", [...LEVEL_PERMISSIONS.estimator, "schedule"]);
    expect((await move({ visit_ids: [V1], to_date: MON }, sales)).visits_moved).toBe(1);
    await expect(move({ visit_ids: [V1], to_user_id: ANA }, sales)).rejects.toThrow(/not put a person on them/);
  });

  it("holds a crew lead to their own crew, its people and its visits", async () => {
    const lead = () => ctx("crew_lead", LEVEL_PERMISSIONS.crew_lead.filter((p) => p !== "schedule"));
    await expect(move({ from_date: FRI, to_date: MON }, lead())).rejects.toThrow(/Pick your crew/);
    await expect(move({ visit_ids: [V1], to_crew_id: TWO }, lead())).rejects.toThrow(/own crew/);
    await expect(move({ visit_ids: [V1], to_user_id: ANA }, lead())).rejects.toThrow(/your own crew/);
    const answer = await move({ visit_ids: [V1, V3], to_date: MON }, lead());
    expect(answer).toMatchObject({ visits_moved: 1, staying_put: ["Cy: Mowing: it's another crew's, so the office moves it"] });
    expect(row(V3).scheduled_on).toBe(FRI);
    await move({ visit_ids: [V1], to_user_id: LUIS }, lead());
    expect(listed(V1)).toEqual([LUIS]);
  });
});

describe("mark_my_visit", () => {
  const mark = (given: Row, role: Role = "field_crew") => visitTools.mark_my_visit.run(ctx(role), visitTools.mark_my_visit.input.parse({ visit_id: V1, ...given })) as Promise<Row>;
  beforeEach(() => {
    row(V1).assignees = [{ user_id: ME }];
  });

  it("is offered to field crew, whose visits these are", () => {
    expect(visitTools.mark_my_visit).toMatchObject({ area: "schedule", offeredTo: ["field_crew"], beta: true });
  });

  it("moves their visit on and adds the note under the ones there", async () => {
    row(V1).notes = "Dog in the yard";
    const answer = await mark({ status: "completed", note: "Gate was locked" });
    expect(row(V1)).toMatchObject({ status: "completed", notes: "Dog in the yard\nGate was locked" });
    expect(answer).toMatchObject({ visit: "Ann: Mowing", status: "completed", note_added: true, note: expect.stringMatching(/on the schedule for 2099-06-05/) });
  });

  it("never takes it back a step, and still keeps the note", async () => {
    row(V1).status = "completed";
    expect(await mark({ status: "in_progress", note: "Left a glove" })).toMatchObject({ status: "completed", note: "It was already done, so its status wasn't changed." });
    expect(row(V1)).toMatchObject({ status: "completed", notes: "Left a glove" });
  });

  it("names a checklist that still has something required", async () => {
    world.db.rpc.job_checklists = () => ["l1", "l2", "l3"];
    world.db.tables.checklist_templates = [{ id: "l1", company_id: "co1", name: "Safety", items: [{ required: true }] }, { id: "l2", company_id: "co1", name: "Sign-off", items: [{ required: true }] }, { id: "l3", company_id: "co1", name: "Extras", items: [{ required: false }] }];
    world.db.tables.checklist_responses = [{ template_id: "l2", visit_id: V1, completed_at: "2099-06-05T14:00:00Z" }];
    expect((await mark({ status: "completed" })).note).toMatch(/Not filled in: Safety\./);
  });

  it("is only for a visit they're on: listed, on its crew, or its crew's lead", async () => {
    row(V1).assignees = [{ user_id: LUIS }];
    await expect(mark({ status: "completed" })).rejects.toThrow(/aren't on that visit/);
    // The office changes any visit with update_visit, not this.
    await expect(mark({ note: "Hi" }, "owner")).rejects.toThrow(/update_visit/);
    expect(row(V1)).toMatchObject({ status: "scheduled", notes: null });
    world.db.tables.crews![0]!.lead_user_id = ME;
    expect((await mark({ status: "in_progress" }, "crew_lead")).status).toBe("in_progress");
    await expect(mark({})).rejects.toThrow(/status, a note, or both/);
  });

  describe("one they couldn't do", () => {
    let reports: Row[];
    let became: string;
    const TODAY = localDate(new Date(), "America/New_York");
    const cardFor = (given: Row) => visitTools.mark_my_visit.pin!(ctx("field_crew"), visitTools.mark_my_visit.input.parse({ visit_id: V1, ...given })) as Promise<Row>;
    beforeEach(() => {
      reports = [];
      became = "told";
      row(V1).scheduled_on = TODAY;
      world.db.tables.visit_misses = [];
      world.db.tables.time_entries = [];
      world.db.rpc.report_visit_miss = (args: Row) => (reports.push(args), became);
    });

    it("is reported to the office for the day it was on, leaving its notes and status to the report", async () => {
      row(V1).notes = "Gate code 4411";
      const answer = await mark({ not_done_because: "no_access", note: "New padlock" });
      expect(reports).toEqual([{ p_visit: V1, p_id: expect.stringMatching(/^[0-9a-f-]{36}$/), p_reason: "no_access", p_note: "New padlock", p_day: TODAY }]);
      expect(answer).toMatchObject({ visit: "Ann: Mowing", on: TODAY, reported: true, status: "scheduled", note: expect.stringMatching(/client hasn't been told/) });
      expect(row(V1)).toMatchObject({ status: "scheduled", notes: "Gate code 4411" });
    });

    it("goes by the day and the time on its card, so one the office has moved since isn't reported", async () => {
      const before = Date.now();
      const shown = await cardFor({ not_done_because: "animal" });
      row(V1).scheduled_on = MON;
      became = "moved";
      expect(await mark({ not_done_because: "animal", ...shown })).toMatchObject({ reported: false, note: expect.stringMatching(/moved this visit/) });
      // The database leaves a visit alone when somebody else set off for it after this time.
      expect(reports[0]).toMatchObject({ p_day: TODAY, p_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
      expect(Math.abs(Date.parse(String(reports[0]!.p_at)) - before)).toBeLessThan(5000);
      expect(await cardFor({ status: "completed" })).toEqual({});
    });

    it("leaves a visit alone that somebody started while the card waited, their own start included", async () => {
      const shown = await cardFor({ not_done_because: "no_access" });
      row(V1).status = "in_progress";
      expect(await mark({ not_done_because: "no_access", ...shown })).toMatchObject({ reported: false, note: expect.stringMatching(/started it since/) });
      expect(reports).toEqual([]);
      // One that was under way when they asked is still theirs to report.
      expect(await mark({ not_done_because: "no_access", ...(await cardFor({ not_done_because: "no_access" })) })).toMatchObject({ reported: true });
    });

    it("isn't for a visit still to come or with no date, unless it's under way", async () => {
      row(V1).scheduled_on = FRI;
      for (const attempt of [cardFor, mark]) await expect(attempt({ not_done_because: "equipment" })).rejects.toThrow(/on 2099-06-05, which hasn't come yet/);
      Object.assign(row(V1), { scheduled_on: null, status: "unscheduled" });
      for (const attempt of [cardFor, mark]) await expect(attempt({ not_done_because: "equipment" })).rejects.toThrow(/no date yet/);
      expect(reports).toEqual([]);
      Object.assign(row(V1), { scheduled_on: FRI, status: "in_progress" });
      expect(await mark({ not_done_because: "equipment" })).toMatchObject({ reported: true, on: FRI });
    });

    it("says what happened instead when there was nothing to report, and that their clock still runs", async () => {
      for (const [state, words] of [["under_way", /Somebody has set off/], ["completed", /already done/], ["cancelled", /cancelled already/]] as const) {
        became = state;
        expect(await mark({ not_done_because: "weather" })).toMatchObject({ reported: false, note: expect.stringMatching(words) });
      }
      const entry = { id: "e1", company_id: "co1", user_id: LUIS, visit_id: V1, ended_at: null };
      world.db.tables.time_entries = [entry];
      expect((await mark({ not_done_because: "weather" })).note).not.toMatch(/clock/);
      world.db.tables.time_entries = [{ ...entry, user_id: ME }];
      expect((await mark({ not_done_because: "weather" })).note).toMatch(/clock is still running/);
    });

    it("isn't told to the office twice, but a new reason is", async () => {
      world.db.tables.visit_misses = [{ company_id: "co1", visit_id: V1, reason: "animal", note: null, reported_by: ME, handled_at: null }];
      expect(await mark({ not_done_because: "animal" })).toMatchObject({ reported: true, note: expect.stringMatching(/had this report already/) });
      expect(reports).toEqual([]);
      await mark({ not_done_because: "equipment" });
      expect(reports).toHaveLength(1);
    });

    it("needs a word about anything else, a note that fits, no status beside it, and a visit of theirs", async () => {
      await expect(mark({ not_done_because: "other" })).rejects.toThrow(/Say what happened/);
      await expect(mark({ not_done_because: "weather", note: "x".repeat(1001) })).rejects.toThrow(/1,000/);
      await expect(mark({ not_done_because: "weather", status: "completed" })).rejects.toThrow(/not both/);
      row(V1).assignees = [{ user_id: LUIS }];
      await expect(mark({ not_done_because: "weather" })).rejects.toThrow(/aren't on that visit/);
      expect(reports).toEqual([]);
    });
  });
});
