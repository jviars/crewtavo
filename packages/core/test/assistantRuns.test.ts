import { describe, expect, it } from "vitest";
import { newestRunState, runEnded, streamEnding, type ChatMessage, type ChatRun } from "../src/assistantChat";

const run = (status: ChatRun["status"], id = "run-1"): ChatRun => ({
  id,
  chat_id: "chat-1",
  answer_id: "answer-1",
  kind: "answer",
  status,
  pause_reason: null,
  stop_requested: false,
  rounds: 1,
  cost_usd: 0,
  created_at: "2026-12-21T12:00:00Z",
  updated_at: "2026-12-21T12:00:05Z",
  ended_at: null,
});
const answer = { id: "answer-1" } as ChatMessage;

describe("a run that has ended", () => {
  it("is one that is done, failed or stopped; a paused one carries on later", () => {
    expect((["running", "paused", "done", "failed", "stopped"] as const).filter((status) => runEnded({ status }))).toEqual(["done", "failed", "stopped"]);
  });
});

describe("what a chat knows of its newest run", () => {
  it("is the saved run until its stream has said anything", () => {
    expect(newestRunState(null, run("running"))).toEqual(run("running"));
    expect(newestRunState(null, null)).toBeNull();
  });

  it("is what the stream said while the run works: it is ahead of the save", () => {
    const heard = { ...run("running"), rounds: 4, cost_usd: 0.02 };
    expect(newestRunState(heard, run("running"))).toBe(heard);
    expect(newestRunState(heard, null)).toBe(heard);
  });

  // The stream of a quick answer closes before the run's last word: nothing follows it, and the
  // chat used to say "Tavo is answering" (and keep its OK buttons off) until the page was reloaded.
  it("is the saved run once that has ended, whatever a closed stream last said", () => {
    for (const ended of ["done", "failed", "stopped"] as const) {
      expect(newestRunState(run("running"), run(ended))?.status).toBe(ended);
      expect(newestRunState(run("paused"), run(ended))?.status).toBe(ended);
    }
  });

  it("keeps a heard ending over a save that hasn't caught up", () => {
    expect(newestRunState(run("done"), run("running"))?.status).toBe("done");
    expect(newestRunState(run("stopped"), run("paused"))?.status).toBe("stopped");
  });

  it("never lets one run's ending speak for another", () => {
    expect(newestRunState(run("running", "run-2"), run("done", "run-1"))?.id).toBe("run-2");
  });
});

describe("when a run's stream is over", () => {
  it("is over at the run's own last word", () => {
    for (const ended of ["done", "failed", "stopped"] as const) expect(streamEnding({ type: "run", run: run(ended) })).toBe("run");
  });

  it("waits for that word after the answer's: the run is saved as ended a moment later", () => {
    expect(streamEnding({ type: "done", answer })).toBe("answer");
    expect(streamEnding({ type: "error", message: "It stopped." })).toBe("answer");
  });

  it("carries on through everything else, a pause included", () => {
    expect(streamEnding({ type: "run", run: run("running") })).toBeNull();
    expect(streamEnding({ type: "run", run: run("paused") })).toBeNull();
    expect(streamEnding({ type: "text", text: "Hello" })).toBeNull();
    expect(streamEnding({ type: "thinking", text: "", ms: 200 })).toBeNull();
    expect(streamEnding({ type: "start", chat: { id: "chat-1", title: "Hi" }, question: null, answer })).toBeNull();
  });
});
