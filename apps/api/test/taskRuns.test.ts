/**
 * What a scheduled task does with a write that fails, and what error monitoring hears of it
 * (tasks.ts), and the work a request leaves running after it answers (lib/background.ts), which
 * stopping the server waits for. PostgREST is a stubbed fetch, as in tasks.test.ts.
 */
import { addDays } from "@crewtavo/core";
import type { Context } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEnv, Env } from "../src/env";
import { backgroundSettled, backgroundUnderWay, runInBackground } from "../src/lib/background";
import { reportTaskFailure, reportTaskProblems, runTask } from "../src/tasks";

const reported = vi.hoisted(() => [] as Array<{ message: string; context: Record<string, unknown> | undefined }>);
vi.mock("../src/lib/monitoring", async (original) => ({
  ...(await original<typeof import("../src/lib/monitoring")>()),
  reportError: (error: unknown, context?: Record<string, unknown>) => reported.push({ message: error instanceof Error ? error.message : String(error), context }),
}));
// The calendar's own work is calendarSync.test.ts's; here it only goes through.
vi.mock("../src/integrations/calendars", async (original) => ({
  ...(await original<typeof import("../src/integrations/calendars")>()),
  runCalendarJob: async () => undefined,
}));

const env: Env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" };

interface Call {
  method: string;
  url: URL;
  path: string;
  body: any;
}

/** Stub fetch: `answer` returns a Response, or rows to send back as JSON. */
function serve(answer: (call: Call) => Response | unknown) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const text = typeof init?.body === "string" ? init.body : "";
    const call: Call = { method: (init?.method ?? "GET").toUpperCase(), url, path: url.pathname.replace(/^\/rest\/v1\//, ""), body: text ? JSON.parse(text) : undefined };
    calls.push(call);
    const out = answer(call);
    return out instanceof Response ? out : Response.json(out ?? []);
  });
  return calls;
}
const refused = () => Response.json({ code: "57014", message: "canceling statement due to statement timeout" }, { status: 500 });

beforeEach(() => {
  reported.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("an outbox job that went through", () => {
  const job = { id: 41, company_id: "co-1", topic: "calendar.visit", payload: { visit_id: "v-1" }, attempts: 1 };
  /** The outbox's writes: done (done_at) or a failed try (last_error). */
  const outboxWrites = (calls: Call[]) => calls.filter((c) => c.method === "PATCH" && c.path === "outbox").map((c) => ("done_at" in c.body ? "done" : "failed"));

  async function drain(doneRefused: number) {
    let refusals = doneRefused;
    const calls = serve((call) => {
      if (call.path === "rpc/claim_outbox") return [job];
      if (call.method === "PATCH" && call.path === "outbox" && "done_at" in call.body && refusals-- > 0) return refused();
      return [];
    });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const run = runTask("outbox", env);
    await vi.advanceTimersByTimeAsync(1_000);
    return { result: await run, calls };
  }

  it("is marked done", async () => {
    const { result, calls } = await drain(0);
    expect(result).toEqual({ claimed: 1, done: 1, failed: 0 });
    expect(outboxWrites(calls)).toEqual(["done"]);
    expect(reported).toEqual([]);
  });

  it("is marked done a moment later when the first try isn't saved, and isn't counted as a failed try", async () => {
    const { result, calls } = await drain(1);
    expect(result).toEqual({ claimed: 1, done: 1, failed: 0 });
    expect(outboxWrites(calls)).toEqual(["done", "done"]);
    expect(reported).toEqual([]);
  });

  it("is reported when it can't be marked done, and left to run again rather than held back as a failure", async () => {
    const { result, calls } = await drain(2);
    expect(result).toEqual({ claimed: 1, done: 1, failed: 0 });
    expect(outboxWrites(calls)).toEqual(["done", "done"]);
    expect(reported).toEqual([{ message: expect.stringContaining("Couldn't mark an outbox job done, so it will run again"), context: expect.objectContaining({ task: "outbox", outbox: 41, topic: "calendar.visit" }) }]);
  });
});

describe("a weather hold that can't be saved", () => {
  const today = new Date().toISOString().slice(0, 10);
  const days = [0, 1, 2, 3].map((i) => addDays(today, i));
  const forecast = { daily: { time: days, temperature_2m_min: [55, 55, 55, 55], temperature_2m_max: [70, 70, 70, 70], precipitation_probability_max: [10, 90, 10, 10] } };
  const company = { weather_source: "open_meteo", weather_rules: [] };
  const visit = (id: string) => ({ id, scheduled_on: addDays(today, 1), hold_reason: null, company_id: "co-1", job: { weather_rules: [{ max_rain_pct: 50 }], lines: [] }, company, property: { lat: 37.13, lng: -80.41 } });

  it("isn't counted, holds up none of the others, and is a problem of the run's", async () => {
    serve((call) => {
      if (call.url.host === "api.open-meteo.com") return forecast;
      if (call.method === "GET" && call.path === "visits") return [visit("v-1"), visit("v-2")];
      if (call.method === "PATCH" && call.url.searchParams.get("id") === "eq.v-1") return refused();
      return [];
    });
    expect(await runTask("weather", env)).toEqual({ checked: 2, flagged: 1, unknown: 0, problems: ["v-1: canceling statement due to statement timeout"] });
  });
});

describe("a run's problems", () => {
  it("go to error monitoring once, the first ten, each cut short, with how many there were", () => {
    const problems = Array.from({ length: 12 }, (_, i) => `job-${i}: ${"x".repeat(400)}`);
    reportTaskProblems("recurrence", { jobs: 12, created: 0, problems });
    expect(reported).toHaveLength(1);
    expect(reported[0]!.message).toBe("Task recurrence couldn't do everything");
    const context = reported[0]!.context as { task: string; count: number; problems: string[] };
    expect(context.task).toBe("recurrence");
    expect(context.count).toBe(12);
    expect(context.problems).toHaveLength(10);
    expect(context.problems[0]).toMatch(/^job-0: x+$/);
    expect(context.problems.every((p) => p.length === 300)).toBe(true);
  });

  it("aren't reported when there are none, or when the task reported each as it happened", () => {
    reportTaskProblems("routes", { companies: 2, organized: 1, fitted: 0, problems: [] });
    reportTaskProblems("weather", { checked: 3, flagged: 0, unknown: 0 });
    reportTaskProblems("followups", { overdue: 0, problems: ["add_late_fees: down"] });
    expect(reported).toEqual([]);
  });

  it("from a task that runs every minute go out once an hour, saying how many runs were held back", () => {
    const minute = 60_000;
    const start = Date.UTC(2026, 11, 11, 9);
    for (let i = 0; i < 60; i++) reportTaskProblems("campaigns", { sent: 0, problems: [`campaign-1: refused (${i})`] }, start + i * minute);
    expect(reported).toHaveLength(1);
    expect(reported[0]!.context).not.toHaveProperty("runs_held_back");

    reportTaskProblems("campaigns", { sent: 0, problems: ["campaign-1: refused (60)"] }, start + 60 * minute);
    expect(reported).toHaveLength(2);
    expect(reported[1]!.context).toMatchObject({ task: "campaigns", count: 1, problems: ["campaign-1: refused (60)"], runs_held_back: 59 });
  });

  it("are held back for each task on its own", () => {
    const at = Date.UTC(2026, 11, 11, 12);
    reportTaskProblems("notify", { problems: ["push: gone"] }, at);
    reportTaskProblems("storage", { problems: ["bucket: full"] }, at);
    reportTaskProblems("notify", { problems: ["push: gone"] }, at + 60_000);
    expect(reported.map((r) => (r.context as { task: string }).task)).toEqual(["notify", "storage"]);
  });
});

describe("a run that failed outright", () => {
  it("is reported once an hour for each task, saying how many failures were held back", () => {
    const start = Date.UTC(2026, 11, 11, 15);
    const error = new Error("The database is busy");
    for (let i = 0; i < 30; i++) reportTaskFailure("automations", error, start + i * 60_000);
    reportTaskFailure("outbox", error, start);
    expect(reported).toEqual([
      { message: "The database is busy", context: { task: "automations" } },
      { message: "The database is busy", context: { task: "outbox" } },
    ]);

    reportTaskFailure("automations", error, start + 61 * 60_000);
    expect(reported[2]).toEqual({ message: "The database is busy", context: { task: "automations", runs_held_back: 29 } });
  });

  it("leaves the database out of reach to reportError's own pace, without using up the task's hour", () => {
    const start = Date.UTC(2026, 11, 14, 7, 38);
    reportTaskFailure("pins", new Error("Timed out acquiring connection from connection pool."), start);
    reportTaskFailure("pins", new Error("Timed out acquiring connection from connection pool."), start + 60_000);
    // The database back, the task fails for a reason of its own: reported now, not an hour on.
    reportTaskFailure("pins", new Error("Google said no"), start + 2 * 60_000);
    expect(reported).toEqual([
      { message: "Timed out acquiring connection from connection pool.", context: { task: "pins" } },
      { message: "Timed out acquiring connection from connection pool.", context: { task: "pins" } },
      { message: "Google said no", context: { task: "pins" } },
    ]);
  });

  it("leaves a service behind the gateway not answering to the same pace", () => {
    const start = Date.UTC(2026, 11, 20, 16, 50);
    const down = new Error("This part of Crewtavo isn't answering. Try again in a moment.");
    reportTaskFailure("notify", down, start);
    reportTaskFailure("notify", down, start + 60_000);
    reportTaskFailure("notify", new Error("Push service said no"), start + 2 * 60_000);
    expect(reported.map((r) => r.message)).toEqual([down.message, down.message, "Push service said no"]);
  });
});

describe("work left running after a response", () => {
  const c = {} as Context<AppEnv>;

  it("is counted until it's done, however it ends, and a failure is reported", async () => {
    let finish!: () => void;
    let fail!: (error: Error) => void;
    runInBackground(c, new Promise<void>((resolve) => (finish = resolve)));
    runInBackground(c, new Promise<void>((_, reject) => (fail = reject)));
    expect(backgroundUnderWay()).toBe(2);
    const settled = backgroundSettled();
    finish();
    fail(new Error("the push service didn't answer"));
    await settled;
    expect(backgroundUnderWay()).toBe(0);
    expect(reported).toEqual([{ message: "the push service didn't answer", context: { background: true } }]);
  });
});
