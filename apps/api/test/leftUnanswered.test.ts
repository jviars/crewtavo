/**
 * A message sent as a run was writing its last words: no step of that run was left to take it, so it
 * gets an answer of its own once the run has ended (services/assistantRuns.ts leftUnanswered).
 */
import { describe, expect, it } from "vitest";
import { leftUnanswered } from "../src/services/assistantRuns";

type Row = Record<string, unknown>;
const at = (s: number) => `2026-12-21T16:00:${String(s).padStart(2, "0")}+00:00`;
const user = (id: string, s: number): Row => ({ id, role: "user", state: "done", parts: [], reply_to: null, created_at: at(s) });
const answer = (over: Row = {}): Row => ({ id: "a1", role: "assistant", state: "done", parts: [], reply_to: "q1", created_at: at(1), ...over });
const run = { chat_id: "c1", answer_id: "a1", status: "done" as const };
/** The chat's messages, newest first, as leftUnanswered asks for them. */
const db = (rows: Row[]) => {
  const newest = [...rows].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const read = { select: () => read, eq: () => read, order: () => read, limit: async (most: number) => ({ data: newest.slice(0, most), error: null }) };
  return { from: () => read } as never;
};
const left = (rows: Row[], id: string, over: Partial<Record<"status", "done" | "failed" | "stopped" | "running" | "paused">> = {}) => leftUnanswered(db(rows), { ...run, ...over } as never, rows.find((r) => r.id === id) as never);

describe("a message sent as a run ended", () => {
  it("is left when the run ended without taking it, and not when a step took it", async () => {
    expect(await left([user("q1", 0), answer(), user("q2", 5)], "q2")).toBe(true);
    expect(await left([user("q1", 0), answer({ parts: [{ type: "sent", id: "q2" }] }), user("q2", 5)], "q2")).toBe(false);
  });

  it("isn't asked again once it has an answer, whichever server or page started it", async () => {
    expect(await left([user("q1", 0), answer(), user("q2", 5), answer({ id: "a2", reply_to: "q2", state: "working" })], "q2")).toBe(false);
    // Another answer took it as it worked.
    expect(await left([user("q1", 0), answer(), user("q2", 5), user("q3", 6), answer({ id: "a3", reply_to: "q3", parts: [{ type: "sent", id: "q2" }] })], "q2")).toBe(false);
  });

  it("is answered once when several were left: the newest, which reads the ones before it", async () => {
    const rows = [user("q1", 0), answer(), user("q2", 5), user("q3", 6)];
    expect(await Promise.all(["q2", "q3"].map((id) => left(rows, id)))).toEqual([false, true]);
    const together = [user("q1", 0), answer(), user("q2", 5), user("q3", 5)];
    expect((await Promise.all(["q2", "q3"].map((id) => left(together, id)))).filter(Boolean)).toHaveLength(1);
    // One the run did take isn't a reason to leave the other.
    expect(await left([user("q1", 0), answer({ parts: [{ type: "sent", id: "q3" }] }), user("q2", 5), user("q3", 6)], "q2")).toBe(true);
  });

  it("waits for the person after a stop, a failure, an answer that needs an OK, or a run still going", async () => {
    const rows = [user("q1", 0), answer(), user("q2", 5)];
    for (const status of ["stopped", "failed", "running", "paused"] as const) expect(await left(rows, "q2", { status })).toBe(false);
    for (const state of ["waiting", "failed", "working"]) expect(await left([user("q1", 0), answer({ state }), user("q2", 5)], "q2")).toBe(false);
  });

  it("is nothing once it was deleted", async () => {
    expect(await leftUnanswered(db([user("q1", 0), answer()]), run, user("q2", 5) as never)).toBe(false);
  });
});
