/**
 * A visit's steps (On my way, Start visit, Complete visit) as My day, the visit's own screen and the
 * clock at the property take them: shown at once, saved on the phone with no signal, and Complete
 * with Undo.
 */
import { onlineManager, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useSession } from "@/lib/session";
import { FIELD_SCOPE } from "@/lib/offline";
import { toast } from "@/lib/toast";
import { t } from "@/lib/i18n";
import { clockAfter, type ShownClock } from "./clockTaps";
import { showVisitMiss, showVisitStatus, statusSaved, type VisitStatusChange } from "./fieldActions";
import { clockPlace, statusChange, useStatusTap } from "./fieldData";
import { sendWithUndo } from "./undoComplete";
import { missSaved, type VisitMissReport } from "./visitMiss";
import { checklistsKey, showChecklistSave } from "./visitQueries";

/** What a step changes on screen, as it stood: each one's own data, so Undo puts back only this visit's. */
function beforeComplete(queryClient: QueryClient, change: VisitStatusChange) {
  const { visitId, companyId } = change;
  const status =
    queryClient.getQueryData<{ status?: string } | null>(["field-visit", visitId])?.status ??
    queryClient.getQueriesData<{ today: Array<{ id: string; status: string }> }>({ queryKey: ["field"] }).flatMap(([, day]) => day?.today ?? []).find((v) => v.id === visitId)?.status ??
    "in_progress";
  const kept = [["running-timer", companyId], ["crew-clock", companyId], checklistsKey(visitId)].flatMap((queryKey) => queryClient.getQueriesData({ queryKey }));
  return () => {
    showVisitStatus(queryClient, { ...change, status });
    for (const [key, data] of kept) queryClient.setQueryData(key, data);
    refreshVisit(queryClient, change);
  };
}

function refreshVisit(queryClient: QueryClient, change: Pick<VisitStatusChange, "visitId" | "jobId">) {
  // The Jobs list and job pages say Late, Today, Upcoming or Unscheduled from the visits (public.job_state),
  // and finishing a visit ends the crew's clocks on it too.
  for (const queryKey of [["field-visit", change.visitId], ["checklist", change.visitId], ["field"], ["schedule"], ["job", ...(change.jobId ? [change.jobId] : [])], ["jobs"], ["running-timer"], ["crew-clock"], ["dashboard"], ["visit-misses"]]) void queryClient.invalidateQueries({ queryKey });
}

export function useVisitSteps() {
  const session = useSession();
  const queryClient = useQueryClient();
  // Works offline: the tap is saved on the phone (with its time) and sent when there's signal. Sent
  // by the action registered for it (fieldActions.ts), not a mutationFn here: lib/offline.ts notes
  // when it's on its way, for the count of updates waiting.
  const mutation = useMutation({
    mutationKey: ["visit-status"],
    scope: FIELD_SCOPE,
    meta: { success: statusSaved },
    onMutate: async (change: VisitStatusChange) => {
      if (change.status !== "completed" && !onlineManager.isOnline()) toast.info(t("Saved on this phone"), { description: t("It sends when you have signal.") });
      await queryClient.cancelQueries({ queryKey: ["field", change.companyId] });
      showVisitStatus(queryClient, change);
      for (const save of change.finishes ?? []) showChecklistSave(queryClient, save);
    },
    onSettled: (_result, _error, change) => refreshVisit(queryClient, change),
  });
  const { tap, locating } = useStatusTap((change) => {
    if (change.status !== "completed") return mutation.mutate(change);
    const clock = queryClient.getQueryData<ShownClock | null>(["running-timer", change.companyId, change.userId]) ?? null;
    // On the whole-day clock the drive that follows is on the clock too.
    const travels = change.day && clock?.visit?.id === change.visitId && clockAfter(clock, { key: "visit-status", change }, change.userId)?.category === "drive";
    sendWithUndo(queryClient, change, () => mutation.mutate(change), {
      title: travels ? t("Visit completed, your clock keeps running") : t("Visit completed"),
      description: onlineManager.isOnline() ? undefined : t("Saved on this phone. It sends when you have signal."),
      restore: beforeComplete(queryClient, change),
    });
  });
  // Couldn't do it: the same line, the same phone storage. The sheet it comes from asked first, so no Undo.
  const reporting = useMutation({
    mutationKey: ["visit-miss"],
    scope: FIELD_SCOPE,
    meta: { success: missSaved },
    onMutate: async (change: VisitMissReport) => {
      if (!onlineManager.isOnline()) toast.info(t("Saved on this phone"), { description: t("It sends when you have signal.") });
      await queryClient.cancelQueries({ queryKey: ["field", change.companyId] });
      showVisitMiss(queryClient, change);
    },
    onSettled: (_result, _error, change) => refreshVisit(queryClient, { visitId: change.visitId, jobId: null }),
  });
  const miss = async (visit: { id: string; jobId: string | null; status: string; day: string | null }, said: Pick<VisitMissReport, "reason" | "note" | "photoIds">) => {
    // Clocked as finishing it would be. Where the phone was goes only with a clock it may stop.
    const { change, locate } = statusChange(session, visit, "completed");
    const place = locate && visit.status === "in_progress" ? await clockPlace(session) : undefined;
    reporting.mutate({ companyId: change.companyId, userId: change.userId, visitId: visit.id, missId: crypto.randomUUID(), ...said, day: visit.day, at: change.at, clock: change.clock, ...(place && { place }), ...(change.sub && { sub: true }), ...(change.day && { dayClock: true }) });
  };
  /** Which of a visit's steps is on its way, so its button can show it: finding the phone's place comes first for one that clocks. */
  const goingFor = (visitId: string) =>
    locating?.id === visitId ? locating.status : mutation.isPending && !mutation.isPaused && mutation.variables?.visitId === visitId ? mutation.variables.status : null;
  return { tap, miss, goingFor };
}
