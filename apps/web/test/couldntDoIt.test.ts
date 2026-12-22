/**
 * "Couldn't do it" on the phone (visitMiss.ts, fieldActions.reportVisitMiss): the person's own clock
 * on the visit ends before the report goes, any other clock stays; with no signal the visit shows as
 * reported until it's sent; and it's never the next stop. The database's side, that nothing bills and
 * the office is told, is in supabase/tests/visit_misses_test.sql and autopay_test.sql.
 */
import { onlineManager, QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const server = { calls: [] as unknown[][], refuseTime: false, result: "told" as string, clock: null as null | { id: string; visit_id: string | null } };
vi.mock("../src/lib/api", () => {
  const table = (name: string) => {
    let update: Record<string, unknown> | null = null;
    const where: Record<string, unknown> = {};
    const q: Record<string, unknown> = {};
    for (const step of ["select", "in", "lt", "lte", "gt", "gte", "neq", "or", "order", "limit", "maybeSingle", "abortSignal"]) q[step] = () => q;
    q.eq = q.is = (k: string, v: unknown) => ((where[k] = v), q);
    q.update = (values: Record<string, unknown>) => ((update = values), q);
    q.insert = (rows: object) => (server.calls.push(["clock on", rows]), Promise.resolve({ data: null, error: null }));
    q.then = (resolve: (r: unknown) => unknown) => {
      if (update) {
        if (server.refuseTime) return Promise.resolve({ data: null, error: new Error('new row violates row-level security policy for table "time_entries"') }).then(resolve);
        const on = server.clock && (where.visit_id === undefined || where.visit_id === server.clock.visit_id);
        if (on) server.calls.push(["clock off", update.ended_at]);
        return Promise.resolve({ data: on ? [server.clock] : [], error: null }).then(resolve);
      }
      return Promise.resolve({ data: name === "time_entries" && server.clock ? [{ ...server.clock, started_at: "2026-12-22T13:00:00.000Z" }] : [], error: null }).then(resolve);
    };
    return q;
  };
  return {
    api: {},
    supabase: () => ({ from: table, rpc: async (name: string, args: object) => (server.calls.push([name, args]), { data: server.result, error: null }) }),
    unwrap: (r: { data: unknown; error: unknown }) => { if (r.error) throw r.error; return r.data; },
  };
});

const { reportVisitMiss, showVisitMiss, showVisitStatus, withWaitingStep, registerFieldActions } = await import("../src/features/field/fieldActions");
const { missSaved, MISS_REASONS, missReasonText } = await import("../src/features/field/visitMiss");
const { toDo } = await import("../src/features/field/myDay");
const { clockAfter } = await import("../src/features/field/clockTaps");
const { OFFLINE_MUTATIONS } = await import("../src/lib/offline");

const report = { companyId: "c1", userId: "luis", visitId: "v1", missId: "m1", reason: "no_access" as const, note: "Gate locked", photoIds: ["p1"], day: "2026-12-22", at: "2026-12-22T15:00:00.000Z" };

beforeEach(() => {
  Object.assign(server, { calls: [], refuseTime: false, result: "told", clock: null });
});

describe("sending a report", () => {
  it("carries the reason, words, photos, the day the phone showed and when it was tapped", async () => {
    expect(await reportVisitMiss(report)).toBe("told");
    expect(server.calls).toEqual([["report_visit_miss", { p_visit: "v1", p_id: "m1", p_reason: "no_access", p_note: "Gate locked", p_photos: ["p1"], p_day: "2026-12-22", p_at: report.at }]]);
  });

  it("ends their own clock on the visit first, at the time of the tap", async () => {
    server.clock = { id: "e1", visit_id: "v1" };
    await reportVisitMiss(report);
    expect(server.calls.map(([what]) => what)).toEqual(["clock off", "report_visit_miss"]);
    expect(server.calls[0]![1]).toBe(report.at);
  });

  it("leaves a clock that's on something else, and touches none for someone whose hours aren't kept", async () => {
    server.clock = { id: "e1", visit_id: "v2" };
    await reportVisitMiss(report);
    server.clock = { id: "e1", visit_id: "v1" };
    await reportVisitMiss({ ...report, clock: false });
    expect(server.calls.map(([what]) => what)).toEqual(["report_visit_miss", "report_visit_miss"]);
  });

  it("still reaches the office from a sub whose clock was turned off since, but not past any other refusal", async () => {
    server.clock = { id: "e1", visit_id: "v1" };
    server.refuseTime = true;
    expect(await reportVisitMiss({ ...report, sub: true })).toBe("told");
    await expect(reportVisitMiss(report)).rejects.toThrow(/row-level security/);
  });

  it("says what came of it, each outcome in its own words", () => {
    const said = ["told", "moved", "under_way", "completed", "cancelled"].map((r) => missSaved(r as never));
    expect(new Set(said).size).toBe(5);
    expect(said[0]).toBe("The office knows");
  });

  it("has words for every reason the database takes", () => {
    for (const { key } of MISS_REASONS) if (key !== "other") expect(missReasonText(key), key).not.toBe("Something else");
  });
});

describe("while it waits on the phone", () => {
  let qc: QueryClient;
  beforeEach(() => {
    qc = new QueryClient();
    onlineManager.setOnline(false);
    registerFieldActions(qc);
  });
  afterEach(() => {
    qc.clear();
    onlineManager.setOnline(true);
  });
  const make = (key: string, variables: object) => void qc.getMutationCache().build(qc, { mutationKey: [key] }).execute(variables as never).catch(() => undefined);
  const row = { id: "v1", status: "in_progress", misses: [] };

  it("is one of the actions kept on the phone, and the visit reads as reported however often it's fetched", () => {
    expect(OFFLINE_MUTATIONS.has("visit-miss")).toBe(true);
    make("visit-miss", report);
    expect(withWaitingStep(qc, row)).toMatchObject({ status: "scheduled", misses: [{ id: "m1", reason: "no_access", note: "Gate locked", waiting: true }] });
    expect(withWaitingStep(qc, { ...row, id: "v2" })).toEqual({ ...row, id: "v2" });
  });

  it("gives way to a step made after it: started again, it's no longer reported", () => {
    make("visit-miss", report);
    make("visit-status", { companyId: "c1", userId: "luis", visitId: "v1", jobId: null, status: "in_progress", at: report.at });
    expect(withWaitingStep(qc, row)).toMatchObject({ status: "in_progress", misses: [] });
  });

  it("shows on My day and the visit's screen at once, and starting it takes it off both", () => {
    qc.setQueryData(["field", "c1", "2026-12-22"], { today: [row, { ...row, id: "v2" }] });
    qc.setQueryData(["field-visit", "v1"], row);
    const shown = () => [qc.getQueryData<{ today: Array<typeof row> }>(["field", "c1", "2026-12-22"])!.today[0], qc.getQueryData<typeof row>(["field-visit", "v1"])];
    showVisitMiss(qc, report);
    for (const v of shown()) expect(v).toMatchObject({ status: "scheduled", misses: [{ id: "m1" }] });
    expect(qc.getQueryData<{ today: Array<typeof row> }>(["field", "c1", "2026-12-22"])!.today[1]).toEqual({ ...row, id: "v2" });
    showVisitStatus(qc, { companyId: "c1", userId: "luis", visitId: "v1", jobId: null, status: "in_progress", at: report.at });
    for (const v of shown()) expect(v).toMatchObject({ status: "in_progress", misses: [] });
  });

  it("ends the clock the card shows, or on the whole-day clock moves it to travel", () => {
    const clock = { visit: { id: "v1", title: "Mow" }, category: "visit", started_at: "2026-12-22T13:00:00.000Z" } as never;
    expect(clockAfter(clock, { key: "visit-miss", change: report }, "luis")).toBeNull();
    expect(clockAfter(clock, { key: "visit-miss", change: { ...report, dayClock: true } }, "luis")).toMatchObject({ category: "drive" });
    const other = { visit: { id: "v2", title: "Edge" }, category: "visit", started_at: "2026-12-22T13:00:00.000Z" } as never;
    expect(clockAfter(other, { key: "visit-miss", change: report }, "luis")).toBe(other);
  });
});

describe("the next stop", () => {
  const visit = (id: string, status: string, route_order: number, missed = false) => ({ id, status, route_order, starts_at: null, misses: missed ? [{ id: `m-${id}`, reason: "animal", note: null, photo_ids: [], reported_by: null, reported_at: "2026-12-22T15:00:00Z" }] : [] });
  const next = (visits: Array<ReturnType<typeof visit>>) => toDo(visits).now?.id;

  it("is the one under way, else on its way, else the next on the route", () => {
    expect(next([visit("a", "completed", 1), visit("b", "scheduled", 2), visit("c", "in_progress", 3)])).toBe("c");
    expect(next([visit("a", "completed", 1), visit("c", "scheduled", 3), visit("b", "scheduled", 2)])).toBe("b");
  });

  it("is never one that couldn't be done, which stays in the day's list", () => {
    const day = [visit("a", "scheduled", 1, true), visit("b", "scheduled", 2)];
    expect(next(day)).toBe("b");
    expect(toDo(day).open.map((v) => v.id)).toEqual(["a", "b"]);
    expect(next([visit("a", "scheduled", 1, true)])).toBeUndefined();
  });
});
