/**
 * "Couldn't do it": what stopped them, a few words and a photo, sent to the people who schedule. On
 * a phone, a sheet from the visit's own screen and from its card on My day. Works with no signal.
 */
import { onlineManager } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { errorMessage } from "@/lib/errors";
import { formatTime } from "@/lib/format";
import { addVisitPhoto } from "@/lib/offlinePhotos";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { visitTitleText } from "@/lib/visitText";
import { t } from "@/lib/i18n";
import { useSignal } from "./OfflineNote";
import { coarse, PickButton } from "./PickButton";
import { MISS_REASONS, missReasonText, type MissReason, type OpenMiss } from "./visitMiss";
import { useVisitSteps } from "./visitSteps";

/** As many photos as one report keeps (visit_misses.photo_ids). */
const MOST_PHOTOS = 20;

export interface MissedVisit { id: string; title: string; jobId: string | null; status: string; day: string | null }

export function CouldntDoIt({ visit, onClose }: { visit: MissedVisit; onClose: () => void }) {
  const session = useSession();
  const steps = useVisitSteps();
  const [reason, setReason] = useState<MissReason | null>(null);
  const [note, setNote] = useState("");
  const [photos, setPhotos] = useState<Array<{ id: string; file: File; url: string }>>([]);
  const [sending, setSending] = useState(false);
  const [asked, setAsked] = useState<"reason" | "note" | null>(null);
  const camera = coarse();
  // Pictures of what was picked, let go of with the sheet.
  const [urls] = useState(() => new Set<string>());
  useEffect(() => () => urls.forEach((url) => URL.revokeObjectURL(url)), [urls]);
  const add = (files: File[]) => {
    const picked = files.map((file) => ({ id: crypto.randomUUID(), file, url: URL.createObjectURL(file) }));
    picked.forEach((p) => urls.add(p.url));
    setPhotos((had) => [...had, ...picked].slice(0, MOST_PHOTOS));
  };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!reason) return setAsked("reason");
    if (reason === "other" && !note.trim()) return setAsked("note");
    setSending(true);
    // The photos first, so they're on the phone before the sheet goes. Each uploads on its own.
    const photoIds: string[] = [];
    for (const p of photos) {
      try {
        const kept = await addVisitPhoto({ userId: session.userId, companyId: session.company.id, visitId: visit.id, id: p.id }, p.file);
        if (!kept && !onlineManager.isOnline()) toast.warning(t("This phone couldn't save the photo"), { description: t("Keep Crewtavo open until you have signal, or the photo will be lost.") });
        photoIds.push(p.id);
      } catch (error) {
        toast.error(`${p.file.name}: ${errorMessage(error)}`);
      }
    }
    await steps.miss(visit, { reason, note: note.trim() || null, photoIds });
    onClose();
  };
  return (
    <Dialog open onClose={onClose} title={t("Couldn't do it")} description={visitTitleText(visit.title)} size="sm" focusField={false} className="miss-sheet">
      <form className="form-grid" onSubmit={(e) => void send(e)} noValidate>
        <fieldset className="miss-reasons" aria-describedby={asked === "reason" ? "miss-reason-needed" : undefined}>
          <legend>{t("What stopped you?")}</legend>
          {MISS_REASONS.map((r) => (
            <label key={r.key} className="miss-reason">
              <span className="grow">{t(r.label)}</span>
              <input type="radio" name="miss-reason" checked={reason === r.key} onChange={() => { setReason(r.key); setAsked(null); }} />
            </label>
          ))}
          {asked === "reason" && <span className="field-error" id="miss-reason-needed" role="alert">{t("Pick what stopped you.")}</span>}
        </fieldset>
        <Field label={t("Anything the office should know")} optional={reason !== "other"} error={asked === "note" ? t("Say what happened, so the office knows.") : undefined}>
          <textarea className="textarea" rows={2} maxLength={1000} value={note} onChange={(e) => { setNote(e.target.value); setAsked(null); }} />
        </Field>
        {photos.length > 0 && (
          <div className="thumbs">
            {photos.map((p) => (
              <div key={p.id} className="thumb">
                <img src={p.url} alt={p.file.name} />
                <button type="button" className="thumb-x" aria-label={t("Remove photo")} onClick={() => { URL.revokeObjectURL(p.url); setPhotos((had) => had.filter((x) => x.id !== p.id)); }}><Icon name="x" size={12} bold /></button>
              </div>
            ))}
          </div>
        )}
        <span className="photo-pick">
          {camera && <PickButton label={t("Take a photo")} icon="camera" camera multiple onPick={add} />}
          <PickButton label={t("Choose photos")} icon="image" multiple onPick={add} />
        </span>
        <p className="field-hint">{t("The visit goes back on the schedule and nothing is billed. The client isn't told: the office decides what's next.")}</p>
        <div className="form-actions">
          <Button type="submit" variant="primary" block loading={sending}>{t("Tell the office")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** On a visit that couldn't be done: what the office was told, and that it was (or will be, once there's signal). */
export function MissNote({ miss }: { miss: OpenMiss }) {
  const session = useSession();
  const online = useSignal();
  return (
    <>
      <strong>{t("Couldn't do it: {reason}", { reason: missReasonText(miss.reason) })}</strong>
      {miss.note && <span className="pre-wrap">{miss.note}</span>}
      <span className="muted">{miss.waiting && !online ? t("Saved on this phone. It sends when you have signal.") : t("The office was told at {time}.", { time: formatTime(miss.reported_at, session.company.timezone) })}</span>
    </>
  );
}
