/**
 * Visits the crew couldn't do (Couldn't do it, field/visitMiss.ts), where the office already looks:
 * on Home, marked on the schedule, and at the top of the visit, with the reason, the crew's words
 * and photos. Moving the visit, or anything else that settles it, closes the report; so does Mark as
 * handled. The client isn't told by any of it.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { supabase, unwrap } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { photoLinks } from "@/lib/photoMarkup";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { t } from "@/lib/i18n";
import { MISS_FIELDS, missReasonText, type OpenMiss } from "../field/visitMiss";
import { galleryOf, usePhotoGallery } from "../files/PhotoGallery";

export interface VisitMiss extends OpenMiss {
  visit_id: string;
  visit: { title: string; scheduled_on: string | null; crew_id: string | null } | null;
  /** Who reported it, by name. */
  by: string | null;
}

/** The reports nobody has seen to, oldest first. */
export function useOpenMisses(enabled = true) {
  const session = useSession();
  return useQuery({
    queryKey: ["visit-misses", session.company.id],
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    meta: { silent: true },
    queryFn: async (): Promise<VisitMiss[]> => {
      const rows = unwrap(
        await supabase()
          .from("visit_misses")
          .select(`visit_id, ${MISS_FIELDS}, visit:visits(title, scheduled_on, crew_id)`)
          .eq("company_id", session.company.id)
          .is("handled_at", null)
          .order("reported_at"),
      );
      const people = [...new Set(rows.flatMap((r) => (r.reported_by ? [r.reported_by] : [])))];
      const names = people.length ? unwrap(await supabase().from("profiles").select("user_id, full_name").in("user_id", people)) : [];
      return rows.map((r) => ({ ...r, by: names.find((n) => n.user_id === r.reported_by)?.full_name || null }));
    },
  });
}

/** Where a report opens: its visit on the schedule. */
export const missLink = (m: Pick<VisitMiss, "visit_id" | "visit">) => `/schedule?date=${m.visit?.scheduled_on ?? ""}&visit=${m.visit_id}`;

/** The report on a visit, at its top. `onHandled`: for whoever may move the visit, Mark as handled; `moves`: the date and time are right below. */
export function MissPanel({ miss, moves, onHandled }: { miss: VisitMiss; moves?: boolean; onHandled?: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const gallery = usePhotoGallery();
  const photos = useQuery({
    queryKey: ["visit-misses", session.company.id, "photos", miss.id],
    enabled: miss.photo_ids.length > 0,
    meta: { silent: true },
    // One missing is still on the crew's phone: looked for again while the visit is open.
    refetchInterval: (query) => (query.state.data && query.state.data.length < miss.photo_ids.length ? 20_000 : false),
    queryFn: async () => photoLinks(unwrap(await supabase().from("attachments").select("id, path, marked_path, file_name, caption").in("id", miss.photo_ids).order("created_at"))),
  });
  const handled = useMutation({
    meta: { inline: true },
    mutationFn: async () => unwrap(await supabase().rpc("visit_miss_handled", { p_id: miss.id })),
    onSuccess: () => {
      for (const key of ["visit-misses", "field", "field-visit"]) void queryClient.invalidateQueries({ queryKey: [key] });
      toast.success(t("Marked as handled"));
      onHandled?.();
    },
  });
  const shown = photos.data ?? [];
  const coming = photos.data ? miss.photo_ids.length - shown.length : 0;
  const inGallery = galleryOf(shown, (p) => p.caption ?? p.file_name);
  return (
    <div className="callout callout-warning">
      <Icon name="alert" size={16} />
      <div className="grow stack-sm">
        <strong>{t("Couldn't do it: {reason}", { reason: missReasonText(miss.reason) })}</strong>
        {miss.note && <span className="pre-wrap">{miss.note}</span>}
        <span className="muted">{[miss.by, formatDateTime(miss.reported_at)].filter(Boolean).join(" · ")}</span>
        {shown.length > 0 && (
          <div className="miss-photos">
            {shown.map((p) => p.url && <a key={p.id} href={p.url} target="_blank" rel="noreferrer" onClick={gallery.opener(inGallery, p.id)}><img src={p.url} alt={p.caption ?? p.file_name} loading="lazy" /></a>)}
          </div>
        )}
        {coming > 0 && <span className="small muted">{t.plural(coming, { one: "{count} photo hasn't come in from their phone", other: "{count} photos haven't come in from their phone" })}</span>}
        {onHandled && (
          <>
            <span className="small">{moves ? t("Pick another day or time below and save, or mark it as handled. The client hasn't been told.") : t("Edit it to pick another day or time, or mark it as handled. The client hasn't been told.")}</span>
            <div className="row"><Button size="sm" icon="check" loading={handled.isPending} onClick={() => handled.mutate()}>{t("Mark as handled")}</Button></div>
            <FormError error={handled.error} />
          </>
        )}
      </div>
      {gallery.dialog}
    </div>
  );
}
