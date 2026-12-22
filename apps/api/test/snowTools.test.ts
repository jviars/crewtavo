/**
 * Tavo and the Snow app (assistant-tools/snow.ts, services/snow.ts), run for real against a small
 * database and a made-up forecast: what's coming and who goes, scheduling a storm the way its card
 * said or not at all, what a measured depth does to a storm's price, and snow customers added,
 * changed and stopped; who may do each; and the Snow page's own routes, which share the work.
 */
import { LEVEL_PERMISSIONS, type Permission, type Role } from "@crewtavo/core";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb, tomorrow: {} as Record<string, number>, today: {} as Record<string, number>, served: 0, email: true }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<typeof import("../src/lib/supabase")>()),
  adminClient: () => ((world.served += 1), cappedClient(() => world.db)),
  userClient: () => cappedClient(() => world.db, { sub: ME }),
}));
vi.mock("../src/lib/notify", async (original) => ({ ...(await original<typeof import("../src/lib/notify")>()), emailReady: async () => world.email, smsReady: async () => false }));
vi.mock("../src/services/forecast", async (original) => ({
  ...(await original<typeof import("../src/services/forecast")>()),
  forecasterFor: async () => ({ source: "nws" }),
  placeWeathers: async (places: Array<{ lat: number; lng: number }>) => new Map(places.filter((p) => world.tomorrow[p.lat] !== undefined).map((p) => [`${p.lat.toFixed(2)},${p.lng.toFixed(2)}`, { snow_by_day: { [TOMORROW]: world.tomorrow[p.lat] } }])),
  snowToday: async (places: Array<{ lat: number; lng: number }>) => new Map(places.filter((p) => world.today[p.lat] !== undefined).map((p) => [`${p.lat.toFixed(2)},${p.lng.toFixed(2)}`, world.today[p.lat]])),
  placeWeather: async (lat: number) => ({ now: null, snow_by_day: { [TOMORROW]: world.tomorrow[lat] } }),
  winterAlerts: async () => [{ id: "a1", event: "Winter Storm Warning", headline: "h", area: "Montgomery", severity: "Severe", ends: null, description: "long outside words" }],
}));
vi.mock("../src/services/external", async (original) => ({ ...(await original<typeof import("../src/services/external")>()), placeKey: (lat: number, lng: number) => `${lat.toFixed(2)},${lng.toFixed(2)}` }));
const { snowTools } = await import("../src/assistant-tools/snow");
const { app } = await import("../src/app");
const { changeDetails } = await import("../src/services/assistantChat");
installSpanish();

const id = (n: string) => `00000000-0000-4000-8000-0000000000${n}`;
const CO = id("00");
const ME = id("a9");
const [MARCO, SAM, LENA] = [id("a1"), id("a2"), id("a3")];
const [BANK, CHURCH, SHOP, MOW] = [id("b1"), id("b2"), id("b3"), id("b4")];
const [TODAY, TOMORROW] = ["2026-12-22", "2026-12-23"];

let settings: Row;
const ctx = (role: Role = "owner", permissions: readonly Permission[] = LEVEL_PERMISSIONS[role], over: Row = {}) => ({
  db: cappedClient(() => world.db), env: {}, userId: ME, companyId: CO, timezone: "America/New_York", country: "US", role, permissions, access: null, origin: "", assistants: { enabled: true, read_only: false }, ...over,
}) as never;
const without = (permission: Permission) => LEVEL_PERMISSIONS.office.filter((p) => p !== permission);

type Name = keyof typeof snowTools;
const run = (name: Name, given: Row = {}, who = ctx()) => (snowTools[name] as any).run(who, (snowTools[name].input as any).parse(given)) as Promise<Row>;
const card = (name: Name, given: Row = {}, who = ctx()) => (snowTools[name] as any).pin(who, (snowTools[name].input as any).parse(given)) as Promise<Row>;
/** What the OK runs: the call as the card saved it. */
const ok = async (name: Name, given: Row, who = ctx()) => run(name, { ...given, ...(await card(name, given, who)) }, who);

const job = (jid: string, client: string, lat: number | null, over: Row = {}): Row => ({
  id: jid, company_id: CO, number: 10 + Number(jid.slice(-1)), title: "Plowing", status: "active", kind: "recurring", paused_at: null, client_id: `c-${client}`, default_crew_id: "crew1",
  client: { display_name: client, company_name: null }, property: { line1: `${jid.slice(-1)} Main St`, city: "Radford", lat, lng: lat == null ? null : -80 }, crew: { name: "Crew 1" },
  financials: { contract_total: 60 }, lines: [{ quantity: 1, unit_price: 60, discount_billing: null }], ...over,
});
const site = (j: Row, over: Row = {}): Row => ({
  company_id: CO, job_id: j.id, trigger_in: 2, salt_trigger_in: 0.5, repeat_in: 3, clear_by: null, priority: 2, tell_client: false, tiers: [], alerted_on: null, people: [], job: j, "job.status": j.status, ...over,
});
const TIERS = [{ up_to_in: 3, price: 80 }, { up_to_in: 6, price: 110 }, { up_to_in: null, price: 140 }];
const client = (name: string): Row => ({ id: `c-${name}`, company_id: CO, display_name: name, email: `${name}@example.com`, phone: null, sms_opt_out_at: null, status: "active", tags: [], lead_source: null });
const siteRow = (jid: string) => world.db.tables.snow_sites!.find((s) => s.job_id === jid);
const made = () => world.db.rpcs.filter((r) => r.fn === "snow_schedule");
/** A storm in the log, with its visits embedded as the log reads them. */
const storm = (j: Row, day: string, visits: Row[], over: Row = {}): Row => ({ company_id: CO, job_id: j.id, snow_date: day, kind: "plow", forecast_in: 8, actual_in: null, actual_by: null, pushes: visits.length, job: j, visits: visits.map((visit) => ({ visit })), ...over });
const push = (n: number, over: Row = {}): Row => ({ id: `v${n}`, title: `Plowing (push ${n} of 3)`, status: "completed", invoice_id: null, created_at: "2026-12-20T10:00:00Z", ...over });
let prices: Record<string, number | null>;
let jobs: Row[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T15:00:00Z") });
  settings = { snow_app: { enabled: true } };
  prices = {};
  world.served = 0;
  world.email = true;
  world.tomorrow = { 1: 8.2, 2: 1, 3: 0.1 };
  world.today = { 1: 0, 2: 0, 3: 0 };
  jobs = [job(BANK, "Bank", 1), job(CHURCH, "Church", 2), job(SHOP, "Shop", 3), job(MOW, "Church", 2, { title: "Mowing" })];
  world.db = memoryDb({
    companies: [{ id: CO, timezone: "America/New_York", currency: "USD", settings: {}, weather_source: "nws", depot: null }],
    memberships: [{ company_id: CO, user_id: ME, role: "owner", active: true, subcontractor_id: null }, ...[MARCO, LENA].map((user_id) => ({ company_id: CO, user_id, role: "field_crew", active: true, subcontractor_id: null })), { company_id: CO, user_id: SAM, role: "subcontractor", active: true, subcontractor_id: "s1" }],
    subcontractors: [{ id: "s1", company_id: CO, name: "Salt Bros", active: true }],
    profiles: [{ user_id: MARCO, full_name: "Marco" }, { user_id: LENA, full_name: "Lena" }, { user_id: SAM, full_name: "Sam Salt" }],
    jobs,
    snow_sites: [
      site(jobs[0]!, { people: [{ user_id: SAM }], priority: 1, clear_by: "07:00:00", tiers: TIERS, tell_client: true }),
      site(jobs[1]!),
      site(jobs[2]!, { people: [{ user_id: LENA }] }),
      // Another business's, which the queries' own company filter keeps out.
      { ...site(job(id("ff"), "Other", 1)), company_id: "co2" },
    ],
    snow_site_people: [{ company_id: CO, job_id: BANK, user_id: SAM }],
    snow_events: [], snow_visits: [], visits: [], autopay_charges: [],
    snow_availability: [{ company_id: CO, snow_date: TOMORROW, user_id: SAM, can: true }],
    automation_rules: [], clients: ["Bank", "Church", "Shop"].map(client), client_contacts: [],
  });
  world.db.rpc.company_settings = () => settings;
  world.db.rpc.snow_recipients = ({ p_jobs }) => (p_jobs as string[]).flatMap((job_id) => [{ job_id, user_id: MARCO, office: false }, ...(siteRow(job_id)?.people ?? []).map((p: Row) => ({ job_id, user_id: p.user_id, office: false })), { job_id, user_id: ME, office: true }]);
  world.db.rpc.visit_prices = ({ p_visits }) => (p_visits as string[]).map((v) => ({ id: v, price: prices[v] ?? null, price_note: null }));
  world.db.rpc.snow_schedule = ({ p_plan }) => (p_plan as Row[]).reduce((n, p) => n + p.pushes, 0);
});
afterEach(() => vi.useRealTimers());

describe("who may use the Snow tools", () => {
  const each: Array<[Name, Row]> = [["snow_overview", {}], ["schedule_storm", {}], ["save_snowfall", { job_id: BANK, date: TODAY, inches: 5 }], ["save_snow_customer", { job_id: BANK, plow_at: 3 }]];
  it.each(each)("%s is the office's with the schedule, in the look, the card and the change, before anything is read with the server's key", async (name, given) => {
    for (const who of [ctx("estimator"), ctx("crew_lead"), ctx("field_crew"), ctx("office", without("schedule"))]) {
      await expect(run(name, given, who)).rejects.toThrow("Your role in Crewtavo doesn't allow that");
      if (name !== "snow_overview") await expect(card(name, given, who)).rejects.toThrow("Your role in Crewtavo doesn't allow that");
    }
    expect(world.served).toBe(0);
    expect(world.db.rpcs).toEqual([]);
  });

  it.each(each)("%s says where Snow is turned on while it's off", async (name, given) => {
    settings = {};
    await expect(run(name, given)).rejects.toThrow("Apps → Crewtavo - Snow");
  });
});

describe("snow_overview", () => {
  it("says what's coming, who gets plowed and salted and how often, who goes, and what the subs said", async () => {
    const answer = await run("snow_overview");
    expect(answer).toMatchObject({ date: TOMORROW, forecast_from: "US National Weather Service", plow: 1, salt: 1, visits_scheduled: 0, visits_to_schedule: 4, not_called: 1, total: 2, next_offset: null });
    // 8.2 in on a 2 in trigger, again every 3: at 2, 5 and 8.
    expect(answer.customers).toEqual([
      { customer: "Bank, 1 Main St", job_id: BANK, forecast_in: 8.2, needs: "Plow, 3 pushes", status: "to schedule", priority: "first", clear_by: "07:00", crew: "Crew 1", also_on_it: ["Sam Salt (Salt Bros)"] },
      { customer: "Church, 2 Main St", job_id: CHURCH, forecast_in: 1, needs: "Salt run", status: "to schedule", crew: "Crew 1" },
    ]);
    expect(answer.who_goes).toEqual(["Marco, 2 customers", "Sam Salt (Salt Bros), 1 customer · can go"]);
    expect(answer.alerts).toEqual([{ event: "Winter Storm Warning", severity: "Severe", area: "Montgomery", ends: null }]);
  });

  it("counts what's scheduled, by hand too, and lists who can't be checked and where a forecast dropped", async () => {
    world.tomorrow = { 1: 8.2, 3: 0.1 };
    world.db.tables.snow_visits = [{ company_id: CO, job_id: BANK, snow_date: TOMORROW, visit_id: "v1", visit: { status: "scheduled" } }, { company_id: CO, job_id: BANK, snow_date: TOMORROW, visit_id: "v2", visit: { status: "cancelled" } }];
    siteRow(SHOP)!.alerted_on = TOMORROW;
    const answer = await run("snow_overview");
    expect(answer.customers.map((c: Row) => [c.customer, c.needs, c.status])).toEqual([
      ["Bank, 1 Main St", "Plow, 3 pushes", "1 scheduled, 2 more to schedule"],
      ["Church, 2 Main St", "No forecast right now", undefined],
      ["Shop, 3 Main St", "Nothing now: the forecast dropped after its people were told", undefined],
    ]);
    world.db.tables.visits = [{ id: "x", company_id: CO, job_id: CHURCH, scheduled_on: TOMORROW, status: "scheduled" }];
    world.tomorrow = { 2: 1 };
    expect((await run("snow_overview", { customer: "church" })).customers[0]).toMatchObject({ needs: "Salt run", status: "scheduled", plow_at: 2, salt_at: 0.5, again_every: 3, client_is_told: false, storm_prices: [] });
  });

  it("looks at today's own storm, says when the other day has one, and works out a plow list for a depth", async () => {
    world.today = { 1: 4, 2: 0, 3: 0 };
    expect(await run("snow_overview")).toMatchObject({ called_for_today: 1 });
    expect(await run("snow_overview", { day: "today" })).toMatchObject({ date: TODAY, plow: 1, called_for_tomorrow: 2, customers: [{ customer: "Bank, 1 Main St", forecast_in: 4 }] });
    const list = await run("snow_overview", { if_inches: 5 });
    expect(list).toMatchObject({ if_inches: 5, plow: 3, salt: 0, total: 3 });
    expect(list.date).toBeUndefined();
    expect(list.customers[0]).toMatchObject({ needs: "Plow, 2 pushes" });
  });

  it("pages in a fixed order with the true total", async () => {
    const first = await run("snow_overview", { limit: 1 });
    expect([first.customers.length, first.total, first.next_offset]).toEqual([1, 2, 1]);
    const second = await run("snow_overview", { limit: 1, offset: 1 });
    expect([second.customers[0].customer, second.next_offset]).toEqual(["Church, 2 Main St", null]);
  });

  it("adds up a customer's season with what it comes to, and leaves money out for an office role without invoices", async () => {
    prices = { v1: 140, v2: 0 };
    world.db.tables.snow_events = [
      storm(jobs[0]!, "2026-12-20", [push(1), push(2), push(3, { status: "cancelled" })], { actual_in: 7 }),
      storm(jobs[1]!, "2026-12-20", [push(4, { invoice_id: "i1" })], { kind: "salt", forecast_in: 1 }),
      storm(jobs[0]!, "2026-03-01", [push(5)]),
    ];
    const season = (await run("snow_overview", { season: "this", customer: "bank" })).season;
    expect(season).toMatchObject({ from: "2026-07-01", storm_days: 1, plowed: 2, salted: 0, comes_to: 140, not_invoiced_yet: 140, total: 1, customers: [{ customer: "Bank, 1 Main St", storms: 1, snow_in: 7 }] });
    expect(season.storms).toEqual([{ date: "2026-12-20", work: "plow", forecast_in: 8, fell_in: 7, fell_is: "the forecast's estimate", visits: "2 of 2 done", comes_to: 140, invoiced: false, priced_on: expect.stringContaining("save_snowfall") }]);
    // A push with no price of its own bills the job's lines, as on the Season tab.
    expect((await run("snow_overview", { season: "this" })).season).toMatchObject({ comes_to: 200, not_invoiced_yet: 140, plowed: 2, salted: 1, total: 2 });
    expect((await run("snow_overview", { season: "last" })).season).toMatchObject({ from: "2025-07-01", comes_to: 60 });
    const plain = (await run("snow_overview", { season: "this" }, ctx("office", without("invoices")))).season;
    expect(plain).toMatchObject({ plowed: 2, salted: 1, money: expect.stringContaining("doesn't see invoices") });
    expect(JSON.stringify(plain)).not.toMatch(/comes_to|invoiced|140/);
  });
});

describe("schedule_storm", () => {
  it("cards the day, the depth, the visits, who goes and who hears, then schedules just that", async () => {
    world.db.tables.automation_rules = [{ company_id: CO, trigger: "snow.scheduled", enabled: true, conditions: [], actions: [{ type: "send_email" }] }];
    const pinned = await card("schedule_storm");
    expect(pinned).toMatchObject({
      date: TOMORROW,
      visits: 4,
      customers: ["Bank, 1 Main St: 8.2 in, Plow, 3 pushes, 3 visits, storm price $140.00", "Church, 2 Main St: 1 in, Salt run, 1 visit"],
      people_told: ["Crew 1: Marco", "Sam Salt (Salt Bros) · can go"],
      clients_told: ["Bank, 1 Main St: email"],
    });
    expect(made()).toEqual([]);
    const answer = await run("schedule_storm", { ...pinned });
    expect(answer).toMatchObject({ date: TOMORROW, visits_made: 4, clients_told: ["Bank, 1 Main St: email"] });
    expect(made().map((r) => r.args)).toEqual([{ p_company: CO, p_date: TOMORROW, p_plan: [{ job_id: BANK, inches: 8.2, pushes: 3, kind: "plow" }, { job_id: CHURCH, inches: 1, pushes: 1, kind: "salt" }] }]);
  });

  it("shows a person each fact on the card, and not the fingerprint it's checked by", async () => {
    const words = (pinned: Row) => changeDetails(pinned).map(([word]) => word);
    expect(words(await card("schedule_storm"))).toEqual(["Date", "Customers", "Visits", "People told", "Clients told"]);
    expect(words(await card("save_snow_customer", { job_id: BANK, stop: true }))).toEqual(["Customer", "It says now", "Note"]);
  });

  it("counts a booked-visit message for every push, to clients not set to be told of storms too", async () => {
    world.db.tables.automation_rules = ["snow.scheduled", "visit.scheduled"].map((trigger) => ({ company_id: CO, trigger, enabled: true, conditions: [], actions: [{ type: "send_email" }] }));
    expect((await card("schedule_storm")).clients_told).toEqual(["Bank, 1 Main St: email, 4 messages", "Church, 2 Main St: email"]);
    world.email = false;
    expect((await card("schedule_storm")).clients_told).toBe("Nobody: no message of the business's would reach them");
  });

  it("starts a long list with how many, since a card shows only its first fifty", async () => {
    world.db.tables.automation_rules = [{ company_id: CO, trigger: "snow.scheduled", enabled: true, conditions: [], actions: [{ type: "send_email" }] }];
    const many = Array.from({ length: 60 }, (_, n) => job(id(String(n + 10)), `Lot${n}`, 1));
    world.db.tables.snow_sites = many.map((j) => site(j, { tell_client: true }));
    world.db.tables.clients = many.map((_, n) => client(`Lot${n}`));
    const pinned = await card("schedule_storm");
    expect([pinned.customers[0], pinned.customers.length, pinned.clients_told[0], pinned.visits]).toEqual(["60 snow customers", 61, "60 snow customers", 180]);
  });

  it("counts everyone who goes, past the 1,000 rows one answer holds", async () => {
    const crowd = Array.from({ length: 1100 }, (_, n) => ({ job_id: BANK, user_id: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`, office: false }));
    world.db.rpc.snow_recipients = () => crowd;
    const before = (await card("schedule_storm")).seen;
    // The last of them: past the first thousand, a change there still isn't what the card said.
    crowd.pop();
    expect((await card("schedule_storm")).seen).not.toEqual(before);
  });

  it("refuses when the storm, the people or the day changed since the card, and lets a tenth of an inch by", async () => {
    const pinned = await card("schedule_storm");
    world.tomorrow = { 1: 8.3, 2: 1, 3: 0.1 };
    expect(await run("schedule_storm", pinned)).toMatchObject({ visits_made: 4 });
    world.tomorrow = { 1: 4, 2: 1, 3: 0.1 };
    await expect(run("schedule_storm", pinned)).rejects.toThrow("isn't what the card said any more");
    world.tomorrow = { 1: 8.2, 2: 1, 3: 0.1 };
    world.db.tables.snow_availability![0]!.can = false;
    await expect(run("schedule_storm", pinned)).rejects.toThrow("isn't what the card said any more");
    expect((await card("schedule_storm")).warnings).toEqual(["Sam Salt (Salt Bros) said they can't go out."]);
    world.db.tables.snow_availability![0]!.can = true;
    vi.setSystemTime(new Date("2026-12-23T15:00:00Z"));
    world.today = { 1: 8.2, 2: 1, 3: 0.1 };
    await expect(run("schedule_storm", { ...pinned, day: "today" })).resolves.toMatchObject({ date: TOMORROW });
    expect(made()).toHaveLength(2);
    await expect(run("schedule_storm", pinned)).rejects.toThrow();
    expect(made()).toHaveLength(2);
  });

  it("schedules what the forecast calls for, whatever an AI fills in for the pinned facts", async () => {
    await run("schedule_storm", { date: TOMORROW, customers: ["Shop: 20 in"], visits: 40, clients_told: 0 });
    expect(made()[0]!.args.p_plan.map((p: Row) => [p.job_id, p.pushes])).toEqual([[BANK, 3], [CHURCH, 1]]);
    await expect(run("schedule_storm", { seen: [{ version: "made up" }] })).rejects.toThrow("Nothing was scheduled");
    await expect(run("schedule_storm", { date: "2026-12-30" })).rejects.toThrow("nothing was scheduled");
  });

  it("takes only the ones named, says why the others stay, and never another business's", async () => {
    world.db.tables.visits = [{ id: "x", company_id: CO, job_id: CHURCH, scheduled_on: TOMORROW, status: "scheduled" }];
    const pinned = await card("schedule_storm", { job_ids: [BANK, CHURCH, SHOP, id("ff")] });
    expect(pinned.visits).toBe(3);
    expect(pinned.left_out).toEqual(["Church, 2 Main St: Scheduled", "Shop, 3 Main St: 0.1 in forecast against a trigger of 0.5 in", "1 job that isn't a snow customer"]);
    await expect(run("schedule_storm", { job_ids: [id("ff")] })).rejects.toThrow("None of those jobs is a snow customer");
    await expect(card("schedule_storm", { job_ids: [SHOP] })).rejects.toThrow("Nothing to schedule for tomorrow (2026-12-23)");
    expect(made()).toEqual([]);
  });

  it("makes only what's missing when the forecast grew, leaves a paused one, and says when nobody is on it", async () => {
    world.db.tables.snow_visits = [{ company_id: CO, job_id: BANK, snow_date: TOMORROW, visit_id: "v1", visit: { status: "scheduled" } }];
    siteRow(CHURCH)!.job = { ...jobs[1], paused_at: "2026-12-01" };
    world.db.rpc.snow_recipients = () => [];
    expect(await card("schedule_storm")).toMatchObject({ visits: 2, warnings: ["Nobody is assigned to Bank, 1 Main St, so nobody is told to go."] });
    world.tomorrow = {};
    await expect(card("schedule_storm")).rejects.toThrow("The forecast couldn't be loaded");
  });

  it("leaves the price out for a role without invoices, and writes the card in the person's language", async () => {
    expect((await card("schedule_storm", {}, ctx("office", without("invoices")))).customers[0]).toBe("Bank, 1 Main St: 8.2 in, Plow, 3 pushes, 3 visits");
    const spanish = await card("schedule_storm", {}, ctx("owner", undefined, { locale: "es" }));
    expect(spanish.people_told[1]).toBe("Sam Salt (Salt Bros) · puede salir");
    expect(await run("schedule_storm", { ...spanish })).toMatchObject({ visits_made: 4 });
  });
});

describe("save_snowfall", () => {
  const DAY = "2026-12-20";
  const given = { job_id: BANK, date: DAY, inches: 5 };
  const logged = () => world.db.tables.snow_events![0]!;
  beforeEach(() => {
    prices = { v1: 140, v2: 0, v3: 0 };
    world.db.tables.snow_events = [storm(jobs[0]!, DAY, [push(1), push(2), push(3)], { actual_in: 7 })];
  });

  it("cards the old and new depth and what the storm bills before and after, then saves it", async () => {
    expect(await card("save_snowfall", given)).toMatchObject({ customer: "Bank, 1 Main St", inches: 5, inches_before: "7 in, The forecast's estimate", storm_bills: "$140.00 → $110.00, 1 visit changes price" });
    const pinned = await card("save_snowfall", given);
    world.db.rpc.visit_prices = ({ p_visits }) => (p_visits as string[]).map((v) => ({ id: v, price: v === "v1" ? (logged().actual_in === 5 ? 110 : 140) : 0 }));
    expect(await run("save_snowfall", { ...given, ...pinned })).toMatchObject({ inches: 5, storm_bills_before: 140, storm_bills_now: 110, visits_repriced: 1 });
    expect(logged().actual_in).toBe(5);
  });

  it("says so when the storm doesn't come to what the card said", async () => {
    // The stand-in database prices nothing by itself, so it still bills the old amount.
    expect(await run("save_snowfall", given)).toMatchObject({ storm_bills_now: 140, check: expect.stringContaining("expected to come to 110") });
  });

  it("leaves what's on an invoice alone, and says so", async () => {
    world.db.tables.snow_events = [storm(jobs[0]!, DAY, [push(1, { invoice_id: "i1" }), push(2)], { actual_in: 7 })];
    expect(await card("save_snowfall", given)).toMatchObject({ storm_bills: "Nothing changes", left_alone: "1 visit already on an invoice" });
  });

  it("refuses when the depth changed since the card, or the same one is down already", async () => {
    const pinned = await card("save_snowfall", given);
    logged().actual_in = 6.5;
    await expect(run("save_snowfall", { ...given, ...pinned })).rejects.toThrow("Nothing was saved");
    expect(logged().actual_in).toBe(6.5);
    await expect(card("save_snowfall", { ...given, inches: 6.5 })).rejects.toThrow("already down as 6.5 in");
  });

  it("needs a storm in the log that's over, and names the latest when the day is off", async () => {
    await expect(card("save_snowfall", { ...given, date: "2026-12-21" })).rejects.toThrow("Its latest: 2026-12-20.");
    await expect(card("save_snowfall", { ...given, date: TOMORROW })).rejects.toThrow("isn't over");
    await expect(card("save_snowfall", { ...given, job_id: id("ff") })).rejects.toThrow("It has none at all");
  });

  it("keeps amounts from a role without invoices, and prices from an AI that may not change them", async () => {
    const office = ctx("office", without("invoices"));
    const pinned = await card("save_snowfall", given, office);
    expect(pinned.storm_bills).toBe("3 visits not invoiced yet are priced by this depth");
    expect(JSON.stringify(pinned)).not.toContain("$");
    expect(await run("save_snowfall", { ...given, ...pinned }, office)).toMatchObject({ note: expect.stringContaining("doesn't see invoices") });
    logged().actual_in = 7;
    const noMoney = ctx("owner", undefined, { access: { level: "full_no_money", areas: [] } });
    await expect(run("save_snowfall", given, noMoney)).rejects.toThrow("can't change money");
    expect(logged().actual_in).toBe(7);
    // With no storm prices, a depth is only a record.
    siteRow(BANK)!.tiers = [];
    expect(await run("save_snowfall", given, noMoney)).toMatchObject({ inches: 5 });
  });

  it("warns that a waiting card charge follows the new amount, and waits for one being made", async () => {
    const charge = { company_id: CO, job_id: BANK, status: "waiting", invoice_id: null };
    world.db.tables.autopay_charges = [charge];
    expect((await card("save_snowfall", given)).warnings).toEqual(["A card charge is waiting on this job, and it will be for the new amount."]);
    // Someone who doesn't see invoices isn't told how much, but is told.
    const office = ctx("office", without("invoices"));
    const pinned = await card("save_snowfall", given, office);
    expect(pinned.warnings).toEqual(["A card charge is waiting on this job, and it will be for what the storm comes to at this depth."]);
    expect(JSON.stringify(pinned)).not.toContain("$");
    charge.status = "charging";
    for (const who of [ctx(), office]) await expect(card("save_snowfall", given, who)).rejects.toThrow("being charged automatically right now");
    // Nothing done yet, so nothing of it is charged.
    world.db.tables.snow_events = [storm(jobs[0]!, DAY, [push(1, { status: "scheduled" })], { actual_in: 7 })];
    expect(await card("save_snowfall", given, office)).not.toHaveProperty("warnings");
  });
});

describe("save_snow_customer", () => {
  const add = { job_id: MOW, plow_at: 2, salt_at: 0.5, clear_by: "07:00" };

  it("makes a job a snow customer as asked, showing what it starts with", async () => {
    const pinned = await card("save_snow_customer", { ...add, user_ids: [SAM] });
    expect(pinned).toMatchObject({ customer: "Church, 4 Main St", new_snow_customer: true, priority: "normal", tell_client: false });
    expect(pinned.warnings).toBeUndefined();
    expect(await run("save_snow_customer", { ...add, user_ids: [SAM], ...pinned })).toMatchObject({ saved: "added as a snow customer", put_on: ["Sam Salt (Salt Bros)"] });
    expect(siteRow(MOW)).toMatchObject({ company_id: CO, trigger_in: 2, salt_trigger_in: 0.5, clear_by: "07:00:00", priority: 2, tell_client: false });
    expect(world.db.tables.snow_site_people!.filter((p) => p.job_id === MOW)).toEqual([{ company_id: CO, job_id: MOW, user_id: SAM }]);
  });

  it("changes only what's given, with what it said before, and says who comes off", async () => {
    const pinned = await card("save_snow_customer", { job_id: BANK, plow_at: 3, priority: "first", user_ids: [LENA] });
    expect(pinned).toMatchObject({ it_says_now: ["Plow at 2 in", "Sam Salt (Salt Bros)"], people_coming_off: ["Sam Salt (Salt Bros)"] });
    await run("save_snow_customer", { job_id: BANK, plow_at: 3, priority: "first", user_ids: [LENA], ...pinned });
    expect(siteRow(BANK)).toMatchObject({ trigger_in: 3, salt_trigger_in: 0.5, clear_by: "07:00:00", tiers: TIERS, tell_client: true });
    expect(world.db.tables.snow_site_people!.map((p) => p.user_id)).toEqual([LENA]);
    await expect(run("save_snow_customer", { job_id: BANK, plow_at: 3 })).rejects.toThrow("already");
  });

  it("refuses when it was changed since the card", async () => {
    const pinned = await card("save_snow_customer", { job_id: BANK, plow_at: 3 });
    siteRow(BANK)!.clear_by = "05:00:00";
    await expect(run("save_snow_customer", { job_id: BANK, plow_at: 3, ...pinned })).rejects.toThrow("Nothing was saved");
    expect(siteRow(BANK)!.trigger_in).toBe(2);
  });

  it("holds the depths, people and job to the Snow page's rules", async () => {
    const refused: Array<[Row, string]> = [
      [{ job_id: MOW, salt_at: 1 }, "needs plow_at"],
      [{ job_id: BANK, salt_at: 2 }, "Salting starts at less snow"],
      [{ job_id: BANK, plow_at: 0.5 }, "Salting starts at less snow"],
      [{ job_id: BANK, salt_at: 0.25 }, "a tenth of an inch"],
      [{ job_id: BANK, user_ids: [id("ee")] }, "Not on the team"],
      [{ job_id: BANK, storm_prices: [{ price: 1 }, { price: 2 }] }, "Only one storm price"],
      [{ job_id: BANK }, "Say what to change"],
      [{ job_id: BANK, stop: true, plow_at: 3 }, "stop on its own"],
      [{ job_id: MOW, stop: true }, "nothing to stop"],
    ];
    for (const [given, why] of refused) await expect(card("save_snow_customer", given)).rejects.toThrow(why);
    jobs[3]!.status = "completed";
    await expect(card("save_snow_customer", add)).rejects.toThrow("Only an active job");
  });

  it("sets storm prices, or fills them from the business's standard, only where prices may be changed", async () => {
    settings.snow_storm_prices = [{ up_to_in: 3, times: 1 }, { up_to_in: null, times: 1.5 }];
    const pinned = await card("save_snow_customer", { job_id: CHURCH, standard_prices: true });
    expect(pinned).toMatchObject({ storm_prices: [{ up_to_inches: 3, price: 60 }, { up_to_inches: null, price: 90 }], standard_prices: undefined, it_says_now: ["The job's price, each push"] });
    // The standard changes meanwhile: what's saved is what the card said.
    settings.snow_storm_prices = [{ up_to_in: null, times: 9 }];
    await run("save_snow_customer", { job_id: CHURCH, ...pinned });
    expect(siteRow(CHURCH)!.tiers).toEqual([{ up_to_in: 3, price: 60 }, { up_to_in: null, price: 90 }]);
    const noMoney = ctx("owner", undefined, { access: { level: "full_no_money", areas: [] } });
    await expect(run("save_snow_customer", { job_id: CHURCH, storm_prices: [] }, noMoney)).rejects.toThrow("can't change money");
    expect(await run("save_snow_customer", { job_id: CHURCH, plow_at: 4 }, noMoney)).toMatchObject({ saved: "changed" });
  });

  it("warns of storms that schedule themselves, a place it can't check, nobody to send and a message that's off", async () => {
    settings.snow_auto_schedule = true;
    Object.assign(jobs[3]!, { property: { line1: "4 Main St", city: "Radford", lat: null, lng: null }, default_crew_id: null, paused_at: "2026-12-01" });
    expect((await card("save_snow_customer", { ...add, tell_client: true })).warnings).toEqual([
      "Church, 4 Main St has no map location, so its forecast is never checked. Fix the address on the property.",
      "Not checked while the job is paused",
      "Nobody is assigned to Church, 4 Main St, so nobody is told to go.",
      "Storms schedule themselves at this business, so its visits will be made without anyone asking.",
      "The client hears nothing until a snow message is turned on in Automations.",
    ]);
  });

  it("says when the client hears of each visit anyway, since storms schedule themselves and visits booked are told", async () => {
    settings.snow_auto_schedule = true;
    const still = "The client still gets the business's message that a visit is booked, for each storm visit.";
    expect((await card("save_snow_customer", { job_id: BANK, tell_client: false })).warnings ?? []).not.toContain(still);
    world.db.tables.automation_rules = [{ company_id: CO, trigger: "visit.scheduled", enabled: true, conditions: [], actions: [{ type: "send_email" }] }];
    expect((await card("save_snow_customer", { job_id: BANK, tell_client: false })).warnings).toContain(still);
    expect((await card("save_snow_customer", add)).warnings).toContain(still);
    // Not about a change that has nothing to do with it, nor for a client who's told of storms.
    expect((await card("save_snow_customer", { job_id: CHURCH, plow_at: 3 })).warnings).toBeUndefined();
    expect((await card("save_snow_customer", { ...add, tell_client: true })).warnings).not.toContain(still);
    settings.snow_auto_schedule = false;
    expect((await card("save_snow_customer", { job_id: BANK, tell_client: false })).warnings).toBeUndefined();
  });

  it("stops one, naming what goes, and never offers the switch that schedules storms by itself", async () => {
    const pinned = await card("save_snow_customer", { job_id: BANK, stop: true });
    expect(pinned.it_says_now).toEqual(["Plow at 2 in", "salt at 0.5 in", "again every 3 in", "Clear by 7 AM", "First priority", "Customer is told", "Up to 3 in: $80.00, Up to 6 in: $110.00, Anything deeper: $140.00", "Sam Salt (Salt Bros)"]);
    expect(await run("save_snow_customer", { job_id: BANK, stop: true, ...pinned })).toMatchObject({ stopped: true });
    expect(siteRow(BANK)).toBeUndefined();
    expect(Object.keys((snowTools.save_snow_customer.input as any).shape).filter((k) => /auto|itself/.test(k))).toEqual([]);
    expect(snowTools.save_snow_customer.description).toContain("foot of the Snow page's Storm tab");
    // An AI that may only add and change in areas doesn't take one off.
    await expect(run("save_snow_customer", { job_id: CHURCH, stop: true }, ctx("owner", undefined, { access: { level: "areas", areas: ["jobs"] } }))).rejects.toThrow("can't delete");
  });

  it("puts back what it did when a later step fails", async () => {
    const real = cappedClient(() => world.db);
    const failing = { ...real, from: (table: string) => (table === "snow_site_people" ? { ...real.from(table), insert: () => ({ select: async () => ({ data: null, error: { message: "network" } }) }) } : real.from(table)) };
    await expect(run("save_snow_customer", { ...add, user_ids: [SAM] }, ctx("owner", undefined, { db: failing }))).rejects.toThrow("network");
    expect(siteRow(MOW)).toBeUndefined();
    await expect(run("save_snow_customer", { job_id: BANK, plow_at: 5, user_ids: [SAM, LENA] }, ctx("owner", undefined, { db: failing }))).rejects.toThrow("network");
    expect(siteRow(BANK)).toMatchObject({ trigger_in: 2, clear_by: "07:00:00", tiers: TIERS });
  });

  it("says so when a failed step couldn't be put back either", async () => {
    const real = cappedClient(() => world.db);
    const refused = { data: null, error: { message: "network" } };
    const stuck = { delete: () => ({ eq: () => ({ eq: () => ({ select: async () => refused }) }) }) };
    const failing = { ...real, from: (table: string) => (table === "snow_site_people" ? { ...real.from(table), insert: () => ({ select: async () => refused }) } : table === "snow_sites" ? Object.assign(real.from(table), stuck) : real.from(table)) };
    await expect(run("save_snow_customer", { ...add, user_ids: [SAM] }, ctx("owner", undefined, { db: failing }))).rejects.toThrow("Only part of that was saved");
  });
});

describe("the Snow page's routes", () => {
  const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test", APP_URL: "https://ops.example.com", CREWTAVO_SINGLE_COMPANY: "1" };
  const headers = { Authorization: "Bearer token", "X-Company-Id": CO, "Content-Type": "application/json" };
  const schedule = (body: Row) => app.request("/api/snow/schedule", { method: "POST", headers, body: JSON.stringify(body) }, env as never);

  it("give the forecast at each customer, for both days", async () => {
    const res = await app.request("/api/snow/forecast", { headers }, env as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      date: TOMORROW, source: "nws", inches: { [BANK]: 8.2, [CHURCH]: 1, [SHOP]: 0.1 },
      alerts: [{ id: "a1", event: "Winter Storm Warning", headline: "h", area: "Montgomery", severity: "Severe", ends: null, description: "long outside words" }],
      today: { date: TODAY, inches: { [BANK]: 0, [CHURCH]: 0, [SHOP]: 0 } },
    });
  });

  it("give one job's weather, and say when the shop has no place on the map", async () => {
    const weather = (query: string) => app.request(`/api/snow/weather${query}`, { headers }, env as never);
    expect(await (await weather(`?job=${BANK}`)).json()).toEqual({ now: null, snow_by_day: { [TOMORROW]: 8.2 }, tomorrow: TOMORROW, snow_by_tomorrow_in: 8.2 });
    expect((await weather("")).status).toBe(400);
  });

  it("schedule only what the forecast calls for, and nothing when it calls for nobody", async () => {
    siteRow(CHURCH)!.job = { ...jobs[1], paused_at: "2026-12-01" };
    expect(await (await schedule({ job_ids: [BANK, CHURCH, SHOP] })).json()).toEqual({ created: 3, date: TOMORROW });
    expect(made()[0]!.args).toEqual({ p_company: CO, p_date: TOMORROW, p_plan: [{ job_id: BANK, inches: 8.2, pushes: 3, kind: "plow" }] });
    expect(await (await schedule({ job_ids: [BANK], day: "today" })).json()).toEqual({ created: 0, date: TODAY });
    expect(made()).toHaveLength(1);
    world.db.tables.memberships![0]!.role = "field_crew";
    expect((await schedule({ job_ids: [BANK] })).status).toBe(403);
  });
});
