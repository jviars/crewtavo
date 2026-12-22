/**
 * The assistant's money reports (assistant-tools/reports.ts): every row in the period is counted
 * once however many pages it takes, a list that's cut says so while its totals count everything, and
 * a job is finished on the day of its last visit, not the day somebody last edited it.
 */
import { createClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TOOLS } from "../src/assistant-tools/index";
import { reportTools } from "../src/assistant-tools/reports";
import type { ToolContext } from "../src/assistant-tools/tool";
import { TOO_MUCH } from "../src/services/scorecards";

type Row = Record<string, any>;
const NOVEMBER = { from: "2026-11-01", to: "2026-11-30" };

function keeps(row: Row, column: string, filter: string): boolean {
  const [op, ...rest] = filter.split(".");
  const value = rest.join(".");
  if (op === "not") return !keeps(row, column, value);
  if (op === "in") return value.slice(1, -1).split(",").includes(String(row[column]));
  if (op === "gte") return String(row[column]) >= value;
  if (op === "lte") return String(row[column]) <= value;
  if (op === "lt") return String(row[column]) < value;
  if (op === "eq") return row[column] === undefined || String(row[column]) === value;
  return true;
}

/**
 * The Data API over `tables`: at most 1,000 rows a request, and, as Postgres may, in another order
 * each time unless the request sets one. Filters on what's embedded (visits.kind) are left to the rows.
 */
function reports(tables: Record<string, Row[]>) {
  const asked: URL[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    asked.push(url);
    const table = url.pathname.replace("/rest/v1/", "");
    const at = (key: string) => Number(url.searchParams.get(key) ?? (key === "limit" ? 1000 : 0));
    let rows = (tables[table] ?? []).filter((row) => [...url.searchParams].every(([k, v]) => ["select", "order", "limit", "offset"].includes(k) || k.includes(".") || keeps(row, k, v)));
    if (!/(^|,)id\b/.test(url.searchParams.get("order") ?? "")) rows = asked.length % 2 ? rows : [...rows].reverse();
    return Response.json(rows.slice(at("offset"), at("offset") + Math.min(at("limit"), 1000)));
  });
  const ctx = {
    db: createClient("http://127.0.0.1:8080", "sb_publishable_test"),
    env: { SUPABASE_URL: "http://127.0.0.1:8080", SUPABASE_SECRET_KEY: "sb_secret_test" },
    companyId: "company-1", timezone: "America/Chicago", country: "US", role: "owner", permissions: ["reports", "invoices", "job_costs", "timesheets"], access: null,
  } as unknown as ToolContext;
  const run = (name: keyof typeof reportTools, input: Row = {}) => (reportTools[name].run as (c: ToolContext, a: unknown) => Promise<Row>)(ctx, reportTools[name].input.parse({ ...NOVEMBER, ...input }));
  return { asked, run };
}

/** A finished job: what it's worth, what its materials cost, and when its last visit was done (null for no completed visit). */
const job = (id: string, revenue: number, cost: number, done: string | null, updated = "2026-11-20T12:00:00Z"): Row => ({
  id, number: 1, title: id, status: "completed", updated_at: updated, financials: { contract_total: revenue }, client: { display_name: "Ann" },
  lines: [{ quantity: 1, unit_cost: cost, unit_labor_cost: 0 }], visits: done ? [{ completed_at: done }] : [],
});
const visitsOf = (jobs: Row[]) => jobs.flatMap((j) => j.visits.map((v: Row) => ({ id: `v-${j.id}`, job_id: j.id, completed_at: v.completed_at })));

afterEach(() => vi.unstubAllGlobals());

describe("job_profit", () => {
  it("costs every job before it cuts the list, so the worst come first and the totals are the period's", async () => {
    const jobs = Array.from({ length: 450 }, (_, i) => job(`j${String(i).padStart(3, "0")}`, 100, i === 449 ? 95 : 40, "2026-11-10T15:00:00Z"));
    const { run } = reports({ jobs, visits: visitsOf(jobs) });
    const result = await run("job_profit", { limit: 100 });
    expect(result.jobs).toHaveLength(100);
    expect(result.jobs[0]).toMatchObject({ id: "j449", profit: 5 });
    expect(result).toMatchObject({ total_jobs: 450, jobs_left_out: 350 });
    expect(result.note).toContain("350 more aren't");
    expect(JSON.stringify(result)).toContain(String(450 * 100));
    // Nothing about a cut when there wasn't one.
    const all = reports({ jobs: jobs.slice(0, 3), visits: visitsOf(jobs.slice(0, 3)) });
    const few = await all.run("job_profit");
    expect(few.total_jobs).toBe(3);
    expect(few).not.toHaveProperty("jobs_left_out");
    expect(few).not.toHaveProperty("note");
  });

  it("goes by the day the last visit was done, and says so", async () => {
    const jobs = [
      job("done-in-november", 100, 40, "2026-11-10T15:00:00Z", "2026-12-15T12:00:00Z"),
      job("done-in-june-edited-in-november", 100, 40, "2026-06-10T15:00:00Z"),
      job("no-visits", 100, 40, null),
      job("no-visits-older", 100, 40, null, "2026-06-10T12:00:00Z"),
    ];
    // Visits in November and again in December: finished in December.
    const later = job("went-on-into-december", 100, 40, "2026-12-03T15:00:00Z");
    const { run } = reports({ jobs: [...jobs, later], visits: [...visitsOf([...jobs, later]), { id: "earlier", job_id: later.id, completed_at: "2026-11-28T15:00:00Z" }] });
    const result = await run("job_profit");
    expect(result.jobs.map((j: Row) => j.id).sort()).toEqual(["done-in-november", "no-visits"]);
    expect(result.finished_by).toContain("last visit was completed");
    expect(result.finished_by).toContain("Finance");
  });
});

describe("the money and sales reports", () => {
  it("count each row once over many pages, and refuse a range too big to add up", async () => {
    const invoices = Array.from({ length: 2500 }, (_, i) => ({ id: `i${String(i).padStart(4, "0")}`, total: i, tax_amount: 0, status: "sent", balance_due: 0, issued_on: "2026-11-05" }));
    const { run, asked } = reports({ invoices });
    const result = await run("money_report");
    expect(result.invoiced).toBe((2499 * 2500) / 2);
    await run("sales_report");
    await run("team_hours_report");
    // A page is only the next one when every page is in the same order.
    const paged = asked.filter((u) => u.searchParams.has("offset") && u.searchParams.has("limit"));
    expect(paged.length).toBeGreaterThan(8);
    for (const url of paged) expect(url.searchParams.get("order"), url.href).toMatch(/(^|,)id\b/);

    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => Response.json(String(input).includes("/clients") ? Array.from({ length: 1000 }, (_, i) => ({ id: `c${i}`, lead_source: null })) : []));
    await expect(run("sales_report")).rejects.toThrow(TOO_MUCH);
  });

  it("says how many clients owe when it lists only some, and what was refunded", async () => {
    const invoices = Array.from({ length: 60 }, (_, i) => ({ id: `i${i}`, status: "sent", total: 10, balance_due: 10 + i, issued_on: "2026-06-05", due_on: "2026-12-30", client: { id: `c${i}`, display_name: `Client ${i}` } }));
    const payments = [
      { id: "p1", amount: 200, tip_amount: 0, fee_amount: 0, method: "card", received_at: "2026-11-05T15:00:00Z" },
      { id: "p2", amount: -50, tip_amount: 0, fee_amount: 0, method: "card", received_at: "2026-11-06T15:00:00Z" },
    ];
    const result = await reports({ invoices, payments }).run("money_report");
    expect(result).toMatchObject({ clients_owing: 60, refunded: 50, collected: 150 });
    expect(result.client_balances).toHaveLength(50);
    expect(result.note).toContain("10 more clients");
    const small = await reports({ invoices: invoices.slice(0, 5), payments: payments.slice(0, 1) }).run("money_report");
    expect(small).toMatchObject({ clients_owing: 5, refunded: 0 });
    expect(small).not.toHaveProperty("note");
  });

  it("points a morning rundown to the tools for the rest of the home screen", () => {
    for (const name of ["equipment_maintenance", "equipment_paperwork", "list_change_requests"]) {
      expect(reportTools.business_summary.description).toContain(name);
      expect(TOOLS).toHaveProperty(name);
    }
  });
});
