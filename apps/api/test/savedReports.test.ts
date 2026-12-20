/**
 * Saved and emailed reports (routes/metrics.ts, services/savedReports.ts) against rows in memory:
 * who a report may go to, each person's own copy of it (labor cost only with job costs), the email
 * with its PDF and CSVs and its stop link, a send tried again going only to whom it missed, Send now's
 * dates, and the routes' checks. When a report is due and what a send covers is tested against a
 * real database in supabase/tests/saved_reports_test.sql.
 */
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEnv, Env } from "../src/env";
import type { EmailMessage } from "../src/lib/notify";
import { memoryDb, type MemoryDb } from "./fixtures/memoryDb";
import { isLocale, translator } from "@crewtavo/core/i18n";
import { requestTranslator } from "../src/lib/http";

const world = vi.hoisted(() => ({
  db: null as unknown as MemoryDb,
  company: "00000000-0000-4000-8000-000000000001",
  me: "00000000-0000-4000-8000-0000000000a1",
  role: "owner",
  permissions: [] as string[],
  emails: [] as Array<EmailMessage & { companyId?: string | null }>,
  refuse: new Set<string>(),
  pdfFails: false,
  ids: 0,
}));

/** The memory client, with the ids the database would give new rows. */
const withIds = vi.hoisted(() => (client: { from: (t: string) => Record<string, unknown> }) => ({
  ...client,
  from: (table: string) => {
    const builder = client.from(table);
    const insert = builder.insert as (v: unknown) => unknown;
    const id = (row: Record<string, unknown>) => ({ id: table === "outbox" ? ++world.ids : `00000000-0000-4000-8000-${String(++world.ids).padStart(12, "0")}`, ...row });
    builder.insert = (v: Record<string, unknown> | Array<Record<string, unknown>>) => insert(Array.isArray(v) ? v.map(id) : id(v));
    return builder;
  },
}));

vi.mock("../src/lib/supabase", async (original) => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return { ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => withIds(memoryClient(() => world.db) as never) };
});
vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  sendEmail: async (_env: Env, message: EmailMessage, companyId?: string | null) => {
    if (world.refuse.has(message.to)) return { sent: false, reason: "The mailbox is full." };
    world.emails.push({ ...message, companyId });
    return { sent: true, id: `m${world.emails.length}` };
  },
}));
vi.mock("../src/services/documentPdf", async (original) => {
  const real = await original<typeof import("../src/services/documentPdf")>();
  return {
    ...real,
    reportPdf: (...args: Parameters<typeof real.reportPdf>) => (world.pdfFails ? Promise.reject(new Error("The PDF's template is missing.")) : real.reportPdf(...args)),
  };
});
vi.mock("../src/lib/auth", async (original) => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return {
    ...(await original<typeof import("../src/lib/auth")>()),
    requireUser: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
      c.set("userId", world.me);
      await next();
    },
    requireCompany:
      (roles: readonly string[], permission?: string) =>
      async (c: { set: (k: string, v: unknown) => void; json: (b: unknown, s: number) => Response }, next: () => Promise<void>) => {
        if (!roles.includes(world.role) || (permission && !world.permissions.includes(permission))) {
          return c.json({ error: "You don't have permission to do that. Ask an admin if you need it." }, 403);
        }
        c.set("companyId", world.company);
        c.set("role", world.role);
        c.set("permissions", world.permissions);
        c.set("db", withIds(memoryClient(() => world.db) as never));
        await next();
      },
  };
});

const { metrics } = await import("../src/routes/metrics");
const { buildReport, runReportJob, sendNowRange, readStopToken, stopToken, sendSavedReport } = await import("../src/services/savedReports");
const { memoryClient } = await import("./fixtures/memoryDb");
const { resolveRange } = await import("@crewtavo/core");
const { signToken } = await import("../src/lib/crypto");

// Every request the server answers has its language set first (app.ts); these routes read it.
const app = new Hono<AppEnv>();
app.use(async (c, next) => {
  const asked = c.req.header("x-crewtavo-locale");
  const t = translator(isLocale(asked) ? asked : null);
  c.set("locale", t.locale);
  c.set("t", requestTranslator(c.req.path, t));
  await next();
});
app.route("/api", metrics);
app.onError((error, c) => (error instanceof HTTPException ? c.json({ error: error.message }, error.status) : c.json({ error: String(error) }, 500)));
const env = { SUPABASE_SECRET_KEY: "sb_secret_test", APP_URL: "https://crew.test" } as Env;
const call = (method: string, path: string, body?: unknown) =>
  app.request(`/api${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, env);

const co = world.company;
const ME = world.me;
const ADA = "00000000-0000-4000-8000-0000000000a2";
const OLI = "00000000-0000-4000-8000-0000000000a3";
const DEE = "00000000-0000-4000-8000-0000000000a4";
const CAL = "00000000-0000-4000-8000-0000000000a5";
const SID = "00000000-0000-4000-8000-0000000000a6";
const REPORT = "00000000-0000-4000-8000-00000000f001";
const company = { id: co, name: "Acme Lawns", timezone: "America/New_York", country: "US", currency: "USD", settings: {}, email: "office@acme.test" };
const nov30 = resolveRange("custom", "2026-12-07", "America/New_York", { from: "2026-11-30", to: "2026-12-06" }, "US");
const admin = () => withIds(memoryClient(() => world.db) as never) as never;
const scope = (role: string, permissions: string[]) => ({ admin: admin(), companyId: co, role: role as never, permissions: permissions as never, company });
const job = (id: number) => ({ id, company_id: co, payload: { report_id: REPORT, from: "2026-11-30", to: "2026-12-06" } });
const text = (a: { content: Uint8Array }) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(a.content);

beforeEach(() => {
  world.role = "owner";
  world.permissions = ["reports", "invoices", "job_costs", "marketing", "sales"];
  world.emails = [];
  world.refuse = new Set();
  world.pdfFails = false;
  world.ids = 100;
  const client = { lead_source: "Google", requests: [] };
  world.db = memoryDb({
    companies: [company],
    memberships: [
      { company_id: co, user_id: ME, role: "owner", role_id: null, active: true, labor_rate: null },
      { company_id: co, user_id: ADA, role: "admin", role_id: null, active: true, labor_rate: null },
      { company_id: co, user_id: OLI, role: "office", role_id: null, active: true, labor_rate: null },
      // Front desk: office staff without "Finance and metrics".
      { company_id: co, user_id: DEE, role: "office", role_id: "r-desk", active: true, labor_rate: null },
      { company_id: co, user_id: CAL, role: "field_crew", role_id: null, active: true, labor_rate: 20 },
      { company_id: co, user_id: SID, role: "subcontractor", role_id: null, active: true, labor_rate: null },
    ],
    company_roles: [{ id: "r-desk", company_id: co, permissions: ["sales", "invoices"] }],
    profiles: [
      { user_id: ME, full_name: "Pat Owner", email: "pat@acme.test" },
      { user_id: ADA, full_name: "Ada Admin", email: "ada@acme.test" },
      { user_id: OLI, full_name: "Oli Office", email: "oli@acme.test" },
      { user_id: DEE, full_name: "Dee Desk", email: "dee@acme.test" },
      { user_id: CAL, full_name: "Cal Crew", email: "cal@acme.test" },
      { user_id: SID, full_name: "Sid Sub", email: "sid@acme.test" },
    ],
    quotes: [
      { id: "q1", company_id: co, status: "approved", total: 1000, sent_at: "2026-12-01T15:00:00Z", approved_at: "2026-12-03T15:00:00Z", salesperson_id: OLI, created_by: ME, lost_reason: null, client },
      { id: "q2", company_id: co, status: "lost", total: 500, sent_at: "2026-12-02T15:00:00Z", approved_at: null, salesperson_id: null, created_by: ME, lost_reason: "Price", client },
      { id: "q3", company_id: co, status: "sent", total: 200, sent_at: "2026-12-03T15:00:00Z", approved_at: null, salesperson_id: OLI, created_by: ME, lost_reason: null, client },
      // Sent the week before: not in it.
      { id: "q0", company_id: co, status: "approved", total: 9999, sent_at: "2026-11-20T15:00:00Z", approved_at: "2026-11-21T15:00:00Z", salesperson_id: OLI, created_by: ME, lost_reason: null, client },
    ],
    clients: [{ id: "c1", company_id: co, lead_source: "Google", requests: [], created_at: "2026-12-01T15:00:00Z" }],
    time_entries: [
      { id: "t1", company_id: co, user_id: CAL, job_id: null, started_at: "2026-12-01T13:00:00Z", ended_at: "2026-12-01T21:00:00Z", category: "visit", approved_at: "2026-12-02T12:00:00Z", labor_rate: null },
      { id: "t2", company_id: co, user_id: CAL, job_id: null, started_at: "2026-12-02T13:00:00Z", ended_at: "2026-12-02T14:00:00Z", category: "drive", approved_at: null, labor_rate: null },
    ],
    saved_reports: [
      { id: REPORT, company_id: co, name: "Weekly sales", view: "sales", range_preset: "last_month", range_from: null, range_to: null, filters: {}, schedule: "weekly", send_day: 1, formats: ["pdf", "csv"], next_send_at: null, last_sent_at: null, created_by: OLI },
    ],
    // Cal was put on it when he ran the office, and Ada stopped hers.
    saved_report_recipients: [ME, ADA, OLI, DEE, CAL].map((user_id) => ({ report_id: REPORT, company_id: co, user_id, last_sent_job: null })),
    saved_report_optouts: [{ report_id: REPORT, company_id: co, user_id: ADA }],
    outbox: [],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("each person's copy", () => {
  it("works out sales as the page does, for the week asked", async () => {
    const doc = await buildReport(scope("office", ["reports"]), "sales", nov30);
    expect(doc.stats.slice(0, 3)).toEqual([
      { label: "Quotes sent", value: "3", note: "$1,700" },
      { label: "Won", value: "1", note: "$1,000" },
      { label: "Conversion", value: "33%", note: "1 lost · 1 waiting" },
    ]);
    expect(doc.stats.find((s) => s.label === "Days to approval")?.value).toBe("2");
    expect(doc.tables[0]!.rows).toEqual([
      { name: "Oli Office", sent: 2, won: 1, conversion: 50, won_value: 1000 },
      { name: "Pat Owner", sent: 1, won: 0, conversion: 0, won_value: 0 },
    ]);
    expect(doc.tables[1]!.rows).toEqual([{ source: "Google", new_clients: 1, sent: 3, won: 1, won_value: 1000 }]);
    expect(doc.tables[2]!.rows).toEqual([{ reason: "Price", quotes: 1 }]);
  });

  it("counts every row of a busy range, not only the first 25,000", async () => {
    // 25,400 visits finished in the week.
    world.db.tables.visits = Array.from({ length: 25_400 }, (_, i) => ({ id: `v${i}`, company_id: co, status: "completed", completed_at: "2026-12-02T15:00:00Z" }));
    world.db.tables.requests = [];
    world.db.tables.jobs = [];
    const doc = await buildReport(scope("owner", ["reports"]), "work", nov30);
    expect(doc.stats.find((s) => s.label === "Visits completed")?.value).toBe("25,400");
    expect(doc.tables[0]!.rows.reduce((n, r) => n + Number(r.visits), 0)).toBe(25_400);
  });

  it("shows labor cost only to those who see job costs", async () => {
    const office = await buildReport(scope("office", ["reports"]), "team", nov30);
    expect(office.stats.map((s) => s.label)).toEqual(["Paid hours", "On visits", "Awaiting approval"]);
    expect(office.tables[0]!.columns.map((c) => c.key)).not.toContain("cost");
    expect(JSON.stringify(office)).not.toContain("180");
    const owner = await buildReport(scope("owner", ["reports", "job_costs"]), "team", nov30);
    expect(owner.stats.find((s) => s.label === "Labor cost")?.value).toBe("$180");
    expect(owner.tables[0]!.rows).toEqual([{ name: "Cal Crew", total: 9, visit: 8, drive: 1, other: 0, approved_percent: 89, cost: 180 }]);
  });
});

describe("sending", () => {
  it("sends each person who may see it their copy, with the PDF, a CSV for each table and a link to stop it", async () => {
    const result = await sendSavedReport(env, admin(), job(7));
    expect(result.sent.map((p) => p.name)).toEqual(["Pat Owner", "Oli Office"]);
    expect(result.skipped).toEqual([
      { user_id: ADA, name: "Ada Admin", reason: "They stopped these emails." },
      { user_id: DEE, name: "Dee Desk", reason: "They can't open Metrics." },
      { user_id: CAL, name: "Cal Crew", reason: "They can't open Metrics." },
    ]);
    const mail = world.emails[0]!;
    expect(mail.to).toBe("pat@acme.test");
    expect(mail.subject).toBe("Weekly sales: Nov 30 – Dec 6, 2026");
    expect(mail.fromName).toBe("Acme Lawns");
    expect(mail.text).toContain("Quotes sent: 3 ($1,700)");
    expect(mail.text).toContain("every Monday at 7am");
    expect(mail.text).toContain("https://crew.test/metrics?range=custom&from=2026-11-30&to=2026-12-06");
    expect(mail.attachments!.map((a) => a.filename)).toEqual([
      "weekly-sales-2026-11-30-to-2026-12-06.pdf",
      "weekly-sales-2026-11-30-to-2026-12-06-by-salesperson.csv",
      "weekly-sales-2026-11-30-to-2026-12-06-lead-sources.csv",
      "weekly-sales-2026-11-30-to-2026-12-06-lost-reasons.csv",
    ]);
    expect(text(mail.attachments![0]!).startsWith("%PDF")).toBe(true);
    expect(text(mail.attachments![1]!)).toBe("﻿Salesperson,Sent,Won,Conversion,Won value\r\nOli Office,2,1,50,1000\r\nPat Owner,1,0,0,0");
    // Its stop link names the report and the person, and nobody else's.
    const link = /https:\/\/crew\.test\/reports\/stop\/(\S+)/.exec(mail.text)![1]!;
    expect(await readStopToken(env, link)).toMatchObject({ t: "report_stop", c: co, r: REPORT, u: ME });
    expect(mail.headers?.["List-Unsubscribe"]).toBe(`<https://crew.test/api/public/report-stop/${link}>`);
    expect(world.db.tables.saved_report_recipients!.filter((r) => r.last_sent_job === 7).map((r) => r.user_id)).toEqual([ME, OLI]);
  });

  it("tried again, goes only to whom it missed", async () => {
    world.refuse.add("oli@acme.test");
    await expect(runReportJob(env, admin(), job(8))).rejects.toThrow("Oli Office: The mailbox is full.");
    expect(world.emails.map((m) => m.to)).toEqual(["pat@acme.test"]);
    world.refuse.clear();
    await runReportJob(env, admin(), job(8));
    expect(world.emails.map((m) => m.to)).toEqual(["pat@acme.test", "oli@acme.test"]);
    await runReportJob(env, admin(), job(8));
    expect(world.emails).toHaveLength(2);
  });

  it("sends the whole team's scorecards only to owners and admins", async () => {
    world.db.tables.saved_reports![0]!.view = "scorecards";
    world.db.tables.saved_report_optouts = [];
    const result = await sendSavedReport(env, admin(), job(9));
    expect(result.sent.map((p) => p.name)).toEqual(["Pat Owner", "Ada Admin"]);
    expect(result.skipped.find((s) => s.user_id === OLI)?.reason).toBe("Only owners and admins compare the whole team's scorecards.");
  });

  it("keeps a report whose read failed to be tried again, and then sends it once", async () => {
    // The database doesn't answer when the report is read: that isn't the report being deleted.
    const working = admin() as unknown as { from: (table: string) => Record<string, unknown> };
    const down: Record<string, unknown> = {};
    for (const step of ["select", "eq"]) down[step] = () => down;
    down.maybeSingle = async () => ({ data: null, error: { message: "connection reset" } });
    const failing = { ...working, from: (table: string) => (table === "saved_reports" ? down : working.from(table)) } as never;
    await expect(runReportJob(env, failing, job(11))).rejects.toThrow("The saved report couldn't be read: connection reset");
    expect(world.emails).toHaveLength(0);
    expect(world.db.tables.saved_report_recipients!.every((r) => r.last_sent_job === null)).toBe(true);
    // The outbox tries the job again (a throw leaves it queued): it goes out, to each person once.
    await runReportJob(env, admin(), job(11));
    expect(world.emails.map((m) => m.to)).toEqual(["pat@acme.test", "oli@acme.test"]);
    await runReportJob(env, admin(), job(11));
    expect(world.emails).toHaveLength(2);
  });

  it("sends nothing for a report deleted since it was queued", async () => {
    world.db.tables.saved_reports = [];
    expect(await sendSavedReport(env, admin(), job(10))).toEqual({ sent: [], skipped: [], failed: [] });
    expect(world.emails).toHaveLength(0);
  });

  it("refuses a stop link that isn't one", async () => {
    const client = await signToken(env, { t: "unsub", c: co, id: "c1", exp: Math.floor(Date.now() / 1000) + 60 });
    expect(await readStopToken(env, client)).toBeNull();
    expect(await readStopToken(env, `${await stopToken(env, co, REPORT, ME)}x`)).toBeNull();
  });
});

describe("send now's dates", () => {
  it("is what the next email would hold today, or the report's own dates", () => {
    const now = new Date("2026-12-09T15:00:00Z");
    const tz = { timezone: "America/New_York", country: "US" };
    expect(sendNowRange({ schedule: "weekly", range_preset: "month", range_from: null, range_to: null }, tz, now)).toMatchObject({ from: "2026-12-02", to: "2026-12-08" });
    expect(sendNowRange({ schedule: "monthly", range_preset: "month", range_from: null, range_to: null }, tz, now)).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(sendNowRange({ schedule: "none", range_preset: "custom", range_from: "2026-06-01", range_to: "2026-08-31" }, tz, now)).toMatchObject({ from: "2026-06-01", to: "2026-08-31" });
    expect(sendNowRange({ schedule: "none", range_preset: "month", range_from: null, range_to: null }, tz, now)).toMatchObject({ from: "2026-12-01", to: "2026-12-09" });
  });
});

describe("routes", () => {
  const body = { name: "Monthly team", view: "team", range_preset: "last_month", schedule: "monthly", send_day: 1, formats: ["csv"], recipients: [OLI] };

  it("saves a report and who it goes to", async () => {
    const res = await call("POST", "/metrics/reports", { ...body, filters: { person: CAL } });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(world.db.tables.saved_reports!.find((r) => r.id === id)).toMatchObject({ company_id: co, name: "Monthly team", view: "team", range_from: null, filters: {}, schedule: "monthly", formats: ["csv"] });
    expect(world.db.tables.saved_report_recipients!.filter((r) => r.report_id === id).map((r) => r.user_id)).toEqual([OLI]);
    const list = (await (await call("GET", "/metrics/reports")).json()) as { reports: Array<{ id: string; recipients: unknown[]; can_edit: boolean; schedule_words: string; mine: unknown }>; people: Array<{ name: string }> };
    expect(list.reports.find((r) => r.id === id)).toMatchObject({ can_edit: true, schedule_words: "On the 1st of each month at 7am", recipients: [{ user_id: OLI, name: "Oli Office", stopped: false }] });
    expect(list.reports.find((r) => r.id === REPORT)).toMatchObject({ mine: { on_list: true, stopped: false } });
    expect(list.reports.find((r) => r.id === REPORT)!.recipients).toContainEqual({ user_id: ADA, name: "Ada Admin", stopped: true });
    // Only people who can open Metrics can be put on a list.
    expect(list.people.map((p) => p.name)).toEqual(["Ada Admin", "Oli Office", "Pat Owner"]);
  });

  it("never puts on a list someone who can't see it", async () => {
    const crew = await call("POST", "/metrics/reports", { ...body, recipients: [OLI, CAL] });
    expect(crew.status).toBe(400);
    expect(((await crew.json()) as { error: string }).error).toBe("Cal Crew can't get this report. They can't open Metrics.");
    const team = await call("POST", "/metrics/reports", { ...body, view: "scorecards", recipients: [OLI] });
    expect(((await team.json()) as { error: string }).error).toBe("Oli Office can't get this report. Only owners and admins compare the whole team's scorecards.");
    // One person's card can go to office staff.
    expect((await call("POST", "/metrics/reports", { ...body, view: "scorecards", filters: { person: CAL, callback_days: 14 }, recipients: [OLI] })).status).toBe(201);
    expect(world.db.tables.saved_reports!.at(-1)!.filters).toEqual({ person: CAL, callback_days: 14 });
  });

  it("keeps the whole team's scorecards for owners and admins, and checks the dates", async () => {
    world.role = "office";
    world.permissions = ["reports"];
    expect((await call("POST", "/metrics/reports", { ...body, view: "scorecards", recipients: [] })).status).toBe(403);
    expect((await call("POST", "/metrics/reports", { ...body, range_preset: "custom", recipients: [] })).status).toBe(400);
    expect((await call("POST", "/metrics/reports", { ...body, schedule: "weekly", send_day: 15, recipients: [] })).status).toBe(400);
    expect((await call("POST", "/metrics/reports", { ...body, formats: [], recipients: [] })).status).toBe(400);
  });

  it("lets only who saved it, or an owner or admin, change, send or delete it", async () => {
    world.me = DEE;
    world.role = "office";
    world.permissions = ["reports"];
    try {
      expect((await call("PUT", `/metrics/reports/${REPORT}`, body)).status).toBe(403);
      expect((await call("POST", `/metrics/reports/${REPORT}/send`)).status).toBe(403);
      expect((await call("DELETE", `/metrics/reports/${REPORT}`)).status).toBe(403);
    } finally {
      world.me = ME;
    }
    world.role = "admin";
    expect((await call("PUT", `/metrics/reports/${REPORT}`, { ...body, recipients: [ME, ADA] })).status).toBe(200);
    expect(world.db.tables.saved_report_recipients!.filter((r) => r.report_id === REPORT).map((r) => r.user_id).sort()).toEqual([ME, ADA].sort());
    // Ada stopped it before: put back on the list, she stays stopped.
    expect(world.db.tables.saved_report_optouts).toEqual([{ report_id: REPORT, company_id: co, user_id: ADA }]);
    expect((await call("DELETE", `/metrics/reports/${REPORT}`)).status).toBe(200);
    expect(world.db.tables.saved_reports).toEqual([]);
  });

  it("sends now, through the outbox, the week the next email would cover", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T15:00:00Z"));
    const res = await call("POST", `/metrics/reports/${REPORT}/send`);
    const result = (await res.json()) as { sent: unknown[]; from: string; to: string; retrying: boolean };
    expect(result).toMatchObject({ from: "2026-11-30", to: "2026-12-06", retrying: false });
    expect(result.sent).toHaveLength(2);
    expect(world.emails.map((m) => m.subject)).toEqual(["Weekly sales: Nov 30 – Dec 6, 2026", "Weekly sales: Nov 30 – Dec 6, 2026"]);
    expect(world.db.tables.outbox).toEqual([expect.objectContaining({ topic: "report.send", payload: { report_id: REPORT, from: "2026-11-30", to: "2026-12-06" }, done_at: expect.any(String), locked_until: null })]);
  });

  it("leaves a send that missed someone in the outbox to try again", async () => {
    world.refuse.add("oli@acme.test");
    const result = (await (await call("POST", `/metrics/reports/${REPORT}/send`)).json()) as { failed: Array<{ name: string }>; retrying: boolean };
    expect(result).toMatchObject({ retrying: true, failed: [{ name: "Oli Office", reason: "The mailbox is full." }] });
    expect(world.db.tables.outbox![0]).toMatchObject({ locked_until: null, last_error: "Oli Office: The mailbox is full." });
    expect(world.db.tables.outbox![0]!.done_at).toBeUndefined();
  });

  it("says so when the report can't be made, and leaves it to the outbox to try again", async () => {
    world.pdfFails = true;
    const res = await call("POST", `/metrics/reports/${REPORT}/send`);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "The report couldn't be made just now. It'll be tried again in a few minutes." });
    expect(world.emails).toEqual([]);
    expect(world.db.tables.outbox![0]).toMatchObject({ locked_until: null, last_error: "The PDF's template is missing.", run_after: expect.any(String) });
    expect(world.db.tables.outbox![0]!.done_at).toBeUndefined();
  });

  it("says so when there's more in the report's dates than can be added up, and sends no part of it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T15:00:00Z"));
    // 100,001 more quotes sent in the week: one past the most that's read at once.
    const quote = world.db.tables.quotes![2]!;
    world.db.tables.quotes!.push(...Array.from({ length: 100_001 }, (_, i) => ({ ...quote, id: `many${i}` })));
    const res = await call("POST", `/metrics/reports/${REPORT}/send`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "There's too much in these dates to add up at once. Choose a shorter range." });
    expect(world.emails).toEqual([]);
    // Another try would find the same: the job is closed, not left to be tried again.
    expect(world.db.tables.outbox![0]).toMatchObject({ dead_at: expect.any(String), locked_until: null, last_error: "There's too much in these dates to add up at once. Choose a shorter range." });
    expect(world.db.tables.outbox![0]!.done_at).toBeUndefined();
  });

  it("stops and starts one's own emails", async () => {
    expect((await call("PUT", `/metrics/reports/${REPORT}/mine`, { stopped: true })).status).toBe(200);
    expect(world.db.tables.saved_report_optouts!.map((o) => o.user_id)).toEqual([ADA, ME]);
    expect((await call("PUT", `/metrics/reports/${REPORT}/mine`, { stopped: false })).status).toBe(200);
    expect(world.db.tables.saved_report_optouts!.map((o) => o.user_id)).toEqual([ADA]);
  });
});
