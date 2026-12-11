import { describe, expect, it } from "vitest";
import {
  activityBand,
  buildUsageReport,
  errorReportsOn,
  noticeWaitOver,
  reportHour,
  screenOf,
  teamBand,
  usageReportsAllowed,
  usageReportsOn,
  type UsageReportInput,
} from "../src/usageReport";

const input = (over: Partial<UsageReportInput> = {}): UsageReportInput => ({
  id: "6F1C2B3A-1D2E-4F50-8A9B-0C1D2E3F4A5B",
  version: "0.5.75",
  platform: "railway",
  trade: "plumbing",
  country: "US",
  people: 4,
  apps: ["inventory", "team_chat"],
  connections: { stripe: true, texting: false, ai: "claude", accounting: null },
  milestones: { first_client: true, first_quote_sent: true, first_job: false, first_invoice_sent: false, first_payment: false },
  counts: { quotes: 3, jobs: 0, invoices: 25, visits_done: 140 },
  server: [],
  screens: [],
  ...over,
});

describe("usage reports", () => {
  it("are on unless the owner turned them off", () => {
    expect(usageReportsOn({})).toBe(true);
    expect(usageReportsOn(null)).toBe(true);
    expect(usageReportsOn({ usage_reports: { id: "x" } })).toBe(true);
    expect(usageReportsOn({ usage_reports: { enabled: false } })).toBe(false);
  });

  it("aren't sent from a server turned off, the demo, or a development copy", () => {
    expect(usageReportsAllowed({}, "0.5.75")).toEqual({ allowed: true });
    expect(usageReportsAllowed({ CREWTAVO_USAGE_REPORTS: "off" }, "0.5.75")).toEqual({ allowed: false, reason: "off" });
    expect(usageReportsAllowed({ CREWTAVO_USAGE_REPORTS: " OFF " }, "0.5.75").allowed).toBe(false);
    expect(usageReportsAllowed({ CREWTAVO_USAGE_REPORTS: "false" }, "0.5.75").allowed).toBe(false);
    expect(usageReportsAllowed({ CREWTAVO_DEMO: "1" }, "0.5.75")).toEqual({ allowed: false, reason: "demo" });
    expect(usageReportsAllowed({}, "dev")).toEqual({ allowed: false, reason: "dev" });
    // Turned on by hand, to try them from a development copy.
    expect(usageReportsAllowed({ CREWTAVO_USAGE_REPORTS: "on" }, "dev")).toEqual({ allowed: true });
  });

  it("give the team and the week's work as ranges", () => {
    expect([0, 1, 2, 5, 6, 15, 16, 50, 51, 400].map(teamBand)).toEqual(["1", "1", "2-5", "2-5", "6-15", "6-15", "16-50", "16-50", "51+", "51+"]);
    expect([0, 1, 5, 6, 20, 21, 100, 101].map(activityBand)).toEqual(["0", "1-5", "1-5", "6-20", "6-20", "21-100", "21-100", "100+"]);
  });

  it("name a screen without its ids, query or anything someone typed", () => {
    expect(screenOf("/jobs/8b3e6c1d-2f4a-4b5c-9d6e-7f8a9b0c1d2e")).toBe("/jobs/:id");
    expect(screenOf("/jobs/8b3e6c1d-2f4a-4b5c-9d6e-7f8a9b0c1d2e/visits?x=1#y")).toBe("/jobs/:id/visits");
    expect(screenOf("/invoices/1042")).toBe("/invoices/:id");
    expect(screenOf("/settings")).toBe("/settings");
    expect(screenOf("/")).toBe("/");
    // A client hub's secret link, or a name typed into an address.
    expect(screenOf("/hub/eyJhbGciOiJIUzI1NiJ9abcdefghijklmnop")).toBe("/hub/:id");
    expect(screenOf("/clients/Helen%20Miller")).toBe("/clients/:id");
    expect(screenOf("/a/b/c/d/e/f/g/h")).toBe("/a/b/c/d/e/f");
  });

  it("hold only Crewtavo's own words, ranges and counts", () => {
    const report = buildUsageReport(
      input({
        connections: { stripe: true, "Bad Key!": true, ai: "Claude <script>", calendar: undefined },
        apps: ["team_chat", "inventory", "team_chat", "<b>"],
        trade: "Helen's Plumbing",
        country: "usa",
        server: [
          { route: "POST /api/quotes/:id/send", status: 500, count: 3 },
          { route: "GET /api/jobs", status: 400, count: 0 },
        ],
        screens: [{ screen: "/jobs/8b3e6c1d-2f4a-4b5c-9d6e-7f8a9b0c1d2e", kind: "crash", count: 2 }],
      }),
    );
    expect(report).toEqual({
      schema: 1,
      id: "6f1c2b3a-1d2e-4f50-8a9b-0c1d2e3f4a5b",
      version: "0.5.75",
      platform: "railway",
      business: { trade: null, country: null, team: "2-5" },
      apps: ["inventory", "team_chat"],
      connections: { stripe: true, ai: null },
      milestones: { first_client: true, first_quote_sent: true, first_job: false, first_invoice_sent: false, first_payment: false },
      activity: { quotes: "1-5", jobs: "0", invoices: "21-100", visits_done: "100+" },
      problems: {
        server: [{ route: "POST /api/quotes/:id/send", status: 500, count: 3 }],
        screens: [{ screen: "/jobs/:id", kind: "crash", count: 2 }],
      },
    });
  });

  it("send the busiest 100 problems at most", () => {
    const server = Array.from({ length: 150 }, (_, i) => ({ route: `GET /api/x${i}`, status: 500, count: i + 1 }));
    const report = buildUsageReport(input({ server }));
    expect(report.problems.server).toHaveLength(100);
    expect(report.problems.server[0]).toEqual({ route: "GET /api/x149", status: 500, count: 150 });
  });

  it("say docker for a docker compose server, and nothing it doesn't know", () => {
    expect(buildUsageReport(input({ platform: "compose" })).platform).toBe("docker");
    expect(buildUsageReport(input({ platform: "server" })).platform).toBe("other");
    expect(buildUsageReport(input({ version: "v0.5.75; rm -rf" })).version).toBe("unknown");
  });

  it("go at an hour of the day set by the id", () => {
    const hour = reportHour("6f1c2b3a-1d2e-4f50-8a9b-0c1d2e3f4a5b");
    expect(hour).toBeGreaterThanOrEqual(0);
    expect(hour).toBeLessThan(24);
    expect(reportHour("6f1c2b3a-1d2e-4f50-8a9b-0c1d2e3f4a5b")).toBe(hour);
    const hours = new Set(Array.from({ length: 200 }, () => reportHour(crypto.randomUUID())));
    expect(hours.size).toBeGreaterThan(12);
  });

  it("wait a week after the owner was told", () => {
    const now = new Date("2026-12-20T12:00:00Z");
    expect(noticeWaitOver({}, now)).toBe(true);
    expect(noticeWaitOver({ notice_at: "2026-12-14T12:00:00Z" }, now)).toBe(false);
    expect(noticeWaitOver({ notice_at: "2026-12-13T12:00:00Z" }, now)).toBe(true);
  });
});

describe("error reports to Crewtavo", () => {
  const now = new Date("2026-12-20T12:00:00Z");
  it("go while every business here lets them: asked during setup, or told a week ago, and not turned off", () => {
    expect(errorReportsOn([], now)).toBe(true);
    expect(errorReportsOn([{ asked: true, enabled: true }], now)).toBe(true);
    expect(errorReportsOn([{ notice_at: "2026-12-10T00:00:00Z" }], now)).toBe(true);
    // Not told yet, or within the week of being told.
    expect(errorReportsOn([{}], now)).toBe(false);
    expect(errorReportsOn([{ notice_at: "2026-12-18T00:00:00Z", id: "x" }], now)).toBe(false);
    // One owner who turned them off stops them for the whole server.
    expect(errorReportsOn([{ asked: true }, { asked: true, enabled: false }], now)).toBe(false);
  });
});
