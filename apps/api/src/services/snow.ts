/**
 * Snow (Apps → Crewtavo - Snow), worked out once for the Snow page's routes (routes/snow.ts) and
 * Tavo's tools (assistant-tools/snow.ts): the business's snow customers, what the forecast calls for
 * at each, and scheduling a storm. Rows are read as the person asking; the business's own settings
 * and who its rules write to are read with the server's key, so a caller has checked the person's
 * role first.
 */
import { addDays, localDate, snowPlan, type SnowPlan, type SnowRules, type SnowTier } from "@crewtavo/core";
import type { Condition } from "@crewtavo/core/automations";
import { rainDayHeard, type RainDayWay } from "@crewtavo/core/rainDay";
import { contactMessages } from "@crewtavo/core/recipients";
import type { Env } from "../env";
import { dbError, must } from "../lib/http";
import { emailReady, smsReady } from "../lib/notify";
import { adminClient, type Db } from "../lib/supabase";
import { placeKey } from "./external";
import { forecasterFor, placeWeathers, snowToday, winterAlerts } from "./forecast";
import { stoppedNumbers } from "./recipients";

/** Who's asking, and for which business. */
export interface SnowScope { env: Env; db: Db; companyId: string }
/** Tomorrow's storm (6pm today through tomorrow), or today's own (6pm last night to 6pm tonight). */
export type StormDay = "today" | "tomorrow";

/** The business's today and tomorrow and its forecast source: what every snow forecast here goes by. And where its shop is on the map (Settings → Company), or null. */
export async function snowDay(s: SnowScope) {
  const company = must(await adminClient(s.env).from("companies").select("timezone, weather_source:settings->weather_source, depot:settings->depot").eq("id", s.companyId).maybeSingle());
  const today = localDate(new Date(), company.timezone);
  const depot = company.depot as { lat?: unknown; lng?: unknown } | null;
  const shop = typeof depot?.lat === "number" && typeof depot.lng === "number" ? { lat: depot.lat, lng: depot.lng } : null;
  return { today, tomorrow: addDays(today, 1), shop, forecaster: await forecasterFor(s.env, adminClient(s.env), s.companyId, company) };
}

/** A customer's storm prices as saved, with anything that isn't one left out: the Snow page's rule (apps/web features/snow/snowData.ts tiersOf). */
export const tiersOf = (saved: unknown): SnowTier[] =>
  (Array.isArray(saved) ? saved : []).flatMap((t) => {
    const tier = t as { up_to_in?: unknown; price?: unknown } | null;
    return tier && typeof tier.price === "number" ? [{ up_to_in: typeof tier.up_to_in === "number" ? tier.up_to_in : null, price: tier.price }] : [];
  });

/** The business's snow customers (active jobs) with where they are and how they're served, as the caller may see them. */
export async function snowSites(s: SnowScope, only?: string[]) {
  let query = s.db
    .from("snow_sites")
    .select(
      "job_id, trigger_in, salt_trigger_in, repeat_in, clear_by, priority, tell_client, tiers, alerted_on, job:jobs!inner(number, title, status, kind, paused_at, client_id, client:clients(display_name, company_name), property:properties(line1, city, lat, lng), crew:crews(name)), people:snow_site_people(user_id)",
    )
    .eq("company_id", s.companyId)
    .eq("job.status", "active")
    .limit(1000);
  if (only) query = query.in("job_id", only);
  return must(await query).map((site) => ({
    ...site,
    paused: Boolean(site.job.paused_at),
    rules: { trigger_in: Number(site.trigger_in), salt_trigger_in: site.salt_trigger_in == null ? null : Number(site.salt_trigger_in), repeat_in: site.repeat_in == null ? null : Number(site.repeat_in) } satisfies SnowRules,
    place: site.job.property?.lat != null && site.job.property.lng != null ? { lat: site.job.property.lat, lng: site.job.property.lng } : null,
  }));
}
export type SnowCustomer = Awaited<ReturnType<typeof snowSites>>[number];
type Located = Pick<SnowCustomer, "job_id" | "paused" | "rules" | "place">;

/**
 * The snow forecast at each of these customers, in inches from 6pm today through tomorrow as the
 * snow task counts it, by job id: null where there's no map location or no forecast. `date` is
 * tomorrow, `source` whose forecast it is, and `alerts` the official winter alerts in force where
 * the customers are (the National Weather Service's, whatever the source). `today` is today's own
 * storm the same way: what has fallen since 6pm last night and what's still coming by 6pm tonight.
 */
export async function snowForecast(s: SnowScope, customers: Located[] | Promise<Located[]>) {
  const [{ today, tomorrow, forecaster }, sites] = await Promise.all([snowDay(s), customers]);
  const places = sites.flatMap((site) => (site.place ? [site.place] : []));
  const [weather, alerts] = await Promise.all([placeWeathers(places, forecaster, 3), winterAlerts(places).catch(() => [])]);
  const fallen = await snowToday(places, weather, today, forecaster);
  const inches: Record<string, number | null> = {};
  const now: Record<string, number | null> = {};
  for (const site of sites) {
    const key = site.place ? placeKey(site.place.lat, site.place.lng) : "";
    inches[site.job_id] = weather.get(key)?.snow_by_day[tomorrow] ?? null;
    now[site.job_id] = fallen.get(key) ?? null;
  }
  return { date: tomorrow, source: forecaster.source, inches, alerts, today: { date: today, inches: now } };
}

/** What a storm is scheduled as at one customer (public.snow_schedule's p_plan). */
export interface StormWork { job_id: string; inches: number; pushes: number; kind: SnowPlan["kind"] }

/**
 * What the forecast calls for now at each of these customers for one day's storm, and the day it is.
 * `plan` leaves out a paused one, one that isn't on the map, and one it calls for nothing at;
 * `inches` is the depth it went by, null where it isn't known.
 */
export async function stormPlan(s: SnowScope, day: StormDay, customers: Located[] | Promise<Located[]>): Promise<{ date: string; inches: Record<string, number | null>; plan: StormWork[] }> {
  const [{ today, tomorrow, forecaster }, sites] = await Promise.all([snowDay(s), customers]);
  const places = sites.flatMap((site) => (site.place && !site.paused ? [site.place] : []));
  const weather = await placeWeathers(places, forecaster, 3);
  const fallen = day === "today" ? await snowToday(places, weather, today, forecaster) : null;
  const inches: Record<string, number | null> = {};
  const plan = sites.flatMap((site) => {
    const key = site.place && !site.paused ? placeKey(site.place.lat, site.place.lng) : "";
    const depth = (fallen ? fallen.get(key) : weather.get(key)?.snow_by_day[tomorrow]) ?? null;
    inches[site.job_id] = depth;
    const called = snowPlan(site.rules, depth);
    return called && depth != null ? [{ job_id: site.job_id, inches: depth, pushes: called.pushes, kind: called.kind }] : [];
  });
  return { date: day === "today" ? today : tomorrow, inches, plan };
}

/** Makes the storm's visits with their people on them, never doubling one that's there (public.snow_schedule, which checks who's asking). How many it made. */
export async function scheduleStorm(s: SnowScope, date: string, plan: StormWork[]): Promise<number> {
  if (!plan.length) return 0;
  const { data, error } = await s.db.rpc("snow_schedule", { p_company: s.companyId, p_date: date, p_plan: plan as never });
  if (error) throw dbError(error);
  return data ?? 0;
}

/** A customer about to have a storm's visits made: `visits` how many, and `first` when it has had none for this storm. */
export interface StormToTell { job_id: string; client_id: string | null; job_kind: string | null; tell_client: boolean; visits: number; first: boolean }

/**
 * Whose clients Crewtavo writes to by itself when these visits are made, how, and how many messages
 * each gets, by job id. Two of the business's rules can answer: "storm is scheduled", once, for a
 * customer set to be told (private.snow_schedule_visits), and "visit is booked", for any client and
 * once for each visit (private.visit_notice). Who a rule reaches is worked out as for a moved visit
 * (core rainDayHeard, services/schedule.ts whoHears). It reads clients with the server's key.
 */
export async function stormHeard(s: SnowScope, today: string, date: string, customers: StormToTell[]): Promise<Map<string, { ways: RainDayWay[]; messages: number }>> {
  const heard = new Map<string, { ways: RainDayWay[]; messages: number }>();
  const clientIds = [...new Set(customers.map((c) => c.client_id).filter((id): id is string => Boolean(id)))];
  if (!clientIds.length) return heard;
  const admin = adminClient(s.env);
  const rules = must(await admin.from("automation_rules").select("trigger, conditions, actions").eq("company_id", s.companyId).in("trigger", ["snow.scheduled", "visit.scheduled"]).eq("enabled", true));
  if (!rules.length) return heard;
  // A request's address has room for a hundred ids.
  const pages = Array.from({ length: Math.ceil(clientIds.length / 100) }, (_, i) => clientIds.slice(i * 100, i * 100 + 100));
  const [company, clients, contacts, email, sms] = await Promise.all([
    admin.from("companies").select("settings").eq("id", s.companyId).maybeSingle(),
    Promise.all(pages.map(async (ids) => must(await admin.from("clients").select("id, display_name, email, phone, sms_opt_out_at, status, tags, lead_source").eq("company_id", s.companyId).in("id", ids)))),
    Promise.all(pages.map(async (ids) => must(await admin.from("client_contacts").select("id, client_id, name, email, phone, notify_email, notify_sms").eq("company_id", s.companyId).in("client_id", ids).order("is_primary", { ascending: false }).order("name")))),
    emailReady(s.env, s.companyId),
    smsReady(s.env, s.companyId),
  ]);
  const byId = new Map(clients.flat().map((c) => [c.id, c]));
  const people = contacts.flat();
  const business = {
    ready: { email, sms },
    contactsOn: contactMessages(must(company).settings as Record<string, unknown> | null).enabled,
    stopped: await stoppedNumbers(admin, s.companyId, [...byId.values()].map((c) => c.phone).concat(people.map((p) => p.phone))),
    to: date,
    today,
  };
  const on = (trigger: string) =>
    rules.filter((r) => r.trigger === trigger).map((r) => ({ conditions: (r.conditions ?? []) as unknown as Condition[], actions: (Array.isArray(r.actions) ? r.actions : []) as Array<{ type: string }> }));
  const [storm, booked] = [on("snow.scheduled"), on("visit.scheduled")];
  for (const c of customers) {
    const client = c.client_id ? byId.get(c.client_id) : undefined;
    if (!client) continue;
    const visit = { kind: "job", status: "scheduled", job_kind: c.job_kind, client: { ...client, tags: client.tags ?? [] }, contacts: people.filter((p) => p.client_id === client.id) };
    const once = (c.tell_client && c.first && rainDayHeard(visit, { ...business, rules: storm }).ways) || [];
    const each = rainDayHeard(visit, { ...business, rules: booked }).ways ?? [];
    if (once.length || each.length) heard.set(c.job_id, { ways: [...new Set([...once, ...each])], messages: (once.length ? 1 : 0) + (each.length ? c.visits : 0) });
  }
  return heard;
}
