/**
 * What a visit's screen reads (FieldVisitPage), in one place so My day can fetch it ahead: today's
 * and tomorrow's visits are on the phone before anyone opens them, for a job site with no signal
 * (lib/offline.ts keeps them, "field-visit", "checklist" and "job" among the queries worth having).
 */
import { onlineManager, queryOptions, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { supabase, unwrap, unwrapOne } from "@/lib/api";
import { keepsDayOffline } from "@/lib/offline";
import { isSub, useSession, type Session } from "@/lib/session";
import { msg } from "@/lib/i18n";
import { customFieldsQuery } from "../customFields/CustomFields";
import { jobMaterialsQuery } from "../jobs/JobMaterials";
import { jobScopeQuery } from "../jobs/ScopeOfWork";
import { guideQuery } from "../kb/kbData";
import { PLAN_FIELDS, type PlanFile } from "../plans/plans";
import type { VisitContact } from "./contact";
import { pendingChecklistSaves, pendingVisitSave, withWaitingStep, type ChecklistSave, type VisitNotesSave } from "./fieldActions";
import { visitExtrasQuery } from "./FieldExtras";
import type { MyDayVisit } from "./myDay";
import { visitChecklists, type ChecklistItem } from "./visitChecklists";
import { MISS_FIELDS } from "./visitMiss";

/** The visit itself, with what's still waiting to send from this phone on top. */
export const visitQuery = (queryClient: QueryClient, id: string) =>
  queryOptions({
    queryKey: ["field-visit", id],
    queryFn: async () => {
      const row = unwrapOne(
        await supabase()
          .from("visits")
          .select(`id, title, kind, status, starts_at, ends_at, scheduled_on, notes, address, hold_reason, completed_at, invoice_id, series_day, series_total, misses:visit_misses(${MISS_FIELDS}), equipment:visit_equipment(equipment:equipment(id, name, kind)), job:jobs(id, number, title, instructions, property_id, custom_fields, kind, status, pricing, client:clients(display_name, phone, social_photos_opt_out)), request:requests(id, title, details, client:clients(display_name, phone, social_photos_opt_out)), property:properties(id, line1, city, region, postal_code, lat, lng, notes, custom_fields)`)
          .eq("id", id)
          .is("misses.handled_at", null)
          .maybeSingle(),
        msg("This visit"),
      );
      const notes = pendingVisitSave<VisitNotesSave>(queryClient, "visit-notes", id);
      return withWaitingStep(queryClient, { ...row, notes: notes ? notes.notes : row.notes });
    },
  });

/** How to get in: the property's codes and directions. */
export const visitAccessQuery = (id: string, propertyId: string | null | undefined) =>
  queryOptions({
    queryKey: ["field-visit", id, "access"],
    enabled: Boolean(propertyId),
    meta: { silent: true },
    queryFn: async () => unwrap(await supabase().from("property_access").select("gate_code, lockbox_code, alarm_code, instructions").eq("property_id", propertyId!))[0] ?? null,
  });

/** A sub can't read clients: the name, and the phone if they may call, come from visit_contact(). */
export const visitContactQuery = (id: string, sub: boolean) =>
  queryOptions({
    queryKey: ["field-visit", id, "contact"],
    enabled: sub,
    meta: { silent: true },
    queryFn: async () => (unwrap(await supabase().rpc("visit_contact", { p_visit: id })) as VisitContact[])[0] ?? null,
  });

/**
 * Whether the job is charged automatically when the visit is done: a yes or no from
 * visit_autopay(), never an amount or a card (crews don't see prices). Not for subs: their price is
 * their own, and the client's billing isn't theirs to see.
 */
export const visitAutopayQuery = (id: string, enabled: boolean) =>
  queryOptions({
    queryKey: ["field-visit", id, "autopay"],
    enabled,
    meta: { silent: true },
    queryFn: async () => unwrap(await supabase().rpc("visit_autopay", { p_visit: id })) === true,
  });

/** The client's plans by name, when they're a member (docs/memberships.md): plain names, never a price. Not for subs. */
export const visitMembershipQuery = (id: string, enabled: boolean) =>
  queryOptions({
    queryKey: ["field-visit", id, "membership"],
    enabled,
    meta: { silent: true },
    queryFn: async () => ((unwrap(await supabase().rpc("visit_membership", { p_visit: id })) as string[] | null) ?? []),
  });

/** The files for the job and the property that are marked for the crew, by name: opening one needs signal. */
export const visitPlansQuery = (id: string, jobId: string | null, propertyId: string | null) =>
  queryOptions({
    queryKey: ["field-visit", id, "plans", jobId, propertyId],
    enabled: Boolean(jobId || propertyId),
    meta: { silent: true },
    queryFn: async () => {
      const filter = [jobId && `job_id.eq.${jobId}`, propertyId && `property_id.eq.${propertyId}`].filter(Boolean).join(",");
      return unwrap(await supabase().from("plan_files").select(PLAN_FIELDS).or(filter).is("superseded_at", null).eq("archived", false).order("created_at", { ascending: false }).limit(60)) as PlanFile[];
    },
  });

export interface ChecklistTemplate { id: string; name: string; items: unknown }
export interface ChecklistResponse { id: string; template_id: string | null; answers: unknown; completed_at: string | null; completed_by: string | null }
/** The business's checklists, the ones the job's items bring up, and those started on this visit. */
export interface ChecklistData { templates: ChecklistTemplate[]; matched: string[]; responses: ChecklistResponse[] }

/** A visit's checklists. A key of its own: a phone may still keep the one-checklist shape saved under ["checklist", id]. */
export const checklistsKey = (visitId: string) => ["checklist", visitId, "cards"];

/** A save still waiting on this phone, as the response it will be (the saved answers too, when it only marks it done). */
export const waitingResponse = (v: ChecklistSave, saved: ChecklistResponse | undefined): ChecklistResponse => ({
  id: v.responseId,
  template_id: v.templateId,
  answers: v.answers ?? saved?.answers ?? {},
  completed_at: v.completedAt,
  completed_by: null,
});

/** Shows a checklist's save at once on its visit, and on My day's count of what's left. */
export const showChecklistSave = (queryClient: QueryClient, v: ChecklistSave) =>
  queryClient.setQueryData<ChecklistData>(checklistsKey(v.visitId), (old) => {
    if (!old) return old;
    const saved = old.responses.find((r) => r.id === v.responseId);
    const next = waitingResponse(v, saved);
    return { ...old, responses: saved ? old.responses.map((r) => (r.id === v.responseId ? next : r)) : [...old.responses, next] };
  });

export const checklistsQuery = (queryClient: QueryClient, companyId: string, visitId: string, jobId: string | null) =>
  queryOptions({
    queryKey: checklistsKey(visitId),
    queryFn: async (): Promise<ChecklistData> => {
      const [templates, responses, matched] = await Promise.all([
        supabase().from("checklist_templates").select("id, name, items").eq("company_id", companyId).eq("active", true).order("name"),
        supabase().from("checklist_responses").select("id, template_id, answers, completed_at, completed_by").eq("visit_id", visitId).order("created_at"),
        // The crew can't read the job's lines (they have prices): the database says which checklists they bring up.
        jobId ? supabase().rpc("job_checklists", { p_job: jobId }) : null,
      ]);
      // Saves still waiting on this phone are newer than what the server has.
      const saved: ChecklistResponse[] = unwrap(responses);
      const queued = pendingChecklistSaves(queryClient, visitId);
      const merged = saved.map((r) => (queued.has(r.id) ? waitingResponse(queued.get(r.id)!, r) : r));
      for (const v of queued.values()) if (!saved.some((r) => r.id === v.responseId)) merged.push(waitingResponse(v, undefined));
      return { templates: unwrap(templates), matched: matched ? unwrap(matched) : [], responses: merged };
    },
  });

/** What was fetched ahead isn't fetched again for this long: My day reads its list every minute. Opening the visit reads it fresh. */
const AHEAD_FRESH = 60 * 60_000;

/**
 * Fetches everything a visit's screen reads, as that person's screen reads it. Quietly: what can't
 * be had now is tried again with the next look at My day, and says nothing.
 */
export async function fetchVisitAhead(queryClient: QueryClient, session: Pick<Session, "role" | "subcontractor"> & { company: Pick<Session["company"], "id"> }, id: string) {
  const sub = isSub(session);
  const companyId = session.company.id;
  const ahead = { staleTime: AHEAD_FRESH, retry: false } as const;
  const visit = await queryClient.fetchQuery({ ...visitQuery(queryClient, id), ...ahead }).catch(() => null);
  if (!visit) return;
  const jobId = visit.job?.id ?? null;
  const propertyId = visit.property?.id ?? null;
  const plansFor = propertyId ?? visit.job?.property_id ?? null;
  await Promise.all([
    propertyId && queryClient.prefetchQuery({ ...visitAccessQuery(id, propertyId), ...ahead }),
    sub && queryClient.prefetchQuery({ ...visitContactQuery(id, sub), ...ahead }),
    !sub && jobId && queryClient.prefetchQuery({ ...visitAutopayQuery(id, true), ...ahead }),
    !sub && queryClient.prefetchQuery({ ...visitMembershipQuery(id, true), ...ahead }),
    jobId && queryClient.prefetchQuery({ ...jobScopeQuery(queryClient, jobId), ...ahead }),
    !sub && jobId && queryClient.prefetchQuery({ ...jobMaterialsQuery(jobId), ...ahead, meta: { silent: true } }),
    jobId && queryClient.prefetchQuery({ ...visitExtrasQuery(queryClient, id), ...ahead }),
    (jobId || plansFor) && queryClient.prefetchQuery({ ...visitPlansQuery(id, jobId, plansFor), ...ahead }),
    queryClient.prefetchQuery({ ...checklistsQuery(queryClient, companyId, id, jobId), ...ahead }),
  ]);
  if (sub) return; // Subs don't read guides.
  // The guides its checklists link to, as the visit's screen fetches them.
  const lists = queryClient.getQueryData<ChecklistData>(checklistsKey(id));
  const shown = new Set((lists ? visitChecklists(lists.templates, lists.matched, lists.responses, "new").cards : []).map((c) => c.response?.template_id ?? c.templateId));
  const guides = new Set((lists?.templates ?? []).filter((template) => shown.has(template.id)).flatMap((template) => ((template.items ?? []) as ChecklistItem[]).flatMap((item) => (item.sop_page_id ? [item.sop_page_id] : []))));
  await Promise.all([...guides].map((page) => queryClient.prefetchQuery({ ...guideQuery(companyId, page), staleTime: 60 * 60_000, retry: false })));
}

/**
 * On My day, for the people whose day is kept on the phone: each of these visits is fetched ahead,
 * one after another in the order given (the next stop first), so a phone on one bar gets the visit
 * it needs soonest. Goes over them again as My day refreshes, fetching only what's new or old.
 */
export function useVisitsAhead(visits: readonly Pick<MyDayVisit, "id">[], refreshedAt: number) {
  const session = useSession();
  const queryClient = useQueryClient();
  const keeps = keepsDayOffline(session.role);
  const ids = visits.map((v) => v.id).join(",");
  useEffect(() => {
    if (!keeps || !ids) return;
    let stopped = false;
    void (async () => {
      await queryClient.prefetchQuery({ ...customFieldsQuery(session.company.id), staleTime: AHEAD_FRESH, meta: { silent: true } });
      for (const id of ids.split(",")) {
        // No signal: a fetch would only wait. The next refresh with signal picks up from here.
        if (stopped || !onlineManager.isOnline()) return;
        await fetchVisitAhead(queryClient, session, id);
      }
    })();
    return () => {
      stopped = true;
    };
  }, [keeps, ids, refreshedAt, queryClient, session]);
}
