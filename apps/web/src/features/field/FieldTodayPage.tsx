/**
 * The crew's day on a phone: the running clock, my visits today in order, one-tap status changes,
 * and the whole route in a maps app. A sub sees the same for the visits they're on, without a clock
 * unless the office keeps their hours.
 *
 * Mobile-Work.dc.html, My day: the date over a large title, the clock in an inset card, how many
 * visits are done with the route a tap away, then each visit as a card: its stop, time and status,
 * what and where, and its buttons. The visit to do now has the screen's one green button. On a
 * desktop or a tablet across, the clocks stand in a column beside the visits.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { choose } from "@/components/ui/Confirm";
import { Icon } from "@/components/ui/Icon";
import { MapsLink, RouteMapsLink } from "@/components/ui/MapsLink";
import { useDocumentTitle } from "@/components/ui/PageHeader";
import { RelatedList, RelatedRow, Section } from "@/components/ui/Section";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { EntityStatus, visitKindText } from "@/components/ui/StatusPill";
import { formatDate, formatTime } from "@/lib/format";
import { visitPlace } from "@/lib/maps";
import { hasRole, isSub, keepsTime, useSession } from "@/lib/session";
import { CrewEquipmentCard } from "../equipment/CrewEquipmentCard";
import { TruckStockCard } from "./MyTruckPage";
import { dayRoute } from "../schedule/dayRoute";
import { useSchedulingRights } from "../schedule/myCrews";
import { weatherRisksText } from "../paving/weatherText";
import { ClockCard } from "./ClockCard";
import { TripsCard } from "../timesheets/Mileage";
import { visitContact } from "./contact";
import { CrewClockCard } from "./CrewClockCard";
import { FieldHeader } from "./fieldUi";
import { GeofenceCard } from "./GeofenceCard";
import { CouldntDoIt, type MissedVisit } from "./CouldntDoIt";
import { InstallAppCard } from "./InstallAppCard";
import { TurnOnPushCard } from "./TurnOnPushCard";
import { SnowAvailabilityCard } from "../snow/SnowAvailabilityCard";
import { dayOrder, toDo, useMyDay, type MyDayVisit } from "./myDay";
import { OfflineNote } from "./OfflineNote";
import { SpanishOffer } from "./SpanishOffer";
import { checklistsLeft } from "./visitChecklists";
import { checklistsKey, checklistsQuery, useVisitsAhead, type ChecklistData } from "./visitQueries";
import { missReasonText } from "./visitMiss";
import { useVisitSteps } from "./visitSteps";
import { featureOn } from "@/components/shell/nav";
import { visitTitleText } from "@/lib/visitText";
import { languageChoice, msg, t } from "@/lib/i18n";

type Visit = MyDayVisit;

const clientName = (v: Visit) => visitContact(v.job?.client, v.contact).name;
const where = (v: Visit) => [clientName(v), v.property?.line1 ?? v.address].filter(Boolean).join(" · ");

/** A visit's next step, the card's main button. A scheduled visit can also go on its way first. */
const NEXT: Record<string, { status: string; label: string; icon: "play" | "check" } | null> = {
  scheduled: { status: "in_progress", label: msg("Start visit"), icon: "play" },
  en_route: { status: "in_progress", label: msg("Start visit"), icon: "play" },
  in_progress: { status: "completed", label: msg("Complete visit"), icon: "check" },
};

export function FieldTodayPage() {
  const session = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const tz = session.company.timezone;
  const [showDone, setShowDone] = useState(false);
  const [missing, setMissing] = useState<MissedVisit | null>(null);
  const isLead = useSchedulingRights().canDispatch;
  useDocumentTitle(t("My day"));
  const time = (iso: string) => formatTime(iso, tz);
  const data = useMyDay();

  const steps = useVisitSteps();
  // Complete, with something still required on the visit's checklists: asked first, with the way to them.
  const changeStatus = async (visit: { id: string; jobId: string | null }, status: string) => {
    const lists = queryClient.getQueryData<ChecklistData>(checklistsKey(visit.id));
    const left = status === "completed" && lists ? checklistsLeft(lists) : [];
    if (left.length) {
      const anyway = await choose({ title: t("The checklist isn't done"), body: t("Still needed: {names}. The office will see the checklist is unfinished.", { names: left.join(", ") }), confirmLabel: t("Complete anyway"), cancelLabel: t("Open the checklist") });
      if (anyway === false) navigate(`/field/visits/${visit.id}`);
      if (!anyway) return;
    }
    void steps.tap(visit, status);
  };

  const visits = [...(data.data?.today ?? [])].sort(dayOrder);
  const { open, now } = toDo(visits);
  const tomorrow = [...(data.data?.tomorrow ?? [])].sort(dayOrder);
  const done = visits.filter((v) => v.status === "completed");
  const route = dayRoute(visits, session.company);
  // On the phone before they're opened, the next stop first.
  useVisitsAhead([...(now ? [now] : []), ...open.filter((v) => v !== now), ...tomorrow], data.dataUpdatedAt);
  const clocks = keepsTime(session) || session.role === "crew_lead" || featureOn(session.company.settings, "snow_app");

  return (
    <div className="field-app m-grouped">
      <FieldHeader kicker={formatDate(new Date(), { weekday: "long", month: "long", year: undefined, timeZone: tz })} title={t("My day")} />

      <OfflineNote />
      {languageChoice() && <SpanishOffer />}
      {!hasRole(session, "admin", "office", "estimator") && <InstallAppCard />}
      <TurnOnPushCard installCard={!hasRole(session, "admin", "office", "estimator")} />
      {/* The clock at the property, when the company has it on: what the phone asks as they get there and leave. */}
      <GeofenceCard onStatus={(visit, status) => void changeStatus(visit, status)} />

      <div className="day-cols" data-side={clocks || undefined}>
        <div className="day-main">
          {data.isPending && (
            <Loading label={t("Loading your visits")}>
              <div className="day-list">
                {[0, 1].map((i) => (
                  <div key={i} className="day-visit">
                    <div className="day-visit-info"><Skeleton width="38%" height={14} /><Skeleton width="62%" height={18} /><Skeleton width="48%" /></div>
                  </div>
                ))}
              </div>
            </Loading>
          )}
          {data.error && !data.data && <ErrorState error={data.error} onRetry={() => data.refetch()} />}
          {data.data && visits.length === 0 && (
            <EmptyState icon="calendar" title={t("Nothing assigned to you today")} action={isLead && <Link className="btn" to="/schedule">{t("Open the schedule")}</Link>}>
              {tomorrow.length ? t("Tomorrow's visits are below.") : undefined}
            </EmptyState>
          )}

          {visits.length > 0 && (
            <div className="day-progress">
              <div className="day-progress-line">
                <span aria-hidden="true">{t.plural(visits.length, { one: "{done} of {count} visit done", other: "{done} of {count} visits done" }, { done: done.length })}</span>
                {route.stops.length > 1 && <RouteMapsLink className="day-route" route={route}>{t("Route in maps")}</RouteMapsLink>}
              </div>
              <div className="progress" role="progressbar" aria-label={t("Visits done")} aria-valuemin={0} aria-valuemax={visits.length} aria-valuenow={done.length} aria-valuetext={t.plural(visits.length, { one: "{done} of {count} visit done", other: "{done} of {count} visits done" }, { done: done.length })}><span style={{ width: `${(done.length / visits.length) * 100}%` }} /></div>
            </div>
          )}

          {open.length > 0 && (
            <div className="day-list">
              {open.map((v, i) => (
                <DayVisit key={v.id} visit={v} index={i} now={v.id === now?.id} when={v.starts_at ? time(v.starts_at) : null} going={steps.goingFor(v.id)} onStatus={(status) => void changeStatus({ id: v.id, jobId: v.job?.id ?? null }, status)} onMiss={() => setMissing({ id: v.id, title: v.title, jobId: v.job?.id ?? null, status: v.status, day: v.scheduled_on })} />
              ))}
            </div>
          )}

          {done.length > 0 && (
            <Section
              title={
                <button type="button" className="day-done-toggle" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
                  <Icon name={showDone ? "chevronDown" : "chevronRight"} size={16} />
                  {t("Done today")}
                </button>
              }
              count={done.length}
            >
              {showDone && (
                <RelatedList>
                  {done.map((v) => (
                    <RelatedRow key={v.id} to={`/field/visits/${v.id}`} lead={<span className="rel-icon" data-tone="good"><Icon name="check" size={15} /></span>} title={visitTitleText(v.title)} sub={clientName(v)} />
                  ))}
                </RelatedList>
              )}
            </Section>
          )}

          {tomorrow.length > 0 && (
            <Section title={t("Tomorrow")} count={tomorrow.length}>
              <RelatedList>
                {tomorrow.map((v) => (
                  <RelatedRow key={v.id} to={`/field/visits/${v.id}`} lead={v.starts_at ? time(v.starts_at) : t("Anytime")} title={visitTitleText(v.title)} sub={where(v)} />
                ))}
              </RelatedList>
            </Section>
          )}

          {!isSub(session) && <TripsCard />}
          {!isSub(session) && <CrewEquipmentCard />}
          {!isSub(session) && featureOn(session.company.settings, "inventory_app") && <TruckStockCard />}
        </div>

        {clocks && (
          <div className="day-side">
            {keepsTime(session) && <ClockCard visits={open.filter((v) => v.status === "in_progress").map((v) => ({ id: v.id, title: v.title, job_id: v.job?.id ?? null }))} />}
            {session.role === "crew_lead" && <CrewClockCard visits={data.data?.today ?? []} />}
            {featureOn(session.company.settings, "snow_app") && <SnowAvailabilityCard />}
          </div>
        )}
      </div>
      {missing && <CouldntDoIt visit={missing} onClose={() => setMissing(null)} />}
    </div>
  );
}

/**
 * One of today's visits: its stop on the route, time and status, what and where (the whole card
 * opens it), and its buttons. The one to do now has the green button, full width where the thumb
 * is; the others have quiet ones.
 */
function DayVisit({ visit: v, index, now, when, going, onStatus, onMiss }: { visit: Visit; index: number; now: boolean; when: string | null; going: string | null; onStatus: (status: string) => void; onMiss: () => void }) {
  const next = NEXT[v.status];
  const place = visitPlace(v);
  // Under way: what its checklists still need, as the visit's own screen counts it. Nothing until they've loaded.
  const lists = useQuery({ ...checklistsQuery(useQueryClient(), useSession().company.id, v.id, v.job?.id ?? null), enabled: v.status === "in_progress", meta: { silent: true } });
  const left = v.status === "in_progress" && lists.data ? checklistsLeft(lists.data).length : 0;
  // Its stop on the route the office or crew lead set; one with no time is told apart by its place in the day.
  const stop = v.route_order ?? (v.starts_at ? null : index + 1);
  const titleId = `day-visit-${v.id}`;
  // Under way, they're there: no Directions. Scheduled, they can say they're on their way first.
  const directions = place && v.status !== "in_progress" && (
    <MapsLink className="btn" place={place}>{t("Directions")}</MapsLink>
  );
  const onMyWay = v.status === "scheduled" && <Button loading={going === "en_route"} onClick={() => onStatus("en_route")}>{t("On my way")}</Button>;
  const miss = v.misses?.[0];
  const couldnt = (v.status === "en_route" || v.status === "in_progress") && <Button onClick={onMiss}>{t("Couldn't do it")}</Button>;
  const quiet = [directions, onMyWay, couldnt, !now && next && <Button loading={going === next.status} onClick={() => onStatus(next.status)}>{t(next.label)}</Button>].filter(Boolean);
  return (
    <article className="day-visit" data-now={now || undefined} aria-labelledby={titleId}>
      <div className="day-visit-info">
        <div className="day-visit-top">
          {stop != null && <span className="stop-chip">{t("Stop {number}", { number: stop })}</span>}
          {when ? <span className="tabular">{when}</span> : v.route_order != null && <span>{t("Anytime")}</span>}
          <EntityStatus kind="visit" status={v.status} />
          {v.kind !== "job" && <span className="chip">{visitKindText(v.kind)}</span>}
          {v.series_total && v.series_total > 1 && <span className="chip">{t("Day {day} of {days}", { day: v.series_day, days: v.series_total })}</span>}
        </div>
        <Link to={`/field/visits/${v.id}`} className="day-visit-link">
          <span className="day-visit-title" id={titleId}>{visitTitleText(v.title)}</span>
          {where(v) && <span className="day-visit-where">{where(v)}</span>}
        </Link>
        {miss && <div className="day-visit-warn"><Icon name="alert" size={15} />{t("Couldn't do it: {reason}", { reason: missReasonText(miss.reason) })}</div>}
        {v.hold_reason && <div className="day-visit-warn"><Icon name="cloud" size={15} />{t("Weather: {reason}", { reason: weatherRisksText(v.hold_reason) })}</div>}
      </div>
      {(quiet.length > 0 || (now && next)) && (
        <div className="day-visit-acts">
          {left > 0 && <div className="visit-left" id={`day-left-${v.id}`}><Icon name="checklist" size={16} />{t(left === 1 ? msg("{count} required left", "one") : "{count} required left", { count: left })}</div>}
          {quiet.length > 0 && <div className="day-visit-quiet" data-count={quiet.length}>{quiet.map((b, i) => <Fragment key={i}>{b}</Fragment>)}</div>}
          {/* The next step last and full width, where the thumb is. */}
          {now && next && (
            <Button variant="primary" block loading={going === next.status} aria-describedby={left > 0 ? `day-left-${v.id}` : undefined} onClick={() => onStatus(next.status)}>{t(next.label)}</Button>
          )}
        </div>
      )}
    </article>
  );
}
