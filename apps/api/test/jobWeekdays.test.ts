/**
 * update_jobs giving many repeating jobs another day of the week (assistant-tools/manyJobs.ts): only
 * jobs on one day every week or every other week, the rest named; the card with how many visits go,
 * nobody told, and what the change does to this week and to weeks taken off; the visits remade; and
 * a job whose visits can't follow put back as it was, never left on two days.
 */
import { LEVEL_PERMISSIONS, type Role } from "@crewtavo/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { manyJobTools } from "../src/assistant-tools/manyJobs";
import { changeDetails } from "../src/services/assistantChat";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const made: Array<{ job: string; upcoming: boolean; rule: string }> = [];
/** Jobs whose visits can't be made while they're on this day. */
let stuck: string[];
vi.mock("../src/services/schedule", () => ({
  generateVisits: async (_scope: unknown, _env: unknown, job: string, upcoming = false) => {
    const rule = row(job).recurrence_rule as string;
    made.push({ job, upcoming, rule });
    if (stuck.includes(job) && rule.endsWith("BYDAY=WE")) throw new Error("no connection");
    return { created: 5, removed: 4, updated: 0 };
  },
}));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [MIKE, ANA] = [id(901), id(902)];
let db: MemoryDb;
const row = (job: string | number) => db.tables.jobs!.find((j) => j.id === (typeof job === "number" ? id(job) : job))!;
const ctx = (role: Role = "owner", over: Row = {}) => ({ db: cappedClient(() => db), env: {}, userId: "me", companyId: "co1", timezone: "America/New_York", role, permissions: LEVEL_PERMISSIONS[role], access: null, ...over }) as never;
const change = (input: Row, c = ctx()) => manyJobTools.update_jobs.run(c, manyJobTools.update_jobs.input.parse(input)) as Promise<Row>;
const card = async (input: Row, c = ctx()) => ({ ...input, ...(await manyJobTools.update_jobs.pin!(c, manyJobTools.update_jobs.input.parse(input))) }) as Row;

const job = (n: number, rule: string | null = "FREQ=WEEKLY;INTERVAL=1;BYDAY=TU", over: Row = {}): Row => ({
  id: id(n), company_id: "co1", number: n, title: "Mowing", status: "active", kind: rule ? "recurring" : "one_off", default_crew_id: MIKE, visit_start_time: null, active_months: null, paused_at: null, resume_on: null,
  recurrence_rule: rule, starts_on: "2026-04-07", ends_on: null, client: { display_name: `Client ${n}`, tags: [] }, ...over,
});
let next = 1000;
const visit = (n: number, day: string, over: Row = {}): Row => ({ id: id(next++), job_id: id(n), status: "scheduled", recurrence_key: day, scheduled_on: day, ...over });

beforeEach(() => {
  // A Tuesday.
  vi.useFakeTimers({ now: new Date("2026-12-22T15:00:00Z"), toFake: ["Date"] });
  made.length = 0;
  stuck = [];
  db = memoryDb({ jobs: [job(1), job(2)], visits: [visit(1, "2026-12-29"), visit(1, "2027-01-05"), visit(2, "2026-12-29")], recurrence_skips: [], snow_sites: [], crews: [{ id: ANA, company_id: "co1", name: "Ana's crew", active: true }] });
  db.rpc.company_settings = () => ({ working_hours: { days: [1, 2, 3, 4, 5] } });
});

describe("another day of the week for many jobs", () => {
  it("changes only the day in each job's repeat, and makes their visits again", async () => {
    db.tables.jobs!.push(job(3, "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;UNTIL=20271031"), job(4, "FREQ=WEEKLY", { starts_on: "2026-04-07" }));
    const pinned = await card({ from_weekday: "Tuesday", weekday: "Wednesday" });
    expect(pinned).toMatchObject({ job_ids: [1, 2, 3, 4].map(id), weekday: "Wednesday", jobs_changing: 4, visits_moving: 3, clients_told: expect.stringMatching(/^Nobody/) });
    for (const field of ["from_weekday", "warnings", "left_out", "visits_coming_off"]) expect(pinned[field], field).toBeUndefined();
    expect(row(1).recurrence_rule).toBe("FREQ=WEEKLY;INTERVAL=1;BYDAY=TU");

    expect(await change(pinned)).toMatchObject({ changed: 4, visits_created: 20, visits_removed: 16 });
    expect([1, 2, 3, 4].map((n) => row(n).recurrence_rule)).toEqual(["FREQ=WEEKLY;INTERVAL=1;BYDAY=WE", "FREQ=WEEKLY;INTERVAL=1;BYDAY=WE", "FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;UNTIL=20271031", "FREQ=WEEKLY;BYDAY=WE"]);
    expect(made).toHaveLength(4);
  });

  it("leaves a job that repeats another way as it is, and names it", async () => {
    db.tables.jobs!.push(job(3, "FREQ=WEEKLY;INTERVAL=1;BYDAY=TU,FR"), job(4, "FREQ=MONTHLY;INTERVAL=1;BYDAY=1TU"), job(5, "FREQ=WEEKLY;INTERVAL=3;BYDAY=TU"), job(6, "FREQ=WEEKLY;INTERVAL=1;BYDAY=TU;COUNT=12"), job(7, null), job(8, "FREQ=WEEKLY;INTERVAL=1;BYDAY=WE"), job(9, "FREQ=WEEKLY;INTERVAL=1;BYDAY=TH"));
    const pinned = await card({ job_ids: [1, 3, 4, 5, 6, 7, 8].map(id), weekday: "Wednesday" });
    expect(pinned.job_ids).toEqual([id(1)]);
    expect(pinned.left_out.split("\n")).toEqual([
      "3 not on one day every week or every other week: #3 Mowing (Client 3), #4 Mowing (Client 4), #5 Mowing (Client 5)",
      "1 set to end after a number of visits, which a new day would count again: #6 Mowing (Client 6)",
      "1 not a repeating job: #7 Mowing (Client 7)",
      "1 that way already: #8 Mowing (Client 8)",
    ]);
    // By the day they're on: the ones on Tuesday some other way are still named, a Thursday job isn't one of them.
    const byDay = await card({ from_weekday: "Tuesday", weekday: "Wednesday" });
    expect(byDay.job_ids).toEqual([id(1), id(2)]);
    expect(byDay.left_out).toMatch(/#3 .*#4 .*#5 .*\n.*#6 /);
    expect(byDay.left_out).not.toMatch(/#7|#8|#9/);
    expect((await change(byDay)).changed).toBe(2);
    expect(row(3).recurrence_rule).toBe("FREQ=WEEKLY;INTERVAL=1;BYDAY=TU,FR");
  });

  it("warns of a day off, today's visits, a second visit or none this week, and a week taken off that comes back", async () => {
    db.tables.jobs!.push(job(3, "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO"));
    db.tables.visits!.push(visit(1, "2026-12-22"), visit(3, "2026-12-21", { status: "completed" }), visit(2, "2027-01-12", { status: "cancelled" }));
    db.tables.recurrence_skips!.push({ job_id: id(3), recurrence_key: "2027-02-01" });
    // To Wednesday: Monday's was done yesterday, today's goes to tomorrow.
    expect((await card({ repeating_only: true, weekday: "Wednesday" })).warnings).toEqual([
      "1 visit set for today comes off today's schedule.",
      "1 job was already done this week and gets a second visit: #3 Mowing (Client 3)",
      "2 jobs had weeks cancelled or taken off, and those visits come back on the new day: #2 Mowing (Client 2), #3 Mowing (Client 3)",
    ]);
    // To Monday, which is gone this week.
    expect((await card({ job_ids: [id(1)], weekday: "Monday" })).warnings).toEqual(["1 visit set for today comes off today's schedule.", "1 job has no visit left this week: #1 Mowing (Client 1)"]);
    expect((await card({ job_ids: [id(2)], weekday: "Sunday" })).warnings[0]).toBe("Sunday is a day the business is off.");
    // Every other week, and this isn't one of its weeks.
    row(3).recurrence_rule = "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO";
    db.tables.visits = [];
    db.tables.recurrence_skips = [];
    expect((await card({ job_ids: [id(3)], weekday: "Friday" })).warnings).toBeUndefined();
  });

  it("does what the card said: one whose repeat changed since is left, and nothing's done when more would move", async () => {
    const pinned = await card({ job_ids: [id(1), id(2)], weekday: "Wednesday" });
    row(2).recurrence_rule = "FREQ=MONTHLY;BYMONTHDAY=1";
    expect(await change(pinned)).toMatchObject({ changed: 1, not_changed: [{ why: "not on one day every week or every other week", jobs: ["#2 Mowing (Client 2)"] }] });

    const again = await card({ job_ids: [id(1)], weekday: "Friday" });
    db.tables.visits!.push(visit(1, "2026-12-22"));
    await expect(change(again)).rejects.toThrow(/changed since the person said OK\. Nothing was changed/);
    expect(row(1).recurrence_rule).toMatch(/BYDAY=WE$/);
  });

  it("asks again when another job than the card named would be done twice, lose its week or get one back, and not when fewer would", async () => {
    db.tables.jobs = [1, 2, 3].map((n) => job(n, "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO"));
    const [first, second] = [visit(1, "2026-12-21", { status: "completed" }), visit(2, "2026-12-21")];
    db.tables.visits = [first, second, visit(3, "2026-12-28")];
    const given = { job_ids: [1, 2, 3].map(id), weekday: "Wednesday" };
    const pinned = await card(given, ctx("owner", { locale: "es" }));
    // As many warnings as before, about somebody else's job.
    Object.assign(first, { status: "scheduled", scheduled_on: "2026-12-20" });
    second.status = "completed";
    await expect(change(pinned)).rejects.toThrow(/changed since the person said OK\. Nothing was changed/);
    Object.assign(first, { status: "completed", scheduled_on: "2026-12-21" });
    await expect(change(pinned)).rejects.toThrow(/Nothing was changed/);
    // The one it named, and one less than that, are what the person said OK to.
    second.status = "scheduled";
    expect(changeDetails(pinned).flat().join(" ")).not.toMatch(/version|\[\[/i);
    first.status = "scheduled";
    expect(await change(pinned)).toMatchObject({ changed: 3 });
  });

  it("puts a job back as it was when its visits can't follow, and never says it changed", async () => {
    stuck = [id(2)];
    const answer = await change({ job_ids: [id(1), id(2)], weekday: "Wednesday", crew_id: ANA });
    expect(answer).toMatchObject({ changed: 1, jobs: ["#1 Mowing (Client 1)"], not_changed: [{ why: "its visits couldn't be put on the new day, so the job was left as it was", jobs: ["#2 Mowing (Client 2)"] }] });
    expect(answer).not.toHaveProperty("visits_not_updated");
    expect(row(1)).toMatchObject({ recurrence_rule: "FREQ=WEEKLY;INTERVAL=1;BYDAY=WE", default_crew_id: ANA });
    expect(row(2)).toMatchObject({ recurrence_rule: "FREQ=WEEKLY;INTERVAL=1;BYDAY=TU", default_crew_id: MIKE });
    // And its own visits are made again.
    expect(made.at(-1)).toMatchObject({ job: id(2), rule: "FREQ=WEEKLY;INTERVAL=1;BYDAY=TU" });
    await expect(change({ job_ids: [id(2)], weekday: "Wednesday" })).rejects.toThrow(/^Nothing was changed\. 1 its visits couldn't be put on the new day, so the job was left as it was: #2/);
  });

  it("is for whoever sells and schedules the whole team, and doesn't mix with a pause", async () => {
    const given = { job_ids: [id(1)], weekday: "Wednesday" };
    await expect(change(given, ctx("field_crew"))).rejects.toThrow();
    await expect(change(given, ctx("crew_lead"))).rejects.toThrow();
    await expect(change(given, ctx("estimator", { permissions: ["sales"] }))).rejects.toThrow();
    expect(row(1).recurrence_rule).toMatch(/BYDAY=TU$/);
    await expect(change({ ...given, paused: true })).rejects.toThrow(/one after the other/);
    expect((await change(given, ctx("estimator"))).changed).toBe(1);
  });
});
