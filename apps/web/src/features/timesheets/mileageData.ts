/**
 * Mileage's data (supabase/migrations/20261211150000_mileage.sql): the trips people log, the trucks
 * they can log them in, and how far a day's visits are in order (core mileage.ts tripFromStops).
 * Everyone reads their own trips; crew leads their crew's; the office everyone's: the database decides.
 */
import { businessCountry } from "@crewtavo/core/countries";
import { distanceUnit, tripFromStops, type DistanceUnit, type StopsTrip } from "@crewtavo/core/mileage";
import { scheduleSettings } from "@crewtavo/core/routing";
import { crewPeople, onVisit } from "@crewtavo/core/visitPeople";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { api, supabase, unwrap } from "@/lib/api";
import { everyRow } from "@/lib/paging";
import { t } from "@/lib/i18n";
import type { Session } from "@/lib/session";
import { dayOrder, type MyDayVisit } from "../field/myDay";

export interface Trip {
  id: string;
  user_id: string;
  trip_on: string;
  purpose: "business" | "personal";
  method: "odometer" | "visits" | "typed";
  start_odometer: number | null;
  end_odometer: number | null;
  distance: number;
  equipment_id: string | null;
  stops: Array<{ visit_id: string | null; title: string }> | null;
  note: string | null;
  pay_period_id: string | null;
  created_at: string;
  equipment: { name: string } | null;
}

const TRIP_FIELDS = "id, user_id, trip_on, purpose, method, start_odometer, end_odometer, distance, equipment_id, stops, note, pay_period_id, created_at, equipment:equipment(name)";

export const tripsKey = (companyId: string) => ["trips", companyId];

/** After a trip changes: the lists, and the trucks whose odometer it moved. */
export function refreshTrips(queryClient: QueryClient) {
  queryClient.invalidateQueries({ queryKey: ["trips"] });
  queryClient.invalidateQueries({ queryKey: ["equipment"] });
  queryClient.invalidateQueries({ queryKey: ["pay"] });
}

/** The trips from `from` to `to` (local dates) that this person may see, newest first. */
export function useTrips(companyId: string, from: string, to: string) {
  return useQuery({
    queryKey: [...tripsKey(companyId), from, to],
    queryFn: async () => {
      const rows = await everyRow(() => supabase().from("trips").select(TRIP_FIELDS).eq("company_id", companyId).gte("trip_on", from).lte("trip_on", to), { order: { column: "trip_on", ascending: false } });
      return (rows as unknown as Trip[]).map((r) => ({ ...r, distance: Number(r.distance), start_odometer: r.start_odometer == null ? null : Number(r.start_odometer), end_odometer: r.end_odometer == null ? null : Number(r.end_odometer) }));
    },
  });
}

/** A truck or van from Equipment someone can drive a trip in, with its odometer. */
export interface Vehicle {
  id: string;
  name: string;
  meter: "hours" | "miles" | "none";
  meter_reading: number | null;
  crew_id: string | null;
}

/** Equipment in service that's driven: trucks and trailers' tow vehicles, anything with a mile meter. */
export function useVehicles(companyId: string) {
  return useQuery({
    queryKey: ["equipment", companyId, "vehicles"],
    staleTime: 60_000,
    queryFn: async () => {
      const rows = unwrap(await supabase().from("equipment").select("id, name, kind, meter, meter_reading, crew_id").eq("company_id", companyId).neq("status", "retired").order("name").limit(500));
      return rows
        .filter((e) => e.meter === "miles" || /truck|van|car|pickup/i.test(e.kind ?? ""))
        .map((e) => ({ id: e.id, name: e.name, meter: e.meter as Vehicle["meter"], meter_reading: e.meter_reading == null ? null : Number(e.meter_reading), crew_id: e.crew_id })) as Vehicle[];
    },
  });
}

/** The crews someone is on or leads, for their truck. */
export function useCrewsOf(companyId: string, userId: string | null) {
  return useQuery({
    queryKey: ["trips", companyId, "crews-of", userId],
    enabled: Boolean(userId),
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const [members, leads] = await Promise.all([
        supabase().from("crew_members").select("crew_id").eq("company_id", companyId).eq("user_id", userId!),
        supabase().from("crews").select("id").eq("company_id", companyId).eq("lead_user_id", userId!).eq("active", true),
      ]);
      return [...new Set([...unwrap(leads).map((c) => c.id), ...unwrap(members).map((m) => m.crew_id)])];
    },
  });
}

/** The business's unit: "mi" or "km". */
export const unitOf = (session: Pick<Session, "company">) => distanceUnit(businessCountry(session.company));

/** "23.4 mi", "37.7 km". */
export const distanceLabel = (n: number, unit: DistanceUnit) => `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, minimumFractionDigits: n % 1 ? 1 : 0 }).format(n)} ${unit}`;

/** A truck's odometer as it reads: 48,062.5. */
export const odometer = (n: number) => new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(n);

/**
 * How far someone's visits on a day are, in the day's order (the route the office set, else by
 * time), from the shop and back as the business's routes go: the schedule's own estimate.
 */
export async function dayTrip(session: Pick<Session, "company">, userId: string, date: string): Promise<StopsTrip & { visits: number }> {
  const [schedule, crews] = await Promise.all([
    api.get<{ visits: MyDayVisit[] }>(`/schedule?from=${date}&to=${date}`),
    supabase().from("crew_members").select("crew_id, user_id").eq("company_id", session.company.id).eq("user_id", userId),
  ]);
  const mine = crewPeople(unwrap(crews));
  const visits = schedule.visits.filter((v) => v.scheduled_on === date && v.status !== "cancelled" && onVisit(v, userId, mine)).sort(dayOrder);
  const settings = (session.company.settings ?? {}) as { depot?: { lat?: number; lng?: number } | null };
  const shop = settings.depot?.lat != null && settings.depot?.lng != null ? { lat: settings.depot.lat, lng: settings.depot.lng } : null;
  const where = (v: MyDayVisit) => v.property?.line1 ?? v.address ?? v.title;
  const trip = tripFromStops(
    shop,
    visits.map((v) => ({ id: v.id, title: v.job?.client?.display_name ? `${v.job.client.display_name}, ${where(v)}` : where(v), at: v.property?.lat != null && v.property?.lng != null ? { lat: v.property.lat, lng: v.property.lng } : null })),
    { returnToShop: scheduleSettings(session.company.settings).returnToShop, unit: unitOf(session) },
  );
  return { ...trip, visits: visits.length };
}

/** "Business" or "Personal", as the screens say it. */
export const purposeLabel = (purpose: Trip["purpose"]) => (purpose === "business" ? t("Business") : t("Personal"));
