/**
 * The scheduler's watch on its tasks (server.ts): a task still running far past its time is said
 * once, in the log and to error monitoring, and left to run (the next runs wait for it); a run's
 * problems are handed on to be reported (reportTaskProblems, tested in taskRuns.test.ts).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type http from "node:http";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  listener: undefined as import("node:http").Server | undefined,
  started: [] as string[],
  problems: [] as Array<[string, Record<string, unknown>]>,
  reported: [] as Array<{ message: string; context: unknown }>,
}));
vi.mock("@hono/node-server", async (importOriginal) => {
  const real = await importOriginal<typeof import("@hono/node-server")>();
  return { ...real, serve: (...args: Parameters<typeof real.serve>) => (state.listener = real.serve(...args) as http.Server) };
});
// Every minute: automations, which never finishes, and campaigns, which finishes with a problem.
vi.mock("../src/tasks", () => ({
  CRON_TASKS: { "* * * * *": ["automations", "campaigns"] },
  reportTaskProblems: (task: string, result: Record<string, unknown>) => state.problems.push([task, result]),
  reportTaskFailure: () => undefined,
  runTask: (task: string) => {
    state.started.push(task);
    if (task === "automations") return new Promise(() => undefined);
    return Promise.resolve(task === "campaigns" ? { sent: 0, problems: ["campaign-1: the mailbox refused it"] } : {});
  },
}));
vi.mock("../src/lib/monitoring", async (original) => ({
  ...(await original<typeof import("../src/lib/monitoring")>()),
  reportError: (error: unknown, context?: unknown) => state.reported.push({ message: error instanceof Error ? error.message : String(error), context }),
}));

const web = mkdtempSync(join(tmpdir(), "crewtavo-web-"));
writeFileSync(join(web, "index.html"), "<!doctype html><title>Crewtavo</title>");
const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000);

beforeAll(async () => {
  const port = await new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as AddressInfo;
      probe.close(() => resolve(free));
    });
  });
  for (const [name, value] of Object.entries({ PORT: String(port), CREWTAVO_STATIC_DIR: web })) vi.stubEnv(name, value);
  for (const name of ["SUPABASE_DB_URL", "DATABASE_URL", "CREWTAVO_SCHEDULER", "JWT_SECRET", "RAILWAY_PROJECT_ID", "RAILWAY_PUBLIC_DOMAIN", "CREWTAVO_SENTRY_DSN", "APP_URL", "CREWTAVO_LOG_TASKS"]) vi.stubEnv(name, "");
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  // Signals are server.ts's to handle, not this test process's.
  const on = process.on.bind(process);
  vi.spyOn(process, "on").mockImplementation(((event: string, handler: () => void) => (event === "SIGTERM" || event === "SIGINT" ? process : on(event, handler))) as never);
  // The scheduler's clock, and the time it measures with.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  await import("../src/server");
  const listener = state.listener!;
  if (!listener.listening) await new Promise((resolve) => listener.once("listening", resolve));
});

afterAll(async () => {
  vi.useRealTimers();
  if (state.listener?.listening) await new Promise((resolve) => state.listener?.close(resolve));
  rmSync(web, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("says once that a task has run far too long, and leaves it running", async () => {
  await minutes(1);
  expect(state.started.filter((t) => t === "automations")).toHaveLength(1);
  await minutes(13);
  expect(state.reported).toEqual([]);
  await minutes(3);
  expect(state.reported).toEqual([{ message: "Task automations is still running after 15 minutes", context: { task: "automations" } }]);
  expect(errors).toHaveBeenCalledWith(expect.stringMatching(/^Task automations has been running for 1[56] minutes; later runs wait for it$/));
  await minutes(30);
  expect(state.reported).toHaveLength(1);
  // It was never started twice.
  expect(state.started.filter((t) => t === "automations")).toHaveLength(1);
});

it("hands each run's result on, for its problems to be reported", () => {
  expect(state.problems.length).toBeGreaterThan(1);
  expect(state.problems[0]).toEqual(["campaigns", { sent: 0, problems: ["campaign-1: the mailbox refused it"] }]);
});
