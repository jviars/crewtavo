/**
 * Tavo's boards: projects, frames and comments. The model writes a frame's HTML as a project file
 * and its board row together, so the canvas always points at a real versioned file. Design memory
 * is typed in core; picking a direction never means copying its HTML into later work by hand.
 */
import { BOARD_FRAME_KINDS, BOARD_SIZES, BOARD_WIDEST, boardFrameFacts, boardFrameForInches, designMemoryFrom, designMemoryWords, hasDesignMemory, type BoardFrameKind, type BoardSizeKey } from "@crewtavo/core/assistantBoard";
import { z } from "zod";
import { DESIGN_GUIDE_TOPICS, designGuide, designGuideTopics, sizeWords } from "./designGuide";
import { friendly, one, rows, tool, type ToolContext } from "./tool";
import { fileAt, lineCounts, notHere, PROJECT_FILE_EDIT, type ProjectFileEdit } from "./projectFiles";
import { sanitizeBoardHtml } from "../services/boardHtml";
import { missingPictures, withDesignPictures } from "../services/projectPictures";

const projectInput = z.uuid().optional().describe("The board project. Leave it out when this chat is already beside the board; otherwise create or pick one first.");
export const boardPathInput = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^[^/\\]+(\/[^/\\]+)*$/)
  .refine((path) => !path.includes(".."));
const sizeInput = z.object({
  x: z.number().min(-100_000).max(100_000).default(0),
  y: z.number().min(-100_000).max(100_000).default(0),
  width: z.number().int().min(40).max(5000),
  height: z.number().int().min(40).max(5000),
});
const typefaceInput = z.object({
  family: z.string().min(1).describe("The CSS font family, such as Oswald, Arial, sans-serif."),
  weight: z.string().optional(),
  size: z.string().optional(),
  line_height: z.string().optional(),
  letter_spacing: z.string().optional(),
});
/** What a picked design leaves for later work (core DesignMemory), field by field: told only "an object", a model can't know which fields are read. */
const designMemoryInput = z.object({
  colors: z.array(z.object({ role: z.string().min(1).describe("What it's for: background, text, primary, accent and so on."), hex: z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/), name: z.string().optional() })).min(1).max(12),
  typography: z.object({ heading: typefaceInput, body: typefaceInput, scale: z.string().optional().describe("How the sizes step, in a few words.") }),
  shape: z.object({
    radius: z.string().optional().describe("Corner rounding, such as 6px or square."),
    spacing: z.string().optional(),
    shadow: z.string().optional(),
    borders: z.string().optional(),
    layout: z.string().optional().describe("How it is laid out, and any motif it repeats."),
  }).describe("At least one of these: what a shirt or a sign has is its layout and motif."),
  tone: z.object({ voice: z.string().min(1).describe("How its words sound, in a sentence."), keywords: z.array(z.string()).default([]), avoid: z.array(z.string()).default([]) }),
  assets: z.object({ logo: z.string().optional(), photos: z.array(z.string()).default([]), fonts: z.array(z.string()).default([]) }).optional().describe("Project paths of its own pictures and fonts."),
  pages: z.array(z.object({ name: z.string().min(1), purpose: z.string().optional() })).optional().describe("Pages a website from it should have, if the person said."),
  decisions: z.array(z.string()).optional().describe("What was settled about it that a later piece should keep."),
});

export interface DesignProject {
  id: string;
  title: string;
  kind: string;
  personal: boolean;
  design_memory?: unknown;
  /** The board a website was designed on, when the website is a project of its own. */
  design_project_id: string | null;
}

export async function boardProject(ctx: ToolContext, explicit?: string): Promise<DesignProject> {
  const id = explicit ?? (ctx.chatProject ? await ctx.chatProject.ensure() : null);
  if (!id) throw new Error("Boards are only in Crewtavo's own chat.");
  const { data, error } = await ctx.db.from("assistant_projects").select("id, title, kind, personal, design_memory, design_project_id").eq("id", id).eq("company_id", ctx.companyId).maybeSingle();
  if (error) throw new Error(friendly(error.message));
  if (!data) throw new Error("That board isn't there anymore.");
  if (!["board", "website", "campaign"].includes(data.kind)) throw new Error("That project isn't a board.");
  return data as DesignProject;
}

/** The board to design on: the one named or beside the chat, and beside a website the board it came from, so a post or a new direction asked for there never lands among the site's pages. */
export async function designBoard(ctx: ToolContext, explicit?: string): Promise<DesignProject> {
  const project = await boardProject(ctx, explicit);
  return project.kind === "website" && project.design_project_id ? boardProject(ctx, project.design_project_id) : project;
}

/** For a version given of a file that isn't there: which other board has it, or that a new one takes no version. */
const neverRead = async (ctx: ToolContext, project: string, path: string, named: string | undefined) => new Error(`${(await notHere(ctx, project, path, named)).message} Leave expected_version out for a new one.`);

export async function writeFrameFile(
  ctx: ToolContext,
  args: {
    project: string;
    path: string;
    title: string;
    /** Left out, a frame keeps its kind, page and position; a new one goes beside its page's frames. */
    kind?: BoardFrameKind | null;
    page?: string | null;
    html: string;
    x?: number | null;
    y?: number | null;
    width: number;
    height: number;
    expectedVersion?: number;
    /** The project as the call named it, if it did: a file it says it read, that isn't in the one taken for it, is looked for in the chat's others. */
    named?: string;
    /** A frame already written is only replaced at the version the writer read, never the one it happens to find. */
    versionRequired?: boolean;
    /** The line of the board it stands on, and what it's for (core BoardFrameFacts); left out, a frame keeps what it has. A null in `facts` takes that one away. */
    row?: string | null;
    facts?: Record<string, unknown> | null;
  },
) {
  const { data: beforeRow, error: readError } = await ctx.db
    .from("assistant_project_files")
    .select("content, version, deleted")
    .eq("project_id", args.project)
    .eq("path", args.path)
    .order("deleted")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (readError) throw new Error(friendly(readError.message));
  if (!beforeRow && args.expectedVersion) throw await neverRead(ctx, args.project, args.path, args.named);
  const before = beforeRow?.content ?? "";
  if (args.versionRequired && beforeRow && !beforeRow.deleted && !args.expectedVersion) {
    throw new Error(
      `${args.path} is already on this board, at version ${beforeRow.version}, and someone may have changed its words or pictures since it was written. Read it with read_file, keep their changes, and call put_board_frame again with expected_version ${beforeRow.version}; or use a new path for a new direction.`,
    );
  }
  if (beforeRow && args.expectedVersion && beforeRow.version !== args.expectedVersion) throw new Error("The frame changed since it was read. Read it again before replacing it.");
  const counts = lineCounts(before, args.html);
  const { data, error } = await ctx.db.rpc("assistant_board_frame_change", {
    p_project_id: args.project,
    p_path: args.path,
    p_title: args.title,
    // Null keeps what the frame has (or places a new one); the generated argument types don't say so.
    ...({ p_kind: args.kind ?? null, p_page: args.page ?? null, p_x: args.x ?? null, p_y: args.y ?? null } as unknown as { p_kind: string; p_page: string; p_x: number; p_y: number }),
    p_width: args.width,
    p_height: args.height,
    p_html: args.html,
    ...(beforeRow || args.expectedVersion ? { p_expected_version: args.expectedVersion ?? beforeRow?.version } : {}),
    p_added: counts.added,
    p_removed: counts.removed,
    ...(ctx.chatProject?.answerId ? { p_answer_id: ctx.chatProject.answerId } : {}),
    ...(ctx.chatProject?.runId ? { p_run_id: ctx.chatProject.runId } : {}),
    ...(ctx.chatProject?.callId ? { p_call_id: ctx.chatProject.callId } : {}),
    p_actor_kind: "assistant",
    ...(args.row ? { p_row: args.row } : {}),
    ...(args.facts ? { p_meta: args.facts as never } : {}),
  });
  if (error) throw new Error(friendly(error.message));
  return data as unknown as {
    file: { file_id: string; path: string; version: number; change: ProjectFileEdit["action"]; added: number; removed: number; previous_path: string | null };
    frame: { id: string; path: string; title: string; kind: BoardFrameKind; x: number; y: number; width: number; height: number; page: string; picked: boolean };
  };
}

/** What writing a frame shows under the answer: the design by its title, and the file's version for Undo. */
export function frameEdit(project: string, { file, frame }: Awaited<ReturnType<typeof writeFrameFile>>) {
  const edit: ProjectFileEdit = { file_id: file.file_id, path: file.path, previous_path: file.previous_path, action: file.change, version: file.version, added: file.added, removed: file.removed, frame: { id: frame.id, project_id: project, title: frame.title, kind: frame.kind } };
  return edit;
}

const FRAME_KINDS = z.enum(BOARD_FRAME_KINDS as [BoardFrameKind, ...BoardFrameKind[]]);
const SIZE_KEYS = z.enum(Object.keys(BOARD_SIZES) as [BoardSizeKey, ...BoardSizeKey[]]);
const inchesInput = z.object({ width: z.number().min(0.4).max(1200), height: z.number().min(0.4).max(1200) });

/** A frame's size, and what that says it's for. */
function frameSize(
  a: { size?: BoardSizeKey; inches?: z.infer<typeof inchesInput>; width?: number; height?: number; web_page?: boolean; clear_background?: boolean },
  before: { width: number; height: number } | null,
): { width: number; height: number; facts: Record<string, unknown> | null } {
  if ([a.size, a.inches, a.width ?? a.height].filter((given) => given != null).length > 1) throw new Error("Choose the named size, the inches or a width and height, not both.");
  const facts = (web: boolean, inches: readonly [number, number] | null, clear: boolean) => ({ web: a.web_page ?? web, inches, clear: (a.clear_background ?? clear) || null });
  if (a.size) {
    const size = BOARD_SIZES[a.size];
    return { width: size.width, height: size.height, facts: facts(size.web ?? false, size.inches ?? null, size.clear ?? false) };
  }
  if (a.inches) {
    const drawn = boardFrameForInches(a.inches.width, a.inches.height);
    if (Math.max(drawn.width, drawn.height) > BOARD_WIDEST) throw new Error("That's too long and thin to draw here: a piece can be up to 125 times as long as it's wide. Design a stretch of it.");
    return { ...drawn, facts: facts(false, [a.inches.width, a.inches.height], false) };
  }
  const width = a.width ?? before?.width;
  const height = a.height ?? before?.height;
  if (!width || !height) throw new Error("Give the frame one of the named sizes, its inches, or a width and height.");
  const said = { ...(a.web_page !== undefined ? { web: a.web_page } : {}), ...(a.clear_background !== undefined ? { clear: a.clear_background || null } : {}) };
  // Drawn again at the size it has: it's still what it was, unless the writer says otherwise.
  if (before && width === before.width && height === before.height) return { width, height, facts: Object.keys(said).length ? said : null };
  if (!before) return { width, height, facts: facts(false, null, false) };
  // Longer or shorter it's the same thing still, a web page above all. At another width it's no page for a website until that's said.
  return { width, height, facts: { inches: null, ...(width !== before.width ? { web: false } : {}), ...said } };
}

export const boardTools = {
  design_guide: tool({
    description: `Read this before drawing: how a kind of thing is designed well, the sizes that fit it and the typefaces there are. Topics: ${designGuideTopics()}. Leave the topic out for anything else.`,
    input: z.object({ topic: z.enum(DESIGN_GUIDE_TOPICS).optional() }),
    beta: true,
    run: async (_ctx, a) => designGuide(a.topic),
  }),

  create_board: tool({
    description:
      "Make a board to design on, for anything at all: a shirt, a card, a sign, a logo, an invitation, a post, a web page. Link it in your answer in Markdown, as /assistant/boards/<id>. Shared unless the person asks for one of their own.",
    input: z.object({ title: z.string().trim().min(1).max(160), shared: z.boolean().default(true) }),
    beta: true,
    run: async (ctx, a) => {
      // Tied to this chat, every board it makes: the chat stays beside the canvas when the board is opened.
      const { data, error } = await ctx.db
        .from("assistant_projects")
        .insert({ company_id: ctx.companyId, user_id: ctx.userId, ...(ctx.chatProject ? { chat_id: ctx.chatProject.chatId } : {}), kind: "board", personal: !a.shared, title: a.title } as never)
        .select("id, title, personal")
        .single();
      if (error) throw new Error(friendly(error.message));
      if (!data) throw new Error("The board couldn't be made.");
      // What's drawn next without naming a board goes on this one, not on one the chat made before.
      ctx.chatProject?.workIn?.(data.id);
      return { board: data, url: `/assistant/boards/${data.id}` };
    },
  }),

  list_boards: tool({
    description: "List the boards you can see, and the campaigns and websites built from them, newest first, with how many frames each has.",
    input: z.object({ limit: z.number().int().min(1).max(50).default(20) }),
    beta: true,
    run: async (ctx, a) => {
      const projects = await rows(ctx.db.from("assistant_projects").select("id, title, kind, personal, updated_at, design_memory, design_project_id").eq("company_id", ctx.companyId).in("kind", ["board", "website", "campaign"]).order("updated_at", { ascending: false }).limit(a.limit));
      if (!projects.length) return { boards: [] };
      const counts = await rows(ctx.db.from("assistant_board_frames").select("project_id").in("project_id", projects.map((p) => p.id)).limit(2000));
      return {
        boards: projects.map((p) => ({
          id: p.id,
          title: p.title,
          kind: p.kind,
          personal: p.personal,
          updated_at: p.updated_at,
          ...(p.design_project_id ? { designed_on: p.design_project_id } : {}),
          frames: counts.filter((f) => f.project_id === p.id).length,
          has_design: hasDesignMemory(p.design_memory),
          url: `/assistant/boards/${p.id}`,
        })),
      };
    },
  }),

  list_board_frames: tool({
    description: "List a board's frames: titles, paths, sizes, positions, pages, which is picked, and open comments.",
    input: z.object({ project_id: projectInput }),
    beta: true,
    run: async (ctx, a) => {
      const project = await boardProject(ctx, a.project_id);
      const [frames, comments] = await Promise.all([
        rows(ctx.db.from("assistant_board_frames").select("id, path, title, kind, x, y, width, height, page, picked, meta, updated_at").eq("project_id", project.id).order("page").order("y").order("x").limit(200)),
        rows(ctx.db.from("assistant_board_comments").select("id, frame_id, kind, body, state, x, y, created_at").eq("project_id", project.id).eq("state", "open").order("created_at").limit(200)),
      ]);
      // Each frame's file version: replacing a frame needs the one it was read at.
      const paths = frames.map((frame) => frame.path as string);
      const files = paths.length ? await rows(ctx.db.from("assistant_project_files").select("path, version").eq("project_id", project.id).eq("deleted", false).in("path", paths).limit(200)) : [];
      const versions = new Map(files.map((file) => [file.path as string, file.version as number]));
      return {
        project: { id: project.id, title: project.title },
        frames: frames.map(({ meta, ...frame }) => {
          const { row, web, inches } = boardFrameFacts({ meta: meta as Record<string, unknown> });
          return { ...frame, ...(row ? { row } : {}), ...(web ? { web_page: true } : {}), ...(inches ? { inches: { width: inches[0], height: inches[1] } } : {}), version: versions.get(frame.path as string) ?? null };
        }),
        open_comments: comments,
      };
    },
  }),

  put_board_frame: tool({
    description:
      "Create or replace one design on a board: write its complete HTML for the exact size of the thing it is, printed or on a screen. Use an id on every meaningful element (#headline, #price, #hero-photo); ids are how comments, word edits and picture slots find their way back. Use fixed project picture references crewtavo:file/<file id>, never signed URLs. The HTML is locked in the app: no forms and no outside scripts or requests. Comments, CSS backslash escapes, image-set() and any address outside the project are taken out, so write characters as themselves.",
    input: z.object({
      project_id: projectInput,
      path: boardPathInput.describe("The frame HTML's project path, such as shirt/road-crew.html."),
      title: z.string().trim().min(1).max(160),
      kind: FRAME_KINDS.optional().describe("Left out it's design, which fits anything, or email at the email size; a frame being replaced keeps its kind."),
      page: z.string().trim().min(1).max(80).optional().describe("The board page, Main for a new frame. Left out, a frame being replaced stays on its page."),
      html: z.string().min(20).max(200_000),
      expected_version: z.number().int().min(1).optional().describe("Required to replace a frame already on the board: the version read_file or list_board_frames gave."),
      row: z.string().trim().min(1).max(80).optional().describe("What this is a design of, in a few words, such as Crew shirt. Designs with the same row stand side by side on a line of their own under that name; another thing, or the next round of it, gets another row. Give every new design one."),
      size: SIZE_KEYS.optional().describe(`A named size: ${(Object.keys(BOARD_SIZES) as BoardSizeKey[]).map(sizeWords).join(", ")}. desktop_page and phone_page are for a website's pages only.`),
      inches: inchesInput.optional().describe("Instead of a named size, the real size of something printed. The frame is 100 px an inch, and smaller for anything over 30 inches; the answer gives its pixels."),
      x: sizeInput.shape.x.removeDefault().optional().describe("Leave x and y out: a new frame goes to the end of its row, and one being replaced stays where it is."),
      y: sizeInput.shape.y.removeDefault().optional(),
      width: sizeInput.shape.width.optional().describe("With height, in px, instead of a named size or inches: for a screen, a web page, a picture. Left out, a frame being replaced keeps its size."),
      height: sizeInput.shape.height.optional(),
      web_page: z.boolean().optional().describe("True for a page of a website at a width and height of your own. Never for anything else."),
      clear_background: z.boolean().optional().describe("True for artwork that goes onto something and must have nothing behind it. The shirt, sticker and logo sizes already are."),
    }),
    beta: true,
    run: async (ctx, a) => {
      let project = await boardProject(ctx, a.project_id);
      if (project.kind === "website" && project.design_project_id) {
        // Beside a website, only one of its own pages is rewritten there; anything else drawn is design work, on its board.
        const page = await ctx.db.from("assistant_board_frames").select("id").eq("project_id", project.id).eq("path", a.path).maybeSingle();
        if (page.error) throw new Error(friendly(page.error.message));
        if (!page.data) project = await boardProject(ctx, project.design_project_id);
      }
      const existing = await ctx.db.from("assistant_board_frames").select("width, height").eq("project_id", project.id).eq("path", a.path).maybeSingle();
      if (existing.error) throw new Error(friendly(existing.error.message));
      // Before its size is asked for: one being replaced has its size, wherever it is.
      if (!existing.data && a.expected_version && !(await fileAt(ctx, project.id, a.path))) throw await neverRead(ctx, project.id, a.path, a.project_id);
      const { width, height, facts } = frameSize(a, existing.data);
      const { html, missing } = await withDesignPictures(ctx, project, sanitizeBoardHtml(a.html));
      const written = await writeFrameFile(ctx, {
        project: project.id,
        path: a.path,
        title: a.title,
        kind: a.kind ?? (a.size === "email" ? "email" : undefined),
        page: a.page,
        html,
        x: a.x,
        y: a.y,
        width,
        height,
        expectedVersion: a.expected_version,
        versionRequired: true,
        named: a.project_id,
        row: a.row,
        facts,
      });
      return { project_id: project.id, frame: written.frame, file: { path: written.file.path, version: written.file.version }, ...missingPictures(missing), [PROJECT_FILE_EDIT]: frameEdit(project.id, written) };
    },
  }),

  move_board_frame: tool({
    description: "Move, resize, retitle or change the page of a board frame without touching its HTML.",
    input: z.object({
      frame_id: z.uuid(),
      title: z.string().trim().min(1).max(160).optional(),
      page: z.string().trim().min(1).max(80).optional(),
      x: z.number().min(-100_000).max(100_000).optional(),
      y: z.number().min(-100_000).max(100_000).optional(),
      width: z.number().int().min(40).max(5000).optional(),
      height: z.number().int().min(40).max(5000).optional(),
    }),
    beta: true,
    run: async (ctx, a) => {
      const change: Record<string, unknown> = Object.fromEntries(Object.entries({ title: a.title, page: a.page, x: a.x, y: a.y, width: a.width, height: a.height }).filter(([, v]) => v !== undefined));
      if (!Object.keys(change).length) throw new Error("Nothing to change.");
      if (a.width || a.height) {
        // What's printed changes its inches with its pixels: its label and its print file go by them.
        const { width, height, meta } = await one(ctx.db.from("assistant_board_frames").select("width, height, meta").eq("id", a.frame_id).maybeSingle(), "That frame");
        const { inches } = boardFrameFacts({ meta: meta as Record<string, unknown> });
        if (inches) change.meta = { ...(meta as Record<string, unknown>), inches: [inches[0] * ((a.width ?? width) / width), inches[1] * ((a.height ?? height) / height)].map((side) => Math.round(side * 100) / 100) };
      }
      const { data, error } = await ctx.db.from("assistant_board_frames").update(change as never).eq("id", a.frame_id).select("id, project_id, path, title, x, y, width, height, page").single();
      if (error) throw new Error(friendly(error.message));
      if (!data) throw new Error("That frame isn't there anymore.");
      return { frame: data };
    },
  }),

  add_board_note: tool({
    description: "Put a sticky note on a board's canvas. x and y are canvas coordinates; frame_id only names the frame the note belongs to. Without a point it is put just right of that frame.",
    input: z.object({ project_id: projectInput, body: z.string().trim().min(1).max(2000), frame_id: z.uuid().optional(), x: z.number().min(-100_000).max(100_000).optional(), y: z.number().min(-100_000).max(100_000).optional() }),
    beta: true,
    run: async (ctx, a) => {
      const project = await boardProject(ctx, a.project_id);
      if ((a.x == null) !== (a.y == null)) throw new Error("Give both x and y for the note, or neither.");
      let x = a.x ?? null;
      let y = a.y ?? null;
      if (x == null) {
        if (!a.frame_id) throw new Error("Give the note a place on the canvas, or the frame it belongs to.");
        const frame = await ctx.db.from("assistant_board_frames").select("id, x, y, width").eq("id", a.frame_id).eq("project_id", project.id).maybeSingle();
        if (frame.error) throw new Error(friendly(frame.error.message));
        if (!frame.data) throw new Error("That frame isn't on this board.");
        x = Math.min(100_000, frame.data.x + frame.data.width + 24);
        y = Math.max(-100_000, Math.min(100_000, frame.data.y + 24));
      }
      const { data, error } = await ctx.db
        .from("assistant_board_comments")
        .insert({ project_id: project.id, company_id: ctx.companyId, frame_id: a.frame_id ?? null, x, y, kind: "sticky", body: a.body, author_user_id: ctx.userId } as never)
        .select("id, body, x, y, frame_id")
        .single();
      if (error) throw new Error(friendly(error.message));
      return { note: data };
    },
  }),

  mark_board_comment_done: tool({
    description: "Mark a board comment done once its requested change has been made.",
    input: z.object({ comment_id: z.uuid(), done: z.boolean().default(true) }),
    beta: true,
    run: async (ctx, a) => {
      const { data, error } = await ctx.db.from("assistant_board_comments").update({ state: a.done ? "done" : "open" } as never).eq("id", a.comment_id).select("id, state").single();
      if (error) throw new Error(friendly(error.message));
      return { comment: data };
    },
  }),

  pick_board_design: tool({
    description:
      "Choose one design as the board's look, once the person has said it's the one. Save typed design memory with it: colors by role, heading and body type, shape/spacing, tone, asset paths and decisions. Whatever is made to match it later, a card, a sign, a post or a website, reads this record.",
    input: z.object({ project_id: projectInput, frame_id: z.uuid(), design_memory: designMemoryInput }),
    beta: true,
    run: async (ctx, a) => {
      const project = await boardProject(ctx, a.project_id);
      const memory = designMemoryFrom({
        ...a.design_memory,
        source: { frame_id: a.frame_id, picked_at: new Date().toISOString() },
      });
      const shaped = Object.values(memory?.shape ?? {}).some(Boolean);
      const typed = Boolean(memory?.typography.heading || memory?.typography.body);
      const toned = Boolean(memory?.tone.voice || memory?.tone.keywords.length);
      if (!memory || !memory.colors.length || !typed || !shaped || !toned) throw new Error("Write real typed design memory: colors, type, tone and at least one thing about its shape or layout.");
      const frame = await ctx.db.from("assistant_board_frames").select("id, project_id, path, title").eq("id", a.frame_id).in("project_id", [project.id, ...(project.design_project_id ? [project.design_project_id] : [])]).maybeSingle();
      if (frame.error) throw new Error(friendly(frame.error.message));
      if (!frame.data) throw new Error("That frame isn't on this board.");
      memory.source = { ...memory.source, path: frame.data.path, title: frame.data.title };
      if (frame.data.project_id !== project.id) {
        // Changed beside the website: only what the website follows changes, and its board keeps its own pick.
        const kept = await ctx.db.from("assistant_projects").update({ design_memory: memory as never } as never).eq("id", project.id).select("id").single();
        if (kept.error) throw new Error(friendly(kept.error.message));
        return { picked: { id: frame.data.id, title: frame.data.title }, design_memory: memory, summary: designMemoryWords(memory) };
      }
      const unpicked = await ctx.db.from("assistant_board_frames").update({ picked: false } as never).eq("project_id", project.id).neq("id", a.frame_id);
      if (unpicked.error) throw new Error(friendly(unpicked.error.message));
      const picked = await ctx.db.from("assistant_board_frames").update({ picked: true } as never).eq("id", a.frame_id).select("id, title, picked").single();
      if (picked.error) throw new Error(friendly(picked.error.message));
      const saved = await ctx.db.from("assistant_projects").update({ design_memory: memory as never } as never).eq("id", project.id).select("id").single();
      if (saved.error) throw new Error(friendly(saved.error.message));
      return { picked: picked.data, design_memory: memory, summary: designMemoryWords(memory) };
    },
  }),

  board_design_memory: tool({
    description: "Read a project's typed design memory. Use it before making anything that should match the picked design.",
    input: z.object({ project_id: projectInput }),
    beta: true,
    run: async (ctx, a) => {
      const project = await boardProject(ctx, a.project_id);
      if (!hasDesignMemory(project.design_memory)) throw new Error("No design has been picked on this board yet.");
      const memory = designMemoryFrom(project.design_memory)!;
      return { project: { id: project.id, title: project.title }, design_memory: memory, summary: designMemoryWords(memory) };
    },
  }),

  board_size: tool({
    description: "The exact width and height, and the inches when it's printed, for a size key (business_card, shirt_print, yard_sign, square_post and the rest).",
    input: z.object({ size: z.enum(Object.keys(BOARD_SIZES) as [keyof typeof BOARD_SIZES, ...Array<keyof typeof BOARD_SIZES>]) }),
    beta: true,
    run: async (_ctx, a) => ({ size: a.size, ...BOARD_SIZES[a.size] }),
  }),
};
