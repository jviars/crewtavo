/**
 * "Couldn't do it": a visit the crew couldn't do, and why (report_visit_miss in the database). The
 * visit goes back to scheduled, so nothing bills, its clocks end, and the people who schedule are
 * told. Open until the visit moves on or the office sees to it. Here: the reasons, what an open
 * report is, and sending one. The sheet is CouldntDoIt.tsx, the office's side ../schedule/visitMisses.tsx.
 */
import { supabase, unwrap } from "@/lib/api";
import { msg, t } from "@/lib/i18n";
import type { ClockPlace } from "./fieldData";

/** Why, in the order the sheet lists them: as visit_misses.reason keeps them. */
export const MISS_REASONS = [
  { key: "no_access", label: msg("Locked gate or no access") },
  { key: "animal", label: msg("Dog or other animal") },
  { key: "nobody_there", label: msg("Nobody there") },
  { key: "client_said_no", label: msg("Client said not today") },
  { key: "weather", label: msg("Bad weather") },
  { key: "equipment", label: msg("Equipment problem") },
  { key: "other", label: msg("Something else") },
] as const;
export type MissReason = (typeof MISS_REASONS)[number]["key"];

export const missReasonText = (reason: string): string => t(MISS_REASONS.find((r) => r.key === reason)?.label ?? msg("Something else"));

/** A report still open on a visit. */
export interface OpenMiss {
  id: string;
  reason: string;
  note: string | null;
  photo_ids: string[];
  reported_by: string | null;
  reported_at: string;
  /** Made on this phone and not sent yet. */
  waiting?: boolean;
}
export const MISS_FIELDS = "id, reason, note, photo_ids, reported_by, reported_at";

/** The report as it's saved on the phone until it goes: what was tapped, when, and what it does to this person's clock. */
export interface VisitMissReport {
  companyId: string;
  userId: string;
  visitId: string;
  /** Made on the phone, so sending it twice reports it once. */
  missId: string;
  reason: MissReason;
  note: string | null;
  /** The photos taken for it: they go on their own (lib/offlinePhotos.ts), before or after this. */
  photoIds: string[];
  /** The day the phone showed the visit on. On another one by the time this arrives, the office has it in hand. */
  day: string | null;
  at: string;
  place?: ClockPlace;
  /** As on a visit's status tap (fieldActions.VisitStatusChange). */
  clock?: boolean;
  sub?: boolean;
  dayClock?: boolean;
}

export const missOf = (v: VisitMissReport): OpenMiss => ({ id: v.missId, reason: v.reason, note: v.note, photo_ids: v.photoIds, reported_by: v.userId, reported_at: v.at, waiting: true });

/** What came of a report: "told", or what the visit had become meanwhile, which stays. */
export type MissResult = "told" | "moved" | "under_way" | "completed" | "cancelled";

export async function sendVisitMiss(v: VisitMissReport): Promise<MissResult> {
  return unwrap(
    await supabase().rpc("report_visit_miss", { p_visit: v.visitId, p_id: v.missId, p_reason: v.reason, p_note: v.note ?? undefined, p_photos: v.photoIds, p_day: v.day ?? undefined, p_at: v.at }),
  ) as MissResult;
}

/** What a report's confirmation says once the server has it (a toast: no closing period). */
export function missSaved(result: MissResult | undefined): string | null {
  if (result === "moved") return t("The office already moved this visit");
  if (result === "under_way") return t("Someone else is on this visit now, so it stays as it is");
  if (result === "completed") return t("This visit was already completed, so it stays completed");
  if (result === "cancelled") return t("The office cancelled this visit");
  return t("The office knows");
}
