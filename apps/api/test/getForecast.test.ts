/**
 * Tavo's get_forecast: the forecast where each day's visits are and at the shop, from the source the
 * business chose, one look at each place however many visits are there; and in words why there's none.
 * The Weather Service and Open-Meteo are a stand-in (services/forecast.ts has its own tests).
 */
import type { PlaceWeather } from "@crewtavo/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryClient, memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb, asked: [] as unknown[][], down: false }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => memoryClient(() => world.db) }));
vi.mock("../src/services/forecast", async (original) => ({
  ...(await original<typeof import("../src/services/forecast")>()),
  placeWeathers: async (places: Array<{ lat: number; lng: number }>, forecaster: { source: string }) => {
    world.asked.push([forecaster.source, ...places.map((p) => `${p.lat},${p.lng}`)]);
    const day = (date: string) => ({ date, sky: "rain", temp_min_f: 33, temp_max_f: 48, snow_in: 0, rain_chance_pct: 70, wind_max_mph: 9, gust_max_mph: 15 });
    const hour = (time: string) => ({ time, night: false, temp_f: 40, sky: "partly_cloudy", snow_in: 0, rain_chance_pct: 20, wind_mph: 5, gust_mph: 8 });
    const weather = { days: ["2026-12-21", "2026-12-22", "2026-12-23"].map(day), hours: ["2026-12-22T05:00", "2026-12-22T07:00", "2026-12-22T19:00", "2026-12-22T20:00"].map(hour) } as unknown as PlaceWeather;
    return new Map(world.down ? [] : places.map((p) => [`${p.lat.toFixed(2)},${p.lng.toFixed(2)}`, weather]));
  },
}));
const { forecastTools } = await import("../src/assistant-tools/weather");

const visit = (id: string, on: string, property: Row | null, over: Row = {}): Row => ({ id, company_id: "co1", title: `Visit ${id}`, scheduled_on: on, starts_at: `${on}T12:00:00Z`, ends_at: null, status: "scheduled", property, ...over });
const YARD = { line1: "1 Yard Rd", city: "Rocky Mount", lat: 37.0, lng: -79.89 };
const LOT = { line1: "9 Lot St", city: "Roanoke", lat: 37.27, lng: -79.94 };
const ask = (input: Row, shop = true) => {
  world.db.tables.companies = [{ id: "co1", weather_source: "nws", depot: shop ? { lat: 37.1, lng: -79.8 } : null }];
  return forecastTools.get_forecast.run({ env: {}, db: memoryClient(() => world.db), companyId: "co1", timezone: "America/New_York" } as never, input) as Promise<Record<string, any>>;
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-21T15:00:00Z"), toFake: ["Date"] });
  world.db = memoryDb({ visits: [visit("a", "2026-12-22", YARD), visit("b", "2026-12-22", YARD), visit("c", "2026-12-22", LOT), visit("d", "2026-12-22", null), visit("e", "2026-12-23", LOT), visit("f", "2026-12-22", LOT, { status: "cancelled" })] });
  world.asked = [];
  world.down = false;
  return () => void vi.useRealTimers();
});

describe("get_forecast", () => {
  it("looks once at each place with work on the day, and at the shop, by the business's own source", async () => {
    const found = await ask({ from: "2026-12-22" });
    expect(world.asked).toEqual([["nws", "37,-79.89", "37.27,-79.94", "37.1,-79.8"]]);
    expect(found.places.map((p: Row) => [p.where, p.visits.map((v: Row) => v.title)])).toEqual([["1 Yard Rd, Rocky Mount", ["Visit a", "Visit b"]], ["9 Lot St, Roanoke", ["Visit c"]]]);
    expect(found.places[0].visits[0]).toMatchObject({ date: "2026-12-22", start: "07:00", end: null });
    expect(found.places[0].forecast).toEqual([{ date: "2026-12-22", sky: "rain", low_f: 33, high_f: 48, rain_chance_pct: 70, wind_mph: 9, gust_mph: 15, hours: ["07:00 40°F partly cloudy, rain 20%, wind 5 mph", "19:00 40°F partly cloudy, rain 20%, wind 5 mph"] }]);
    expect(found.shop).toHaveLength(1);
    expect(found.no_place_on_the_map).toEqual(["Visit d"]);
  });

  it("goes by today when no day is given, or one that has passed", async () => {
    for (const input of [{}, { from: "2026-12-01", to: "2026-12-01" }]) {
      const found = await ask(input);
      expect(found.places).toEqual([]);
      expect(found.shop.map((d: Row) => d.date)).toEqual(["2026-12-21"]);
    }
  });

  it("says why there's none: too far ahead, nowhere to look, or the source is down", async () => {
    await expect(ask({ from: "2027-01-15" })).rejects.toThrow(/that far ahead/);
    await expect(ask({}, false)).rejects.toThrow(/no address/);
    world.down = true;
    await expect(ask({ from: "2026-12-22" })).rejects.toThrow(/couldn't be loaded/);
  });
});
