/**
 * Dispatch's data (supabase/migrations/20261211151000_dispatch_zones_skills.sql): zones and the crews
 * that work them, skills and who has them, crews' capacity, and what a job needs. Everyone on the team
 * reads them; the office changes them (Settings → Zones and skills, Settings → Crews). The fit itself
 * is core dispatch.ts.
 */
import { groupIds, type Zone, type ZoneArea } from "@crewtavo/core/dispatch";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { supabase, unwrap } from "@/lib/api";
import { everyRow } from "@/lib/paging";

export interface ZoneRow extends Zone {
  color: string | null;
}

export interface Skill {
  id: string;
  name: string;
}

export interface DispatchSetup {
  zones: ZoneRow[];
  /** Crew → its zones' ids. */
  crewZones: Map<string, string[]>;
  skills: Skill[];
  /** Person → their skills' ids. */
  memberSkills: Map<string, string[]>;
  /** Crew → its own skills' ids. */
  crewSkills: Map<string, string[]>;
  /** Each crew's day: hours and visits it takes on, if set. */
  capacity: Map<string, { capacity_hours: number | null; capacity_visits: number | null }>;
}

export const dispatchKey = (companyId: string) => ["dispatch-setup", companyId];

/** After zones, skills or capacity change: the setup, and the screens that show crews. */
export function refreshDispatch(queryClient: QueryClient, companyId: string) {
  queryClient.invalidateQueries({ queryKey: dispatchKey(companyId) });
  queryClient.invalidateQueries({ queryKey: ["crews-settings", companyId] });
  queryClient.invalidateQueries({ queryKey: ["job-needs"] });
}

export async function loadDispatch(companyId: string): Promise<DispatchSetup> {
  const [zones, crewZones, skills, memberSkills, crewSkills, crews] = await Promise.all([
    supabase().from("zones").select("id, name, color, zips, area").eq("company_id", companyId).order("name").limit(500),
    everyRow(() => supabase().from("crew_zones").select("crew_id, zone_id").eq("company_id", companyId), { key: ["crew_id", "zone_id"] }),
    supabase().from("skills").select("id, name").eq("company_id", companyId).order("name").limit(500),
    everyRow(() => supabase().from("member_skills").select("user_id, skill_id").eq("company_id", companyId), { key: ["user_id", "skill_id"] }),
    everyRow(() => supabase().from("crew_skills").select("crew_id, skill_id").eq("company_id", companyId), { key: ["crew_id", "skill_id"] }),
    supabase().from("crews").select("id, capacity_hours, capacity_visits").eq("company_id", companyId).limit(500),
  ]);
  return {
    zones: unwrap(zones).map((z) => ({ ...z, area: (z.area ?? null) as ZoneArea | null })),
    crewZones: groupIds(crewZones, (r) => r.crew_id, (r) => r.zone_id),
    skills: unwrap(skills),
    memberSkills: groupIds(memberSkills, (r) => r.user_id, (r) => r.skill_id),
    crewSkills: groupIds(crewSkills, (r) => r.crew_id, (r) => r.skill_id),
    capacity: new Map(unwrap(crews).map((c) => [c.id, { capacity_hours: c.capacity_hours == null ? null : Number(c.capacity_hours), capacity_visits: c.capacity_visits }])),
  };
}

export function useDispatchSetup(companyId: string, enabled = true) {
  return useQuery({ queryKey: dispatchKey(companyId), enabled, staleTime: 60_000, queryFn: () => loadDispatch(companyId) });
}

/** What a job needs: its own skills and its services' (the job_skill_needs view, read as you). */
export function useJobNeeds(jobId: string | null | undefined) {
  return useQuery({
    queryKey: ["job-needs", jobId],
    enabled: Boolean(jobId),
    staleTime: 60_000,
    queryFn: async () => unwrap(await supabase().from("job_skill_needs").select("skill_id, source").eq("job_id", jobId!)) as Array<{ skill_id: string; source: "job" | "service" }>,
  });
}

/** Where a property is, for the zones it's in. */
export function usePlace(propertyId: string | null | undefined) {
  return useQuery({
    queryKey: ["property-place", propertyId],
    enabled: Boolean(propertyId),
    staleTime: 5 * 60_000,
    queryFn: async () => unwrap(await supabase().from("properties").select("lat, lng, postal_code").eq("id", propertyId!).maybeSingle()),
  });
}

/** "Irrigation, CDL", from skill ids. */
export const skillNames = (ids: readonly string[], skills: readonly Skill[] | undefined) =>
  ids.map((id) => skills?.find((s) => s.id === id)?.name).filter(Boolean).join(", ");
