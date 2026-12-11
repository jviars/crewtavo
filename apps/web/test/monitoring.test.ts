/**
 * Whether the web app reports its errors, as the server says (lib/monitoring.ts): from the config a
 * page loads with, and again each time a signed-in page reads who's signed in, so a page left open
 * stops once an owner has turned reports off. The SDK (lib/sentry.ts) is a stand-in.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ started: [] as unknown[], stopped: 0, reported: [] as unknown[] }));
vi.mock("../src/lib/sentry", () => ({
  start: (config: unknown) => void sdk.started.push(config),
  stop: () => void sdk.stopped++,
  captureException: (error: unknown, hint?: unknown) => void sdk.reported.push([error, hint]),
}));

const CONFIG = { dsn: "https://public@errors.example.com/1", environment: "production", anonymous: true };
/** The SDK is downloaded when reporting starts: wait for it. */
const loaded = () => new Promise((resolve) => setTimeout(resolve, 0));

async function fresh() {
  vi.resetModules();
  sdk.started = [];
  sdk.stopped = 0;
  sdk.reported = [];
  return import("../src/lib/monitoring");
}

describe("the web app's error reports", () => {
  let monitoring: Awaited<ReturnType<typeof fresh>>;
  beforeEach(async () => {
    monitoring = await fresh();
  });

  it("go once the server says where, with the errors from just before", async () => {
    const early = new Error("before the config came");
    monitoring.reportError(early, { screen: "route" });
    monitoring.startMonitoring(CONFIG);
    await loaded();
    expect(sdk.started).toEqual([CONFIG]);
    expect(sdk.reported).toEqual([[early, { extra: { screen: "route" } }]]);
  });

  it("stop on a page already open once the server says they're off, and what breaks after isn't sent", async () => {
    monitoring.startMonitoring(CONFIG);
    await loaded();
    monitoring.reportError(new Error("one"));
    expect(sdk.reported).toHaveLength(1);
    // The page reads who's signed in again (/api/me): an owner has turned reports off meanwhile.
    monitoring.startMonitoring(null);
    expect(sdk.stopped).toBe(1);
    monitoring.reportError(new Error("two"));
    await loaded();
    expect(sdk.reported).toHaveLength(1);
  });

  it("aren't started by the same answer twice, and start again when an owner turns them back on", async () => {
    monitoring.startMonitoring(CONFIG);
    monitoring.startMonitoring({ ...CONFIG });
    await loaded();
    monitoring.startMonitoring({ ...CONFIG });
    await loaded();
    expect(sdk.started).toHaveLength(1);
    monitoring.startMonitoring(null);
    monitoring.startMonitoring({ ...CONFIG });
    await loaded();
    expect(sdk.started).toHaveLength(2);
    monitoring.reportError(new Error("three"));
    expect(sdk.reported).toHaveLength(1);
  });

  it("never start when they're turned off while the SDK is still downloading", async () => {
    monitoring.startMonitoring(CONFIG);
    monitoring.startMonitoring(null);
    await loaded();
    expect(sdk.started).toEqual([]);
    monitoring.reportError(new Error("four"));
    expect(sdk.reported).toEqual([]);
  });

  it("stay off, and keep nothing, when the server says so from the start", async () => {
    monitoring.reportError(new Error("early"));
    monitoring.startMonitoring(null);
    await loaded();
    expect(sdk.started).toEqual([]);
    expect(sdk.stopped).toBe(0);
    expect(sdk.reported).toEqual([]);
  });
});
