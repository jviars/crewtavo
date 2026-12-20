/**
 * A machine's photos (public.equipment_photos): the machine, its VIN plate, the registration card,
 * damage. Anyone on the team adds them, as they log work; the person who added one or an equipment
 * manager takes it out, with Undo, and it goes to the Trash. A photo opens in the gallery with the
 * others. Mirrors a visit's photos (FieldVisitPage useVisitPhotos). On the machine's page the section
 * has the page's flat heading (Equipment-Truck.dc.html), Add photos on its right.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { forwardRef, useRef, useState, type ChangeEvent } from "react";
import { Icon } from "@/components/ui/Icon";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { signedUrls, storedType, uploadFile } from "@/lib/files";
import { useListAnimation } from "@/lib/motion";
import { useSession } from "@/lib/session";
import { startTask } from "@/lib/tasks";
import { undoable } from "@/lib/undo";
import { inTrashWords } from "../drive/trash";
import { galleryOf, usePhotoGallery } from "../files/PhotoGallery";
import { managesEquipment } from "./equipmentData";
import styles from "./Equipment.module.css";
import { t } from "@/lib/i18n";

interface Photo {
  id: string;
  path: string;
  file_name: string | null;
  created_by: string | null;
  created_at: string;
  url: string | null;
}

export type EquipmentPhotoList = ReturnType<typeof useEquipmentPhotos>;

export function useEquipmentPhotos(equipmentId: string) {
  const session = useSession();
  const { company } = session;
  const queryClient = useQueryClient();
  const key = ["equipment", company.id, "photos", equipmentId];
  const [uploading, setUploading] = useState(0);
  // Removed and waiting on Undo: kept off the screen even if the list loads again meanwhile.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const list = useQuery({
    queryKey: key,
    queryFn: async () => {
      const rows = unwrap(await supabase().from("equipment_photos").select("id, path, file_name, created_by, created_at").eq("equipment_id", equipmentId).order("created_at"));
      const urls = await signedUrls(rows.map((r) => r.path)).catch(() => ({}) as Record<string, string>);
      return rows.map((r): Photo => ({ ...r, url: urls[r.path] ?? null }));
    },
  });
  const upload = useMutation({
    networkMode: "online",
    onMutate: (files: File[]) => setUploading((n) => n + files.length),
    mutationFn: async (files: File[]) => {
      let stopped = false;
      const task = startTask({ label: t.plural(files.length, { one: "Adding a photo", other: "Adding {count} photos" }, { count: files.length }), total: files.length, cancel: () => (stopped = true) });
      const problems: string[] = [];
      let sent = 0;
      for (const file of files) {
        if (!stopped) {
          try {
            const path = await uploadFile(company.id, `equipment/${equipmentId}`, file);
            unwrap(await supabase().from("equipment_photos").insert({ company_id: company.id, equipment_id: equipmentId, path, file_name: file.name.slice(0, 200), content_type: storedType(path, file), size_bytes: file.size }));
          } catch (error) {
            problems.push(`${file.name}: ${errorMessage(error)}`);
          }
          task.progress(++sent);
          queryClient.invalidateQueries({ queryKey: key });
        }
        setUploading((n) => n - 1);
      }
      const saved = sent - problems.length;
      if (problems.length) task.fail(problems.length === 1 ? problems[0]! : t("{count} photos didn't upload. {error}", { count: problems.length, error: problems[0] }));
      else task.done(t.plural(saved, { one: "Photo added", other: "{count} photos added" }, { count: saved }));
    },
  });
  // Once its Undo has passed, the photo goes to the Trash with its row (the database moves it).
  const remove = useMutation({
    meta: { inline: true },
    mutationFn: async (p: Photo) => {
      const gone = unwrap(await supabase().from("equipment_photos").delete().eq("id", p.id).select("id"));
      if (!gone.length) throw new Error(t("You can only remove photos you added. Ask whoever looks after equipment to remove this one."));
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: key }),
  });
  const without = (id: string) => (h: ReadonlySet<string>) => new Set([...h].filter((x) => x !== id));
  return {
    photos: (list.data ?? []).filter((p) => !hidden.has(p.id)),
    loading: list.isPending,
    uploading,
    add: (files: File[]) => upload.mutate(files),
    canRemove: (p: Photo) => p.created_by === session.userId || managesEquipment(session),
    remove: (p: Photo) =>
      undoable({
        title: t("Photo removed"),
        description: inTrashWords(),
        hide: () => {
          void queryClient.cancelQueries({ queryKey: key });
          setHidden((h) => new Set(h).add(p.id));
          queryClient.setQueryData<Photo[]>(key, (rows) => rows?.filter((r) => r.id !== p.id));
        },
        restore: () => {
          setHidden(without(p.id));
          queryClient.setQueryData<Photo[]>(key, (rows) => (rows && !rows.some((r) => r.id === p.id) ? [...rows, p].sort((a, b) => a.created_at.localeCompare(b.created_at)) : rows));
        },
        commit: () => remove.mutateAsync(p),
      }),
  };
}

/** Take or choose photos: several at once, from the camera or the library. */
const PhotoInput = forwardRef<HTMLInputElement, { photos: EquipmentPhotoList }>(function PhotoInput({ photos }, ref) {
  return (
    <input
      ref={ref}
      type="file"
      accept="image/*"
      multiple
      hidden
      onChange={(e: ChangeEvent<HTMLInputElement>) => {
        const files = [...(e.target.files ?? [])];
        e.target.value = "";
        if (files.length) photos.add(files);
      }}
    />
  );
});

export function EquipmentPhotos({ photos, name }: { photos: EquipmentPhotoList; name: string }) {
  const grid = useListAnimation<HTMLDivElement>();
  const gallery = usePhotoGallery();
  const empty = !photos.loading && !photos.photos.length && !photos.uploading;
  const input = useRef<HTMLInputElement>(null);
  const alt = (p: { file_name: string | null }) => (p.file_name ? `${name}: ${p.file_name}` : name);
  const shown = galleryOf(photos.photos, alt);
  return (
    <section className={styles.section} aria-labelledby="equipment-photos">
      <div className={styles.head}>
        <h2 className={styles.h2} id="equipment-photos">{t("Photos")}</h2>
        {photos.photos.length > 0 && <span className={styles.count}>{photos.photos.length}</span>}
        <span className={styles.headAction}>
          <button type="button" className="btn btn-sm" onClick={() => input.current?.click()}>
            <Icon name="camera" size={16} />
            {photos.uploading ? t("Uploading…") : t("Add photos")}
          </button>
        </span>
      </div>
      {empty ? (
        <EmptyState inline title={t("No photos yet")}>{t("The machine, its VIN plate, the registration card, damage: anything worth a picture.")}</EmptyState>
      ) : (
        <div ref={grid} className="thumbs">
          {photos.loading && [0, 1, 2].map((i) => <Skeleton key={i} height={96} radius={8} />)}
          {photos.photos.map((p) => (
            <div key={p.id} className="thumb">
              {p.url ? <a href={p.url} target="_blank" rel="noreferrer" onClick={gallery.opener(shown, p.id, name)}><img src={p.url} alt={alt(p)} loading="lazy" /></a> : <span className="muted small">{t("Unavailable")}</span>}
              {photos.canRemove(p) && <button type="button" className="thumb-x" aria-label={t("Remove photo")} onClick={() => photos.remove(p)}><Icon name="x" size={12} bold /></button>}
            </div>
          ))}
          {Array.from({ length: photos.uploading }, (_, i) => <div key={`u${i}`} className="thumb" style={{ display: "grid", placeItems: "center" }}><span className="spinner" style={{ width: 20, height: 20, color: "var(--text-3)" }} /></div>)}
        </div>
      )}
      <PhotoInput ref={input} photos={photos} />
      {gallery.dialog}
    </section>
  );
}
