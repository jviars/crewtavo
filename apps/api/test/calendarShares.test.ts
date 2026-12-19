/**
 * Sharing the schedule with another business (routes/calendarShares.ts, services/calendarShares.ts):
 * what the calendar link sends, and what it never does. Busy shows when, never what or how many; the
 * work adds each visit's title and town, never the client, the street, notes or prices; one crew's
 * share reads only that crew; and a link that isn't a share's, or any link on the demo, is not found.
 */
import { describe, expect, it } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";
import type { Db } from "../src/lib/supabase";
import { busyBlocks, shareEvents } from "../src/services/calendarShares";

const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
};

const company = { id: "co-1", name: "Oak Gutters", email: null, address: null, timezone: "America/Chicago", settings: {} };
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00Z`).toISOString();

/** Visits as the database holds them, with everything a visit has: the share must pick from it. */
const VISITS = [
  { id: "visit-secret-1", title: "Gutter cleaning", scheduled_on: day(2), starts_at: at(day(2), "14:05"), ends_at: at(day(2), "15:10"), crew_id: "crew-a", client: "Ana Ortiz", notes: "Gate code 4411", total: 845, property: { street: "12 Elm St", city: "Tulsa", region: "OK" } },
  { id: "visit-secret-2", title: "Downspout repair", scheduled_on: day(2), starts_at: at(day(2), "15:00"), ends_at: at(day(2), "16:00"), crew_id: "crew-b", client: "Bo Bell", notes: null, total: 120, property: { street: "9 Oak Ave", city: "Broken Arrow", region: "OK" } },
  { id: "visit-secret-3", title: "Estimate", scheduled_on: day(5), starts_at: null, ends_at: null, crew_id: "crew-a", client: "Cy Cole", notes: null, total: 0, property: null },
  // A time someone booked from a person's booking link: its title names whoever booked.
  { id: "visit-secret-4", kind: "event", title: "Meeting with Jane Doe", scheduled_on: day(3), starts_at: at(day(3), "10:00"), ends_at: at(day(3), "10:30"), crew_id: null, client: null, notes: "jane@example.com", total: 0, property: null },
  // An office task: a note to itself, which can name a client and what it's about.
  { id: "visit-secret-5", kind: "task", title: "Call Mrs. Smith about her invoice", scheduled_on: day(4), starts_at: at(day(4), "09:00"), ends_at: at(day(4), "09:30"), crew_id: null, client: "Mrs. Smith", notes: null, total: 0, property: { street: "4 Pine Ct", city: "Jenks", region: "OK" } },
];

/** A stand-in for the admin client: records what's asked of visits and answers with what was asked for. */
function fakeDb() {
  const asked: Array<{ fields: string; filters: Array<[string, unknown]> }> = [];
  const db = {
    from(table: string) {
      expect(table).toBe("visits");
      const call = { fields: "", filters: [] as Array<[string, unknown]> };
      asked.push(call);
      const query = {
        select(fields: string) { call.fields = fields; return query; },
        eq(column: string, value: unknown) { call.filters.push([column, value]); return query; },
        gte(column: string, value: unknown) { call.filters.push([`${column}>=`, value]); return query; },
        lte(column: string, value: unknown) { call.filters.push([`${column}<=`, value]); return query; },
        not() { return query; },
        order() { return query; },
        range() {
          const first = call.filters.find(([c]) => c === "scheduled_on>=")![1] as string;
          const last = call.filters.find(([c]) => c === "scheduled_on<=")![1] as string;
          const crew = call.filters.find(([c]) => c === "crew_id")?.[1];
          const wanted = call.fields.split(/,\s*/).map((f) => f.replace(/:.*$/, "").replace(/\(.*$/, ""));
          const rows = VISITS.filter((v) => v.scheduled_on >= first && v.scheduled_on <= last && (!crew || v.crew_id === crew)).map((v) => {
            const row: Record<string, unknown> = {};
            for (const f of wanted) row[f] = f === "property" ? (v.property ? { city: v.property.city, region: v.property.region } : null) : v[f as keyof typeof v];
            return row;
          });
          return Promise.resolve({ data: rows, error: null });
        },
      };
      return query;
    },
  };
  return { db: db as unknown as Db, asked };
}

describe("a shared calendar", () => {
  it("shows when the business is busy, never what, for whom or how many", async () => {
    const { db, asked } = fakeDb();
    const { name, events } = await shareEvents(db, { id: "share-1", company_id: "co-1", shows: "busy", crew_id: null }, company);
    expect(name).toBe("Oak Gutters schedule");
    for (const call of asked) expect(call.fields).not.toMatch(/title|propert|client|notes|total/);
    expect(events.map((e) => e.title)).toEqual(["Busy", "Busy", "Busy", "Busy"]);
    // The two visits that overlap are one block, rounded out to the half hour.
    expect(events.find((e) => e.start)).toMatchObject({ start: new Date(at(day(2), "14:00")), end: new Date(at(day(2), "16:00")) });
    expect(events.find((e) => e.date)).toMatchObject({ date: day(5) });
    const text = JSON.stringify(events);
    for (const secret of ["visit-secret", "Gutter", "Ana", "Gate", "Elm St", "Tulsa", "845"]) expect(text).not.toContain(secret);
  });

  it("adds each visit's title and town for the work, never the client, the street, notes or prices", async () => {
    const { db, asked } = fakeDb();
    const { events } = await shareEvents(db, { id: "share-1", company_id: "co-1", shows: "work", crew_id: null }, company);
    for (const call of asked) expect(call.fields).not.toMatch(/client|notes|total|street|address/);
    // The office's own entries (a booked meeting, a task) are only Busy: their titles name someone
    // who booked, or a client and what the office has to do about them.
    expect(events.map((e) => [e.title, e.location])).toEqual([["Gutter cleaning", "Tulsa, OK"], ["Downspout repair", "Broken Arrow, OK"], ["Estimate", null], ["Busy", null], ["Busy", null]]);
    const text = JSON.stringify(events);
    for (const secret of ["visit-secret", "Ana", "Gate", "Elm St", "Oak Ave", "845", "Jane", "Meeting", "Smith", "invoice", "Jenks"]) expect(text).not.toContain(secret);
  });

  it("reads only the crew it was shared for", async () => {
    const { db, asked } = fakeDb();
    const { events } = await shareEvents(db, { id: "share-2", company_id: "co-1", shows: "work", crew_id: "crew-a" }, company);
    for (const call of asked) expect(call.filters).toContainEqual(["crew_id", "crew-a"]);
    for (const call of asked) expect(call.filters).toContainEqual(["company_id", "co-1"]);
    expect(events.map((e) => e.title)).toEqual(["Gutter cleaning", "Estimate"]);
  });

  it("gives the same visit a different ID in each share", async () => {
    const one = await shareEvents(fakeDb().db, { id: "share-1", company_id: "co-1", shows: "work", crew_id: null }, company);
    const two = await shareEvents(fakeDb().db, { id: "share-2", company_id: "co-1", shows: "work", crew_id: null }, company);
    expect(one.events[0]!.uid).not.toBe(two.events[0]!.uid);
  });

  it("runs busy times together, at least half an hour each", () => {
    const t = (hhmm: string) => Date.parse(`2026-12-21T${hhmm}:00Z`);
    expect(busyBlocks([{ start: t("09:10"), end: t("09:15") }, { start: t("09:20"), end: t("10:00") }, { start: t("13:00"), end: t("13:30") }])).toEqual([
      { start: t("09:00"), end: t("10:00") },
      { start: t("13:00"), end: t("13:30") },
    ]);
  });

  it("isn't found from a link that isn't a share's, or on the demo", async () => {
    expect((await app.request("/api/shared-calendar/not-a-code.ics", {}, env)).status).toBe(404);
    expect((await app.request(`/api/shared-calendar/${"a".repeat(43)}.ics`, {}, { ...env, CREWTAVO_DEMO: "1" })).status).toBe(404);
    expect((await app.request("/api/public/calendar-invites/not-a-code", {}, env)).status).toBe(404);
    const post = await app.request(`/api/public/calendar-invites/${"a".repeat(43)}`, { method: "POST", body: JSON.stringify({ url: "https://calendar.example.com/a.ics" }), headers: { "Content-Type": "application/json" } }, { ...env, CREWTAVO_DEMO: "1" });
    expect(post.status).toBe(403);
  });
});
