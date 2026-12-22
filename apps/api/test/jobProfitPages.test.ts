/**
 * job_profit's list of finished jobs, a page at a time (assistant-tools/reports.ts): a spreadsheet
 * made from it follows next_offset, so every job has to come once, whatever order the database gives.
 */
import { createClient } from "@supabase/supabase-js";
import { afterEach, expect, it, vi } from "vitest";
import { reportTools } from "../src/assistant-tools/reports";
import type { ToolContext } from "../src/assistant-tools/tool";

type Row = Record<string, any>;

afterEach(() => vi.unstubAllGlobals());

it("gives every finished job once, following next_offset to the end", async () => {
  const DONE = "2026-11-10T15:00:00Z";
  // Two margins only, so most jobs tie and the order has to be settled by something else.
  const jobs: Row[] = Array.from({ length: 450 }, (_, i) => ({
    id: `j${String(i).padStart(3, "0")}`, number: i + 1, title: `Job ${i + 1}`, kind: "one_off", status: "completed", updated_at: DONE,
    financials: { contract_total: 100 }, client: { display_name: "Ann" }, lines: [{ quantity: 1, unit_cost: i % 3 ? 40 : 90, unit_labor_cost: 0 }], visits: [{ completed_at: DONE }],
  }));
  const tables: Record<string, Row[]> = { jobs, visits: jobs.map((j) => ({ id: `v-${j.id}`, job_id: j.id, completed_at: DONE })) };
  let asked = 0;
  // The Data API: 1,000 rows a request at most, and another order each time unless the request sets one.
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    let rows = tables[url.pathname.replace("/rest/v1/", "")] ?? [];
    const ids = /^in\.\((.*)\)$/.exec(url.searchParams.get("id") ?? "")?.[1]?.split(",");
    if (ids) rows = rows.filter((r) => ids.includes(r.id));
    if (!/(^|,)id\b/.test(url.searchParams.get("order") ?? "") && asked++ % 2) rows = [...rows].reverse();
    const from = Number(url.searchParams.get("offset") ?? 0);
    return Response.json(rows.slice(from, from + Math.min(Number(url.searchParams.get("limit") ?? 1000), 1000)));
  });
  const ctx = {
    db: createClient("http://127.0.0.1:8080", "sb_publishable_test"),
    env: { SUPABASE_URL: "http://127.0.0.1:8080", SUPABASE_SECRET_KEY: "sb_secret_test" },
    companyId: "company-1", timezone: "America/Chicago", country: "US", role: "owner", permissions: ["reports", "invoices", "job_costs"], access: null,
  } as unknown as ToolContext;
  const page = (offset: number) => reportTools.job_profit.run(ctx, reportTools.job_profit.input.parse({ from: "2026-11-01", to: "2026-11-30", limit: 200, offset })) as Promise<Row>;

  const pages = [await page(0), await page(200), await page(400)];
  expect(pages.map((p) => [p.total, p.jobs.length, p.next_offset])).toEqual([
    [450, 200, 200],
    [450, 200, 400],
    [450, 50, null],
  ]);
  expect(new Set(pages.flatMap((p) => p.jobs.map((j: Row) => j.id))).size).toBe(450);
  // Worst first across the pages, and nothing said to be left out once the last one's given.
  expect(pages.flatMap((p) => p.jobs.map((j: Row) => j.profit))).toEqual([...Array(150).fill(10), ...Array(300).fill(60)]);
  expect(pages[2]).not.toHaveProperty("jobs_left_out");
});
