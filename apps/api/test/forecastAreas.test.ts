/**
 * get_forecast over a busy week (assistant-tools/weather.ts): stops near each other share one look,
 * so a few looks cover the week, and when there are still too many places each day gets some of them
 * rather than the first day taking them all. (getForecast.test.ts has the rest of the tool.)
 */
import type { PlaceWeather } from "@crewtavo/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cappedClient } from "./fixtures/cappedDb";
import { memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb, looks: 0 }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => cappedClient(() => world.db) }));
vi.mock("../src/services/forecast", async (original) => ({
  ...(await original<typeof import("../src/services/forecast")>()),
  placeWeathers: async (places: Array<{ lat: number; lng: number }>) => {
    world.looks = places.length;
    const days = Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-${21 + i}`, sky: "clear", temp_min_f: 30, temp_max_f: 45, snow_in: 0, rain_chance_pct: 10, wind_max_mph: 5, gust_max_mph: 9 }));
    return new Map(places.map((p) => [`${p.lat.toFixed(2)},${p.lng.toFixed(2)}`, { days, hours: [] } as unknown as PlaceWeather]));
  },
}));
const { forecastTools } = await import("../src/assistant-tools/weather");

const WEEK = Array.from({ length: 7 }, (_, i) => `2026-12-${21 + i}`);
const visit = (id: string, on: string, lat: number, lng: number): Row => ({ id, company_id: "co1", title: id, scheduled_on: on, starts_at: null, ends_at: null, status: "scheduled", property: { line1: `${id} St`, city: "Roanoke", lat, lng } });
const ask = (input: Row = { from: WEEK[0], to: WEEK[6] }) =>
  forecastTools.get_forecast.run({ env: {}, db: cappedClient(() => world.db), companyId: "co1", timezone: "America/New_York" } as never, input) as Promise<Row>;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-21T15:00:00Z"), toFake: ["Date"] });
  world.db = memoryDb({ companies: [{ id: "co1", weather_source: "nws", depot: null }] });
});
afterEach(() => void vi.useRealTimers());

describe("get_forecast over a week of stops", () => {
  it("covers every day with one look at a neighborhood, however many addresses it has", async () => {
    // Forty lawns a day around town, each at its own address within a couple of miles.
    world.db.tables.visits = WEEK.flatMap((on, d) => Array.from({ length: 40 }, (_, i) => visit(`d${d}-${String(i).padStart(2, "0")}`, on, 37.27 + (i % 8) / 400, -79.94 + Math.floor(i / 8) / 400)));
    const found = await ask();
    expect(world.looks).toBe(1);
    expect(found.not_looked_at).toBeUndefined();
    expect(found.places).toHaveLength(1);
    expect(found.places[0]).toMatchObject({ where: "d0-00 St, Roanoke and 279 more addresses nearby", more_visits: 255 });
    expect(found.places[0].visits[1]).toMatchObject({ title: "d0-01", address: "d0-01 St, Roanoke" });
    expect(found.places[0].forecast.map((d: Row) => d.date)).toEqual(WEEK);
  });

  it("gives every day some of its looks when there are too many places, and says how much it left out", async () => {
    // Twelve towns far apart on the first day, and one on each day after.
    world.db.tables.visits = [
      ...Array.from({ length: 12 }, (_, i) => visit(`first-${String(i).padStart(2, "0")}`, WEEK[0]!, 30 + i, -79)),
      ...WEEK.slice(1).map((on, i) => visit(`later-${i}`, on, 30 + i, -90)),
    ];
    const found = await ask();
    expect(world.looks).toBe(8);
    const days = new Set(found.places.flatMap((p: Row) => p.visits.map((v: Row) => v.date)));
    expect([...days].sort()).toEqual(WEEK);
    expect(found.not_looked_at).toBe("10 visits in 10 more places on those days: ask for fewer days to see them");
  });
});
