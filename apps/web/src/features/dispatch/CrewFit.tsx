/**
 * Under a visit's crew (VisitDialog): what doesn't fit (outside the crew's zones, a skill nobody on it
 * has, a full day), and the crews that do fit, to pick with a click. Worked out here from the business's
 * zones, skills and capacity (core dispatch.ts) and the day's schedule; nothing is blocked. Shows only
 * once the business has zones, skills or a crew's capacity set. Office screen: English, as
 * VisitDialog is.
 */
import { crewFit, rankCrews, visitHours, type CrewFit } from "@crewtavo/core/dispatch";
import { useQuery } from "@tanstack/react-query";
import { Icon } from "@/components/ui/Icon";
import { api, supabase, unwrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useDispatchSetup, useJobNeeds, usePlace, skillNames } from "./dispatchData";
import styles from "./dispatch.module.css";

/** A visit on the day's schedule, as /schedule gives it. */
interface DayRow {
  id: string;
  crew_id: string | null;
  status: string;
  starts_at: string | null;
  ends_at: string | null;
  job?: { visit_duration_min?: number | null } | null;
}

const hoursText = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} ${n === 1 ? "hour" : "hours"}`;
const listNames = (names: string[]) => (names.length <= 2 ? names.join(" or ") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`);

/** Why a crew doesn't fit, a line each. */
export function fitProblems(fit: CrewFit, crewName: string, skillText: (ids: string[]) => string): string[] {
  const out: string[] = [];
  if (fit.in_zone === false) out.push(`Outside ${crewName}'s ${fit.zones.length === 1 ? "zone" : "zones"} (${listNames(fit.zones)}).`);
  if (fit.missing.length) out.push(`Nobody on it has ${skillText(fit.missing)}.`);
  if (fit.over_hours) out.push(`Over ${crewName}'s day: ${hoursText(fit.hours)} of ${fit.capacity_hours}.`);
  else if (fit.over_visits) out.push(`Over ${crewName}'s day: ${fit.visits} visits of ${fit.capacity_visits}.`);
  return out;
}

export function CrewFitNote({ visitId, jobId, propertyId, date, crewId, people, membersOf, minutes, crews, canPick, onPick }: {
  visitId: string | undefined;
  jobId: string | null;
  propertyId: string | null;
  /** The visit's day, or "" with none. */
  date: string;
  crewId: string;
  /** Who'd be on it: those picked, else the crew's own (visitPeople). */
  people: string[];
  /** A crew's own people (and its lead), for the crews it could go to instead. */
  membersOf: (crewId: string) => string[];
  /** Its length; null for anytime, which goes by its job's usual length. */
  minutes: number | null;
  crews: Array<{ id: string; name: string }>;
  canPick: boolean;
  onPick: (crewId: string) => void;
}) {
  const session = useSession();
  const setup = useDispatchSetup(session.company.id);
  const needs = useJobNeeds(jobId);
  // A job's visit opened from the job may not say where it is: the job's property, then.
  const jobPlace = useQuery({
    queryKey: ["job-property", jobId],
    enabled: Boolean(jobId) && !propertyId,
    staleTime: 5 * 60_000,
    queryFn: async () => unwrap(await supabase().from("jobs").select("property_id, visit_duration_min").eq("id", jobId!).maybeSingle()),
  });
  const place = usePlace(propertyId ?? jobPlace.data?.property_id ?? null);
  const s = setup.data;
  const capacitySet = Boolean(s && [...s.capacity.values()].some((c) => c.capacity_hours != null || c.capacity_visits != null));
  const anyRules = Boolean(s && (s.zones.length || (needs.data?.length ?? 0) > 0 || capacitySet));
  const day = useQuery({
    queryKey: ["schedule", session.company.id, date, date, ""],
    enabled: anyRules && capacitySet && /^\d{4}-\d{2}-\d{2}$/.test(date),
    staleTime: 30_000,
    queryFn: () => api.get<{ visits: DayRow[] }>(`/schedule?from=${date}&to=${date}`),
  });
  if (!s || !anyRules || !crews.length) return null;

  const hours = minutes != null ? minutes / 60 : visitHours({ job: { visit_duration_min: jobPlace.data?.visit_duration_min ?? null } });
  const others = (day.data?.visits ?? []).filter((v) => v.id !== visitId && v.status !== "cancelled" && v.status !== "unscheduled");
  const need = [...new Set((needs.data ?? []).map((n) => n.skill_id))];
  const fitFor = (id: string, onIt: string[]) =>
    crewFit({
      crew: { id, name: crews.find((c) => c.id === id)?.name ?? "", ...(s.capacity.get(id) ?? { capacity_hours: null, capacity_visits: null }) },
      place: place.data ?? null,
      zones: s.zones,
      crewZones: s.crewZones,
      needs: need,
      crewSkills: s.crewSkills,
      people: onIt,
      skillsOf: s.memberSkills,
      day: others.filter((v) => v.crew_id === id).map((v) => ({ id: v.id, hours: visitHours(v) })),
      hours,
    });
  const nameOf = (id: string) => crews.find((c) => c.id === id)?.name ?? "This crew";
  const skillText = (ids: string[]) => skillNames(ids, s.skills).replace(/, ([^,]*)$/, " or $1");
  const current = crewId ? fitFor(crewId, people) : null;
  // Another crew would bring its own people, so its fit is by the crew's skills and its members'.
  const othersFit = rankCrews(
    crews.filter((c) => c.id !== crewId).map((c) => fitFor(c.id, membersOf(c.id))),
    nameOf,
  );
  const problems = current ? fitProblems(current, nameOf(crewId), skillText) : [];
  const fits = othersFit.filter((f) => f.problems === 0).slice(0, 3);
  if (!problems.length && (current || !fits.length)) return null;
  return (
    <div className={styles.fit} aria-live="polite">
      {problems.length > 0 && (
        <ul className={styles.fitList}>
          {problems.map((p) => <li key={p}><Icon name="alert" size={14} />{p}</li>)}
        </ul>
      )}
      {canPick && (fits.length > 0 ? (
        <div className={styles.suggest}>
          <span>{current ? "Fits better:" : "Fits:"}</span>
          {fits.map((f) => (
            <button key={f.crew_id} type="button" className="tab" onClick={() => onPick(f.crew_id)}>
              {nameOf(f.crew_id)}
              {f.capacity_hours != null && <span className={styles.suggestLoad}>{hoursText(Math.max(0, f.capacity_hours - f.hours))} left</span>}
            </button>
          ))}
        </div>
      ) : problems.length > 0 && <span className="muted small">No other crew fits all of it.</span>)}
    </div>
  );
}
