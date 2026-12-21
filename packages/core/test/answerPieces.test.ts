import { describe, expect, it } from "vitest";
import { answerPieces, type ChatStep } from "../src/assistantChat";

const step = (tool: string, at?: number): ChatStep => ({ tool, label: tool, ok: true, ...(at === undefined ? {} : { at }) });
const first = "Checking who's free on Tuesday.";
const second = "Two crews are.";
const answer = "**Maya's crew** has room from 1:00.";
const text = `${first}\n\n${second}\n\n${answer}`;
const afterFirst = first.length;
const afterSecond = `${first}\n\n${second}`.length;

describe("an answer apart from what was said on the way to it", () => {
  it("folds what was written before the last step in with the steps, each note ahead of its own", () => {
    expect(answerPieces({ state: "done", text, steps: [step("list_team", 0), step("get_schedule", afterFirst), step("list_jobs", afterFirst), step("get_job", afterSecond)] })).toEqual({
      notes: [{ before: 1, text: first }, { before: 3, text: second }],
      words: answer,
    });
  });

  it("leaves an answer whose steps don't say where they came whole, as those from before this and with the beta off", () => {
    expect(answerPieces({ state: "done", text, steps: [step("list_team"), step("get_job")] })).toEqual({ notes: [], words: text });
    expect(answerPieces({ state: "done", text: "Hello.", steps: [] })).toEqual({ notes: [], words: "Hello." });
  });

  it("never folds the answer itself away: not when it ends on a step, only ticks off a to-do after, or fails", () => {
    expect(answerPieces({ state: "done", text: answer, steps: [step("get_job", answer.length)] })).toEqual({ notes: [], words: answer });
    expect(answerPieces({ state: "done", text: `${answer}\n\nAnything else?`, steps: [step("get_job", 0), step("write_todos", answer.length), step("remember", answer.length)] }).words).toBe(`${answer}\n\nAnything else?`);
    expect(answerPieces({ state: "failed", text, steps: [step("get_job", afterSecond)] })).toEqual({ notes: [], words: text });
  });

  it("shows only the card when nothing was written since the last step, and what was written for it when something was", () => {
    expect(answerPieces({ state: "waiting", text: first, steps: [step("get_job", afterFirst)] })).toEqual({ notes: [{ before: 0, text: first }], words: "" });
    expect(answerPieces({ state: "waiting", text: `${first}\n\n${second}`, steps: [step("get_job", afterFirst)] }).words).toBe(second);
  });
});
