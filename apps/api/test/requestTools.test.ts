/**
 * Requests and plans through Tavo (assistant-tools/requests.ts, and list_requests and create_request
 * in records.ts). A request says who follows up with a client, so what matters is that it's given
 * only to someone who can take it, that it's archived only while it stands where it was read, and
 * that a list says when there's more. Plans show their price only to those who see it on screen.
 */
import { LEVEL_PERMISSIONS, type Role } from "@crewtavo/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordTools } from "../src/assistant-tools/records";
import { requestTools } from "../src/assistant-tools/requests";
import type { ToolContext } from "../src/assistant-tools/tool";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const REQUEST = id(1);
const [MILLER, OTHER] = [id(11), id(12)];
const [OAK, ELSEWHERE] = [id(21), id(22)];
const [DANA, SAM, RAY, GONE] = [id(31), id(32), id(33), id(34)];

let db: MemoryDb;
const ctx = (role: Role = "owner", permissions: readonly string[] = LEVEL_PERMISSIONS[role], userId = DANA) =>
  ({ db: cappedClient(() => db), env: {}, userId, companyId: "c1", timezone: "America/New_York", role, permissions, access: null, origin: "", assistants: { enabled: true, read_only: false } }) as unknown as ToolContext;
const run = (name: "update_request" | "list_memberships" | "list_requests" | "create_request", args: Row, as = ctx()) => {
  const tool = name === "update_request" || name === "list_memberships" ? requestTools[name] : recordTools[name];
  return tool.run(as, tool.input.parse(args) as never) as Promise<any>;
};
const request = () => db.tables.requests![0]!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T15:00:00Z") });
  db = memoryDb(
    {
      requests: [{ id: REQUEST, company_id: "c1", number: 7, title: "Spring cleanup", details: "Front beds", status: "new", client_id: MILLER, property_id: null, assigned_to: null, source: "web_form", created_at: "2026-12-18T12:00:00Z" }],
      properties: [{ id: OAK, company_id: "c1", client_id: MILLER, line1: "12 Oak St" }, { id: ELSEWHERE, company_id: "c1", client_id: OTHER, line1: "9 Elm St" }],
      memberships: [
        { company_id: "c1", user_id: DANA, role: "owner", active: true },
        { company_id: "c1", user_id: SAM, role: "estimator", active: true },
        { company_id: "c1", user_id: RAY, role: "crew_lead", active: true },
        { company_id: "c1", user_id: GONE, role: "office", active: false },
      ],
      profiles: [{ user_id: DANA, full_name: "Dana" }, { user_id: SAM, full_name: "Sam" }, { user_id: RAY, full_name: "Ray" }],
    },
    {},
    { requests: { id: id(2), number: 8, status: "new", assigned_to: null } },
  );
});
afterEach(() => vi.useRealTimers());

describe("update_request", () => {
  it("gives a request to someone, says they're told, and changes only what it was sent", async () => {
    expect(await run("update_request", { request_id: REQUEST, assignee_id: SAM, property_id: OAK })).toEqual({
      saved: true, id: REQUEST, number: 7, title: "Spring cleanup", status: "new", company_id: "c1", details: "Front beds", client_id: MILLER, property_id: OAK, source: "web_form", created_at: "2026-12-18T12:00:00Z",
      assigned_to: "Sam", note: "Sam is told in Crewtavo that it's theirs.",
    });
    expect(request()).toMatchObject({ assigned_to: SAM, property_id: OAK, title: "Spring cleanup", details: "Front beds", status: "new" });
    // Already theirs: nobody is told twice. And nobody is told of what they took themselves.
    expect((await run("update_request", { request_id: REQUEST, title: "Spring and fall cleanup" })).note).toBeUndefined();
    expect((await run("update_request", { request_id: REQUEST, assignee_id: DANA })).note).toBeUndefined();
    expect(await run("update_request", { request_id: REQUEST, unassign: true })).toMatchObject({ assigned_to: null });
    expect(request().assigned_to).toBeNull();
  });

  it("gives it only to someone on the team who sells, and puts it only at one of its client's own properties", async () => {
    await expect(run("update_request", { request_id: REQUEST, assignee_id: RAY })).rejects.toThrow("can only go to an owner, admin, office person or estimator");
    await expect(run("update_request", { request_id: REQUEST, assignee_id: GONE })).rejects.toThrow("That person not found");
    await expect(run("update_request", { request_id: REQUEST, assignee_id: SAM, unassign: true })).rejects.toThrow("not both");
    await expect(run("update_request", { request_id: REQUEST, title: "New", property_id: ELSEWHERE })).rejects.toThrow("another client's");
    await expect(run("update_request", { request_id: REQUEST })).rejects.toThrow("Nothing to change");
    expect(request()).toMatchObject({ assigned_to: null, property_id: null, title: "Spring cleanup" });
    // Whoever has it keeps it, though they've changed role since.
    request().assigned_to = RAY;
    await run("update_request", { request_id: REQUEST, assignee_id: RAY, title: "Cleanup" });
    expect(request()).toMatchObject({ assigned_to: RAY, title: "Cleanup" });
  });

  it("archives it only while it stands where it was read, and takes only the steps its page offers", async () => {
    await expect(run("update_request", { request_id: REQUEST, status: "archived" })).rejects.toThrow("status_was");
    await expect(run("update_request", { request_id: REQUEST, status: "archived", status_was: "assessment_scheduled" })).rejects.toThrow("This request is new now, not assessment scheduled");
    await expect(run("update_request", { request_id: REQUEST, status: "assessment_complete", status_was: "new" })).rejects.toThrow("estimate visit booked");
    expect(await run("update_request", { request_id: REQUEST, status: "archived", status_was: "new" })).toMatchObject({ saved: true, status: "archived" });
    await expect(run("update_request", { request_id: REQUEST, status: "archived", status_was: "archived" })).rejects.toThrow("archived already");
    expect(await run("update_request", { request_id: REQUEST, status: "new", status_was: "archived" })).toMatchObject({ status: "new" });
    request().status = "converted";
    await expect(run("update_request", { request_id: REQUEST, status: "new", status_was: "converted" })).rejects.toThrow("Only an archived request can be reopened");
    request().status = "assessment_scheduled";
    expect(await run("update_request", { request_id: REQUEST, status: "assessment_complete", status_was: "assessment_scheduled" })).toMatchObject({ status: "assessment_complete" });
  });

  it("leaves it alone when a quote goes out between the check and the save", async () => {
    const as = ctx();
    const from = as.db.from.bind(as.db);
    as.db.from = ((table: "requests") => {
      const query = from(table) as Row;
      const update = query.update;
      query.update = (patch: Row) => ((request().status = "quoted"), update(patch));
      return query;
    }) as never;
    await expect(run("update_request", { request_id: REQUEST, status: "archived", status_was: "new" }, as)).rejects.toThrow("changed just now");
    expect(request().status).toBe("quoted");
  });

  it("is refused before a card is made, and to anyone its page refuses", async () => {
    const pin = (args: Row, as = ctx()) => requestTools.update_request.pin!(as, requestTools.update_request.input.parse(args));
    expect(await pin({ request_id: REQUEST, status: "archived", status_was: "new" })).toEqual({});
    await expect(pin({ request_id: REQUEST, assignee_id: RAY })).rejects.toThrow("can only go to");
    const change = { request_id: REQUEST, title: "Mine" };
    for (const as of [ctx("field_crew"), ctx("crew_lead"), ctx("estimator", []), ctx("office", [])]) await expect(run("update_request", change, as)).rejects.toThrow("Your role in Crewtavo doesn't allow that");
    expect(request().title).toBe("Spring cleanup");
    expect(await run("update_request", change, ctx("estimator"))).toMatchObject({ title: "Mine" });
  });
});

describe("create_request", () => {
  it("logs it for a property, gives it to someone and keeps how it came in", async () => {
    expect(await run("create_request", { client_id: MILLER, title: "Hedge trim", property_id: OAK, assignee_id: SAM, came_in_by: "phone" })).toMatchObject({ number: 8, assigned_to: "Sam", note: "Sam is told in Crewtavo that it's theirs." });
    expect(db.tables.requests![1]).toMatchObject({ client_id: MILLER, property_id: OAK, assigned_to: SAM, source: "phone" });
    await run("create_request", { client_id: MILLER, title: "Hedge trim", came_in_by: "in person" });
    expect(db.tables.requests![2]!.source).toBe("manual");
    // The way it was called before.
    const answer = await run("create_request", { client_id: MILLER, title: "Hedge trim", details: "Tall" });
    expect(Object.keys(answer)).not.toContain("assigned_to");
    expect(db.tables.requests![3]).toMatchObject({ details: "Tall", source: "assistant", assigned_to: null });
    expect(Object.keys(db.tables.requests![3]!)).not.toContain("property_id");
  });

  it("logs nothing when the property is another client's or the person can't take it", async () => {
    await expect(run("create_request", { client_id: MILLER, title: "Hedge trim", property_id: ELSEWHERE })).rejects.toThrow("another client's");
    await expect(run("create_request", { client_id: MILLER, title: "Hedge trim", assignee_id: RAY })).rejects.toThrow("can only go to");
    expect(db.tables.requests).toHaveLength(1);
  });
});

describe("list_requests", () => {
  const more = (n: number, fields: Row = {}) => ({ ...request(), id: id(100 + n), number: 100 + n, created_at: `2026-12-${String(n).padStart(2, "0")}T12:00:00Z`, ...fields });

  it("answers an old call with the plain list it always did, with who has each and how long it has waited", async () => {
    db.tables.requests!.push(more(1, { status: "quoted", assigned_to: SAM }));
    const list = await run("list_requests", {});
    expect(list.map((r: Row) => [r.number, r.assigned_to, r.days_waiting])).toEqual([[7, null, 4], [101, "Sam", undefined]]);
    expect(await run("list_requests", { status: "quoted", limit: 5 })).toHaveLength(1);
  });

  it("says when there's more, and pages through all of it", async () => {
    for (let n = 1; n <= 9; n++) db.tables.requests!.push(more(n));
    const first = await run("list_requests", { limit: 4 });
    expect(first).toMatchObject({ total: 10, next_offset: 4 });
    const second = await run("list_requests", { limit: 4, offset: 4 });
    const last = await run("list_requests", { limit: 4, offset: 8 });
    expect(last).toMatchObject({ total: 10, next_offset: null });
    expect(new Set([...first.requests, ...second.requests, ...last.requests].map((r: Row) => r.id)).size).toBe(10);
  });

  it("finds the open ones, those nobody has, someone's, and those who asked for a time", async () => {
    db.tables.requests!.push(
      more(1, { status: "assessment_scheduled", assigned_to: SAM }),
      more(2, { status: "archived" }),
      more(3, { asked_starts_at: "2026-12-23T14:00:00Z", asked_ends_at: "2026-12-23T15:00:00Z" }),
      // Booked since: that time has been answered.
      more(4, { status: "assessment_scheduled", assigned_to: SAM, asked_starts_at: "2026-12-24T14:00:00Z" }),
    );
    const numbers = async (args: Row) => (await run("list_requests", args)).requests.map((r: Row) => r.number);
    expect(await numbers({ status: "open" })).toEqual([7, 104, 103, 101]);
    expect(await numbers({ status: "open", oldest_first: true })).toEqual([101, 103, 104, 7]);
    expect(await numbers({ status: "open", unassigned: true })).toEqual([7, 103]);
    expect(await numbers({ assignee_id: SAM })).toEqual([104, 101]);
    expect(await numbers({ client_id: OTHER })).toEqual([]);
    const asked = await run("list_requests", { asked_time: true });
    // In the business's own time zone.
    expect(asked.requests).toMatchObject([{ number: 103, asked_for: "2026-12-23 09:00 to 10:00" }]);
  });
});

describe("list_memberships", () => {
  const plan = (n: number, fields: Row = {}): Row => ({
    id: id(200 + n), company_id: "c1", status: "active", term_starts_on: "2026-01-15", term_ends_on: "2027-01-14", renews: true, price: 480, billing: "term", client_cancelled_at: null, ended_on: null, job_id: null,
    client_id: MILLER, plan: { name: "Gold" }, client: { id: MILLER, display_name: "Miller", phone: "555-0100" }, property: { line1: "12 Oak St" }, ...fields,
  });
  const usage = (n: number, included: number, used: number, scheduled = 0) => ({ membership_id: id(200 + n), included, used, scheduled, next_visit: scheduled ? "2026-12-29" : null });
  beforeEach(() => {
    db.tables.client_memberships = [
      plan(1),
      plan(2, { term_ends_on: "2026-12-31", renews: false, client_cancelled_at: "2026-11-01T00:00:00Z", client_id: OTHER, client: { id: OTHER, display_name: "Other", phone: null } }),
      plan(3, { term_ends_on: "2027-06-30", plan: { name: "Discount only" } }),
      plan(4, { status: "cancelled", ended_on: "2026-10-01", term_ends_on: "2026-11-30" }),
    ];
    db.tables.client_membership_usage = [usage(1, 6, 6), usage(2, 6, 4, 1), usage(3, 0, 2)];
  });

  it("says who is on a plan, what's used and left, and whether it renews or ends", async () => {
    const all = await run("list_memberships", {});
    expect(all).toMatchObject({ total: 3, by_plan: { Gold: 2, "Discount only": 1 }, next_offset: null });
    expect(all.members).toMatchObject([
      { client: { name: "Other" }, ends: "2026-12-31", not_renewing: "The client chose not to renew", visits: { included: 6, done: 4, left: 2, scheduled: 1, next: "2026-12-29" } },
      { client: { name: "Miller", phone: "555-0100" }, plan: "Gold", renews: "2027-01-15", visits: { included: 6, done: 6, left: 0 }, price: 480, billed: "each term" },
      { plan: "Discount only", renews: "2027-07-01", visits: { scheduled: 0, next: null } },
    ]);
    expect(all.note).toBeUndefined();
  });

  it("answers who has used up their visits, who renews next month, who won't, and who has left", async () => {
    const ids = async (args: Row) => (await run("list_memberships", args)).members.map((m: Row) => m.id);
    // A plan with no visits of its own has none to use up.
    expect(await ids({ visits_used_up: true })).toEqual([id(201)]);
    expect(await ids({ renews_from: "2027-01-01", renews_to: "2027-01-31", renewing: true })).toEqual([id(201)]);
    // The day after its last is the first of January, so it's between those days, but it isn't renewing.
    expect(await ids({ renews_from: "2027-01-01", renews_to: "2027-01-31" })).toEqual([id(202), id(201)]);
    expect(await ids({ renewing: false })).toEqual([id(202)]);
    expect((await run("list_memberships", { status: "ended" })).members).toMatchObject([{ id: id(204), ended: "2026-10-01" }]);
    expect(await run("list_memberships", { limit: 2 })).toMatchObject({ total: 3, next_offset: 2 });
    expect(await ids({ limit: 2, offset: 2 })).toEqual([id(203)]);
    expect(requestTools.list_memberships.input.safeParse({ renews_to: "2027-02-30" }).success).toBe(false);
  });

  it("keeps the price for the office with invoices, and the rest for those who sell", async () => {
    for (const as of [ctx("estimator"), ctx("office", ["sales"])]) {
      const seen = await run("list_memberships", {}, as);
      expect(seen.total).toBe(3);
      expect(JSON.stringify(seen.members)).not.toMatch(/price|480/);
      expect(seen.note).toMatch(/Prices are left out/);
    }
    for (const as of [ctx("field_crew"), ctx("crew_lead"), ctx("estimator", [])]) await expect(run("list_memberships", {}, as)).rejects.toThrow("Your role in Crewtavo doesn't allow that");
  });
});
