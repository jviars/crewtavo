/**
 * Log a trip, or fix one: the day, how far (the odometer at the start and end, the day's visits in
 * order, or typed), business or personal, and the truck from Equipment it was driven in, if any.
 * Crews log their own on the phone (My day) and on Timesheets → Mileage, so every word goes through
 * t(). A trip in a truck moves the truck's odometer (the database does: 20261211150000_mileage.sql).
 */
import { paidBack, tripProblem, type StopsTrip } from "@crewtavo/core/mileage";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import { supabase, unwrap } from "@/lib/api";
import { todayIn } from "@/lib/format";
import { t } from "@/lib/i18n";
import { hasRole, useSession } from "@/lib/session";
import { visitTitleText } from "@/lib/visitText";
import { dayTrip, distanceLabel, odometer, refreshTrips, unitOf, useCrewsOf, useVehicles, type Trip } from "./mileageData";
import styles from "./Timesheets.module.css";

type Method = Trip["method"];
const decimal = (value: string) => value.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1");
const num = (value: string) => (value.trim() === "" ? null : Number(value));

export function TripDialog({ trip, people, defaultDate, onClose }: { trip: Trip | null; people?: Array<{ user_id: string; name: string }>; defaultDate?: string; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const unit = unitOf(session);
  const today = todayIn(session.company.timezone);
  const [userId, setUserId] = useState(trip?.user_id ?? session.userId);
  const [date, setDate] = useState(trip?.trip_on ?? defaultDate ?? today);
  const [method, setMethod] = useState<Method>(trip?.method ?? "odometer");
  const [purpose, setPurpose] = useState<Trip["purpose"]>(trip?.purpose ?? "business");
  // "": their own car.
  const [vehicle, setVehicle] = useState<string | null>(trip ? (trip.equipment_id ?? "") : null);
  const [start, setStart] = useState(trip?.start_odometer != null ? String(trip.start_odometer) : "");
  const [end, setEnd] = useState(trip?.end_odometer != null ? String(trip.end_odometer) : "");
  const [distance, setDistance] = useState(trip && trip.method !== "odometer" ? String(trip.distance) : "");
  const [note, setNote] = useState(trip?.note ?? "");
  const vehicles = useVehicles(session.company.id);
  const crews = useCrewsOf(session.company.id, userId);
  const office = hasRole(session, "admin", "office", "crew_lead");

  // A new trip starts in the person's crew's truck, at its last reading.
  const crewTruck = vehicles.data?.find((v) => v.crew_id && crews.data?.includes(v.crew_id) && v.meter === "miles");
  useEffect(() => {
    if (vehicle !== null || !vehicles.data || !crews.data) return;
    setVehicle(crewTruck?.id ?? "");
    if (crewTruck?.meter_reading != null && !start) setStart(String(crewTruck.meter_reading));
  }, [vehicle, vehicles.data, crews.data, crewTruck, start]);
  const truck = vehicles.data?.find((v) => v.id === vehicle);
  const pickTruck = (id: string) => {
    setVehicle(id);
    const picked = vehicles.data?.find((v) => v.id === id);
    if (!trip && picked?.meter_reading != null && method === "odometer") setStart(String(picked.meter_reading));
  };

  // From the day's visits: worked out as the day and person change, and the number can be changed.
  const route = useQuery({
    queryKey: ["trips", session.company.id, "day-route", userId, date],
    enabled: method === "visits" && Boolean(date),
    queryFn: () => dayTrip(session, userId, date),
  });
  const [routeFor, setRouteFor] = useState<StopsTrip | null>(null);
  useEffect(() => {
    if (method !== "visits" || !route.data || route.data === routeFor) return;
    setRouteFor(route.data);
    if (route.data.distance > 0 && (!trip || trip.method !== "visits" || routeFor)) setDistance(String(route.data.distance));
  }, [method, route.data, routeFor, trip]);

  const startN = num(start);
  const endN = num(end);
  const driven = method === "odometer" && startN != null && endN != null && endN > startN ? Math.round((endN - startN) * 10) / 10 : null;
  const lowStart = method === "odometer" && truck?.meter_reading != null && startN != null && startN < truck.meter_reading && !trip;

  const save = useMutation({
    meta: { inline: true, success: trip ? t("Trip saved") : t("Trip logged") },
    mutationFn: async () => {
      const typed = num(distance);
      const problem = tripProblem({ method, start_odometer: startN, end_odometer: endN, distance: typed });
      // Shown in Spanish through the error table (core i18n/es/errors.ts), as the database's are.
      if (problem) throw new Error(problem);
      const row = {
        trip_on: date,
        purpose,
        method,
        start_odometer: method === "odometer" ? startN : null,
        end_odometer: method === "odometer" ? endN : null,
        // The database works an odometer trip's distance out from its readings.
        distance: method === "odometer" ? driven! : typed!,
        equipment_id: vehicle || null,
        stops: method === "visits" ? (route.data?.stops ?? trip?.stops ?? null) : null,
        note: note.trim() || null,
      };
      if (trip) unwrap(await supabase().from("trips").update(row).eq("id", trip.id));
      else unwrap(await supabase().from("trips").insert({ ...row, company_id: session.company.id, user_id: userId }));
    },
    onSuccess: () => {
      refreshTrips(queryClient);
      onClose();
    },
  });

  const methods: Array<{ value: Method; label: string; icon: "gauge" | "map" | "edit" }> = [
    { value: "odometer", label: t("Odometer"), icon: "gauge" },
    { value: "visits", label: t("My visits"), icon: "map" },
    { value: "typed", label: t("Type it"), icon: "edit" },
  ];
  const whoseVisits = userId === session.userId ? t("My visits") : t("Their visits");
  const ownCar = !vehicle;
  const pays = paidBack({ purpose, equipment_id: vehicle || null });

  return (
    <Dialog open onClose={onClose} title={trip ? t("Edit trip") : t("Log a trip")} description={t("Drives for work, with how far. A trip in a truck keeps the truck's odometer up to date.")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        {office && !trip && people && people.length > 1 && (
          <Field label={t("Person")}>
            <Select className="select" value={userId} onChange={(e) => { setUserId(e.target.value); setVehicle(null); }}>
              {people.map((p) => <option key={p.user_id} value={p.user_id}>{p.name}</option>)}
            </Select>
          </Field>
        )}
        <div className="form-grid">
          <Field label={t("Date")}><input className="input" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} required /></Field>
          <Field label={t("Driven in")}>
            <Select className="select" value={vehicle ?? ""} onChange={(e) => pickTruck(e.target.value)} disabled={vehicle === null && !vehicles.error}>
              <option value="">{t("My own car")}</option>
              {(vehicles.data ?? []).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </Select>
          </Field>
        </div>

        <div className="field">
          <span id="trip-how">{t("How far")}</span>
          <div className="segmented" role="group" aria-labelledby="trip-how">
            {methods.map((m) => (
              <button key={m.value} type="button" aria-pressed={method === m.value} onClick={() => setMethod(m.value)}>
                <Icon name={m.icon} size={14} />
                {m.value === "visits" ? whoseVisits : m.label}
              </button>
            ))}
          </div>
        </div>

        {method === "odometer" && (
          <div className="form-grid">
            <Field label={t("Start")} hint={truck?.meter_reading != null ? t("{name} last read {reading}", { name: truck.name, reading: odometer(truck.meter_reading) }) : undefined} error={lowStart ? t("That's below the truck's last reading.") : null}>
              <DecimalInput className="input" inputMode="decimal" value={start} onChange={(e) => setStart(decimal(e.target.value))} placeholder="48000" aria-label={t("Odometer at the start")} />
            </Field>
            <Field label={t("End")} hint={driven != null ? distanceLabel(driven, unit) : undefined}>
              <DecimalInput className="input" inputMode="decimal" value={end} onChange={(e) => setEnd(decimal(e.target.value))} placeholder="48062" aria-label={t("Odometer at the end")} />
            </Field>
          </div>
        )}

        {method === "visits" && (
          <div className={styles.tripRoute}>
            {route.isPending ? (
              <p className="muted">{t("Working it out from the day's visits…")}</p>
            ) : route.error ? (
              <p className="muted">{t("The day's visits couldn't be loaded. Type how far instead.")}</p>
            ) : route.data && route.data.stops.length === 0 ? (
              <p className="muted">{route.data.visits ? t("None of that day's visits has an address on the map. Type how far instead.") : t("No visits that day. Pick another day, or type how far.")}</p>
            ) : route.data ? (
              <>
                <ol className={styles.tripStops} aria-label={t("Stops")}>
                  {route.data.fromShop && <li>{t("Shop")}</li>}
                  {route.data.stops.map((s) => <li key={s.visit_id}>{visitTitleText(s.title)}</li>)}
                  {route.data.toShop && <li>{t("Shop")}</li>}
                </ol>
                <p className="hint">
                  {t("About {distance} by road, from straight lines between the stops. Change it if your odometer says otherwise.", { distance: distanceLabel(route.data.distance, unit) })}
                  {route.data.missing.length > 0 && ` ${t("Left out, with no address on the map: {stops}.", { stops: route.data.missing.map((title) => visitTitleText(title)).join(", ") })}`}
                </p>
              </>
            ) : null}
          </div>
        )}

        {method !== "odometer" && (
          <Field label={t("Distance")}>
            <span className="input-group">
              <DecimalInput className="input" inputMode="decimal" value={distance} onChange={(e) => setDistance(decimal(e.target.value))} placeholder="0" aria-label={t("Distance")} />
              <span className="addon addon-right addon-unit">{unit}</span>
            </span>
          </Field>
        )}

        <div className="field">
          <span id="trip-purpose">{t("Trip for")}</span>
          <div className="segmented" role="group" aria-labelledby="trip-purpose">
            <button type="button" aria-pressed={purpose === "business"} onClick={() => setPurpose("business")}>{t("Business")}</button>
            <button type="button" aria-pressed={purpose === "personal"} onClick={() => setPurpose("personal")}>{t("Personal")}</button>
          </div>
          {purpose === "business" && ownCar && <span className="hint">{t("Business trips in your own car can be paid back with your pay, where the business does.")}</span>}
          {purpose === "personal" && !ownCar && <span className="hint">{t("Personal use of a company truck is kept on record for taxes.")}</span>}
        </div>

        <Field label={t("Note")} optional>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder={pays ? t("Supply house run") : undefined} />
        </Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="check" loading={save.isPending}>{trip ? t("Save") : t("Log trip")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
