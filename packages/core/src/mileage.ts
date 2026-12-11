/**
 * Mileage (supabase/migrations/20261211150000_mileage.sql): the trips each person drives for work,
 * how far a day's visits are in order, and paying business trips in someone's own car back with
 * their pay (Timesheets → Pay). The same rules for the screens, the server and the database.
 */
import { countryCode } from "./countries";
import { haversineM } from "./geo";
import { ROAD_FACTOR, type LatLng } from "./routing";

/** Miles where the roads are signed in miles (the US, the UK and a few more), kilometres elsewhere. */
export type DistanceUnit = "mi" | "km";
const MILE_COUNTRIES = new Set(["US", "GB", "LR", "MM", "AS", "GU", "MP", "PR", "VI", "UM", "IM", "JE", "GG"]);
export const distanceUnit = (country: unknown): DistanceUnit => (MILE_COUNTRIES.has(countryCode(country) ?? "US") ? "mi" : "km");

const M_PER_MILE = 1609.344;

/**
 * The IRS's standard business rate a mile, as the default a US business pays mileage back at. It
 * went from 72.5¢ to 76¢ for miles driven from July 1, 2026 (Announcement 2026-11). Each business
 * sets its own in Settings → Company.
 */
export const IRS_STANDARD_RATE = { rate: 0.76, since: "2026-07-01" } as const;

export interface MileageSettings {
  /** The business pays business trips in someone's own car back with their pay. Off unless chosen. */
  reimburse: boolean;
  /** Paid back a mile or kilometre (distanceUnit), in the business's currency. Null: none set. */
  rate: number | null;
}

/**
 * The mileage settings in a company's settings (`settings.mileage`), with the default rate: the
 * IRS's for a business paid in miles, none for one in kilometres (its own rules set it).
 */
export function mileageSettings(settings: unknown, country?: unknown): MileageSettings {
  const m = ((settings as { mileage?: Record<string, unknown> } | null)?.mileage ?? {}) as Record<string, unknown>;
  const rate = typeof m.rate === "number" && Number.isFinite(m.rate) && m.rate >= 0 && m.rate <= 100 ? m.rate : null;
  return { reimburse: m.reimburse === true, rate: rate ?? (distanceUnit(country) === "mi" ? IRS_STANDARD_RATE.rate : null) };
}

export interface TripLike {
  user_id: string;
  trip_on: string;
  /**
   * The day its pay-back counts on when that isn't its own: a trip logged for a day the person had
   * already been paid for goes on the first day after it they hadn't (trips.pay_on, kept by the database).
   */
  pay_on?: string | null;
  purpose: "business" | "personal";
  distance: number | string;
  equipment_id: string | null;
  pay_period_id?: string | null;
}

/**
 * Paid back: a business trip in the person's own car. One in a company truck isn't, as the business
 * already pays for the truck; a personal one isn't either.
 */
export const paidBack = (trip: Pick<TripLike, "purpose" | "equipment_id">) => trip.purpose === "business" && !trip.equipment_id;

/** What a distance comes to at a rate, to the cent. */
export const mileageAmount = (distance: number, rate: number | null) => Math.round(distance * (rate ?? 0) * 100) / 100;

/** A distance to a tenth, as it's kept. */
export const roundDistance = (n: number) => Math.round(n * 10) / 10;

/** The day a trip's pay-back counts on: its own, or the later one it was put on when logged for a day already paid. */
export const payDay = (trip: Pick<TripLike, "trip_on" | "pay_on">) => trip.pay_on ?? trip.trip_on;

/** Whether a period (`from` to `to`, or the one it's already paid back with) pays this trip back. */
const inPeriod = (t: TripLike, from: string, to: string, periodId: string | null) =>
  periodId && t.pay_period_id === periodId ? true : !t.pay_period_id && paidBack(t) && payDay(t) >= from && payDay(t) <= to;

/**
 * Each person's trips a pay period pays back (`from` to `to`, local dates): business trips in their
 * own car whose day (payDay) is in it, not already paid back with another period, or paid back with
 * this one (`periodId`). The same rule the database holds a line to (private.period_trips).
 */
export function periodMileage(trips: readonly TripLike[], from: string, to: string, periodId: string | null): Map<string, number> {
  const byPerson = new Map<string, number>();
  for (const t of trips) {
    if (inPeriod(t, from, to, periodId)) byPerson.set(t.user_id, roundDistance((byPerson.get(t.user_id) ?? 0) + Number(t.distance)));
  }
  return byPerson;
}

/**
 * How much of what a period pays back was driven before it: trips logged for days already paid,
 * which the period after pays back. For the note that says so under the period.
 */
export function carriedMileage(trips: readonly TripLike[], from: string, to: string, periodId: string | null): number {
  return roundDistance(trips.filter((t) => inPeriod(t, from, to, periodId) && t.trip_on < from).reduce((sum, t) => sum + Number(t.distance), 0));
}

export interface StopPoint {
  id: string;
  title: string;
  at: LatLng | null;
}

export interface StopsTrip {
  /** How far, in the unit asked for, to a tenth. */
  distance: number;
  /** The stops it counted, in order. */
  stops: Array<{ visit_id: string; title: string }>;
  /** Stops with no place on the map, left out of the distance. */
  missing: string[];
  /** Whether it starts at the shop, and whether it ends there. */
  fromShop: boolean;
  toShop: boolean;
}

/**
 * How far a day's visits are, in the order given: from the shop to the first, each to the next, and
 * back to the shop when the business's routes go back (settings.schedule.return_to_shop). The
 * schedule's own estimate (straight lines times ROAD_FACTOR, core routing.ts), so it costs nothing
 * and needs no map service; whoever logs it can change the number. Stops with no place are skipped
 * and named.
 */
export function tripFromStops(shop: LatLng | null, stops: readonly StopPoint[], options: { returnToShop: boolean; unit: DistanceUnit }): StopsTrip {
  const placed = stops.filter((s) => s.at);
  const points = [...(shop ? [shop] : []), ...placed.map((s) => s.at!), ...(shop && options.returnToShop && placed.length ? [shop] : [])];
  let meters = 0;
  for (let i = 1; i < points.length; i++) meters += haversineM([points[i - 1]!.lng, points[i - 1]!.lat], [points[i]!.lng, points[i]!.lat]);
  const distance = roundDistance((meters * ROAD_FACTOR) / (options.unit === "mi" ? M_PER_MILE : 1000));
  return {
    distance,
    stops: placed.map((s) => ({ visit_id: s.id, title: s.title })),
    missing: stops.filter((s) => !s.at).map((s) => s.title),
    fromShop: Boolean(shop && placed.length),
    toShop: Boolean(shop && options.returnToShop && placed.length),
  };
}

/** Why a trip can't be saved as it is, or null. Distances in the business's unit. */
export function tripProblem(trip: { method: "odometer" | "visits" | "typed"; start_odometer?: number | null; end_odometer?: number | null; distance?: number | null }): string | null {
  if (trip.method === "odometer") {
    const { start_odometer: start, end_odometer: end } = trip;
    if (start == null || end == null || !Number.isFinite(start) || !Number.isFinite(end)) return "Enter the odometer at the start and at the end.";
    if (start < 0 || end < 0) return "Odometer readings can't be below zero.";
    if (end <= start) return "The end reading has to be more than the start.";
    if (end - start > 2000) return "That's more than 2,000 between the readings. Check the start and end.";
    return null;
  }
  const d = trip.distance;
  if (d == null || !Number.isFinite(d) || d <= 0) return "Enter how far it was.";
  if (d > 2000) return "A trip can be up to 2,000.";
  return null;
}
