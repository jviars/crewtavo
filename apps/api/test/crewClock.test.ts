/**
 * Clocking a whole crew in or out at once (assistant-tools/time.ts): who's clocked, who's left as they
 * were and why, and that only the office or the crew's lead may.
 */
import { LEVEL_PERMISSIONS, type Role } from "@crewtavo/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { timeTools } from "../src/assistant-tools/time";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const id = (n: string) => `00000000-0000-4000-8000-0000000000${n}`;
const [ONE, TWO, LEAD, LUIS, ANA, BO, VISIT] = ["c1", "c2", "a1", "a2", "a3", "a4", "d1"].map(id) as [string, string, string, string, string, string, string];
let db: MemoryDb;
const ctx = (role: Role = "owner", userId = LEAD) => ({ db: cappedClient(() => db), env: {}, userId, companyId: "co1", timezone: "America/New_York", role, permissions: LEVEL_PERMISSIONS[role], access: null }) as never;
const run = (name: "clock_in" | "clock_out", given: Row, who = ctx()) => timeTools[name].run(who, timeTools[name].input.parse(given) as never) as Promise<Row>;
const running = (user_id: string, over: Row = {}): Row => ({ id: `t-${user_id}`, company_id: "co1", user_id, visit_id: null, category: "drive", started_at: "2026-12-22T13:00:00.000Z", ended_at: null, ...over });
const made = () => db.tables.time_entries!.filter((e) => !e.id);

beforeEach(() => {
  // 10:00 in the morning.
  vi.useFakeTimers({ now: new Date("2026-12-22T15:00:00Z"), toFake: ["Date"] });
  db = memoryDb({
    crews: [{ id: ONE, company_id: "co1", lead_user_id: LEAD }, { id: TWO, company_id: "co1", lead_user_id: null }],
    crew_members: [{ company_id: "co1", crew_id: ONE, user_id: LUIS }, { company_id: "co1", crew_id: ONE, user_id: ANA }, { company_id: "co1", crew_id: ONE, user_id: id("a9") }, { company_id: "co1", crew_id: TWO, user_id: BO }],
    memberships: [LEAD, LUIS, ANA, BO].map((user_id) => ({ company_id: "co1", user_id, active: true })).concat({ company_id: "co1", user_id: id("a9"), active: false }),
    profiles: [[LEAD, "Marcus"], [LUIS, "Luis"], [ANA, "Ana"], [BO, "Bo"]].map(([user_id, full_name]) => ({ user_id, full_name })),
    visits: [{ id: VISIT, company_id: "co1", job_id: "job1" }],
    time_entries: [],
  });
});
afterEach(() => vi.useRealTimers());

describe("clocking a whole crew", () => {
  it("puts the crew and its lead on a visit's clock in one go, leaving whoever's on it or on a newer one", async () => {
    db.tables.time_entries = [running(LUIS, { visit_id: VISIT, category: "visit" }), running(ANA, { started_at: "2026-12-22T14:55:00.000Z" })];
    const answer = await run("clock_in", { crew_id: ONE, visit_id: VISIT, at: "09:30" });
    expect(answer).toEqual({ clocked_in: ["Marcus"], started_at: "09:30", left_as_they_were: ["Luis: already on that clock", "Ana: a clock that started after then is running"] });
    expect(made()).toMatchObject([{ user_id: LEAD, visit_id: VISIT, job_id: "job1", category: "visit", started_at: "2026-12-22T14:30:00.000Z" }]);
  });

  it("puts these people on lunch, once however often it's asked", async () => {
    expect((await run("clock_in", { user_ids: [LUIS, ANA], category: "break" })).clocked_in).toEqual(["Luis", "Ana"]);
    expect(await run("clock_in", { user_ids: [LUIS, ANA], category: "break" })).toMatchObject({ clocked_in: [], left_as_they_were: ["Luis: already on that clock", "Ana: already on that clock"] });
    expect(made()).toHaveLength(2);
  });

  it("clocks them out, and says who had no clock running", async () => {
    db.tables.time_entries = [running(LUIS), running(BO)];
    expect(await run("clock_out", { crew_id: ONE })).toEqual({ clocked_out: ["Luis"], stopped_at: "10:00", had_no_clock_running_then: ["Marcus", "Ana"] });
    expect(db.tables.time_entries.map((e) => e.ended_at)).toEqual(["2026-12-22T15:00:00.000Z", null]);
    await expect(run("clock_out", { crew_id: ONE, at: "17:00" })).rejects.toThrow(/for later/);
  });

  it("names on its card who's clocked, and changes nothing for one person's", async () => {
    expect(await timeTools.clock_in.pin!(ctx(), timeTools.clock_in.input.parse({ crew_id: ONE }))).toEqual({ crew_id: undefined, user_ids: [LEAD, LUIS, ANA] });
    expect(await timeTools.clock_in.pin!(ctx(), timeTools.clock_in.input.parse({ user_id: LUIS }))).toEqual({});
  });

  it("is for the office and the crew's own lead", async () => {
    expect((await run("clock_in", { crew_id: TWO }, ctx("office"))).clocked_in).toEqual(["Bo"]);
    expect((await run("clock_in", { crew_id: ONE }, ctx("crew_lead"))).clocked_in).toEqual(["Marcus", "Luis", "Ana"]);
    await expect(run("clock_in", { crew_id: TWO }, ctx("crew_lead"))).rejects.toThrow(/own crew/);
    await expect(run("clock_out", { user_ids: [LUIS, BO] }, ctx("crew_lead"))).rejects.toThrow(/own crew/);
    for (const role of ["estimator", "field_crew"] as Role[]) await expect(run("clock_in", { crew_id: ONE }, ctx(role, LUIS)), role).rejects.toThrow(/only yourself/);
    await expect(run("clock_in", { crew_id: ONE, user_id: LUIS })).rejects.toThrow(/not both/);
  });
});
