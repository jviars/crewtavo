/**
 * The screens fetched ahead once someone is signed in (routes.tsx prefetchScreens): only the ones
 * their own navigation leads to (components/shell/reach.ts), each once, and none at all on Save-Data
 * or a 2G connection.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reachablePaths } from "../src/components/shell/reach";
import { screensReached } from "../src/routes";

const person = (role: string, settings: Record<string, unknown> = {}, permissions: string[] = []) =>
  ({ role, permissions, company: { settings, country: "US" }, config: { singleCompany: true, platform: "railway", features: {} } }) as unknown as Parameters<typeof reachablePaths>[0];
const on = (...apps: string[]) => Object.fromEntries(apps.map((app) => [app, { enabled: true }]));
const reached = (session: Parameters<typeof reachablePaths>[0]) => screensReached(reachablePaths(session));

describe("the screens a person's navigation leads to", () => {
  it("are the field's for a crew member, not the office's", () => {
    const crew = reached(person("field_crew"));
    expect(crew).toEqual(expect.arrayContaining(["home", "field", "fieldVisit", "schedule", "jobs", "job", "timesheets", "settings"]));
    for (const office of ["finance", "invoices", "invoice", "quotes", "payouts", "automations", "metrics", "apps", "booking", "subReports"]) expect(crew, office).not.toContain(office);
  });

  it("are only My day, their jobs, their paperwork and Settings for a subcontractor, whatever the business has installed", () => {
    expect(reached(person("subcontractor", on("team_chat", "drive", "roofing_app", "inventory_app"))).sort()).toEqual(["field", "fieldVisit", "myJobs", "myPaperwork", "settings"]);
  });

  it("leave out an app the business hasn't installed, and take it in once it has", () => {
    const apps = ["chat", "paving", "roofing", "snow", "inventory", "marketing", "website"];
    const bare = reached(person("owner"));
    for (const app of apps) expect(bare, app).not.toContain(app);
    expect(reached(person("owner", on("team_chat", "paving_app", "roofing_app", "snow_app", "inventory_app", "marketing", "website")))).toEqual(expect.arrayContaining(apps));
    expect(reached(person("field_crew"))).not.toContain("myTruck");
    expect(reached(person("field_crew", on("inventory_app")))).toContain("myTruck");
  });

  it("take in every screen for someone, so none is left only to download when it's opened", () => {
    const source = readFileSync(new URL("../src/routes.tsx", import.meta.url), "utf8");
    const declared = source.slice(source.indexOf("const screens = {"), source.indexOf("\n};", source.indexOf("const screens = {")));
    const all = [...declared.matchAll(/^ {2}(\w+): (?:loadable\()?\(\) => import\(/gm)].map((m) => m[1]);
    expect(all.length).toBeGreaterThan(50);
    const everything = on("team_chat", "drive", "paving_app", "roofing_app", "snow_app", "inventory_app", "marketing", "website", "careers");
    const someone = new Set([...reached(person("owner", everything)), ...reached(person("field_crew", everything)), ...reached(person("subcontractor", everything))]);
    expect(all.filter((screen) => !someone.has(screen as never))).toEqual([]);
  });
});

describe("fetching them ahead", () => {
  const idle = vi.fn<(run: () => void) => void>();
  const connect = (connection: { saveData?: boolean; effectiveType?: string } | undefined) => vi.stubGlobal("navigator", { connection });
  // A fresh copy each time, since what's been fetched is remembered for the page's life. The browser's
  // window only once it's loaded, as the modules it brings in would start listening to it.
  const prefetchScreens = async () => {
    vi.resetModules();
    vi.stubGlobal("window", undefined);
    const { prefetchScreens } = await import("../src/routes");
    vi.stubGlobal("window", { requestIdleCallback: idle });
    return prefetchScreens;
  };
  // How many screens one call fetches: one timer each, started when the browser is idle.
  const fetched = () => {
    const runs = idle.mock.calls.map(([run]) => run);
    idle.mockClear();
    const before = vi.getTimerCount();
    runs.forEach((run) => run());
    const count = vi.getTimerCount() - before;
    vi.clearAllTimers();
    return count;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    idle.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("fetches each screen once, and only what's new when the navigation changes", async () => {
    connect({ effectiveType: "4g" });
    const prefetch = await prefetchScreens();
    prefetch(["/schedule", "/jobs"]);
    expect(fetched()).toBe(3); // Schedule, Jobs and a job
    prefetch(["/schedule", "/jobs"]);
    expect(idle).not.toHaveBeenCalled();
    prefetch(["/schedule", "/jobs", "/invoices"]);
    expect(fetched()).toBe(2); // Invoices and an invoice
  });

  it("fetches as usual where the browser doesn't say what the connection is", async () => {
    connect(undefined);
    (await prefetchScreens())(["/schedule"]);
    expect(fetched()).toBe(1);
  });

  it("fetches nothing ahead with Save-Data on or on a 2G connection", async () => {
    for (const connection of [{ saveData: true, effectiveType: "4g" }, { effectiveType: "2g" }, { effectiveType: "slow-2g" }]) {
      connect(connection);
      (await prefetchScreens())(["/", "/schedule", "/jobs"]);
      expect(idle, JSON.stringify(connection)).not.toHaveBeenCalled();
    }
  });
});
