/** Reads and small edits for the Board: project rows, their frames, comments and files. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import DOMPurify, { type Config, type DOMPurify as DOMPurifyInstance } from "dompurify";
import { boardAddress, boardCssAddressAllowed, boardCssValueLoads, cleanBoardCss } from "@crewtavo/core/assistantBoard";
import { DESIGN_FONT_PATH, designFontFaces, designFontsIn } from "@crewtavo/core/designFonts";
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
  /** The website built from this board's design, the newest if there are more. */
  website: { id: string; title: string; user_id: string; chat_id: string | null } | null;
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
      const [project, frames, comments, fileRows, websites] = await Promise.all([
        unwrapOne(
          await db
            .from("assistant_projects")
            .select("id, company_id, user_id, chat_id, kind, personal, title, notes, design_memory, design_project_id, created_at, updated_at")
            .eq("id", projectId!)
            .single(),
        ),
        unwrap(await db.from("assistant_board_frames").select("*").eq("project_id", projectId!).order("created_at")),
        unwrap(await db.from("assistant_board_comments").select("*").eq("project_id", projectId!).order("created_at")),
        unwrap(await db.from("assistant_project_files").select("id, project_id, path, kind, storage_path, size_bytes, version, deleted, updated_at").eq("project_id", projectId!).eq("deleted", false).order("path")),
        unwrap(await db.from("assistant_projects").select("id, title, user_id, chat_id").eq("design_project_id", projectId!).eq("kind", "website").order("created_at", { ascending: false }).limit(1)),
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
      return { project, frames, comments, files, authors, website: websites?.[0] ?? null } as unknown as BoardData;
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

/** The project path a page's relative address names, from the folder the page is in. */
function projectPath(href: string, from: string): string {
  const parts = href.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const part of href.split(/[?#]/, 1)[0]!.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/** A page's links to the project's own stylesheets, each swapped for its styles as publishing does: a locked frame can't load the file, and drew the page bare. */
function withStylesheets(html: string, files: BoardFile[], path: string): string {
  return html.replace(/<link\b[^>]*>/gi, (link) => {
    const href = /\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(link)?.[1];
    if (!href || !/\brel\s*=\s*["']?stylesheet\b/i.test(link) || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) return link;
    const wanted = projectPath(href, path);
    const sheet = files.find((file) => file.path === wanted && /\.css$/i.test(file.path) && !file.deleted && typeof file.content === "string");
    return sheet ? `<style>${sheet.content!.replace(/<\/style/gi, "<\\/style")}</style>` : link;
  });
}

/** A frame's HTML ready to draw: its project's stylesheets folded in, and crewtavo:file/<id> references replaced with the signed addresses they draw from. `path`: the frame's own. */
export function hydrateBoardHtml(html: string, files: BoardFile[], urls: Record<string, string>, path = ""): string {
  return withStylesheets(html, files, path).replace(/crewtavo:file\/([0-9a-f-]{36})/gi, (_whole, id: string) => {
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

/** Where signed project pictures are read from: the instance's own storage, nothing else. */
function storageObjects(): string | null {
  try {
    const url = supabaseUrl();
    return url ? `${new URL(url).href.replace(/\/+$/, "")}/storage/v1/object/`.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Addresses a drawn frame may load: what a stored frame may name, plus the signed pictures the board swaps its references for. */
function drawnAddressAllowed(value: string): boolean {
  if (boardCssAddressAllowed(value)) return true;
  const address = boardAddress(value);
  const objects = storageObjects();
  return Boolean(objects) && address.startsWith(objects!);
}

/** Elements that can hold a picture. */
const PICTURE_ELEMENTS = new Set(["img", "source", "video", "audio", "track", "image", "feimage"]);
/** Attributes that load or send by themselves (or once clicked), whatever they name. */
const DROPPED_ATTRIBUTES = new Set(["srcset", "imagesrcset", "imagesizes", "background", "ping", "lowsrc", "dynsrc", "longdesc", "manifest", "codebase", "archive", "classid", "data", "icon", "profile", "xml:base", "srcdoc", "action", "formaction", "shadowrootmode", "attributename"]);
const ADDRESS_ATTRIBUTES = new Set(["src", "href", "xlink:href", "poster"]);

/** Whether an address attribute may stay on its element in a drawn frame. */
function drawnAddressOk(tag: string, name: string, raw: string): boolean {
  const value = boardAddress(raw);
  if (value.startsWith("#")) return true;
  // A link between artboards, a phone number or an email: followed only by the board's own Play.
  if (tag === "a" && (name === "href" || name === "xlink:href")) return value.startsWith("tel:") || value.startsWith("mailto:") || !(value.startsWith("//") || /^[a-z][a-z0-9+.-]*:/.test(value));
  const picture = (name === "src" && PICTURE_ELEMENTS.has(tag)) || (name === "poster" && tag === "video") || ((name === "href" || name === "xlink:href") && (tag === "image" || tag === "feimage"));
  return picture && drawnAddressAllowed(raw);
}

let framePurifier: DOMPurifyInstance | null | undefined;

/** DOMPurify of its own for frames, so the board's rules never reach the app's other sanitizing. */
function purifier(): DOMPurifyInstance | null {
  if (framePurifier !== undefined) return framePurifier;
  if (typeof window === "undefined" || typeof DOMParser === "undefined") return (framePurifier = null);
  const instance = DOMPurify(window);
  if (!instance.isSupported) return (framePurifier = null);
  instance.addHook("uponSanitizeElement", (node, data) => {
    if (data.tagName === "style" && node.textContent) node.textContent = cleanBoardCss(node.textContent, drawnAddressAllowed);
  });
  instance.addHook("uponSanitizeAttribute", (node, data) => {
    const name = data.attrName.toLowerCase();
    const tag = node.nodeName.toLowerCase();
    if (name === "style") data.attrValue = cleanBoardCss(data.attrValue, drawnAddressAllowed);
    else if (name.startsWith("on") || DROPPED_ATTRIBUTES.has(name)) data.keepAttr = false;
    else if (ADDRESS_ATTRIBUTES.has(name)) data.keepAttr = drawnAddressOk(tag, name, data.attrValue);
    // Anything else written like CSS (fill="url(#shine)") may only point inside the frame.
    else if (data.attrValue.includes("(") && boardCssValueLoads(data.attrValue, drawnAddressAllowed)) data.keepAttr = false;
  });
  return (framePurifier = instance);
}

const FRAME_PURIFY: Config & { RETURN_DOM: true } = {
  WHOLE_DOCUMENT: true,
  RETURN_DOM: true,
  // Frames run no scripts, so an id like "title" can't clobber anything; ids are how comments and word edits find their place.
  SANITIZE_DOM: false,
  // A website page's live slots (<crewtavo-services> and the rest) are drawn as the empty places they are.
  CUSTOM_ELEMENT_HANDLING: { tagNameCheck: /^crewtavo-[a-z]+(?:-[a-z]+)*$/, attributeNameCheck: /^(?:data-[a-z0-9-]+|class|id|style|title)$/, allowCustomizedBuiltInElements: false },
  FORBID_TAGS: ["script", "iframe", "frame", "frameset", "object", "embed", "applet", "portal", "fencedframe", "base", "noscript", "template", "link", "meta", "form", "set", "animate", "animatemotion", "animatetransform", "discard"],
};

/** An element's own start tag, with its sanitized attributes, as the browser writes it. */
function startTag(element: Element): string {
  const shell = element.cloneNode(false) as Element;
  const outer = shell.outerHTML;
  return outer.slice(0, outer.length - `</${shell.localName}>`.length);
}

/** Frame documents already drawn, by their HTML: the board reads its frames again every few seconds. */
const drawn = new Map<string, string>();

/** Where a design's typefaces load from: this Crewtavo itself, in full, since a frame's own address is no address at all. */
const appOrigin = () => (typeof window === "undefined" ? "" : window.location.origin);
export const designFontAt = (file: string) => `${appOrigin()}${DESIGN_FONT_PATH}${file}`;

/**
 * HTML safe to draw in a locked frame: no network beyond the pictures and fonts Crewtavo stores.
 * The frame is cleaned with DOMPurify, then written into a document whose first element is the
 * content policy, so nothing in the frame (a comment, a tag before its head) can come before it.
 * Where the browser can't clean it, nothing of the frame is drawn. The typefaces it names come from
 * Crewtavo (core designFonts), except in an email, which is shown as a mail app will: without them.
 */
export function frameDocument(html: string, kind?: string): string {
  const typefaces = kind === "email" ? "" : designFontFaces(designFontsIn(html), designFontAt);
  const key = typefaces + html;
  const known = drawn.get(key);
  if (known !== undefined) return known;
  const storage = storageOrigin();
  const media = [`'self'`, `data:`, `blob:`, ...(storage ? [storage] : [])].join(" ");
  const csp = [
    "default-src 'none'",
    "script-src 'none'",
    "style-src 'unsafe-inline'",
    `img-src ${media}`,
    `font-src ${media}${typefaces ? ` ${appOrigin()}` : ""}`,
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  // A piece written without a page of its own around it starts at the frame's edge: a browser's own margin showed as a white border along two sides.
  const edge = /<(?:html|body)\b/i.test(html) ? "" : "<style>body{margin:0}</style>";
  const meta = `<meta http-equiv="Content-Security-Policy" content="${csp.replace(/"/g, "&quot;")}">${edge}${typefaces ? `<style>${typefaces}</style>` : ""}`;
  const purify = purifier();
  let out = `<!doctype html><html><head>${meta}</head><body></body></html>`;
  if (purify) {
    const root = purify.sanitize(html, FRAME_PURIFY);
    if (root) {
      const head = [...root.children].find((element) => element.localName === "head");
      const body = [...root.children].find((element) => element.localName === "body");
      out = `<!doctype html>${startTag(root)}<head>${meta}${head?.innerHTML ?? ""}</head>${body ? startTag(body) : "<body>"}${body?.innerHTML ?? ""}</body></html>`;
    }
  }
  if (drawn.size >= 24) drawn.delete(drawn.keys().next().value!);
  drawn.set(key, out);
  return out;
}
