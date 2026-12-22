/**
 * update_job on a job's lines and instructions (assistant-tools/jobs.ts). A job's lines are what it
 * bills, so what matters is that nothing is taken off before the new lines are checked and saved,
 * that a step that fails puts back the ones before it, and that changing one line leaves the others
 * alone. The Data API is stood in for with the few operators the tool sends, so the rows left
 * behind can be looked at.
 */
import { createClient } from "@supabase/supabase-js";
import type { AssistantAccess } from "@crewtavo/core/assistants";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jobTools } from "../src/assistant-tools/jobs";
import type { ToolContext } from "../src/assistant-tools/tool";

const JOB = "22222222-2222-4222-8222-222222222222";
const SERVICE = "33333333-3333-4333-8333-333333333333";
const MOW = "44444444-4444-4444-8444-444444444441";
const EDGE = "44444444-4444-4444-8444-444444444442";
const PROMO = "44444444-4444-4444-8444-444444444443";
const ELSEWHERE = "44444444-4444-4444-8444-444444444449";

type Row = Record<string, any>;
const line = (id: string, fields: Row): Row => ({
  id, job_id: JOB, company_id: "company-1", service_id: null, description: null, quantity: 1, unit: "ea", unit_price: 0, taxable: true, list_price: null, member_priced: false, discount_key: null, ...fields,
});

/** Keeps a row when a PostgREST filter does: the ones these tools send. */
function keeps(row: Row, column: string, filter: string): boolean {
  const [op, ...rest] = filter.split(".");
  const value = rest.join(".");
  if (op === "not") return !keeps(row, column, value);
  if (op === "in") return value.slice(1, -1).split(",").includes(String(row[column]));
  if (op === "is") return String(row[column] ?? null) === value;
  return String(row[column]) === value;
}

/** The job and its lines behind the Data API. `fail` refuses a request (its method and table), each time or only the nth. */
function world(o: { instructions?: string; fail?: Record<string, number | true>; access?: AssistantAccess; inApp?: boolean } = {}) {
  const tables: Record<string, Row[]> = {
    jobs: [{ id: JOB, company_id: "company-1", kind: "one_off", starts_on: null, recurrence_rule: null, title: "Weekly mow", instructions: o.instructions ?? null, updated_at: "2026-12-01T00:00:00Z" }],
    job_line_items: [
      line(MOW, { name: "Mowing", unit_price: 45, unit_cost: 12, sort: 1, list_price: 50, member_priced: true, parts: [{ name: "Fuel" }] }),
      line(EDGE, { name: "Edging", unit_price: 15, sort: 4, added_in_field_at: "2026-12-01T00:00:00Z" }),
      line(PROMO, { name: "SPRING10", unit_price: -10, sort: 9, discount_key: "promo:spring10" }),
    ],
    services: [{ id: SERVICE, company_id: "company-1", name: "Mulch", description: "Brown hardwood", unit: "yd", unit_price: 60, unit_cost: 28, taxable: true }],
  };
  const sent: Array<{ method: string; table: string; body: any }> = [];
  const tries: Record<string, number> = {};
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = init?.method ?? "GET";
    const table = url.pathname.replace("/rest/v1/", "");
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    sent.push({ method, table, body });
    const key = `${method} ${table}`;
    tries[key] = (tries[key] ?? 0) + 1;
    if (o.fail?.[key] === true || o.fail?.[key] === tries[key]) return Response.json({ code: "23514", message: "The database refused it", details: null, hint: null }, { status: 400 });
    const rows = (tables[table] ??= []);
    const hit = rows.filter((row) => [...url.searchParams].every(([k, v]) => ["select", "order", "limit", "offset", "columns"].includes(k) || keeps(row, k, v)));
    if (method === "POST") {
      const added = (Array.isArray(body) ? body : [body]).map((row: Row, i) => line(`55555555-5555-4555-8555-55555555555${rows.length + i}`, row));
      rows.push(...added);
      return Response.json(added);
    }
    if (method === "PATCH") for (const row of hit) Object.assign(row, body);
    if (method === "DELETE") tables[table] = rows.filter((row) => !hit.includes(row));
    const single = String(new Headers(init?.headers).get("accept")).includes("vnd.pgrst.object");
    return Response.json(single ? hit[0] ?? null : hit.map((row) => ({ ...row })));
  });
  const ctx = {
    db: createClient("http://127.0.0.1:8080", "sb_publishable_test"),
    companyId: "company-1",
    timezone: "America/Chicago",
    role: "owner",
    permissions: [],
    access: o.access ?? null,
    ...(o.inApp && { chatFiles: [] }),
  } as unknown as ToolContext;
  return {
    sent,
    job: tables.jobs![0]!,
    lines: () => tables.job_line_items!.map((l) => l.name).sort(),
    find: (id: string) => tables.job_line_items!.find((l) => l.id === id),
    writes: () => sent.filter((s) => s.method !== "GET").map((s) => `${s.method} ${s.table}`),
    update: (input: Row) => jobTools.update_job.run(ctx, jobTools.update_job.input.parse({ job_id: JOB, ...input })) as Promise<Row>,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("replacing a job's lines", () => {
  it("checks every new line before anything on the job is saved or taken off", async () => {
    const w = world();
    await expect(w.update({ title: "New name", lines: [{ name: "Mowing", unit_price: 45 }, { service_id: "99999999-9999-4999-8999-999999999999" }] })).rejects.toThrow();
    await expect(w.update({ title: "New name", lines: [{ name: "No price" }] })).rejects.toThrow("unit_price");
    expect(w.writes()).toEqual([]);
    expect(w.job.title).toBe("Weekly mow");
    expect(w.lines()).toEqual(["Edging", "Mowing", "SPRING10"]);
  });

  it("keeps the old lines when the new ones don't save, and says what was", async () => {
    const w = world({ fail: { "POST job_line_items": true } });
    await expect(w.update({ title: "New name", lines: [{ name: "Cleanup", unit_price: 200 }] })).rejects.toThrow(/lines are as they were\. The rest of what you changed on the job was saved\.$/);
    expect(w.lines()).toEqual(["Edging", "Mowing", "SPRING10"]);
    expect(w.writes()).not.toContain("DELETE job_line_items");
  });

  it("takes the new lines back off when the old ones can't be removed, so nothing is billed twice", async () => {
    const w = world({ fail: { "DELETE job_line_items": 1 } });
    await expect(w.update({ lines: [{ name: "Cleanup", unit_price: 200 }] })).rejects.toThrow("The job's lines are as they were.");
    expect(w.lines()).toEqual(["Edging", "Mowing", "SPRING10"]);
  });

  it("says to check the lines when the new ones can't be taken back either", async () => {
    const w = world({ fail: { "DELETE job_line_items": true } });
    await expect(w.update({ lines: [{ name: "Cleanup", unit_price: 200 }] })).rejects.toThrow("check them with get_job");
  });

  it("puts the new list in place of the old, keeping a promo code's discount and the item's cost", async () => {
    const w = world();
    expect(await w.update({ lines: [{ service_id: SERVICE, quantity: 3 }] })).toEqual({ saved: true });
    expect(w.lines()).toEqual(["Mulch", "SPRING10"]);
    expect(w.sent.find((s) => s.method === "POST")?.body).toEqual([expect.objectContaining({ name: "Mulch", quantity: 3, unit_price: 60, unit_cost: 28, sort: 1 })]);
    await w.update({ lines: [] });
    expect(w.lines()).toEqual(["SPRING10"]);
  });
});

describe("changing only some of a job's lines", () => {
  it("adds, changes and removes the ones named and leaves the rest as they were", async () => {
    const w = world();
    const result = await w.update({ add_lines: [{ service_id: SERVICE }], change_lines: [{ line_id: MOW, quantity: 2 }], remove_line_ids: [EDGE] });
    expect(w.lines()).toEqual(["Mowing", "Mulch", "SPRING10"]);
    // Only the quantity was sent: the price, the cost, the calculator's parts and the member's price stay.
    expect(w.sent.find((s) => s.method === "PATCH")?.body).toEqual({ quantity: 2 });
    expect(w.find(MOW)).toMatchObject({ quantity: 2, unit_price: 45, unit_cost: 12, member_priced: true, parts: [{ name: "Fuel" }] });
    // After the last one there, not in among them.
    expect(w.sent.find((s) => s.method === "POST")?.body).toEqual([expect.objectContaining({ name: "Mulch", sort: 10 })]);
    expect(result).toMatchObject({ saved: true, lines: expect.arrayContaining([expect.objectContaining({ id: MOW, quantity: 2 })]) });
  });

  it("doesn't touch the quantity when only the price changes, and drops the member's price at the regular one", async () => {
    const w = world();
    w.find(MOW)!.quantity = 6;
    await w.update({ change_lines: [{ line_id: MOW, unit_price: 48 }] });
    expect(w.find(MOW)).toMatchObject({ quantity: 6, unit_price: 48, list_price: 50, member_priced: true });
    await w.update({ change_lines: [{ line_id: MOW, unit_price: 55 }] });
    expect(w.find(MOW)).toMatchObject({ quantity: 6, unit_price: 55, list_price: null, member_priced: false });
  });

  it("refuses, before saving anything, what it can't do", async () => {
    const w = world();
    const refused: Array<[Row, string]> = [
      [{ lines: [], remove_line_ids: [EDGE] }, "not both"],
      [{ remove_line_ids: [ELSEWHERE] }, "not a line on this job"],
      [{ change_lines: [{ line_id: ELSEWHERE, quantity: 2 }] }, "not a line on this job"],
      [{ change_lines: [{ line_id: MOW, quantity: 2 }], remove_line_ids: [MOW] }, "Name each line once"],
      [{ change_lines: [{ line_id: MOW }] }, "Say what to change"],
      [{ change_lines: [{ line_id: PROMO, unit_price: 0 }] }, "promo code's discount"],
      [{ add_lines: [{ name: "No price" }], remove_line_ids: [EDGE] }, "unit_price"],
    ];
    for (const [input, why] of refused) await expect(w.update({ title: "New name", ...input })).rejects.toThrow(why);
    expect(w.writes()).toEqual([]);
    // A promo code's discount can come off, which is how it's dropped.
    await w.update({ remove_line_ids: [PROMO] });
    expect(w.lines()).toEqual(["Edging", "Mowing"]);
  });

  it("puts the changed lines back when a later step fails", async () => {
    const w = world({ fail: { "DELETE job_line_items": 1 } });
    await expect(w.update({ change_lines: [{ line_id: MOW, unit_price: 55 }], add_lines: [{ service_id: SERVICE }], remove_line_ids: [EDGE] })).rejects.toThrow("The job's lines are as they were.");
    expect(w.lines()).toEqual(["Edging", "Mowing", "SPRING10"]);
    expect(w.find(MOW)).toMatchObject({ unit_price: 45, list_price: 50, member_priced: true });
  });

  it("holds each of them to the Prices area, and taking lines off to what the assistant may delete", async () => {
    const jobsOnly = { level: "areas", areas: ["jobs"] } as unknown as AssistantAccess;
    const prices = { level: "areas", areas: ["jobs", "prices"] } as unknown as AssistantAccess;
    for (const input of [{ add_lines: [{ service_id: SERVICE }] }, { change_lines: [{ line_id: MOW, quantity: 2 }] }, { remove_line_ids: [EDGE] }]) {
      const w = world({ access: jobsOnly });
      await expect(w.update(input)).rejects.toThrow();
      expect(w.sent).toEqual([]);
    }
    // The database refuses its deletes, so it's told before the new lines are on.
    for (const input of [{ lines: [{ name: "Cleanup", unit_price: 200 }] }, { remove_line_ids: [EDGE] }]) {
      const w = world({ access: prices });
      await expect(w.update(input)).rejects.toThrow("add_lines and change_lines still work");
      expect(w.sent).toEqual([]);
    }
    const outside = world({ access: prices });
    await outside.update({ add_lines: [{ service_id: SERVICE }] });
    expect(outside.lines()).toContain("Mulch");
    // Crewtavo's own chat works on the person's sign-in, which the database does let delete.
    const chat = world({ access: prices, inApp: true });
    await chat.update({ remove_line_ids: [EDGE] });
    expect(chat.lines()).toEqual(["Mowing", "SPRING10"]);
  });
});

describe("adding to a job's instructions", () => {
  it("puts it under what's there", async () => {
    const w = world({ instructions: "- Gate code 1234\n" });
    await w.update({ add_to_instructions: "- Dog in the yard" });
    expect(w.job.instructions).toBe("- Gate code 1234\n- Dog in the yard");
    const empty = world();
    await empty.update({ add_to_instructions: "- Dog in the yard" });
    expect(empty.job.instructions).toBe("- Dog in the yard");
  });

  it("doesn't write over what someone changed since it was read, or past the most it holds", async () => {
    const w = world({ instructions: "Old" });
    const changing = w.update({ add_to_instructions: "More" });
    // Someone saves the job between the tool's read and its write.
    const patched = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") Object.assign(w.job, { instructions: "Theirs", updated_at: "2026-12-02T00:00:00Z" });
      return patched(input, init);
    });
    await expect(changing).rejects.toThrow("nothing was saved");
    expect(w.job.instructions).toBe("Theirs");
    const long = world({ instructions: "x".repeat(4990) });
    await expect(long.update({ add_to_instructions: "y".repeat(20) })).rejects.toThrow("5,000 characters");
    await expect(long.update({ add_to_instructions: "y", instructions: "z" })).rejects.toThrow("not both");
    expect(long.writes()).toEqual([]);
  });
});
