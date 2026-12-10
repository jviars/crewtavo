/**
 * Timesheets → Mileage: the week's trips, by person, as hours are. Crews see their own, crew leads
 * their crew's and the office everyone's (the database decides). Business trips in someone's own
 * car are paid back with their pay where the business does (Timesheets → Pay); a paid-back trip is
 * locked until that paid mark is taken back. Crew text, so every word goes through t().
 * My day's Trips today (TripsCard) logs the day's trip from the phone.
 */
import { businessCountry } from "@crewtavo/core/countries";
import { mileageAmount, mileageSettings, paidBack, roundDistance } from "@crewtavo/core/mileage";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Face } from "@/components/ui/Avatar";
import { Button, cx } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { RelatedList, RelatedRow, Section } from "@/components/ui/Section";
import { Loading, SectionSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { supabase, unwrap } from "@/lib/api";
import { downloadCsv, toCsv } from "@/lib/csv";
import { addDaysIso, dateLocale, formatMoneyCents, todayIn } from "@/lib/format";
import { inEnglish, t } from "@/lib/i18n";
import { hasRole, useSession } from "@/lib/session";
import { memberName } from "../subs/memberName";
import { useCrewmates } from "./crewmates";
import { distanceLabel, odometer, purposeLabel, refreshTrips, unitOf, useTrips, type Trip } from "./mileageData";
import { TripDialog } from "./TripDialog";
import type { TeamMember } from "./weekData";
import styles from "./Timesheets.module.css";

const weekday = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(dateLocale(), { weekday: "short", timeZone: "UTC" });
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(dateLocale(), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/** How a trip's distance was found, as its row says it: "48,000 → 48,062", "4 stops", "Typed". */
function howFar(trip: Trip) {
  if (trip.method === "odometer" && trip.start_odometer != null && trip.end_odometer != null) return `${odometer(trip.start_odometer)} → ${odometer(trip.end_odometer)}`;
  if (trip.method === "visits") return t.plural(trip.stops?.length ?? 0, { one: "{count} stop", other: "{count} stops" });
  return t("Typed");
}

/** Who can log a trip for whom: everyone for themselves, a crew lead for their crew, the office for the team. */
function usePeople(team: TeamMember[]) {
  const session = useSession();
  const office = hasRole(session, "admin", "office");
  const crew = useCrewmates(session.role === "crew_lead");
  return team
    .filter((m) => m.active && !m.sub && (office || m.user_id === session.userId || (session.role === "crew_lead" && crew.has(m.user_id))))
    .map((m) => ({ user_id: m.user_id, name: memberName(m, t("Team member")) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function Mileage({ header, weekNav, week, team }: { header: (actions: ReactNode) => ReactNode; weekNav: ReactNode; week: string; team: TeamMember[] }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const unit = unitOf(session);
  const tz = session.company.timezone;
  const office = hasRole(session, "admin", "office");
  const isLead = session.role === "crew_lead";
  const to = addDaysIso(week, 6);
  const trips = useTrips(session.company.id, week, to);
  const people = usePeople(team);
  // The rate is the office's to see (crews don't get the business's pay settings).
  const rule = office ? mileageSettings(session.company.settings, businessCountry(session.company)) : null;
  const pays = Boolean(rule?.reimburse && rule.rate != null);
  const [editing, setEditing] = useState<Trip | "new" | null>(null);
  const today = todayIn(tz);
  const thisWeek = today >= week && today <= to;

  const remove = useMutation({
    meta: { success: t("Trip deleted") },
    mutationFn: async (trip: Trip) => unwrap(await supabase().from("trips").delete().eq("id", trip.id)),
    onSuccess: () => refreshTrips(queryClient),
  });
  const askRemove = async (trip: Trip) =>
    (await confirm({ title: t("Delete this trip?"), body: trip.equipment ? t("{truck}'s odometer goes back to its reading before it.", { truck: trip.equipment.name }) : undefined, confirmLabel: t("Delete"), danger: true })) && remove.mutate(trip);

  const rows = trips.data ?? [];
  const name = (id: string) => memberName(team.find((m) => m.user_id === id), t("Team member"));
  const member = (id: string) => team.find((m) => m.user_id === id);
  const byPerson = [...new Set(rows.map((r) => r.user_id))].sort((a, b) => name(a).localeCompare(name(b)));
  // Your own unpaid trips are yours to change; a crew lead's crew's and anyone's for the office (the database holds to it).
  const canChange = (trip: Trip) => !trip.pay_period_id && (office || trip.user_id === session.userId || isLead);
  const vehicleOf = (trip: Trip) => trip.equipment?.name ?? t("Own car");

  // A file for the books or taxes: its dates and numbers written the English way whatever language the screen is in.
  const exportCsv = () =>
    downloadCsv(
      `mileage-${week}.csv`,
      inEnglish(() => toCsv(
        [...rows].sort((a, b) => a.trip_on.localeCompare(b.trip_on) || name(a.user_id).localeCompare(name(b.user_id))).map((r) => ({
          person: name(r.user_id), date: r.trip_on, purpose: purposeLabel(r.purpose), distance: r.distance.toFixed(1), how: r.method === "odometer" ? t("Odometer") : r.method === "visits" ? t("Day's visits") : t("Typed"),
          start: r.start_odometer ?? "", end: r.end_odometer ?? "", vehicle: vehicleOf(r), stops: (r.stops ?? []).map((s) => s.title).join(" · "), note: r.note ?? "",
          paid_back: r.pay_period_id ? t("Yes") : paidBack(r) ? t("Not yet") : "",
        })),
        [
          { key: "person", label: t("Person") }, { key: "date", label: t("Date") }, { key: "purpose", label: t("Trip for") }, { key: "distance", label: unit === "mi" ? t("Miles") : t("Kilometres") }, { key: "how", label: t("How far") },
          { key: "start", label: t("Odometer at the start") }, { key: "end", label: t("Odometer at the end") }, { key: "vehicle", label: t("Driven in") }, { key: "stops", label: t("Stops") }, { key: "note", label: t("Note") }, { key: "paid_back", label: t("Paid back") },
        ],
      )),
    );

  const actions = (
    <>
      <Menu title={t("Mileage")} items={[{ label: t("Download as spreadsheet"), icon: "download", onSelect: exportCsv, disabled: !rows.length }]} />
      <Button icon="plus" onClick={() => setEditing("new")}>{t("Log a trip")}</Button>
    </>
  );

  return (
    <>
      {header(actions)}
      <div className={cx(styles.list, "m-grouped")}>
        {weekNav}
        {trips.isPending && <Loading><div className={styles.list}>{[0, 1].map((i) => <SectionSkeleton key={i} rows={2} />)}</div></Loading>}
        {trips.error && <ErrorState error={trips.error} onRetry={() => trips.refetch()} />}
        {trips.data && rows.length === 0 && (
          <div className={styles.empty}>
            <EmptyState icon="truck" title={t("No trips logged this week")} action={<Button icon="plus" onClick={() => setEditing("new")}>{t("Log a trip")}</Button>}>
              {t("Log drives for work with the odometer, or from the day's visits in order.")}
            </EmptyState>
          </div>
        )}

        {byPerson.map((userId) => {
          const mine = rows.filter((r) => r.user_id === userId);
          const business = roundDistance(mine.filter((r) => r.purpose === "business").reduce((s, r) => s + r.distance, 0));
          const personal = roundDistance(mine.filter((r) => r.purpose === "personal").reduce((s, r) => s + r.distance, 0));
          const toPay = roundDistance(mine.filter((r) => paidBack(r) && !r.pay_period_id).reduce((s, r) => s + r.distance, 0));
          const m = member(userId);
          return (
            <section key={userId} className={styles.person} aria-labelledby={`mi-${userId}`}>
              <div className={styles.head}>
                <span className={cx("avatar", styles.face)} style={{ background: m?.profile?.color ?? "var(--text-3)" }}><Face name={name(userId)} photo={m?.profile?.avatar_url} /></span>
                <h2 className={styles.name} id={`mi-${userId}`}>{name(userId)}</h2>
                <span className={styles.hours}><b>{distanceLabel(business, unit)}</b> {t("business")}</span>
                {personal > 0 && <span className={styles.quiet}>{t("+ {distance} personal", { distance: distanceLabel(personal, unit) })}</span>}
                {pays && toPay > 0 && <span className={styles.quiet}>{t("{amount} to pay back", { amount: formatMoneyCents(mileageAmount(toPay, rule!.rate)) })}</span>}
              </div>
              <div>
                {mine.map((r) => {
                  const what = vehicleOf(r);
                  return (
                    <div key={r.id} className={styles.entry}>
                      <span className={styles.when}>
                        <span className={styles.entryDay} title={dayLabel(r.trip_on)}>{weekday(r.trip_on)}</span>
                        <span className={styles.time}>{howFar(r)}</span>
                      </span>
                      <span className={styles.what}>
                        <span className={styles.whatTitle}>{what}</span>
                        {(r.note || r.stops?.length) && (
                          <span className={styles.sub}>
                            {r.note && <span>{r.note}</span>}
                            {r.stops?.length ? <span>{r.stops.map((s) => s.title).join(" → ")}</span> : null}
                          </span>
                        )}
                      </span>
                      <span className={styles.entryHours} data-unpaid={r.purpose === "personal" ? "" : undefined}>{distanceLabel(r.distance, unit)}</span>
                      <span className={styles.status}>
                        {r.pay_period_id ? (
                          <span title={t("Paid back with their pay. Take back the paid mark on Pay to change it.")}><StatusPill label={t("Paid back")} tone="good" /></span>
                        ) : (
                          <StatusPill label={purposeLabel(r.purpose)} tone={r.purpose === "business" ? "info" : "muted"} />
                        )}
                      </span>
                      <span className={styles.more}>
                        {canChange(r) && (
                          <Menu
                            triggerClassName="btn btn-sm btn-ghost btn-icon"
                            title={`${weekday(r.trip_on)} · ${what}`}
                            items={[
                              { label: t("Edit"), icon: "edit", onSelect: () => setEditing(r) },
                              { separator: true },
                              { label: t("Delete"), icon: "trash", danger: true, onSelect: () => void askRemove(r) },
                            ]}
                          />
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
        {rows.length > 0 && (
          <p className={styles.note}>
            {pays
              ? t("Business trips in someone's own car are paid back with their pay, at {rate} a {unit}. Trips in a company truck keep the truck's odometer up to date.", { rate: formatMoneyCents(rule!.rate!), unit: unit === "mi" ? t("mile") : t("kilometre") })
              : t("Trips in a company truck keep the truck's odometer up to date.")}
          </p>
        )}
      </div>

      {editing && <TripDialog trip={editing === "new" ? null : editing} people={people} defaultDate={thisWeek ? today : week} onClose={() => setEditing(null)} />}
    </>
  );
}

/**
 * My day's Trips today: what's logged for today, and Log a trip. For everyone on the team with a
 * login (not subs: they're paid by the job).
 */
export function TripsCard() {
  const session = useSession();
  const unit = unitOf(session);
  const today = todayIn(session.company.timezone);
  const trips = useTrips(session.company.id, today, today);
  const [logging, setLogging] = useState<Trip | "new" | null>(null);
  const mine = (trips.data ?? []).filter((r) => r.user_id === session.userId);
  return (
    <Section title={t("Trips today")} count={mine.length || undefined} action={<button type="button" onClick={() => setLogging("new")}><Icon name="plus" size={14} />{t("Log a trip")}</button>}>
      {mine.length > 0 && (
        <RelatedList>
          {mine.map((r) => (
            <RelatedRow
              key={r.id}
              onClick={r.pay_period_id ? undefined : () => setLogging(r)}
              title={distanceLabel(r.distance, unit)}
              detail={purposeLabel(r.purpose)}
              sub={[r.equipment?.name ?? t("Own car"), howFar(r), r.note]}
            />
          ))}
        </RelatedList>
      )}
      {logging && <TripDialog trip={logging === "new" ? null : logging} onClose={() => setLogging(null)} />}
    </Section>
  );
}
