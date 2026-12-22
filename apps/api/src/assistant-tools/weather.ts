/**
 * Weather rules (Settings → Weather rules): the work that needs good weather, and how good. Saved
 * all at once with set_weather_rules, which checks them, as a change to the schedule: they warn
 * about visits, and change no price (the price list is money, which they aren't).
 */
import { addDays, haversineM, localDate, localTime, namedWeatherRules, PAVING_WORK_IDS, weatherRuleSummary, type PlaceWeather, type WeatherRule } from "@crewtavo/core";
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
/** Addresses this near each other share a look: a forecast is hardly different between them. About 5 miles. */
const NEAR_M = 8_000;
/** The visits listed one by one at each place, soonest first; past them, only how many more. */
const VISITS_LISTED = 25;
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

interface ForecastArea<V> { lat: number; lng: number; visits: V[] }

/**
 * The areas to ask about when there are more than `most`: each day's busiest in turn, so the first
 * day's stops don't take every look and leave the days after it with none.
 */
function acrossDays<V extends { scheduled_on: string | null }>(areas: Array<ForecastArea<V>>, most: number) {
  if (areas.length <= most) return areas;
  const on = (area: ForecastArea<V>, date: string | null) => area.visits.filter((v) => v.scheduled_on === date).length;
  const days = [...new Set(areas.flatMap((area) => area.visits.map((v) => v.scheduled_on)))].map((date) => areas.filter((area) => on(area, date)).sort((x, y) => on(y, date) - on(x, date)));
  const picked = new Set<ForecastArea<V>>();
  while (picked.size < most) {
    for (const busiest of days) {
      const next = busiest.find((area) => !picked.has(area));
      if (next && picked.size < most) picked.add(next);
    }
  }
  return areas.filter((area) => picked.has(area));
}

/** Tavo's own chat alone (mcp.ts serves only assistant-tools/index.ts). */
export const forecastTools = {
  get_forecast: tool({
    description:
      "The weather forecast where the work is: for the visits on the days asked (addresses within about 5 miles share one), and the shop, from the forecast source the business chose. Each day's sky, low and high, chance of rain and wind, and hour by hour through the working day for today and tomorrow. Use it for any question about the weather, before searching the web. Up to a week ahead.",
    input: z.object({ from: day.optional().describe("Default today."), to: day.optional().describe("Default the same day.") }),
    beta: true,
    run: async (ctx, a) => {
      const today = localDate(new Date(), ctx.timezone);
      const from = a.from && a.from > today ? a.from : today;
      const to = a.to && a.to > from ? a.to : from;
      if (from > addDays(today, DAYS_AHEAD - 1)) throw new Error(`There's no forecast that far ahead yet: it goes about a week, to ${addDays(today, DAYS_AHEAD - 1)}.`);
      const page = (at: number) =>
        rows(
          ctx.db.from("visits").select("id, title, scheduled_on, starts_at, ends_at, property:properties(line1, city, lat, lng)").eq("company_id", ctx.companyId).gte("scheduled_on", from).lte("scheduled_on", to).neq("status", "cancelled").order("scheduled_on").order("starts_at", { nullsFirst: false }).order("id").range(at, at + 999),
        );
      // Every visit on those days: the database gives at most 1,000 a request, and a cut would lose the last days.
      const all = async () => {
        const found = await page(0);
        for (let at = 1000; found.length === at; at += 1000) found.push(...(await page(at)));
        return found;
      };
      const [company, visits] = await Promise.all([
        // With the server's key: the browser's role doesn't read the settings (lib/companySettings.ts).
        one(adminClient(ctx.env).from("companies").select("weather_source:settings->weather_source, depot:settings->depot").eq("id", ctx.companyId).maybeSingle(), "The company"),
        all(),
      ]);
      const depot = company.depot as { lat?: unknown; lng?: unknown } | null;
      const shop = typeof depot?.lat === "number" && typeof depot.lng === "number" ? { lat: depot.lat, lng: depot.lng } : null;
      const areas: Array<ForecastArea<(typeof visits)[number]>> = [];
      const unplaced: string[] = [];
      for (const visit of visits) {
        const { lat, lng } = visit.property ?? {};
        if (lat == null || lng == null) {
          unplaced.push(visit.title);
          continue;
        }
        const near = areas.find((area) => haversineM([area.lng, area.lat], [lng, lat]) <= NEAR_M);
        if (near) near.visits.push(visit);
        else areas.push({ lat, lng, visits: [visit] });
      }
      const looked = acrossDays(areas, PLACES_MOST);
      const missed = areas.filter((area) => !looked.includes(area));
      if (!looked.length && !shop) throw new Error("Nothing on those days has a place on the map, and the shop has no address (Settings → Company), so there's no forecast to give.");
      const weather = await placeWeathers([...looked, ...(shop ? [shop] : [])], await forecasterFor(ctx.env, adminClient(ctx.env), ctx.companyId, company), DAYS_AHEAD);
      if (!weather.size) throw new Error("The forecast couldn't be loaded just now. Say so, and that they can try again in a minute.");
      const local = (iso: string | null) => (iso ? localTime(new Date(iso), ctx.timezone) : null);
      const addressOf = (v: (typeof visits)[number]) => [v.property?.line1, v.property?.city].filter(Boolean).join(", ");
      const atShop = shop && weather.get(placeKey(shop.lat, shop.lng));
      return {
        places: looked.map((area) => {
          const at = [...new Set(area.visits.map(addressOf))];
          const found = weather.get(placeKey(area.lat, area.lng));
          return {
            where: at.length > 1 ? `${at[0]} and ${at.length - 1} more ${at.length === 2 ? "address" : "addresses"} nearby` : at[0],
            visits: area.visits.slice(0, VISITS_LISTED).map((v) => ({ title: v.title, date: v.scheduled_on, start: local(v.starts_at), end: local(v.ends_at), ...(at.length > 1 && { address: addressOf(v) }) })),
            ...(area.visits.length > VISITS_LISTED && { more_visits: area.visits.length - VISITS_LISTED }),
            forecast: found ? daysOf(found, from, to) : "couldn't be loaded",
          };
        }),
        ...(atShop ? { shop: daysOf(atShop, from, to) } : {}),
        ...(missed.length ? { not_looked_at: `${missed.reduce((n, area) => n + area.visits.length, 0)} visits in ${missed.length} more places on those days${to > from ? ": ask for fewer days to see them" : ""}` } : {}),
        ...(unplaced.length ? { no_place_on_the_map: unplaced.slice(0, 20) } : {}),
      };
    },
  }),
};
