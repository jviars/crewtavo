/**
 * Snow (Apps → Crewtavo - Snow): Install and Uninstall; what the forecast calls for at each snow
 * customer, with the official winter alerts where they are; one customer's weather in detail, or the
 * shop's; and scheduling a storm. The snow customers themselves, the season's storms and which subs can go out are read and
 * saved from the page itself (snow_sites, snow_events, snow_availability); the snow task tells the
 * crews the day before (snowWatch in tasks.ts). Forecasts come from the business's own source
 * (services/forecast.ts), and what they call for is worked out in services/snow.ts.
 */
import { ADMINS, DISPATCH } from "@crewtavo/core";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireCompany, requireUser } from "../lib/auth";
import { dbError, HttpError, must, readJson, uuid } from "../lib/http";
import { placeWeather } from "../services/forecast";
import { scheduleStorm, snowDay, snowForecast, snowSites, stormPlan } from "../services/snow";

export const snow = new Hono<AppEnv>();
const scopeOf = (c: Context<AppEnv>) => ({ env: c.env, db: c.var.db, companyId: c.var.companyId });

/** Snow on its Apps page: Install and Uninstall (public.trade_app_set_enabled). */
snow.post("/snow/enabled", requireUser, requireCompany(ADMINS, "apps"), async (c) => {
  const body = await readJson(c, z.object({ enabled: z.boolean() }));
  const { error } = await c.var.db.rpc("trade_app_set_enabled", { p_company: c.var.companyId, p_app: "snow", p_enabled: body.enabled });
  if (error) throw dbError(error);
  return c.json({ enabled: body.enabled });
});

/**
 * The snow forecast at each active snow customer, in inches from 6pm today through tomorrow as the
 * snow task counts it, by job id: null where there's no map location or no forecast. `date` is
 * tomorrow, `source` whose forecast it is, and `alerts` the official winter alerts in force where
 * the customers are (the National Weather Service's, whatever the source). `today` is today's own
 * storm the same way: what has fallen since 6pm last night and what's still coming by 6pm tonight.
 */
snow.get("/snow/forecast", requireUser, requireCompany(DISPATCH, "schedule"), async (c) => {
  const scope = scopeOf(c);
  return c.json(await snowForecast(scope, snowSites(scope)));
});

/**
 * The weather in detail at one job's property, or with no job at the business's own shop, for the
 * Snow page's weather view: now, hour by hour and day by day (PlaceWeather), with the snow coming by
 * tomorrow as the alerts count it. Asked by job or for the shop, not by coordinates, so it's only
 * ever a place the person may see.
 */
snow.get("/snow/weather", requireUser, requireCompany(DISPATCH, "schedule"), async (c) => {
  const asked = c.req.query("job");
  const jobId = uuid.safeParse(asked);
  if (asked && !jobId.success) throw new HttpError(400, "Pick a job to see its weather.");
  const [{ tomorrow, forecaster, shop }, job] = await Promise.all([
    snowDay(scopeOf(c)),
    jobId.success ? c.var.db.from("jobs").select("id, property:properties(lat, lng)").eq("company_id", c.var.companyId).eq("id", jobId.data).maybeSingle() : null,
  ]);
  const place = job ? must(job, "That job wasn't found.").property : shop;
  if (!job && !place) throw new HttpError(400, "Your shop has no map location yet, so there's no forecast for it. Add its address in Settings → Company.");
  if (place?.lat == null || place.lng == null) throw new HttpError(400, "This job's property has no map location yet, so there's no forecast for it. Fix the address on the property.");
  const weather = await placeWeather(place.lat, place.lng, forecaster).catch(() => null);
  // 424, not 502: the app reads a 502 as Crewtavo itself restarting, and says so on every screen.
  if (!weather) throw new HttpError(424, "The forecast couldn't be loaded right now. Try again in a minute.");
  return c.json({ ...weather, tomorrow, snow_by_tomorrow_in: weather.snow_by_day[tomorrow] ?? null });
});

/**
 * Schedule them, on the Snow page: tomorrow's visits for these snow customers (or, for `day`
 * "today", today's, for a storm that's here), as many as the forecast calls for now (worked out
 * here, not taken from the page), with their people on them (public.snow_schedule, which checks
 * who's asking and never doubles a visit). A customer the forecast no longer calls for anything at
 * is left alone.
 */
snow.post("/snow/schedule", requireUser, requireCompany(DISPATCH, "schedule"), async (c) => {
  const body = await readJson(c, z.object({ job_ids: z.array(uuid).min(1).max(1000), day: z.enum(["today", "tomorrow"]).default("tomorrow") }));
  const scope = scopeOf(c);
  const { date, plan } = await stormPlan(scope, body.day, snowSites(scope, body.job_ids));
  return c.json({ created: await scheduleStorm(scope, date, plan), date });
});
