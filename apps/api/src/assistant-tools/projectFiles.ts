/**
 * Tavo's project files: plain text kept in Postgres with every version, edited only in Crewtavo's
 * own chat. An edit is exact text that appears once and carries the version read, so a file changed
 * since then is never overwritten; every write goes through one database function, so the current
 * row and its restore-point version are written together.
 */
import type { ChatStep } from "@crewtavo/core/assistantChat";
import { diffLines } from "diff";
import { z } from "zod";
import { isBoardHtmlPath, lockBoardHtml } from "../services/boardHtml";
import { missingPictures, withDesignPictures } from "../services/projectPictures";
import { friendly, tool, type ToolContext } from "./tool";

/** The edit a tool made rides under a symbol, as a made file does: the model reads only the small result. */
export const PROJECT_FILE_EDIT = Symbol.for("crewtavo.projectFileEdit");

export interface ProjectFileEdit {
  file_id: string;
  path: string;
  previous_path?: string | null;
  action: "create" | "write" | "edit" | "move" | "delete" | "restore";
  version: number;
  added: number;
  removed: number;
  /** The design it draws, for a file that is a frame on a board. */
  frame?: { id: string; project_id: string; title: string; kind: string } | null;
}

const pathInput = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^[^/\\]+(\/[^/\\]+)*$/, "Use a project path like index.html or css/site.css, without leading or trailing slashes.")
  .refine((path) => !path.includes(".."), "The path can't include '..'.");
const textInput = z.string().max(200_000);
const projectInput = { project_id: z.uuid().optional().describe("The board or project to work in. Leave it out in an ordinary chat; on a board Crewtavo fills it in for you.") };

interface FileRow {
  id: string;
  path: string;
  content: string | null;
  version: number;
  size_bytes: number;
  deleted: boolean;
}

interface ChangeResult {
  file_id: string;
  path: string;
  previous_path: string | null;
  version: number;
  change: ProjectFileEdit["action"];
  added: number;
  removed: number;
  unchanged?: boolean;
}

/** The tools that make a project, or start one from another, and leave the rest of the answer working there. */
const MOVES_ON = new Set(["create_board", "start_website", "start_campaign"]);

/** The project such a tool's result is about, from the address it gives. */
export function movedTo(tool: string, result: string): string | undefined {
  return MOVES_ON.has(tool) ? /"url":"\/assistant\/boards\/([\w-]+)"/.exec(result)?.[1] : undefined;
}

type Worked = Pick<ChatStep, "tool" | "ok"> & Partial<Pick<ChatStep, "project_id" | "file_edit">>;

/**
 * Where an answer has moved on to from the board it was asked beside: an answer that carries on after
 * a question, an OK or a restart picks up there. `true` is the website built from that board, for an
 * answer saved before its steps said which project they made.
 */
export function movedOn(steps: ReadonlyArray<Worked> | null | undefined): string | boolean {
  const last = (steps ?? []).filter((step) => step.ok && MOVES_ON.has(step.tool)).at(-1);
  return last?.project_id ?? last?.tool === "start_website";
}

/** The project the chat last drew on, made or started, going back through its answers. Null when they don't say. A try the person put aside for another isn't in the chat. */
export function lastWorkedIn(answers: ReadonlyArray<{ steps?: ReadonlyArray<Worked> | null; current?: boolean }>): string | null {
  for (const { steps, current } of [...answers].reverse()) {
    if (current === false) continue;
    const last = (steps ?? []).filter((step) => step.ok && (MOVES_ON.has(step.tool) || step.file_edit?.frame)).at(-1);
    if (last) return last.project_id ?? last.file_edit?.frame?.project_id ?? null;
  }
  return null;
}

/** The website built from a board's design, when there is one: a project of its own. */
export async function websiteFrom(ctx: ToolContext, boardId: string): Promise<string | null> {
  const { data, error } = await ctx.db.from("assistant_projects").select("id").eq("company_id", ctx.companyId).eq("kind", "website").eq("design_project_id", boardId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(friendly(error.message));
  return data?.id ?? null;
}

const DESIGNS = ["board", "website", "campaign"];

interface WhereItWorks {
  runId?: string;
  /** The board the question was asked beside, or names (boardProjectMentioned). */
  beside?: string;
  /** Where this answer has moved on to already (movedOn). */
  moved?: string | boolean;
  /** The project the chat last worked in (lastWorkedIn): with several, the likeliest one meant. */
  lately?: string | null;
}

/** The project a chat's file and board tools work in: the one it's beside, the one it made, or its own scratch files, made the first time a file tool needs them. */
export function chatProjectFor(ctx: ToolContext, chatId: string, answerId: string, { runId, beside: boardProjectId, moved = false, lately = null }: WhereItWorks = {}) {
  let promised: Promise<string> | null = null;
  let movedTo: string | null = typeof moved === "string" ? moved : null;
  /** The project in hand, once it's known; and the one the answer was in before it moved on. */
  let at: string | null = movedTo;
  let left: string | null = movedTo ? (boardProjectId ?? lately) : null;
  const own = () => ctx.db.from("assistant_projects").select("id, title, kind").eq("chat_id", chatId).eq("company_id", ctx.companyId);
  /** The design project this chat works in, if it has one: the board opened beside it, or the one it made. */
  const designProject = async (): Promise<string | null> => {
    if (movedTo) return movedTo;
    if (boardProjectId) {
      // A board opened beside the chat is the project its file tools work in. Reading it as the
      // person proves they may see it; writing is still held to the project's own policy.
      const board = await ctx.db.from("assistant_projects").select("id").eq("id", boardProjectId).eq("company_id", ctx.companyId).in("kind", DESIGNS).maybeSingle();
      if (board.error) throw new Error(friendly(board.error.message));
      if (!board.data) throw new Error("That board isn't there anymore.");
      if (moved) return (await websiteFrom(ctx, boardProjectId)) ?? boardProjectId;
      return boardProjectId;
    }
    // The boards and websites this chat made are its design projects: the one it last worked in, else
    // the newest. Only its own: a shared board named once doesn't take what's written here after it.
    // Ordinary file work still falls back to the chat's scratch project when it has none.
    const linked = await own().in("kind", DESIGNS).order("updated_at", { ascending: false }).limit(100);
    if (linked.error) throw new Error(friendly(linked.error.message));
    const projects = linked.data ?? [];
    return (projects.find((project) => project.id === lately) ?? projects[0])?.id ?? null;
  };
  return {
    chatId,
    answerId,
    runId,
    existing: designProject,
    workIn(projectId: string) {
      if (projectId !== at) left = at ?? boardProjectId ?? lately;
      movedTo = at = projectId;
      promised = Promise.resolve(projectId);
    },
    async latest(kind: "website" | "campaign"): Promise<string | null> {
      if (movedTo || boardProjectId) return null;
      const { data, error } = await own().eq("kind", kind).limit(100);
      if (error) throw new Error(friendly(error.message));
      if ((data ?? []).length > 1) throw new Error(`This chat has several ${kind}s. Say which with project_id: ${data!.map((project) => `${project.title} is ${project.id}`).join(", ")}.`);
      return data?.[0]?.id ?? null;
    },
    /**
     * The other projects a file of this name is in, when which one is meant was only the likeliest: the
     * chat's own, and the one the answer has just moved on from. A new file there is only held up over
     * that last one: the page or stylesheet of a new website has the name it had on an older one.
     */
    async elsewhere(path: string, writing = false): Promise<Array<{ id: string; title: string }>> {
      if (boardProjectId && !movedTo) return [];
      const [mine, before] = await Promise.all([
        writing && movedTo ? null : own().in("kind", [...DESIGNS, "scratch"]).limit(100),
        left ? ctx.db.from("assistant_projects").select("id, title, kind").eq("id", left).eq("company_id", ctx.companyId).limit(1) : null,
      ]);
      const failed = mine?.error ?? before?.error;
      if (failed) throw new Error(friendly(failed.message));
      const others = [...new Map([...(mine?.data ?? []), ...(before?.data ?? [])].map((project) => [project.id, project])).values()].filter((project) => project.id !== at);
      if (!others.length) return [];
      const files = await ctx.db.from("assistant_project_files").select("project_id").in("project_id", others.map((project) => project.id)).eq("path", path).eq("deleted", false).limit(100);
      if (files.error) throw new Error(friendly(files.error.message));
      const having = new Set((files.data ?? []).map((file) => file.project_id));
      return others.filter((project) => having.has(project.id));
    },
    async ensure() {
      promised ??= (async () => {
        const design = await designProject();
        if (design) return design;
        const existing = await ctx.db.from("assistant_projects").select("id").eq("chat_id", chatId).eq("company_id", ctx.companyId).eq("user_id", ctx.userId).eq("kind", "scratch").maybeSingle();
        if (existing.error) throw new Error(friendly(existing.error.message));
        if (existing.data) return existing.data.id;
        const made = await ctx.db
          .from("assistant_projects")
          .insert({ company_id: ctx.companyId, user_id: ctx.userId, chat_id: chatId, kind: "scratch", personal: true, title: "Chat project" } as never)
          .select("id")
          .single();
        if (!made.error && made.data) return made.data.id;
        // Another step of the same run may have made it first: the chat has only one scratch project.
        const again = await ctx.db.from("assistant_projects").select("id").eq("chat_id", chatId).eq("company_id", ctx.companyId).eq("user_id", ctx.userId).eq("kind", "scratch").maybeSingle();
        if (again.data) return again.data.id;
        throw new Error(friendly(made.error?.message ?? again.error?.message ?? "The project couldn't be made."));
      })();
      return (at = await promised);
    },
  };
}
export type ChatProject = ReturnType<typeof chatProjectFor>;

/** The board the question being answered is about, if it names one; the latest named, if it names more. */
export function boardProjectMentioned(history: ReadonlyArray<{ role: string; mentions?: ReadonlyArray<{ kind: string; id: string }> | null }>): string | undefined {
  // Only the question being answered: a board named once, earlier in the chat, doesn't take every
  // later file into it. The board's own page sends its board with every question.
  const newest = [...history].reverse().find((message) => message.role === "user");
  return (newest?.mentions ?? []).filter((mention) => mention.kind === "board").at(-1)?.id;
}

async function projectId(ctx: ToolContext, explicit?: string): Promise<string> {
  if (explicit) return explicit;
  if (!ctx.chatProject) throw new Error("Project files are only in Crewtavo's own chat.");
  return ctx.chatProject.ensure();
}

export async function fileAt(ctx: ToolContext, project: string, path: string): Promise<FileRow | null> {
  const { data, error } = await ctx.db.from("assistant_project_files").select("id, path, content, version, size_bytes, deleted").eq("project_id", project).eq("path", path).order("deleted").order("updated_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(friendly(error.message));
  return (data as FileRow | null) ?? null;
}

/**
 * HTML in a board, website or campaign project is drawn in the board's locked frames, exported and
 * published, so it's stored with scripts, comments and outside addresses taken out, however it's
 * written. Other files, and every file of a chat's own scratch project, are stored as written.
 */
async function lockedFor(ctx: ToolContext, project: string, path: string, content: string): Promise<string> {
  if (!isBoardHtmlPath(path)) return content;
  const { data, error } = await ctx.db.from("assistant_projects").select("kind").eq("id", project).maybeSingle();
  if (error) throw new Error(friendly(error.message));
  // A project that can't be read is treated as a design project: the write is refused anyway if it isn't theirs.
  if (data && !["board", "website", "campaign"].includes(data.kind)) return content;
  return lockBoardHtml(content);
}

/** A design's file with the pictures it shows from another project made its own (projectPictures.ts); any other file as it is. */
async function withPictures(ctx: ToolContext, project: string, content: string): ReturnType<typeof withDesignPictures> {
  if (!/crewtavo:file\//i.test(content)) return { html: content, missing: [] };
  const { data, error } = await ctx.db.from("assistant_projects").select("id, kind, design_project_id").eq("id", project).maybeSingle();
  if (error) throw new Error(friendly(error.message));
  return data ? withDesignPictures(ctx, data, content) : { html: content, missing: [] };
}

/** For a file that isn't in the project taken when none was named: where else one of that name is, so it's asked for there and never written beside it by mistake. */
async function whereElse(ctx: ToolContext, project: string, path: string, explicit: string | undefined, writing = false): Promise<string | null> {
  const others = explicit ? [] : ((await ctx.chatProject?.elsewhere?.(path, writing)) ?? []);
  if (!others.length) return null;
  return `${path} is in ${others.map((other) => `${other.title} (project_id ${other.id})`).join(" and in ")}, not in the project being worked in. Give that project_id if it's the one meant, or ${project} for the one being worked in.`;
}
export const notHere = async (ctx: ToolContext, project: string, path: string, explicit: string | undefined) => new Error((await whereElse(ctx, project, path, explicit)) ?? `${path} isn't in this project.`);

/** What the model is told when its HTML was stored cleaned rather than as written. */
const LOCKED_NOTE = "Crewtavo took scripts, comments and outside addresses out of this HTML as it was stored. Read the file again before editing it.";

export function lineCounts(before: string, after: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const part of diffLines(before, after)) {
    const lines = part.count ?? part.value.split("\n").length - (part.value.endsWith("\n") ? 1 : 0);
    if (part.added) added += lines;
    if (part.removed) removed += lines;
  }
  return { added, removed };
}

async function change(ctx: ToolContext, args: { path: string; action: "write" | "edit" | "move" | "delete"; project?: string; content?: string | null; newPath?: string | null; expectedVersion?: number | null; added?: number; removed?: number }): Promise<ChangeResult> {
  const project = await projectId(ctx, args.project);
  const { data, error } = await ctx.db.rpc("assistant_project_file_change", {
    p_project_id: project,
    p_path: args.path,
    p_action: args.action,
    ...(args.content != null ? { p_content: args.content } : {}),
    ...(args.newPath ? { p_new_path: args.newPath } : {}),
    ...(args.expectedVersion != null ? { p_expected_version: args.expectedVersion } : {}),
    p_added: args.added ?? 0,
    p_removed: args.removed ?? 0,
    ...(ctx.chatProject?.answerId ? { p_answer_id: ctx.chatProject.answerId } : {}),
    ...(ctx.chatProject?.runId ? { p_run_id: ctx.chatProject.runId } : {}),
    ...(ctx.chatProject?.callId ? { p_call_id: ctx.chatProject.callId } : {}),
    p_actor_kind: "assistant",
  });
  if (error) throw new Error(friendly(error.message));
  return data as unknown as ChangeResult;
}

/** The design a file draws on its board, if it is one. Only the card under the answer needs it, so a look-up that fails leaves the file's path to stand. */
async function frameAt(ctx: ToolContext, project: string, result: ChangeResult): Promise<ProjectFileEdit["frame"]> {
  if (!/\.html?$/i.test(result.path) || result.change === "delete") return null;
  const { data } = await ctx.db.from("assistant_board_frames").select("id, title, kind").eq("project_id", project).eq("path", result.path).limit(1).maybeSingle();
  return data ? { id: data.id, project_id: project, title: data.title, kind: data.kind } : null;
}

async function withEdit(ctx: ToolContext, project: string, result: ChangeResult, extra: Record<string, unknown> = {}) {
  const frame = await frameAt(ctx, project, result);
  const edit: ProjectFileEdit = {
    file_id: result.file_id,
    path: result.path,
    previous_path: result.previous_path,
    action: result.change,
    version: result.version,
    added: result.added,
    removed: result.removed,
    ...(frame ? { frame } : {}),
  };
  return { ...extra, path: result.path, version: result.version, change: result.change, added: result.added, removed: result.removed, [PROJECT_FILE_EDIT]: edit };
}

const readLength = z.number().int().min(1).max(40_000).default(20_000);

export const projectFileTools = {
  list_files: tool({
    description: "List this project's files: path, size and version. Use before writing so an existing file is edited rather than overwritten.",
    input: z.object({ ...projectInput }),
    beta: true,
    run: async (ctx, a) => {
      const project = await projectId(ctx, a.project_id);
      const { data, error } = await ctx.db.from("assistant_project_files").select("path, kind, version, size_bytes, deleted, updated_at").eq("project_id", project).order("path").limit(500);
      if (error) throw new Error(friendly(error.message));
      return { files: (data ?? []).filter((f) => !f.deleted), project };
    },
  }),

  find_files: tool({
    description: "Find text in this project's files, by their paths or contents. Returns matching paths with a short excerpt.",
    input: z.object({ query: z.string().trim().min(1).max(200), limit: z.number().int().min(1).max(50).default(10), ...projectInput }),
    beta: true,
    run: async (ctx, a) => {
      const project = await projectId(ctx, a.project_id);
      const needle = a.query.replace(/[%,()*]/g, " ").trim();
      const { data, error } = await ctx.db
        .from("assistant_project_files")
        .select("path, content, version, size_bytes")
        .eq("project_id", project)
        .eq("deleted", false)
        .or(`path.ilike.%${needle}%,content.ilike.%${needle}%`)
        .order("path")
        .limit(a.limit);
      if (error) throw new Error(friendly(error.message));
      const lower = needle.toLowerCase();
      return {
        matches: (data ?? []).map((file) => {
          const content = file.content ?? "";
          const at = content.toLowerCase().indexOf(lower);
          return { path: file.path, version: file.version, size_bytes: file.size_bytes, excerpt: at >= 0 ? content.slice(Math.max(0, at - 120), at + needle.length + 180) : "" };
        }),
      };
    },
  }),

  read_file: tool({
    description: "Read a project file. The result includes its version: pass that version back to edit_file. Read another slice with start and length for a long file.",
    input: z.object({ path: pathInput, start: z.number().int().min(0).default(0), length: readLength, ...projectInput }),
    beta: true,
    run: async (ctx, a) => {
      const project = await projectId(ctx, a.project_id);
      const file = await fileAt(ctx, project, a.path);
      if (!file || file.deleted) throw await notHere(ctx, project, a.path, a.project_id);
      const whole = file.content ?? "";
      return {
        path: file.path,
        version: file.version,
        start: a.start,
        length: a.length,
        total: whole.length,
        text: whole.slice(a.start, a.start + a.length),
        more: a.start + a.length < whole.length,
      };
    },
  }),

  write_file: tool({
    description: "Write a project text file, creating it or replacing it whole. Use list_files or read_file first; for changing part of a file, edit_file is safer. The write is undoable and doesn't need an OK.",
    input: z.object({ path: pathInput, content: textInput, ...projectInput }),
    beta: true,
    run: async (ctx, a) => {
      const project = await projectId(ctx, a.project_id);
      const there = await fileAt(ctx, project, a.path);
      const other = there && !there.deleted ? null : await whereElse(ctx, project, a.path, a.project_id, true);
      if (other) throw new Error(other);
      const { html: written, missing } = await withPictures(ctx, project, a.content);
      const content = await lockedFor(ctx, project, a.path, written);
      const before = there?.content ?? "";
      const counts = lineCounts(before, content);
      const result = await change(ctx, { path: a.path, action: "write", project, content, ...counts });
      return withEdit(ctx, project, result, { bytes: content.length, unchanged: result.unchanged === true, ...(content !== written ? { locked: LOCKED_NOTE } : {}), ...missingPictures(missing) });
    },
  }),

  edit_file: tool({
    description:
      "Edit part of a project file. old_text must match the file exactly once; include enough context. version must be the version read_file gave for the file: if it changed since then, the edit is refused and you must read it again. Line endings get one forgiving retry.",
    input: z.object({ path: pathInput, old_text: z.string().min(1).max(40_000), new_text: z.string().max(40_000), version: z.number().int().min(1), ...projectInput }),
    beta: true,
    run: async (ctx, a) => {
      const project = await projectId(ctx, a.project_id);
      const file = await fileAt(ctx, project, a.path);
      if (!file || file.deleted) throw await notHere(ctx, project, a.path, a.project_id);
      if (file.version !== a.version) throw new Error(`The file changed since it was read. Read ${a.path} again before editing it.`);
      const content = file.content ?? "";
      const exact = content.split(a.old_text).length - 1;
      let next: string | null = null;
      // Function replacements, so a $ in the new text ($&, $', $1) is written as it is, not read as a pattern.
      if (exact === 1) next = content.replace(a.old_text, () => a.new_text);
      else {
        const forgiving = content.replace(/\r\n/g, "\n");
        const wanted = a.old_text.replace(/\r\n/g, "\n");
        if (forgiving.split(wanted).length - 1 === 1) next = forgiving.replace(wanted, () => a.new_text.replace(/\r\n/g, "\n"));
      }
      if (next === null) {
        const count = content.split(a.old_text).length - 1;
        throw new Error(count === 0 ? "That exact text isn't in the file. Read it again and copy the text exactly." : "That text appears more than once. Include more context so it appears exactly once.");
      }
      const { html: written, missing } = await withPictures(ctx, project, next);
      const locked = await lockedFor(ctx, project, a.path, written);
      const counts = lineCounts(content, locked);
      const result = await change(ctx, { path: a.path, action: "edit", project, content: locked, expectedVersion: a.version, ...counts });
      return withEdit(ctx, project, result, { ...(locked !== written ? { locked: LOCKED_NOTE } : {}), ...missingPictures(missing) });
    },
  }),

  delete_file: tool({
    description: "Delete a project file. Its versions stay, so Undo can bring it back.",
    input: z.object({ path: pathInput, ...projectInput }),
    beta: true,
    run: async (ctx, a) => {
      const project = await projectId(ctx, a.project_id);
      const file = await fileAt(ctx, project, a.path);
      if (!file || file.deleted) throw await notHere(ctx, project, a.path, a.project_id);
      const removed = lineCounts(file.content ?? "", "").removed;
      const result = await change(ctx, { path: a.path, action: "delete", project, removed });
      return withEdit(ctx, project, result);
    },
  }),

  move_file: tool({
    description: "Move or rename a project file. Its versions move with it, so Undo can bring it back.",
    input: z.object({ path: pathInput, new_path: pathInput, ...projectInput }),
    beta: true,
    run: async (ctx, a) => {
      const project = await projectId(ctx, a.project_id);
      const file = await fileAt(ctx, project, a.path);
      if (!file || file.deleted) throw await notHere(ctx, project, a.path, a.project_id);
      const result = await change(ctx, { path: a.path, action: "move", project, newPath: a.new_path });
      // Moved to where the board draws HTML from: what it carries is stored as a frame would be.
      const content = file.content ?? "";
      const locked = await lockedFor(ctx, project, result.path, content);
      if (locked === content) return withEdit(ctx, project, result, { new_path: result.path });
      const counts = lineCounts(content, locked);
      const cleaned = await change(ctx, { path: result.path, action: "write", project, content: locked, expectedVersion: result.version, ...counts });
      return withEdit(ctx, project, cleaned, { new_path: cleaned.path, locked: LOCKED_NOTE });
    },
  }),
};
