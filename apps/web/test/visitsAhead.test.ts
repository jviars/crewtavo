/**
 * Visits fetched ahead for no signal (visitQueries.fetchVisitAhead): everything a visit's screen
 * reads is on the phone before anyone opens it, a sub's without what isn't theirs, and something
 * that can't be had now is left for the next look, quietly.
 */
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";

const server = { read: [] as string[], fails: new Set<string>() };
const VISIT = { id: "v1", title: "Mow", status: "scheduled", notes: null, misses: [], job: { id: "j1", property_id: "p1" }, property: { id: "p1" } };
const ROWS: Record<string, unknown> = {
  visits: VISIT,
  property_access: [{ gate_code: "4821" }],
  checklist_templates: [{ id: "mow", name: "Mowing", items: [{ key: "gate", label: "Gate latched", type: "check", required: true, sop_page_id: "guide-1" }] }],
  job_checklists: ["mow"],
};
vi.mock("../src/lib/api", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  const answer = (name: string) => {
    server.read.push(name);
    const result = server.fails.has(name) ? { data: null, error: new Error("no signal") } : { data: ROWS[name] ?? [], error: null };
    const q: Record<string, unknown> = { then: (resolve: (r: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(result).then(resolve, reject) };
    return new Proxy(q, { get: (target, key) => (key === "then" ? target.then : () => proxy(q)) });
  };
  const proxy = (q: Record<string, unknown>): unknown => new Proxy(q, { get: (target, key) => (key === "then" ? target.then : () => proxy(q)) });
  return { ...actual, supabase: () => ({ from: answer, rpc: answer }) };
});

const { checklistsKey, fetchVisitAhead } = await import("../src/features/field/visitQueries");
const session = (role: string) => ({ role, company: { id: "c1" }, subcontractor: null }) as never;
let qc: QueryClient;
const has = (...key: unknown[]) => qc.getQueryCache().findAll({ queryKey: key }).some((q) => q.state.data !== undefined);

beforeEach(() => {
  qc = new QueryClient();
  server.read = [];
  server.fails.clear();
});

it("has the visit, how to get in, its scope and materials, and its checklists with their guides", async () => {
  await fetchVisitAhead(qc, session("field_crew"), "v1");
  expect(has("field-visit", "v1")).toBe(true);
  expect(qc.getQueryData(["field-visit", "v1", "access"])).toEqual({ gate_code: "4821" });
  expect(qc.getQueryData(checklistsKey("v1"))).toMatchObject({ matched: ["mow"], templates: [{ id: "mow" }] });
  for (const what of ["plans", "membership", "autopay"]) expect(has("field-visit", "v1", what), what).toBe(true);
  expect(has("job", "j1", "materials")).toBe(true);
  expect(server.read).toContain("sop_pages");
});

it("doesn't ask again for what it just fetched", async () => {
  await fetchVisitAhead(qc, session("field_crew"), "v1");
  const asked = server.read.length;
  await fetchVisitAhead(qc, session("field_crew"), "v1");
  expect(server.read).toHaveLength(asked);
});

it("asks for nothing about the client's billing, plans, materials or the business's guides for a sub", async () => {
  await fetchVisitAhead(qc, session("subcontractor"), "v1");
  expect(server.read).toContain("visit_contact");
  for (const not of ["visit_autopay", "visit_membership", "job_materials", "sop_pages"]) expect(server.read, not).not.toContain(not);
});

it("keeps what it could get when something fails, and tries that again next time", async () => {
  server.fails.add("property_access");
  await fetchVisitAhead(qc, session("field_crew"), "v1");
  expect(has("field-visit", "v1", "access")).toBe(false);
  expect(has("checklist", "v1")).toBe(true);
  server.fails.clear();
  await fetchVisitAhead(qc, session("field_crew"), "v1");
  expect(has("field-visit", "v1", "access")).toBe(true);
});

it("stops at a visit that can't be read, without an error", async () => {
  server.fails.add("visits");
  await expect(fetchVisitAhead(qc, session("field_crew"), "v1")).resolves.toBeUndefined();
  expect(server.read).toEqual(["visits"]);
});
