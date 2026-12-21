/**
 * Talking to Tavo (features/assistant/talk.ts), with a stand-in microphone, clock and server: a
 * recording cut into pieces with no gap, each written out in order; what's tried again and what
 * waits for the person; a microphone taken away; and a walk kept on the device until its message
 * has gone, even when the app is closed.
 */
import { WALK_PIECE_SECONDS } from "@crewtavo/core/siteWalk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeIndexedDb } from "./fakeIndexedDb";

const server = vi.hoisted(() => ({ sent: [] as string[] }));
vi.mock("../src/lib/api", () => ({
  api: {},
  supabase: () => ({ from: () => ({ select: () => ({ contains: (_: string, files: string) => ({ limit: async () => ({ data: server.sent.some((f) => files.includes(f)) ? [{ id: "m1" }] : [] }) }) }) }) }),
}));

/** The microphone's recorders, oldest first, and what they did in order. */
const log: string[] = [];
const recorders: FakeRecorder[] = [];
class FakeRecorder {
  static isTypeSupported = (type: string) => type.startsWith("audio/webm");
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  n = recorders.push(this);
  start() {
    this.state = "recording";
    log.push(`start ${this.n}`);
  }
  stop() {
    this.state = "inactive";
    log.push(`stop ${this.n}`);
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob([`sound ${this.n}`]) });
      this.onstop?.();
    });
  }
}

const who = { userId: "u1", companyId: "c1" };
const track = { stop: vi.fn() };
let idb: FakeIndexedDb;
let write: ReturnType<typeof vi.fn<(piece: { at: number }) => Promise<string>>>;

/** The app's own error class: a new one each time its modules are loaded. */
let ApiError: typeof import("../src/lib/errors").ApiError;
const load = async () => {
  vi.resetModules();
  ({ ApiError } = await import("../src/lib/errors"));
  return import("../src/features/assistant/talk");
};
const make = async () => {
  const { Talk } = await load();
  const kept: string[] = [];
  const talk = new Talk({ write, keep: async (p) => void kept.push(`${p.at.toFixed(0)}:${p.words ?? "sound"}`), drop: async () => void kept.push("dropped") });
  return { talk, kept };
};
const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);

beforeEach(() => {
  vi.useFakeTimers();
  log.length = recorders.length = server.sent.length = 0;
  track.stop.mockClear();
  idb = new FakeIndexedDb();
  let n = 0;
  write = vi.fn(async () => `part ${++n}`);
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("indexedDB", idb);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) }, language: "en-US", userAgent: "" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a recording", () => {
  it("is cut into pieces, the next one going before the last stops, and written out in order", async () => {
    const { talk, kept } = await make();
    await talk.start("walk", "server", who);
    expect(talk.state.phase).toBe("recording");
    await pass(WALK_PIECE_SECONDS + 10);
    expect(log).toEqual(["start 1", "start 2", "stop 1"]);
    expect(talk.state).toMatchObject({ pieces: 1, written: 1 });
    await talk.finish();
    await pass(1);
    expect(talk.state.phase).toBe("ready");
    expect(talk.words()).toBe("[0:00] part 1\n\n[2:30] part 2");
    expect(kept).toEqual(["0:sound", "0:part 1", "150:sound", "150:part 2"]);
    expect(track.stop).toHaveBeenCalledTimes(1);
  });

  it("is tried again by itself when there's no signal, however long that lasts", async () => {
    const { talk } = await make();
    write.mockRejectedValue(new ApiError("No internet connection.", 0, "network"));
    await talk.start("walk", "server", who);
    await pass(5);
    await talk.finish();
    await pass(300);
    expect(talk.state.phase).toBe("writing");
    expect(talk.state.problem).toContain("No signal");
    write.mockResolvedValue("At last.");
    talk.signal();
    await pass(1);
    expect(talk.state).toMatchObject({ phase: "ready", problem: null });
  });

  it("waits for the person when trying again wouldn't help, and carries on when they say so", async () => {
    const { talk } = await make();
    write.mockRejectedValueOnce(new ApiError("The key didn't work.", 400));
    await talk.start("walk", "server", who);
    await pass(5);
    await talk.finish();
    await pass(60);
    expect(talk.state).toMatchObject({ phase: "stuck", problem: "The key didn't work." });
    expect(write).toHaveBeenCalledTimes(1);
    talk.retry();
    await pass(1);
    expect(talk.state.phase).toBe("ready");
  });

  it("asks the person after a few goes when the server keeps failing", async () => {
    const { talk } = await make();
    write.mockRejectedValue(new ApiError("Busy.", 503));
    await talk.start("typing", "server", who);
    await pass(5);
    await talk.finish();
    await pass(120);
    expect(talk.state.phase).toBe("stuck");
    expect(write).toHaveBeenCalledTimes(4);
  });

  it("keeps what there is when a call takes the microphone, and goes on after", async () => {
    const { talk } = await make();
    await talk.start("walk", "server", who);
    await pass(20);
    recorders[0]!.stop();
    await pass(1);
    expect(talk.state.phase).toBe("paused");
    expect(talk.state.problem).toContain("What was recorded is safe");
    talk.resume();
    await pass(10);
    expect(talk.state).toMatchObject({ phase: "recording", problem: null });
    await talk.finish();
    await pass(1);
    expect(talk.words()).toBe("[0:00] part 1\n\n[0:20] part 2");
  });

  it("isn't counted while it's paused", async () => {
    const { talk } = await make();
    await talk.start("walk", "server", who);
    await pass(10);
    talk.pause();
    await pass(600);
    talk.resume();
    await pass(5);
    expect(Math.round(talk.state.seconds)).toBe(15);
    talk.end();
  });

  it("thrown away leaves nothing behind, even with its words on their way", async () => {
    const { talk, kept } = await make();
    let answer = (_: string) => {};
    write.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await talk.start("walk", "server", who);
    await pass(5);
    await talk.finish();
    talk.end();
    answer("Too late.");
    await pass(1);
    expect(talk.state.phase).toBe("idle");
    expect(kept.at(-1)).toBe("dropped");
    expect(track.stop).toHaveBeenCalled();
  });

  it("gives its words to one message box only", async () => {
    const { talk } = await make();
    await talk.start("typing", "server", who);
    await pass(3);
    await talk.finish();
    await pass(1);
    expect([talk.claim(), talk.claim()]).toEqual([true, false]);
    talk.unclaim();
    expect(talk.claim()).toBe(true);
  });
});

describe("a walk on the device", () => {
  const piece = (over: object = {}) => ({ ...who, id: "p1", walk: "w1", startedAt: 1000, at: 0, seconds: 30, bytes: new Uint8Array([1, 2]).buffer, type: "audio/webm", ext: "webm", words: null, ...over });
  const put = async (row: { id: string }) => {
    const { leftWalk } = await load();
    await leftWalk(who, []); // Makes the store, as the app does the first time.
    idb.databases.get("crewtavo-walks")!.get("pieces")!.set(row.id, row);
  };

  it("is offered again after the app was closed, to the person who recorded it and nobody else", async () => {
    vi.useRealTimers();
    await put(piece());
    const { leftWalk } = await load();
    expect(await leftWalk(who, [])).toMatchObject({ walk: "w1", seconds: 30, pieces: [{ id: "p1", words: null }] });
    expect(await leftWalk({ userId: "u2", companyId: "c1" }, [])).toBeNull();
    expect(await leftWalk({ userId: "u1", companyId: "c2" }, [])).toBeNull();
  });

  it("isn't offered while its file is with the message being written, or on its way", async () => {
    vi.useRealTimers();
    await put(piece({ words: "Hello.", bytes: null, file: "c1/walk.txt" }));
    const { leftWalk, walkGoes } = await load();
    expect(await leftWalk(who, ["c1/walk.txt"])).toBeNull();
    let sent = (_: boolean) => {};
    const going = walkGoes(["c1/walk.txt"], new Promise((resolve) => (sent = resolve)));
    expect(await leftWalk(who, [])).toBeNull();
    sent(false); // It couldn't be sent: it's still here.
    await going;
    expect(await leftWalk(who, [])).toMatchObject({ walk: "w1" });
    await walkGoes(["c1/walk.txt"], Promise.resolve(true));
    expect(idb.rows("crewtavo-walks", "pieces")).toHaveLength(0);
  });

  it("is cleared when its message had gone before the app was closed", async () => {
    vi.useRealTimers();
    await put(piece({ words: "Hello.", bytes: null, file: "c1/walk.txt" }));
    server.sent.push("c1/walk.txt");
    const { leftWalk } = await load();
    expect(await leftWalk(who, [])).toBeNull();
    expect(idb.rows("crewtavo-walks", "pieces")).toHaveLength(0);
  });

  it("goes when the person signs out", async () => {
    vi.useRealTimers();
    await put(piece());
    const { forgetWalks } = await load();
    forgetWalks("u2");
    await vi.waitFor(() => expect(idb.rows("crewtavo-walks", "pieces")).toHaveLength(1));
    forgetWalks("u1");
    await vi.waitFor(() => expect(idb.rows("crewtavo-walks", "pieces")).toHaveLength(0));
  });
});
