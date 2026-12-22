/**
 * Tavo and mileage: trips listed and added up, logged, changed and deleted, as Timesheets → Mileage
 * keeps them (apps/web/src/features/timesheets: Mileage.tsx, TripDialog.tsx).
 *
 * Everyone has their own trips, a crew lead their crew's too, and the office everyone's, as the
 * database's policies on trips have it; what a mile pays is only the office's to see, as on the
 * screen. A business trip in someone's own car is paid back with their pay where the business does
 * that, so a trip already paid back can't change.
 */
import { crewPeople, isIsoDate, localDate, mondayOf, OFFICE, onVisit } from "@crewtavo/core";
import { businessCountry } from "@crewtavo/core/countries";
import { formatter } from "@crewtavo/core/format";
import { translator } from "@crewtavo/core/i18n";
import { distanceUnit, mileageAmount, mileageSettings, paidBack, roundDistance, tripFromStops, tripProblem } from "@crewtavo/core/mileage";
import { scheduleSettings } from "@crewtavo/core/routing";
import { z } from "zod";
import { settingsAs } from "../lib/companySettings";
import { VISIT_FIELDS } from "../services/schedule";
import { myCrews, readingDoubt } from "./equipmentLogs";
import { peopleNames } from "./jobs";
import { all, cents, grouped } from "./reports";
import { changed, companyArg, one, roleAllows, rows, tool, type AnyTool, type ToolContext } from "./tool";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.").refine(isIsoDate, "Give a real date, as YYYY-MM-DD.");

const TRIP = "id, user_id, trip_on, purpose, method, start_odometer, end_odometer, distance, equipment_id, stops, note, pay_period_id, equipment_log_id, equipment:equipment(name)";
interface Trip {
  id: string;
  user_id: string;
  trip_on: string;
  purpose: "business" | "personal";
  method: "odometer" | "visits" | "typed";
  start_odometer: number | null;
  end_odometer: number | null;
  distance: number;
  equipment_id: string | null;
  stops: Array<{ visit_id: string; title: string }> | null;
  note: string | null;
  pay_period_id: string | null;
  equipment_log_id: string | null;
  equipment: { name: string } | null;
}
type Stops = NonNullable<Trip["stops"]>;

const isOffice = (ctx: ToolContext) => roleAllows(ctx, OFFICE);
/** Whose trips the person sees and logs: null for everyone's (the office), a crew lead's crew, or only their own. */
const whose = async (ctx: ToolContext): Promise<Set<string> | null> => (isOffice(ctx) ? null : ctx.role === "crew_lead" ? (await myCrews(ctx)).people : new Set([ctx.userId]));

/** How the business counts and pays mileage: its unit, and for the office what a mile pays where it's paid back. */
async function mileageOf(ctx: ToolContext) {
  const [company, settings] = await Promise.all([one(ctx.db.from("companies").select("country, timezone, currency").eq("id", ctx.companyId).maybeSingle(), "Your company"), settingsAs(ctx.db, ctx.companyId)]);
  const country = businessCountry(company);
  const pay = mileageSettings(settings, country);
  return { country, currency: company.currency, settings, unit: distanceUnit(country), rate: isOffice(ctx) && pay.reimburse ? pay.rate : null };
}

/** What someone could be driving, as the form lists it (mileageData.ts useVehicles): what keeps miles, and trucks. */
const isVehicle = (e: { meter: string; kind: string | null }) => e.meter === "miles" || /truck|van|car|pickup/i.test(e.kind ?? "");

/** How far someone's visits on a day are, in order, from the shop and back: the form's "My visits" (mileageData.ts dayTrip). */
async function dayTrip(ctx: ToolContext, userId: string, on: string, m: Awaited<ReturnType<typeof mileageOf>>) {
  const [found, members] = await Promise.all([
    rows(ctx.db.from("visits").select(VISIT_FIELDS).eq("company_id", ctx.companyId).eq("scheduled_on", on).neq("status", "cancelled").order("id").limit(1000)),
    rows(ctx.db.from("crew_members").select("crew_id, user_id").eq("company_id", ctx.companyId).eq("user_id", userId)),
  ]);
  const crews = crewPeople(members);
  // The day's order as My day has it (field/myDay.ts dayOrder): the route the office set, else by time.
  const visits = found
    .filter((v) => onVisit(v, userId, crews))
    .sort((a, b) =>
      a.route_order != null && b.route_order != null ? a.route_order - b.route_order : a.starts_at && b.starts_at ? a.starts_at.localeCompare(b.starts_at) : a.starts_at ? -1 : b.starts_at ? 1 : (a.route_order ?? 999) - (b.route_order ?? 999),
    );
  const depot = (m.settings as { depot?: { lat?: number; lng?: number } | null } | null)?.depot;
  const where = (v: (typeof visits)[number]) => v.property?.line1 ?? v.address ?? v.title;
  const trip = tripFromStops(
    depot?.lat != null && depot.lng != null ? { lat: depot.lat, lng: depot.lng } : null,
    visits.map((v) => ({ id: v.id, title: v.job?.client?.display_name ? `${v.job.client.display_name}, ${where(v)}` : where(v), at: v.property?.lat != null && v.property.lng != null ? { lat: v.property.lat, lng: v.property.lng } : null })),
    { returnToShop: scheduleSettings(m.settings).returnToShop, unit: m.unit },
  );
  if (!visits.length) throw new Error(`There are no visits on ${on} to work a drive out from. Give the distance, or the odometer.`);
  if (!trip.stops.length || trip.distance <= 0) throw new Error(`The visits on ${on} have no addresses on the map to work a drive out from. Give the distance, or the odometer.`);
  return trip;
}

const tripInput = z.object({
  trip_id: z.uuid().optional().describe("The trip to change (list_trips), with only what changes. Left out, one is logged."),
  delete: z.boolean().optional().describe("Delete it, with nothing else given."),
  date: day.optional().describe("Default today."),
  user_id: z.uuid().optional().describe("Who drove. Default the person asking."),
  distance: z.number().positive().max(2000).optional().describe("How far, in the business's unit. Or give the odometer, or from_visits."),
  odometer_start: z.number().min(0).max(9_999_999).optional().describe("Default the truck's last reading."),
  odometer_end: z.number().min(0).max(9_999_999).optional(),
  from_visits: z.boolean().optional().describe("Work the distance out from their visits that day, in order, from the shop."),
  equipment_id: z.uuid().optional().describe("The company truck it was in (list_equipment)."),
  own_car: z.boolean().optional().describe("It was in their own car. With neither this nor equipment_id, it's their crew's truck, or their own car when the crew has none."),
  purpose: z.enum(["business", "personal"]).optional().describe("Default business."),
  note: z.string().trim().max(500).nullable().optional(),
  add_anyway: z.boolean().optional().describe("Only after this tool said one like it is logged, and the person says it's another."),
  reading_is_right: z.boolean().optional().describe("Only after this tool questioned the odometer, and the person says it's right."),
  trip_was: z.string().max(400).optional().describe("Filled in by Crewtavo. Leave it out."),
  ...companyArg,
});
type TripArgs = z.infer<typeof tripInput>;

/** The trip a change or a delete is for, and how it stands: "2026-12-21 · 23.4 mi · Dump truck 1 · Mike". */
async function tripNow(ctx: ToolContext, id: string, unit: string) {
  const now = (await one(ctx.db.from("trips").select(TRIP).eq("company_id", ctx.companyId).eq("id", id).maybeSingle(), "That trip")) as unknown as Trip;
  const theirs = await whose(ctx);
  if (theirs && !theirs.has(now.user_id)) throw new Error("That trip isn't yours to change. Its driver or the office can.");
  if (now.pay_period_id) throw new Error("That trip was already paid back with their pay, so it can't change. Someone who pays people has to take back that period's paid mark first, on Timesheets → Pay.");
  const name = (await peopleNames(ctx, [now.user_id])).get(now.user_id);
  return { now, was: [now.trip_on, `${Number(now.distance)} ${unit}`, now.equipment?.name, name].filter(Boolean).join(" · ") };
}

/** Whoever a new trip is for: the office logs anyone's on the team, a crew lead their crew's, anyone else their own. */
async function checkDriver(ctx: ToolContext, userId: string) {
  if (userId === ctx.userId) return;
  const theirs = await whose(ctx);
  if (theirs && !theirs.has(userId)) throw new Error(ctx.role === "crew_lead" ? "A crew lead can log trips for their own crew. Ask the office for anyone else." : "You can log your own trips. Someone else's is theirs to log, or the office's.");
  const [member] = await rows(ctx.db.from("memberships").select("role").eq("company_id", ctx.companyId).eq("user_id", userId).eq("active", true));
  if (!member || member.role === "subcontractor") throw new Error("Trips are for people on the team. Subs are paid by the job.");
}

/** What it was driven in: the truck named, their own car, what it was, or for a new trip their crew's truck as the form starts with. */
async function vehicleFor(ctx: ToolContext, a: TripArgs, now: Trip | null, driver: string) {
  if (a.equipment_id && a.own_car) throw new Error("Give equipment_id or own_car, not both.");
  const wanted = a.equipment_id ?? (a.own_car === true || (now && a.own_car === undefined && !now.equipment_id) ? null : now?.equipment_id);
  if (wanted === null) return null;
  const list = await rows(ctx.db.from("equipment").select("id, name, kind, status, meter, meter_reading, meter_read_on, crew_id").eq("company_id", ctx.companyId).order("name").order("id").limit(1000));
  if (wanted) {
    const truck = list.find((e) => e.id === wanted);
    if (!truck) throw new Error("That truck isn't there. list_equipment has the ones there are.");
    if (wanted !== now?.equipment_id && (truck.status === "retired" || !isVehicle(truck))) throw new Error(`${truck.name} ${truck.status === "retired" ? "is retired" : "isn't something people drive"}, so a trip can't be logged in it. Pick another, or say it was their own car.`);
    return truck;
  }
  const [members, leads] = await Promise.all([
    rows(ctx.db.from("crew_members").select("crew_id").eq("company_id", ctx.companyId).eq("user_id", driver)),
    rows(ctx.db.from("crews").select("id").eq("company_id", ctx.companyId).eq("lead_user_id", driver).eq("active", true)),
  ]);
  const crews = new Set([...members.map((m) => m.crew_id), ...leads.map((c) => c.id)]);
  return list.find((e) => e.status !== "retired" && e.meter === "miles" && e.crew_id && crews.has(e.crew_id)) ?? null;
}

/** A trip as it will be saved, with everything that can turn it down checked. */
async function plannedTrip(ctx: ToolContext, a: TripArgs) {
  const m = await mileageOf(ctx);
  const { trip_id, delete: deleting, trip_was, company_id: _, add_anyway: __, reading_is_right: ___, ...given } = a;
  const { now, was } = trip_id ? await tripNow(ctx, trip_id, m.unit) : { now: null, was: null };
  if (trip_was && was !== trip_was) throw new Error("That trip changed since you were asked, so it was left alone. Read it again with list_trips.");
  const says = Object.values(given).some((v) => v !== undefined);
  if (deleting) {
    if (!now) throw new Error("Say which trip to delete (trip_id, from list_trips).");
    if (says) throw new Error("Deleting a trip is a change of its own: give trip_id and delete, and nothing else.");
    return { m, now, was, row: null, warnings: [], left: [] };
  }
  if (now && !says) throw new Error("Say what to change about the trip.");

  const today = localDate(new Date(), ctx.timezone);
  const on = a.date ?? now?.trip_on ?? today;
  if (on > today) throw new Error("That day hasn't come yet. Log the trip once it's driven.");
  if (now && a.user_id && a.user_id !== now.user_id) throw new Error("A trip stays with whoever drove it. Delete it and log it for the other person.");
  const driver = now?.user_id ?? a.user_id ?? ctx.userId;
  if (!now) await checkDriver(ctx, driver);

  const readings = a.odometer_start !== undefined || a.odometer_end !== undefined;
  if (readings && (a.distance !== undefined || a.from_visits)) throw new Error("Give the odometer, or the distance or from_visits, not both.");
  // A trip worked out from visits stays one, unless it's told both another day and how far it was then.
  const visits = a.from_visits ?? (now?.method === "visits" && !readings && (a.distance === undefined || a.date === undefined || a.date === now.trip_on));
  const method: Trip["method"] = readings ? "odometer" : visits ? "visits" : a.distance !== undefined ? "typed" : now?.method ?? "typed";
  const truck = await vehicleFor(ctx, a, now, driver);
  const reading = truck && truck.meter_reading !== null && truck.meter !== "hours" ? Number(truck.meter_reading) : null;
  const start = method !== "odometer" ? null : a.odometer_start ?? (now?.start_odometer != null ? Number(now.start_odometer) : reading !== null && (!truck!.meter_read_on || truck!.meter_read_on <= on) ? reading : null);
  const end = method !== "odometer" ? null : a.odometer_end ?? (now?.end_odometer != null ? Number(now.end_odometer) : null);
  // The day's visits are read again only when they decide something: the distance, or which stops it had.
  const moved = !now || now.method !== "visits" || on !== now.trip_on || a.from_visits === true;
  const route = method === "visits" && moved ? await dayTrip(ctx, driver, on, m) : null;
  const distance = method === "odometer" ? (start !== null && end !== null ? roundDistance(end - start) : null) : a.distance !== undefined ? roundDistance(a.distance) : route?.distance ?? (now ? Number(now.distance) : null);
  const problem = tripProblem({ method, start_odometer: start, end_odometer: end, distance });
  if (problem) throw new Error(problem);

  const row = {
    trip_on: on, purpose: a.purpose ?? now?.purpose ?? ("business" as const), method, start_odometer: start, end_odometer: end, distance: distance!, equipment_id: truck?.id ?? null,
    stops: method === "visits" ? ((route?.stops ?? now?.stops ?? null) as Stops | null) : null, note: a.note === undefined ? now?.note ?? null : a.note || null,
  };
  if (!now && !a.add_anyway) {
    const same = (await rows(ctx.db.from("trips").select(TRIP).eq("company_id", ctx.companyId).eq("user_id", driver).eq("trip_on", on).order("id").limit(200))) as unknown as Trip[];
    const like = same.find((x) => Number(x.distance) === row.distance || (method === "visits" && x.method === "visits"));
    if (like) throw new Error(`Nothing was logged: they already have a trip of ${Number(like.distance)} ${m.unit} on ${on}${like.note ? ` (${like.note})` : ""}, trip_id ${like.id}. If it's another one, log it with add_anyway.`);
  }
  // An odometer trip in a truck that keeps miles becomes its reading, in the database (private.trip_truck_reading).
  const t = translator(ctx.locale);
  const warnings: string[] = [];
  const odometerMoves = method === "odometer" && (!now || end !== Number(now.end_odometer) || on !== now.trip_on || truck?.id !== now.equipment_id);
  if (truck?.meter === "miles" && odometerMoves) {
    const doubt = a.reading_is_right ? null : await readingDoubt(ctx, truck, end!, on, now?.equipment_id === truck.id ? now.equipment_log_id : null);
    if (doubt) throw new Error(`Nothing was saved. ${doubt} Check the odometer with the person: if it's right, save it with reading_is_right, and the truck then reads that.`);
    if (!now && reading !== null && start! < reading) warnings.push(t("That's below the truck's last reading."));
  }
  return { m, now, was, row, driver, truck, warnings, route, left: route?.missing ?? [] };
}

export const tripTools = {
  list_trips: tool({
    description:
      "Mileage: the trips people log for work, as Timesheets → Mileage has them. The first page has all of the period's totals: business miles in company trucks and in people's own cars, personal miles, each person's and each truck's, and for the office what's still to pay back for own cars. Everyone sees their own, a crew lead their crew's, the office everyone's. What a pay period pays back in all is pay_summary.",
    input: z.object({
      from: day.optional().describe("Default this week's Monday."),
      to: day.optional().describe("Default today."),
      user_id: z.uuid().optional(),
      equipment_id: z.uuid().optional().describe("Only trips in this truck."),
      limit: z.number().int().min(1).max(100).default(30).describe("Trips a page."),
      offset: z.number().int().min(0).default(0),
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      const today = localDate(new Date(), ctx.timezone);
      const from = a.from ?? mondayOf(a.to ?? today);
      const to = a.to ?? today;
      if (to < from) throw new Error("The period ends before it starts.");
      const [m, theirs] = await Promise.all([mileageOf(ctx), whose(ctx)]);
      if (theirs && a.user_id && !theirs.has(a.user_id)) throw new Error(ctx.role === "crew_lead" ? "You see your own crew's trips. The office sees everyone's." : "You see only your own trips. The office sees everyone's.");
      const trips = (await all((f, t) => {
        let q = ctx.db.from("trips").select(TRIP).eq("company_id", ctx.companyId).gte("trip_on", from).lte("trip_on", to);
        if (a.user_id) q = q.eq("user_id", a.user_id);
        else if (theirs) q = q.in("user_id", [...theirs]);
        if (a.equipment_id) q = q.eq("equipment_id", a.equipment_id);
        return q.order("trip_on", { ascending: false }).order("id").range(f, t);
      })) as unknown as Trip[];
      const page = trips.slice(a.offset, a.offset + a.limit);
      const next = a.offset + page.length;
      const first = a.offset === 0;
      const names = await peopleNames(ctx, (first ? trips : page).map((x) => x.user_id));
      const far = (list: readonly Trip[]) => roundDistance(list.reduce((sum, x) => sum + Number(x.distance), 0));
      // The screen's own split (mileageWeek.ts): business by what it was driven in, personal apart.
      const split = (list: readonly Trip[]) => ({
        trips: list.length,
        company_trucks: far(list.filter((x) => x.purpose === "business" && x.equipment_id)),
        own_cars: far(list.filter(paidBack)),
        personal: far(list.filter((x) => x.purpose === "personal")),
      });
      // Each person's distance at the rate, to the cent, as they're paid; the total is what those add up to.
      const owed = (list: readonly Trip[]) => mileageAmount(far(list.filter((x) => paidBack(x) && !x.pay_period_id)), m.rate);
      const people = first ? [...grouped(trips, (x) => x.user_id)].map(([user_id, list]) => ({ user_id, name: names.get(user_id) ?? "Former team member", ...split(list), ...(m.rate !== null && { to_pay_back: owed(list) }) })) : [];
      const trucks = first ? [...grouped(trips.filter((x) => x.equipment_id), (x) => x.equipment_id!)].map(([equipment_id, list]) => ({ equipment_id, name: list[0]!.equipment?.name ?? "A truck", trips: list.length, business: far(list.filter((x) => x.purpose === "business")), personal: far(list.filter((x) => x.purpose === "personal")) })) : [];
      return {
        from,
        to,
        unit: m.unit,
        ...(theirs && { note: ctx.role === "crew_lead" ? "These are your own crew's trips. The office sees everyone's." : "These are only your own trips. The office sees everyone's." }),
        ...(first && {
          totals: { ...split(trips), ...(m.rate !== null && { rate: m.rate, to_pay_back: cents(people.reduce((sum, p) => sum + (p.to_pay_back ?? 0), 0)) }) },
          ...(isOffice(ctx) && m.rate === null && { about_pay: "This business doesn't pay mileage back, or has no rate for it, so nothing is worked out for own cars. An owner or admin sets that in Settings." }),
          by_person: people.sort((x, y) => y.company_trucks + y.own_cars - (x.company_trucks + x.own_cars) || y.personal - x.personal || x.user_id.localeCompare(y.user_id)),
          by_truck: trucks.sort((x, y) => y.business + y.personal - (x.business + x.personal) || x.equipment_id.localeCompare(y.equipment_id)),
        }),
        total: trips.length,
        next_offset: page.length && next < trips.length ? next : null,
        trips: page.map((x) => ({
          trip_id: x.id, date: x.trip_on, person: names.get(x.user_id) ?? "Former team member", distance: Number(x.distance), driven_in: x.equipment?.name ?? "own car",
          ...(x.purpose === "personal" && { purpose: x.purpose }), ...(x.method === "odometer" && { odometer: `${Number(x.start_odometer)}-${Number(x.end_odometer)}` }), ...(x.stops?.length && { stops: x.stops.length }),
          ...(x.note && { note: x.note }), ...(x.pay_period_id && { paid_back: true }),
        })),
      };
    },
  }),

  save_trip: tool({
    description:
      "Log a trip someone drove for work, change one (trip_id) or delete one. How far is a distance, the odometer at the start and end, or from_visits (\"log today's drive from my visits\"). An odometer trip in a truck becomes the truck's reading. Anyone logs their own, a crew lead their crew's, the office anyone's. A business trip in someone's own car is paid back with their pay where the business does that; one already paid back can't change.",
    input: tripInput,
    area: "time",
    beta: true,
    pin: async (ctx, a) => {
      const { m, was, row, driver, truck, warnings, route, left } = await plannedTrip(ctx, a);
      if (!row) return { trip_was: was };
      const t = translator(ctx.locale);
      const pays = m.rate !== null && paidBack(row) ? mileageAmount(row.distance, m.rate) : 0;
      return {
        // What the card says is what's saved: the day, how far, and whose car or which truck, which decides whether it's paid back.
        date: row.trip_on,
        ...(!a.trip_id && { user_id: driver, purpose: row.purpose }),
        ...(row.method === "odometer" ? { odometer_start: row.start_odometer, odometer_end: row.end_odometer, how_far: `${row.distance} ${m.unit}` } : { distance: row.distance, unit: m.unit }),
        ...(route && { from_visits: true }),
        ...(truck ? { equipment_id: truck.id } : { own_car: true }),
        ...(row.stops?.length && { stops: row.stops.map((s) => s.title) }),
        ...(left.length > 0 && { no_address: left }),
        ...(pays > 0 && { pays_back: formatter(t.locale, { currency: m.currency }).moneyCents(pays) }),
        ...(was && { trip_was: was }),
        ...(warnings.length > 0 && { warnings }),
      };
    },
    run: async (ctx, a) => {
      const { m, now, was, row, driver, truck, warnings, left } = await plannedTrip(ctx, a);
      // Only while it isn't paid back: the database refuses one that is, too (private.trip_guard).
      if (!row) {
        // Deleting waits for the person's OK, except at Full access.
        if (ctx.access && ctx.access.level !== "full") throw new Error("Nothing was deleted: that needs the person's OK. They can delete it on Timesheets → Mileage.");
        await changed(ctx.db.from("trips").delete().eq("company_id", ctx.companyId).eq("id", now!.id).is("pay_period_id", null).select("id"), "That trip");
        return { deleted: was };
      }
      const [saved] = now
        ? await changed(ctx.db.from("trips").update(row).eq("company_id", ctx.companyId).eq("id", now.id).is("pay_period_id", null).select("id"), "That trip")
        : [await one(ctx.db.from("trips").insert({ ...row, company_id: ctx.companyId, user_id: driver! }).select("id").single(), "The trip")];
      return {
        saved: true, trip_id: saved!.id, date: row.trip_on, distance: row.distance, unit: m.unit, driven_in: truck?.name ?? "own car", purpose: row.purpose,
        ...(row.stops?.length && { stops: row.stops.map((s) => s.title) }),
        ...(left.length > 0 && { no_address: left }),
        ...(m.rate !== null && paidBack(row) && { pays_back: mileageAmount(row.distance, m.rate) }),
        ...(warnings.length > 0 && { warnings }),
      };
    },
  }),
} satisfies Record<string, AnyTool>;
