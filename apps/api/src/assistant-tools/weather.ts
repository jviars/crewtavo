/**
 * Weather rules (Settings → Weather rules): the work that needs good weather, and how good. Saved
 * all at once with set_weather_rules, which checks them, as a change to the schedule: they warn
 * about visits, and change no price (the price list is money, which they aren't).
 */
import { addDays, localDate, localTime, namedWeatherRules, PAVING_WORK_IDS, weatherRuleSummary, type PlaceWeather, type WeatherRule } from "@crewtavo/core";
import { z } from "zod";
import { adminClient } from "../lib/supabase";
import { placeKey } from "../services/external";
import { forecasterFor, placeWeathers } from "../services/forecast";
import { companyArg, friendly, one, rows, tool } from "./tool";

const rule = z.object({
  service_id: z.uuid().optional().describe("The price list item's id (from list_services): visits for jobs with it are checked. Better than applies_to: it keeps working when the item is renamed."),
  applies_to: z.string().trim().max(200).optional().describe("A price list item's name, when there's no service_id. Both left out: every job."),
  work: z.enum(PAVING_WORK_IDS).optional().describe("Instead of a price list item: a kind of work on jobs priced with the paving calculator, which have no price list item (a paving business usually wants its asphalt and sealcoat rules both ways, as two rules)."),
  max_rain_pct: z.number().min(0).max(100).optional().describe("Most chance of rain, in percent."),
  min_temp_f: z.number().min(-40).max(130).optional().describe("Lowest temperature (the day's low), °F."),
  max_temp_f: z.number().min(-40).max(130).optional().describe("Highest temperature (the day's high), °F."),
  max_wind_mph: z.number().min(0).max(100).optional().describe("Most wind, mph."),
  requires_dry_hours: z.number().int().min(1).max(168).optional().describe("Hours that have to stay dry after, the visit day included: likely rain (50% or more) during them is a warning."),
});

export const weatherTools = {
  list_weather_rules: tool({
    description:
      "The company's weather rules, each with a one-line summary. Visits in the next few days for jobs with a rule's work get a weather warning when the forecast breaks it; nothing is moved by itself.",
    input: z.object({ ...companyArg }),
    run: async (ctx) => {
      const [c, services] = await Promise.all([
        // With the server's key: the browser's role doesn't read the settings (lib/companySettings.ts).
        one(adminClient(ctx.env).from("companies").select("settings").eq("id", ctx.companyId).maybeSingle(), "The company"),
        ctx.db.from("services").select("id, name").eq("company_id", ctx.companyId),
      ]);
      const list = (c.settings as { weather_rules?: unknown } | null)?.weather_rules;
      const rules = Array.isArray(list) ? (list.filter((r) => r && typeof r === "object") as WeatherRule[]) : [];
      // Each item called what it's called now, since it may have been renamed since.
      return namedWeatherRules(rules, new Map((services.data ?? []).map((s) => [s.id, s.name]))).map((r) => ({ ...r, summary: weatherRuleSummary(r) }));
    },
  }),
  set_weather_rules: tool({
    description:
      "Replace the company's weather rules with this list (read them first with list_weather_rules and send the whole list, changed). Each needs at least one limit. [] removes them all.",
    input: z.object({ rules: z.array(rule).max(50), ...companyArg }),
    area: "schedule",
    run: async (ctx, a) => {
      const { data, error } = await ctx.db.rpc("set_weather_rules", { p_company: ctx.companyId, p_rules: a.rules as never });
      if (error) throw new Error(friendly(error.message));
      return { saved: (data as WeatherRule[]).map(weatherRuleSummary) };
    },
  }),
};

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
/** How far ahead every source has a forecast for, and how many places one look asks about. */
const DAYS_AHEAD = 7;
const PLACES_MOST = 8;
/** The hours of the day given one by one, for the days near enough to have them: when crews are out. */
const WORK_HOURS = [6, 19] as const;

/** A place's forecast for these dates, in numbers: each day, with its working hours where the forecast goes hour by hour. */
function daysOf(weather: PlaceWeather, from: string, to: string) {
  return weather.days
    .filter((d) => d.date >= from && d.date <= to)
    .map((d) => {
      const hours = weather.hours.filter((h) => h.time.startsWith(d.date) && Number(h.time.slice(11, 13)) >= WORK_HOURS[0] && Number(h.time.slice(11, 13)) <= WORK_HOURS[1]);
      return {
        date: d.date, sky: d.sky, low_f: d.temp_min_f, high_f: d.temp_max_f, rain_chance_pct: d.rain_chance_pct, wind_mph: d.wind_max_mph, gust_mph: d.gust_max_mph,
        ...(d.snow_in ? { snow_in: d.snow_in } : {}),
        ...(hours.length ? { hours: hours.map((h) => `${h.time.slice(11, 16)} ${h.temp_f ?? "?"}°F ${h.sky.replaceAll("_", " ")}, rain ${h.rain_chance_pct ?? "?"}%, wind ${h.wind_mph ?? "?"} mph`) } : {}),
      };
    });
}

/** Tavo's own chat alone (mcp.ts serves only assistant-tools/index.ts). */
export const forecastTools = {
  get_forecast: tool({
    description:
      "The weather forecast where the work is: for each visit's address on the days asked, and the shop, from the forecast source the business chose. Each day's sky, low and high, chance of rain and wind, and hour by hour through the working day for today and tomorrow. Use it for any question about the weather, before searching the web. Up to a week ahead.",
    input: z.object({ from: day.optional().describe("Default today."), to: day.optional().describe("Default the same day.") }),
    beta: true,
    run: async (ctx, a) => {
      const today = localDate(new Date(), ctx.timezone);
      const from = a.from && a.from > today ? a.from : today;
      const to = a.to && a.to > from ? a.to : from;
      if (from > addDays(today, DAYS_AHEAD - 1)) throw new Error(`There's no forecast that far ahead yet: it goes about a week, to ${addDays(today, DAYS_AHEAD - 1)}.`);
      const [company, visits] = await Promise.all([
        // With the server's key: the browser's role doesn't read the settings (lib/companySettings.ts).
        one(adminClient(ctx.env).from("companies").select("weather_source:settings->weather_source, depot:settings->depot").eq("id", ctx.companyId).maybeSingle(), "The company"),
        rows(
          ctx.db.from("visits").select("id, title, scheduled_on, starts_at, ends_at, property:properties(line1, city, lat, lng)").eq("company_id", ctx.companyId).gte("scheduled_on", from).lte("scheduled_on", to).neq("status", "cancelled").order("scheduled_on").order("starts_at", { nullsFirst: false }).limit(200),
        ),
      ]);
      const depot = company.depot as { lat?: unknown; lng?: unknown } | null;
      const shop = typeof depot?.lat === "number" && typeof depot.lng === "number" ? { lat: depot.lat, lng: depot.lng } : null;
      const places = new Map<string, { lat: number; lng: number; visits: typeof visits }>();
      const unplaced: string[] = [];
      for (const visit of visits) {
        const { lat, lng } = visit.property ?? {};
        if (lat == null || lng == null) unplaced.push(visit.title);
        else {
          const key = placeKey(lat, lng);
          places.set(key, { lat, lng, visits: [...(places.get(key)?.visits ?? []), visit] });
        }
      }
      const looked = [...places.entries()].slice(0, PLACES_MOST);
      if (!looked.length && !shop) throw new Error("Nothing on those days has a place on the map, and the shop has no address (Settings → Company), so there's no forecast to give.");
      const weather = await placeWeathers([...looked.map(([, p]) => p), ...(shop ? [shop] : [])], await forecasterFor(ctx.env, adminClient(ctx.env), ctx.companyId, company), DAYS_AHEAD);
      if (!weather.size) throw new Error("The forecast couldn't be loaded just now. Say so, and that they can try again in a minute.");
      const local = (iso: string | null) => (iso ? localTime(new Date(iso), ctx.timezone) : null);
      const atShop = shop && weather.get(placeKey(shop.lat, shop.lng));
      return {
        places: looked.map(([key, place]) => ({
          where: [place.visits[0]!.property?.line1, place.visits[0]!.property?.city].filter(Boolean).join(", "),
          visits: place.visits.map((v) => ({ title: v.title, date: v.scheduled_on, start: local(v.starts_at), end: local(v.ends_at) })),
          forecast: weather.has(key) ? daysOf(weather.get(key)!, from, to) : "couldn't be loaded",
        })),
        ...(atShop ? { shop: daysOf(atShop, from, to) } : {}),
        ...(places.size > looked.length ? { not_looked_at: `${places.size - looked.length} more places on those days: ask for fewer days to see them` } : {}),
        ...(unplaced.length ? { no_place_on_the_map: unplaced.slice(0, 20) } : {}),
      };
    },
  }),
};
