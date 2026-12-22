/**
 * Pictures among a design project's own files (<company>/assistant-projects/<project>/…): one stored
 * there for a design's picture slot, and a board's pictures copied into the website built from it,
 * since a project's pages can only show, and publish, pictures of its own.
 */
import { randomUUID } from "node:crypto";
import { friendly, type ToolContext } from "../assistant-tools/tool";
import { reserveStorage, snapshotsFrom } from "../lib/storageLimits";
import { adminClient } from "../lib/supabase";
import { removeStored } from "./planFiles";

const TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif", woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf" };
/** Pictures a website starts with from its design. */
const MOST = 30;

/** Stores the bytes in the project and writes its file row; the file's id is what a design refers to (crewtavo:file/<id>). */
export async function storeProjectPicture(ctx: ToolContext, projectId: string, picture: { path: string; name: string; extension: string; bytes: Uint8Array }): Promise<string> {
  const admin = adminClient(ctx.env);
  const store = admin.storage.from("files");
  const contentType = TYPES[picture.extension] ?? "application/octet-stream";
  const storagePath = `${ctx.companyId}/assistant-projects/${projectId}/${randomUUID()}.${picture.extension}`;
  const held = await reserveStorage(snapshotsFrom(() => admin), { company: ctx.companyId, user: ctx.userId, folder: "assistant-projects", bytes: picture.bytes.byteLength, contentType, name: picture.name });
  if (!held.ok) throw new Error(held.message);
  const stored = await store.upload(storagePath, picture.bytes, { contentType, upsert: false });
  if (stored.error) {
    held.release();
    throw new Error("The picture couldn't be put on the board. Try again.");
  }
  const { data, error } = await ctx.db.rpc("assistant_project_picture_change", {
    p_project_id: projectId,
    p_path: picture.path,
    p_storage_path: storagePath,
    p_size_bytes: picture.bytes.byteLength,
    ...(ctx.chatProject?.answerId ? { p_answer_id: ctx.chatProject.answerId } : {}),
    ...(ctx.chatProject?.runId ? { p_run_id: ctx.chatProject.runId } : {}),
    ...(ctx.chatProject?.callId ? { p_call_id: ctx.chatProject.callId } : {}),
    p_actor_kind: "assistant",
  });
  if (error) {
    held.release();
    await removeStored(store, [storagePath]);
    throw new Error(friendly(error.message));
  }
  held.stored();
  return (data as unknown as { file_id: string }).file_id;
}

/**
 * The pictures the picked design shows, copied from its board into the website under the same paths,
 * and what each is called there. One already copied is left as it is, so starting the website again
 * never undoes a photo changed on it. A picture that can't be copied is left out: the pages can still
 * be built, and its slot is empty rather than the whole website refused.
 */
export async function bringPictures(ctx: ToolContext, from: string, to: string, design: { html: string | null; paths: string[] }): Promise<Array<{ path: string; picture_ref: string }>> {
  const shown = new Set([...(design.html ?? "").matchAll(/crewtavo:file\/([0-9a-f-]{36})/gi)].map((match) => match[1]!.toLowerCase()));
  if (!shown.size && !design.paths.length) return [];
  const pictures = (project: string) => ctx.db.from("assistant_project_files").select("id, path, storage_path").eq("project_id", project).eq("kind", "picture").eq("deleted", false).limit(500);
  const [theirs, ours] = await Promise.all([pictures(from), pictures(to)]);
  if (theirs.error) throw new Error(friendly(theirs.error.message));
  if (ours.error) throw new Error(friendly(ours.error.message));
  const wanted = (theirs.data ?? []).filter((file) => file.storage_path && (shown.has(file.id.toLowerCase()) || design.paths.includes(file.path))).slice(0, MOST);
  const here = new Map((ours.data ?? []).map((file) => [file.path, file.id]));
  const store = adminClient(ctx.env).storage.from("files");
  const folder = `${ctx.companyId}/assistant-projects/${from}/`;
  const brought: Array<{ path: string; picture_ref: string }> = [];
  for (const file of wanted) {
    let id = here.get(file.path) ?? null;
    if (!id && file.storage_path!.startsWith(folder)) {
      const got = await store.download(file.storage_path!);
      const extension = (/\.([a-z0-9]{1,5})$/i.exec(file.storage_path!)?.[1] ?? "jpg").toLowerCase();
      if (!got.error && got.data) id = await storeProjectPicture(ctx, to, { path: file.path, name: file.path.split("/").at(-1)!, extension, bytes: new Uint8Array(await got.data.arrayBuffer()) }).catch(() => null);
    }
    if (id) brought.push({ path: file.path, picture_ref: `crewtavo:file/${id}` });
  }
  return brought;
}
