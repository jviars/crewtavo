/**
 * The pictures campaign pieces go out as. No server draws HTML, so while a campaign board is open
 * the browser renders each post or postcard piece whose picture is missing or behind the piece —
 * exactly as an export draws it, at the sharpness its send needs — and uploads it. A send reads
 * only a picture stamped with the piece's own version, so what goes out is never a guess at what
 * the piece looks like.
 */
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { renditionPixels } from "@crewtavo/core/assistantCampaign";
import type { BoardFrame } from "@crewtavo/core/assistantBoard";
import { api, supabase, unwrap } from "@/lib/api";
import { captureCanvas, canvasBlob } from "./boardExportRunner";
import type { BoardFile } from "./boardData";

interface RenditionRow {
  path: string;
  file_version: number;
}

export function useRenditions(projectId: string | null, isCampaign: boolean) {
  return useQuery({
    queryKey: ["campaign-renditions", projectId],
    enabled: Boolean(projectId && isCampaign),
    queryFn: async () =>
      unwrap(await supabase().from("assistant_campaign_renditions").select("path, file_version").eq("project_id", projectId!).limit(200)) as RenditionRow[],
  });
}

/**
 * Keeps the post and postcard pieces' pictures current while their board is open. Rendering is
 * serial and debounced: a burst of tool writes settles first, and one piece's fonts don't race
 * another's.
 */
export function useCampaignRenditions(
  projectId: string | null,
  isCampaign: boolean,
  frames: BoardFrame[],
  files: BoardFile[],
  hydratedFor: (frame: BoardFrame) => string,
) {
  const renditions = useRenditions(projectId, isCampaign);
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!projectId || !isCampaign || !renditions.data) return;
    const wanted = frames.filter((frame) => frame.kind === "post" || frame.kind === "postcard");
    if (!wanted.length) return;
    const fileFor = (frame: BoardFrame) => files.find((file) => file.path === frame.path && !file.deleted);
    const due = wanted.filter((frame) => {
      const file = fileFor(frame);
      if (!file?.content?.trim() || file.version == null) return false;
      const rendition = renditions.data.find((row) => row.path === frame.path);
      return !rendition || rendition.file_version !== file.version;
    });
    if (!due.length) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      for (const frame of due) {
        if (cancelled) return;
        const file = fileFor(frame);
        const html = hydratedFor(frame);
        if (!file?.content?.trim() || !html) continue;
        try {
          const { scale } = renditionPixels(frame.kind as "post" | "postcard", frame);
          const canvas = await captureCanvas(html, frame.width, frame.height, scale);
          const blob = await canvasBlob(canvas, "image/jpeg", 0.92);
          const form = new FormData();
          form.set("path", frame.path);
          form.set("file_version", String(file.version));
          form.set("width", String(canvas.width));
          form.set("height", String(canvas.height));
          form.set("picture", new File([blob], "piece.jpg", { type: "image/jpeg" }));
          await api.upload(`/assistant/campaigns/${projectId}/renditions`, form);
          await queryClient.invalidateQueries({ queryKey: ["campaign-renditions", projectId] });
          await queryClient.invalidateQueries({ queryKey: ["campaign-pieces", projectId] });
        } catch {
          // A picture that couldn't draw or upload is simply not current: the send says so, and the
          // next change here tries again. Nothing is sent on a stale picture either way.
        }
      }
    }, 1500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // The files' versions are the trigger; the hydrated HTML is read when the render runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, isCampaign, renditions.data, frames.map((f) => `${f.path}:${f.kind}`).join(","), files.map((f) => `${f.path}:${f.version}`).join(",")]);
}
