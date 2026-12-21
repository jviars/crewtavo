/** Reads and small edits for the Board: project rows, their frames, comments and files. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase, supabaseUrl, unwrap, unwrapOne } from "@/lib/api";
import { signedUrls } from "@/lib/files";
import { useSession } from "@/lib/session";
import type { BoardComment, BoardFrame, BoardProject } from "@crewtavo/core/assistantBoard";

export type { BoardComment, BoardFrame, BoardProject };

/** A versioned project file; pictures point at storage and text files carry their HTML in content. */
export interface BoardFile {
  id: string;
  project_id: string;
  path: string;
  kind: "text" | "picture";
  content: string | null;
  storage_path: string | null;
  size_bytes: number;
  version: number;
  deleted: boolean;
  updated_at: string;
}

export interface BoardData {
  project: BoardProject;
  frames: BoardFrame[];
  comments: BoardComment[];
  files: BoardFile[];
  /** Who pinned each comment, by user id (the name a shared board shows on it). */
  authors: Record<string, string>;
}

export function useBoards() {
  const session = useSession();
  return useQuery({
    queryKey: ["assistant-boards", session.company.id],
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("assistant_projects")
          .select("id, company_id, user_id, chat_id, kind, personal, title, notes, design_memory, created_at, updated_at")
          .eq("company_id", session.company.id)
          .in("kind", ["board", "website", "campaign"])
          .order("updated_at", { ascending: false }),
      ) as unknown as BoardProject[],
    staleTime: 10_000,
  });
}

export function useBoard(projectId: string | null) {
  const queryClient = useQueryClient();
  const key = ["assistant-board", projectId] as const;
  return useQuery({
    queryKey: key,
    enabled: Boolean(projectId),
    refetchInterval: 4000,
    queryFn: async (): Promise<BoardData> => {
      const db = supabase();
      const [project, frames, comments, fileRows] = await Promise.all([
        unwrapOne(
          await db
            .from("assistant_projects")
            .select("id, company_id, user_id, chat_id, kind, personal, title, notes, design_memory, created_at, updated_at")
            .eq("id", projectId!)
            .single(),
        ),
        unwrap(await db.from("assistant_board_frames").select("*").eq("project_id", projectId!).order("created_at")),
        unwrap(await db.from("assistant_board_comments").select("*").eq("project_id", projectId!).order("created_at")),
        unwrap(await db.from("assistant_project_files").select("id, project_id, path, kind, storage_path, size_bytes, version, deleted, updated_at").eq("project_id", projectId!).eq("deleted", false).order("path")),
      ]);
      const before = new Map((queryClient.getQueryData<BoardData>(key)?.files ?? []).filter((file) => typeof file.content === "string").map((file) => [fileStamp(file), file.content]));
      const rows = (fileRows ?? []) as unknown as Array<Omit<BoardFile, "content">>;
      const missing = rows.filter((row) => row.kind !== "picture" && !before.has(fileStamp(row)));
      const contents = new Map<string, string | null>();
      if (missing.length) {
        const read = unwrap(await db.from("assistant_project_files").select("id, content, version").in("id", missing.map((row) => row.id))) as unknown as Array<{ id: string; content: string | null; version: number }>;
        const versions = new Map(missing.map((row) => [row.id, row.version]));
        for (const row of read) if (versions.get(row.id) === row.version) contents.set(row.id, row.content);
      }
      const files = rows.map((row) => ({ ...row, content: row.kind === "picture" ? null : (before.get(fileStamp(row)) ?? contents.get(row.id) ?? null) })) as BoardFile[];
      const people = [...new Set((comments as BoardComment[]).map((comment) => comment.author_user_id).filter((id): id is string => Boolean(id)))];
      const authors: Record<string, string> = {};
      if (people.length) {
        const profiles = unwrap(await db.from("profiles").select("user_id, full_name, email").in("user_id", people)) as unknown as Array<{ user_id: string; full_name: string | null; email: string | null }>;
        for (const profile of profiles) authors[profile.user_id] = profile.full_name || profile.email || "";
      }
      return { project, frames, comments, files, authors } as unknown as BoardData;
    },
    staleTime: 1000,
  });
}

function fileStamp(file: Omit<BoardFile, "content">): string {
  return [file.id, file.path, file.kind, file.storage_path ?? "", file.size_bytes, file.version, file.deleted ? 1 : 0].join(":");
}

/** Signed addresses of the pictures fixed references stand for, fresh each hour. */
export function useBoardPictureUrls(files: BoardFile[]) {
  const paths = files.filter((file) => file.kind === "picture" && file.storage_path).map((file) => file.storage_path!);
  return useQuery({
    queryKey: ["assistant-board-pictures", paths],
    enabled: paths.length > 0,
    queryFn: () => signedUrls(paths, 2 * 3600),
    staleTime: 45 * 60_000,
    refetchInterval: 45 * 60_000,
  });
}

/** The frame rows visible on one board page. */
export function framesOnPage(frames: BoardFrame[], page: string | null): BoardFrame[] {
  return page ? frames.filter((frame) => frame.page === page) : frames;
}

/** The board's page names in their order of first use, with unnamed work under Main. */
export function boardPages(frames: BoardFrame[]): string[] {
  const pages = [...new Set(frames.map((frame) => frame.page || "Main"))];
  return pages.length ? pages : ["Main"];
}

/** A fixed reference whose signed address hasn't arrived yet draws as nothing until it has. */
const EMPTY_PICTURE = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/** crewtavo:file/<id> references replaced with the signed addresses they draw from. */
export function hydrateBoardHtml(html: string, files: BoardFile[], urls: Record<string, string>): string {
  return html.replace(/crewtavo:file\/([0-9a-f-]{36})/gi, (_whole, id: string) => {
    const file = files.find((row) => row.id.toLowerCase() === id.toLowerCase());
    return (file?.storage_path && urls[file.storage_path]) || EMPTY_PICTURE;
  });
}

/** The storage host project pictures and fonts are signed from; anything else on the network stays locked out. */
function storageOrigin(): string | null {
  try {
    const url = supabaseUrl();
    return url ? new URL(url).origin : null;
  } catch {
    return null;
  }
}

/** HTML safe to draw in a locked frame: no network beyond the pictures and fonts Crewtavo stores. */
export function frameDocument(html: string): string {
  const storage = storageOrigin();
  const media = [`'self'`, `data:`, `blob:`, ...(storage ? [storage] : [])].join(" ");
  const csp = [
    "default-src 'none'",
    "script-src 'none'",
    "style-src 'unsafe-inline'",
    `img-src ${media}`,
    `font-src ${media}`,
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  const meta = `<meta http-equiv="Content-Security-Policy" content="${csp.replace(/"/g, "&quot;")}">`;
  if (/<head[\s>]/i.test(html)) return html.replace(/<head([^>]*)>/i, `<head$1>${meta}`);
  if (/<html[\s>]/i.test(html)) return html.replace(/<html([^>]*)>/i, `<html$1><head>${meta}</head>`);
  return `<!doctype html><html><head>${meta}</head><body>${html}</body></html>`;
}
