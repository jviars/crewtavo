/** An answer that took a message while it worked, cut where that message came in (core answerTurns). */
import { describe, expect, it } from "vitest";
import { answerTurns, SENT_STEP, type ChatMessage, type ChatStep } from "../src/assistantChat";

const answer = (fields: Partial<ChatMessage>): ChatMessage => ({ id: "a1", role: "assistant", reply_to: "q1", current: true, text: "", context: null, files: [], steps: [], changes: [], thought: null, state: "done", model: "m", created_at: "2026-12-21T15:00:00Z", ...fields });
const step = (tool: string, call_id: string, at: number): ChatStep => ({ tool, call_id, label: tool, ok: true, at });
const file = (name: string, after?: string) => ({ path: name, name, type: "application/pdf", size: 1, ...(after ? { after } : {}) });

describe("answerTurns", () => {
  it("leaves an answer that took no message whole", () => {
    const whole = answer({ text: "Hello", steps: [step("list_jobs", "t1", 0)] });
    expect(answerTurns(whole)).toEqual([{ sent: [], answer: whole }]);
    expect(answerTurns(whole)[0]!.answer).toBe(whole);
  });

  it("puts what was said, done and made before the message ahead of it, and the rest after", () => {
    const first = "Your sheet is ready.";
    const text = `${first}\n\nAdded patching.`;
    const [before, after] = answerTurns(
      answer({
        text,
        steps: [step("export_to_pdf", "t1", 0), step(SENT_STEP, "q2", first.length), step("list_services", "t2", first.length), step("export_to_pdf", "t3", first.length)],
        files: [file("one.pdf"), file("two.pdf", "q2")],
        thought: { text: "Hm", ms: 5 },
        changes: [{ id: "t1", tool: "x", label: "X", summary: "X", details: [], state: "done" }],
      }),
    );
    expect(before).toMatchObject({ sent: [], answer: { text: first, state: "done", thought: null } });
    expect(before!.answer.steps.map((s) => s.call_id)).toEqual(["t1"]);
    expect(before!.answer.files.map((f) => f.name)).toEqual(["one.pdf"]);
    expect(before!.answer.changes).toHaveLength(1);
    expect(after).toMatchObject({ sent: ["q2"], answer: { text: "Added patching.", thought: { ms: 5 }, changes: [] } });
    // Where each step came is counted from the stretch's own first word.
    expect(after!.answer.steps.map((s) => [s.call_id, s.at])).toEqual([["t2", 0], ["t3", 0]]);
    expect(after!.answer.files.map((f) => f.name)).toEqual(["two.pdf"]);
  });

  it("takes messages sent together, or before anything was done, as one stretch", () => {
    const early = answerTurns(answer({ text: "Done.", steps: [step(SENT_STEP, "q2", 0), step(SENT_STEP, "q3", 0)] }));
    expect(early.map((turn) => [turn.sent, turn.answer.text])).toEqual([[["q2", "q3"], "Done."]]);
  });

  it("keeps only the last stretch working", () => {
    const turns = answerTurns(answer({ state: "working", text: "First.", steps: [step(SENT_STEP, "q2", 6)] }));
    expect(turns.map((turn) => [turn.answer.state, turn.answer.text])).toEqual([["done", "First."], ["working", ""]]);
  });
});
