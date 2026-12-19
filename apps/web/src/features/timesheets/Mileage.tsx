/**
 * Timesheets → Mileage (Timesheets-Mileage.dc.html): the week's figures (business distance, what's
 * paid back with pay or driven in people's own cars, distance in company trucks, personal distance),
 * business distance each day split between company trucks and people's own cars, each person's, and
 * the trips grouped by person, the first two open and the rest folded to a line. A trip with a truck
 * from Equipment is a company truck's; one without is in the person's own car. Crews see their own,
 * crew leads their crew's and the office everyone's (the database decides). Business trips in
 * someone's own car are paid back with their pay where the business does (Timesheets → Pay); a
 * paid-back trip is locked until that paid mark is taken back. Crew text, so every word goes through t().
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
import { Loading, SectionSkeleton, StatsSkeleton } from "@/components/ui/Skeleton";
import { Stat, StatStrip } from "@/components/ui/StatStrip";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { downloadCsv, toCsv } from "@/lib/csv";
import { addDaysIso, dateLocale, formatMoneyCents, formatNumber, todayIn } from "@/lib/format";
import { inEnglish, t } from "@/lib/i18n";
import { hasRole, useSession } from "@/lib/session";
import { visitTitleText } from "@/lib/visitText";
import { memberName } from "../subs/memberName";
import { useCrewmates } from "./crewmates";
import { distanceLabel, odometer, purposeLabel, refreshTrips, unitOf, useTrips, type Trip } from "./mileageData";
import { axisTop, mileageWeek } from "./mileageWeek";
import { TripDialog } from "./TripDialog";
import type { TeamMember } from "./weekData";
import styles from "./Timesheets.module.css";

const weekday = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(dateLocale(), { weekday: "short", timeZone: "UTC" });
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(dateLocale(), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
/** "71¢" under a dollar, "$1.10" from one up. */
const perUnit = (rate: number) => (rate < 1 ? `${Math.round(rate * 1000) / 10}¢` : formatMoneyCents(rate));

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
  const days = Array.from({ length: 7 }, (_, i) => addDaysIso(week, i));
  const trips = useTrips(session.company.id, week, to);
  const people = usePeople(team);
  // The rate is the office's to see (crews don't get the business's pay settings).
  const rule = office ? mileageSettings(session.company.settings, businessCountry(session.company)) : null;
  const pays = Boolean(rule?.reimburse && rule.rate != null);
  const rate = pays ? rule!.rate! : null;
  const [editing, setEditing] = useState<Trip | "new" | null>(null);
  // The people whose trips are open, for the week they were opened in (else the first two are).
  const [opened, setOpened] = useState<{ week: string; ids: Set<string> } | null>(null);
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
  const face = (id: string, className?: string) => (
    <span className={cx("avatar", styles.face, className)} style={{ background: member(id)?.profile?.color ?? "var(--avatar)" }} aria-hidden="true"><Face name={name(id)} photo={member(id)?.profile?.avatar_url} /></span>
  );
  const byPerson = [...new Set(rows.map((r) => r.user_id))].sort((a, b) => name(a).localeCompare(name(b)));
  // Your own unpaid trips are yours to change; a crew lead's crew's and anyone's for the office (the database holds to it).
  const canChange = (trip: Trip) => !trip.pay_period_id && (office || trip.user_id === session.userId || isLead);
  const vehicleOf = (trip: Trip) => trip.equipment?.name ?? t("Own car");
  const w = mileageWeek(rows, days);
  const money = (distance: number) => formatMoneyCents(mileageAmount(distance, rate));
  const label = (n: number) => distanceLabel(n, unit);
  const isOpen = (id: string) => (opened?.week === week ? opened.ids.has(id) : byPerson.indexOf(id) < 2);
  const toggle = (id: string) => {
    const ids = new Set(opened?.week === week ? opened.ids : byPerson.slice(0, 2));
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    setOpened({ week, ids });
  };
  const top = axisTop(Math.max(0, ...w.perDay.map((d) => d.truck + d.own)));
  const share = (n: number) => `${((n / top) * 100).toFixed(1)}%`;
  const widest = Math.max(0, ...w.people.map((p) => p.truck + p.own));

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

  /** Where a trip stands: paid back, to be paid back with pay, or neither and why. */
  const standing = (r: Trip) => {
    if (r.pay_period_id) return <span className={styles.chip} data-tone="good" title={t("Paid back with their pay. Take back the paid mark on Pay to change it.")}>{t("Paid back")}</span>;
    if (r.purpose === "personal") return <span className={styles.chip}>{pays ? t("Not paid back") : t("Personal")}</span>;
    if (r.equipment_id) return <span className={styles.chip}>{t("Company truck")}</span>;
    if (pays) return <span className={styles.chip} data-tone="amber">{t("{amount} with pay", { amount: money(r.distance) })}</span>;
    return <span className={styles.chip}>{t("Business")}</span>;
  };

  return (
    <>
      {header(actions)}
      <div className={cx(styles.page, "m-grouped")}>
        <div className={styles.weekRow}>{weekNav}</div>
        {trips.isPending && <Loading className={styles.page}><StatsSkeleton count={4} /><SectionSkeleton rows={3} /></Loading>}
        {trips.error && <ErrorState error={trips.error} onRetry={() => trips.refetch()} />}
        {trips.data && rows.length === 0 && (
          <div className={styles.empty}>
            <EmptyState icon="truck" title={t("No trips logged this week")} action={<Button icon="plus" onClick={() => setEditing("new")}>{t("Log a trip")}</Button>}>
              {t("Log drives for work with the odometer, or from the day's visits in order.")}
            </EmptyState>
          </div>
        )}

        {rows.length > 0 && (
          <>
            <StatStrip label={t("Mileage this week")}>
              <Stat
                label={unit === "mi" ? t("Business miles") : t("Business kilometres")}
                value={label(w.business)}
                note={t("{trips} by {people}", { trips: t.plural(w.trips, { one: "{count} trip", other: "{count} trips" }), people: t.plural(byPerson.length, { one: "{count} person", other: "{count} people" }) })}
              />
              {pays ? (
                <Stat label={t("Paid back with pay")} value={money(w.own)} note={t("{distance} in their own cars at {rate} a {unit}", { distance: label(w.own), rate: perUnit(rate!), unit: unit === "mi" ? t("mile") : t("kilometre") })} />
              ) : (
                <Stat label={t("In their own cars")} value={label(w.own)} note={office ? t("not paid back") : t("business trips")} />
              )}
              <Stat label={t("In company trucks")} value={label(w.truck)} note={t("keeps each truck's odometer up to date")} />
              <Stat label={t("Personal")} value={label(w.personal)} note={t("not paid back")} />
            </StatStrip>

            <div className={styles.pair}>
              <section className={styles.chartSection} aria-labelledby="mi-days">
                <div className={styles.sectionHead}>
                  <h2 id="mi-days">{unit === "mi" ? t("Miles each day") : t("Kilometres each day")}</h2>
                  <span>{t("business trips")}</span>
                </div>
                <div
                  className={styles.dayChart}
                  role="img"
                  aria-label={days.map((d, i) => { const x = w.perDay[i]!; return `${weekday(d)} ${label(x.truck + x.own)}${x.truck && x.own ? ` (${t("{truck} in company trucks, {own} in own cars", { truck: label(x.truck), own: label(x.own) })})` : ""}`; }).join(", ")}
                >
                  <div className={styles.yAxis} aria-hidden="true"><span>{top}</span><span>{top / 2}</span><span>0</span></div>
                  <div className={styles.plot} aria-hidden="true">
                    {w.perDay.map((x, i) => (
                      <div key={days[i]} className={styles.column}>
                        {x.truck > 0 && <i style={{ height: share(x.truck), background: "var(--ts-truck)" }} />}
                        {x.own > 0 && <i style={{ height: share(x.own), background: "var(--ts-own)" }} />}
                      </div>
                    ))}
                  </div>
                  <div className={styles.xAxis} aria-hidden="true">
                    {w.perDay.map((x, i) => <span key={days[i]}><b>{x.truck + x.own ? formatNumber(roundDistance(x.truck + x.own), 1, 0) : "—"}</b>{weekday(days[i]!)}</span>)}
                  </div>
                </div>
                <div className={styles.key}>
                  <span><i style={{ background: "var(--ts-truck)" }} />{t("Company truck")}</span>
                  <span><i style={{ background: "var(--ts-own)" }} />{pays ? t("Own car, paid back") : t("Own car")}</span>
                </div>
              </section>

              <section aria-labelledby="mi-people">
                <div className={styles.sectionHead}>
                  <h2 id="mi-people">{t("By person")}</h2>
                  <span>{unit === "mi" ? t("business miles") : t("business kilometres")}</span>
                </div>
                {w.people.some((p) => p.truck + p.own > 0) ? (
                  <div className={styles.hbars}>
                    {w.people.filter((p) => p.truck + p.own > 0).map((p) => (
                      <div key={p.userId}>
                        <span className={styles.hbarName}>{face(p.userId, styles.faceSmall)}<span>{name(p.userId)}</span></span>
                        <span className={styles.hbarValue}>
                          {label(p.truck + p.own)}
                          <small>{pays && p.own > 0 ? money(p.own) : p.own === 0 ? t("company truck") : p.truck === 0 ? t("own car") : null}</small>
                        </span>
                        <span className={styles.hbar} role="img" aria-label={t("{truck} in company trucks, {own} in own cars", { truck: label(p.truck), own: label(p.own) })}>
                          {p.truck > 0 && <i style={{ width: `${((p.truck / widest) * 100).toFixed(1)}%`, background: "var(--ts-truck)" }} />}
                          {p.own > 0 && <i style={{ width: `${((p.own / widest) * 100).toFixed(1)}%`, background: "var(--ts-own)" }} />}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className={styles.note}>{t("No business trips this week.")}</p>
                )}
              </section>
            </div>

            <section aria-labelledby="mi-trips">
              <div className={styles.sectionHead}>
                <h2 id="mi-trips">{t("Trips")} <span className={styles.count}>{rows.length}</span></h2>
                <span>{t("by person, business and personal")}</span>
              </div>
              <div className={styles.tripPeople}>
                {byPerson.map((userId) => {
                  const mine = rows.filter((r) => r.user_id === userId).sort((a, b) => a.trip_on.localeCompare(b.trip_on) || a.created_at.localeCompare(b.created_at));
                  const business = roundDistance(mine.filter((r) => r.purpose === "business").reduce((s, r) => s + r.distance, 0));
                  const personal = roundDistance(mine.filter((r) => r.purpose === "personal").reduce((s, r) => s + r.distance, 0));
                  const toPay = roundDistance(mine.filter((r) => paidBack(r) && !r.pay_period_id).reduce((s, r) => s + r.distance, 0));
                  const trucks = [...new Set(mine.filter((r) => r.equipment).map((r) => r.equipment!.name))];
                  const allTruck = mine.every((r) => r.equipment_id);
                  const open = isOpen(userId);
                  if (!open) {
                    return (
                      <button key={userId} type="button" className={styles.tripFolded} aria-expanded={false} onClick={() => toggle(userId)}>
                        {face(userId)}
                        <span className={styles.tripFoldedName}>
                          <b>{name(userId)}</b>
                          <span> · {t.plural(mine.length, { one: "{count} trip", other: "{count} trips" })}{allTruck && trucks.length === 1 ? `, ${trucks[0]}` : ""}</span>
                        </span>
                        <span className={styles.quiet}>{pays && toPay > 0 ? t("{amount} to pay back", { amount: money(toPay) }) : allTruck ? t("company truck") : personal > 0 ? t("+ {distance} personal", { distance: label(personal) }) : null}</span>
                        <b className={styles.tripFoldedValue}>{label(business)}</b>
                        <Icon name="chevronRight" size={16} />
                      </button>
                    );
                  }
                  return (
                    <div key={userId} className={styles.tripGroup}>
                      <button type="button" className={styles.tripHead} aria-expanded onClick={() => toggle(userId)}>
                        {face(userId)}
                        <span className={styles.tripHeadName}>{name(userId)}</span>
                        <span className={styles.tripHeadMeta}>
                          <span><b>{label(business)}</b> {t("business")}</span>
                          {personal > 0 && <span>{t("+ {distance} personal", { distance: label(personal) })}</span>}
                          {pays && toPay > 0 && <span>{t("{amount} to pay back", { amount: money(toPay) })}</span>}
                        </span>
                        <Icon name="chevronDown" size={16} />
                      </button>
                      <div className={styles.trips}>
                        {mine.map((r) => {
                          const what = vehicleOf(r);
                          const title = r.purpose === "personal" ? t("Personal") : r.note || t("Business trip");
                          const sub = [howFar(r), r.purpose === "personal" ? r.note : null, r.stops?.length ? r.stops.map((s) => visitTitleText(s.title)).join(" → ") : null].filter(Boolean).join(" · ");
                          return (
                            <div key={r.id} className={styles.trip}>
                              <span className={styles.tripDay} title={dayLabel(r.trip_on)}>{weekday(r.trip_on)} {Number(r.trip_on.slice(8))}</span>
                              <span className={styles.tripDistance} data-personal={r.purpose === "personal" || undefined}>{label(r.distance)}</span>
                              <span className={styles.what}>
                                <span className={styles.whatTitle}><span>{title}</span></span>
                                {sub && <span className={styles.sub}><span>{sub}</span></span>}
                              </span>
                              <span className={styles.vehicle}><i style={{ background: r.equipment_id ? "var(--ts-truck)" : "var(--ts-own)" }} aria-hidden="true" />{what}</span>
                              <span className={styles.status}>{standing(r)}</span>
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
                    </div>
                  );
                })}
              </div>
              <p className={styles.note}>
                {pays
                  ? t("Business trips in someone's own car are paid back with their pay, at {rate} a {unit}. Trips in a company truck keep the truck's odometer up to date.", { rate: formatMoneyCents(rate!), unit: unit === "mi" ? t("mile") : t("kilometre") })
                  : t("Trips in a company truck keep the truck's odometer up to date.")}
              </p>
            </section>
          </>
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
