/**
 * Tavo's board tools. The memory database doesn't stand in for row-level security (supabase/tests
 * does); here the tool behavior is what matters: a frame and its HTML are written together, scripts
 * are locked out before storage, and picking a direction leaves typed design memory.
 */
import { z } from "zod";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { BOARD_SIZES } from "@crewtavo/core/assistantBoard";
import { boardTools } from "../src/assistant-tools/boards";
import { PROJECT_FILE_EDIT } from "../src/assistant-tools/projectFiles";
import type { ToolContext } from "../src/assistant-tools/tool";
import { memoryClient, memoryDb, type MemoryDb } from "./fixtures/memoryDb";

const PROJECT = "11111111-1111-1111-1111-111111111111";
const CARD = "00000000-0000-4000-8000-0000000000ca";
const FRAME_A = "22222222-2222-2222-2222-222222222222";
const FRAME_B = "33333333-3333-3333-3333-333333333333";

function boardWorld(): MemoryDb {
  const world = memoryDb({
    assistant_projects: [{ id: PROJECT, company_id: "co1", user_id: "u1", kind: "board", personal: false, title: "Spring postcard", design_memory: {} }],
    assistant_project_files: [],
    assistant_project_file_versions: [],
    assistant_board_frames: [],
    assistant_board_comments: [],
  });
  let files = 0;
  let versions = 0;
  world.rpc.assistant_project_file_change = (args, db) => {
    const rows = db.tables.assistant_project_files!;
    const existing = rows.find((row) => row.project_id === args.p_project_id && row.path === args.p_path && !row.deleted);
    if (existing && args.p_expected_version != null && existing.version !== args.p_expected_version) throw new Error("The file changed since it was read. Read it again before editing it.");
    const version = existing ? existing.version + 1 : 1;
    const file = existing ?? { id: `file-${++files}`, project_id: args.p_project_id, company_id: "co1", path: args.p_path, kind: "text", version: 0, deleted: false };
    if (!existing) rows.push(file);
    file.content = args.p_content;
    file.version = version;
    file.size_bytes = String(args.p_content).length;
    db.tables.assistant_project_file_versions!.push({ id: `version-${++versions}`, file_id: file.id, project_id: args.p_project_id, version, path: file.path, content: file.content, change: existing ? "write" : "create" });
    return { file_id: file.id, path: file.path, previous_path: null, version, change: existing ? "write" : "create", added: args.p_added, removed: args.p_removed };
  };
  world.rpc.assistant_board_frame_change = (args, db) => {
    const file = world.rpc.assistant_project_file_change!(
      {
        p_project_id: args.p_project_id,
        p_path: args.p_path,
        p_action: "write",
        p_content: args.p_html,
        p_expected_version: args.p_expected_version,
        p_added: args.p_added,
        p_removed: args.p_removed,
      },
      db,
    );
    const frames = db.tables.assistant_board_frames!;
    let frame = frames.find((row) => row.project_id === args.p_project_id && row.path === args.p_path);
    if (!frame) {
      frame = { id: `frame-${frames.length + 1}`, project_id: args.p_project_id, company_id: "co1", path: args.p_path, picked: false, meta: {} };
      frames.push(frame);
    }
    // As the database does: a position, page or kind left out (null) is kept; a new frame goes right of its page's frames.
    const page = args.p_page ?? frame.page ?? "Main";
    const right = Math.max(0, ...frames.filter((row) => row !== frame && row.page === page).map((row) => row.x + row.width + 80));
    const meta = { ...(frame.meta as object), ...((args.p_meta as object) ?? {}), ...(args.p_row ? { row: args.p_row } : {}) };
    frame.meta = Object.fromEntries(Object.entries(meta).filter(([, value]) => value !== null));
    Object.assign(frame, { title: args.p_title, kind: args.p_kind ?? frame.kind ?? "design", page, x: args.p_x ?? frame.x ?? right, y: args.p_y ?? frame.y ?? 0, width: args.p_width, height: args.p_height });
    return { file, frame };
  };
  return world;
}

function ctxFor(world: MemoryDb): ToolContext {
  return {
    db: memoryClient(world) as unknown as ToolContext["db"],
    env: {} as Env,
    userId: "u1",
    companyId: "co1",
    timezone: "America/Chicago",
    role: "owner",
    permissions: [],
    access: null,
    origin: "http://localhost",
    assistants: { enabled: true, read_only: false },
  };
}

const html = (body: string) => `<!doctype html><html><head><title>Direction</title></head><body>${body}</body></html>`;

describe("board tools", () => {
  it("writes a frame's locked HTML and its canvas row together", async () => {
    const world = boardWorld();
    const result = (await boardTools.put_board_frame.run(ctxFor(world), {
      project_id: PROJECT,
      path: "directions/one.html",
      title: "Direction one",
      kind: "design",
      page: "Main",
      html: html(`<h1 id="headline" onclick="alert(1)">Spring tune-up</h1><script>alert(1)</script><img id="hero" src="crewtavo:file/44444444-4444-4444-4444-444444444444">`),
      x: 0,
      y: 0,
      width: 1080,
      height: 1080,
    })) as Record<PropertyKey, unknown>;

    const file = world.tables.assistant_project_files![0]!;
    expect(file.content).toContain('id="headline"');
    expect(file.content).not.toContain("<script");
    expect(file.content).not.toContain("onclick");
    expect(world.tables.assistant_board_frames![0]).toMatchObject({ project_id: PROJECT, path: "directions/one.html", x: 0, width: 1080, height: 1080 });
    expect(result[PROJECT_FILE_EDIT]).toMatchObject({ path: "directions/one.html", action: "create", version: 1 });
  });

  it("makes a frame at a standard size, and doesn't mix it with custom dimensions", async () => {
    const world = boardWorld();
    const made = (await boardTools.put_board_frame.run(ctxFor(world), {
      project_id: PROJECT,
      path: "posts/square.html",
      title: "Square post",
      kind: "post",
      page: "Main",
      x: 0,
      y: 0,
      size: "square_post",
      html: html('<h1 id="headline">Spring cleanup</h1>'),
    })) as { frame: { width: number; height: number; kind: string } };
    expect(made.frame).toMatchObject({ width: 1080, height: 1080, kind: "post" });
    await expect(
      boardTools.put_board_frame.run(ctxFor(world), {
        project_id: PROJECT,
        path: "posts/mixed.html",
        title: "Mixed",
        kind: "post",
        page: "Main",
        x: 0,
        y: 0,
        size: "square_post",
        width: 1080,
        html: html("<p>Mixed</p>"),
      }),
    ).rejects.toThrow(/not both/);
    await expect(
      boardTools.put_board_frame.run(ctxFor(world), {
        project_id: PROJECT,
        path: "posts/missing.html",
        title: "Missing",
        kind: "post",
        page: "Main",
        x: 0,
        y: 0,
        html: html("<p>Missing</p>"),
      }),
    ).rejects.toThrow(/width and height/);
  });

  it("makes anything at its real size, and keeps what it's for", async () => {
    const world = boardWorld();
    const ctx = ctxFor(world);
    const put = (input: Record<string, unknown>) => boardTools.put_board_frame.run(ctx, { project_id: PROJECT, title: "One", html: html('<h1 id="name">Acme</h1>'), ...input } as never) as Promise<{ frame: { width: number; height: number; kind: string; meta: unknown } }>;
    expect((await put({ path: "shirt/back.html", row: "Crew shirt", size: "shirt_print" })).frame).toMatchObject({ width: 1200, height: 1600, meta: { row: "Crew shirt", inches: [12, 16], clear: true, web: false } });
    // Printed at a size of its own: a hundred pixels an inch, and a wide one drawn smaller at its true inches.
    expect((await put({ path: "label.html", row: "Label", inches: { width: 2.5, height: 1.25 } })).frame).toMatchObject({ width: 250, height: 125, meta: { inches: [2.5, 1.25], web: false } });
    expect((await put({ path: "banner.html", row: "Banner", inches: { width: 120, height: 36 } })).frame).toMatchObject({ width: 2400, height: 720, meta: { inches: [120, 36] } });
    // Only a page of a website says it's one.
    expect((await put({ path: "home.html", row: "Home page", width: 1440, height: 3200, web_page: true })).frame.meta).toMatchObject({ web: true });
    expect((await put({ path: "mug.html", row: "Mug", width: 1440, height: 1000 })).frame.meta).toMatchObject({ web: false });
    await expect(put({ path: "both.html", size: "logo", inches: { width: 2, height: 2 } })).rejects.toThrow(/not both/);
    // Drawn again with no size, or at the one it has, it stays what it was.
    expect((await put({ path: "shirt/back.html", expected_version: 1 })).frame).toMatchObject({ width: 1200, height: 1600, meta: { row: "Crew shirt", inches: [12, 16], clear: true } });
    expect((await put({ path: "shirt/back.html", expected_version: 2, width: 1200, height: 1600 })).frame.meta).toMatchObject({ inches: [12, 16] });
    // Made something else, it loses what it no longer is.
    expect((await put({ path: "shirt/back.html", expected_version: 3, size: "square_post" })).frame.meta).toEqual({ row: "Crew shirt", web: false });
    // A page made longer is a page still, and artwork cut to another shape has nothing behind it still.
    expect((await put({ path: "home.html", expected_version: 1, width: 1440, height: 4200 })).frame.meta).toMatchObject({ web: true });
    expect((await put({ path: "home.html", expected_version: 2, width: 1080, height: 1080 })).frame.meta).toMatchObject({ web: false });
    await put({ path: "home.html", expected_version: 3, width: 1440, height: 3200, web_page: true });
    await put({ path: "logo.html", row: "Logo", size: "logo" });
    expect((await put({ path: "logo.html", expected_version: 1, width: 900, height: 900 })).frame.meta).toMatchObject({ clear: true });
    // An email is one from the start, so it's shown in the typefaces a mail app has.
    expect((await put({ path: "spring.html", row: "Spring email", size: "email" })).frame.kind).toBe("email");
    await expect(put({ path: "stripe.html", inches: { width: 240, height: 1 } })).rejects.toThrow(/too long and thin/);
    const listed = (await boardTools.list_board_frames.run(ctx, { project_id: PROJECT })) as { frames: Array<Record<string, unknown>> };
    expect(listed.frames.find((frame) => frame.path === "banner.html")).toMatchObject({ row: "Banner", inches: { width: 120, height: 36 } });
    expect(listed.frames.find((frame) => frame.path === "home.html")).toMatchObject({ web_page: true });
    expect(listed.frames[0]).not.toHaveProperty("meta");
  });

  it("resizes what's printed in inches too, so its label and print file are the new size", async () => {
    const world = boardWorld();
    const ctx = ctxFor(world);
    await boardTools.put_board_frame.run(ctx, { project_id: PROJECT, path: "card.html", title: "Card", row: "Card", size: "business_card", html: html('<h1 id="name">Acme</h1>') } as never);
    const card = world.tables.assistant_board_frames!.find((row) => row.path === "card.html")!;
    card.id = CARD;
    await boardTools.move_board_frame.run(ctx, { frame_id: CARD, width: 250, height: 250 } as never);
    expect(card).toMatchObject({ width: 250, height: 250, meta: { row: "Card", inches: [2.5, 2.5] } });
    await boardTools.move_board_frame.run(ctx, { frame_id: CARD, x: 40 } as never);
    expect(card).toMatchObject({ x: 40, meta: { inches: [2.5, 2.5] } });
  });

  it("has a guide for each kind of thing, with sizes there are and typefaces that load", async () => {
    const topics = boardTools.design_guide.input.shape.topic.unwrap().options;
    expect(topics).toEqual(expect.arrayContaining(["shirt", "card", "sign", "logo", "invitation", "web_page"]));
    for (const topic of topics) {
      const told = (await boardTools.design_guide.run(ctxFor(boardWorld()), { topic })) as { guide: string[]; sizes?: string[]; typefaces: { families: string[] } };
      expect(told.guide.length).toBeGreaterThan(1);
      for (const size of told.sizes ?? []) {
        const key = size.split(" ")[0] as keyof typeof BOARD_SIZES;
        expect(Object.keys(BOARD_SIZES)).toContain(key);
        // Only what's drawn for a website is given a size that offers building one: not an app's screen or a form.
        if (topic !== "web_page") expect(BOARD_SIZES[key]).not.toMatchObject({ web: true });
      }
      expect(told.typefaces.families.some((family) => family.startsWith("Oswald"))).toBe(true);
      // It's read before every design: long enough to help, short enough to be worth it.
      expect(JSON.stringify(told).length).toBeLessThan(7000);
    }
  });

  it("replaces the frame at the same path instead of making a second one", async () => {
    const world = boardWorld();
    const ctx = ctxFor(world);
    const input = {
      project_id: PROJECT,
      path: "directions/one.html",
      title: "Direction one",
      kind: "design" as const,
      page: "Main",
      x: 0,
      y: 0,
      width: 1080,
      height: 1080,
    };
    await boardTools.put_board_frame.run(ctx, { ...input, html: html('<h1 id="headline">One</h1>') });
    await boardTools.put_board_frame.run(ctx, { ...input, expected_version: 1, html: html('<h1 id="headline">Two</h1>') });
    expect(world.tables.assistant_board_frames!).toHaveLength(1);
    expect(world.tables.assistant_project_files![0]!.content).toContain("Two");
    expect(world.tables.assistant_project_files![0]!.version).toBe(2);
    await expect(boardTools.put_board_frame.run(ctx, { ...input, expected_version: 1, html: html('<h1 id="headline">Three</h1>') })).rejects.toThrow(/changed since it was read/);
  });

  it("keeps a replaced frame where the team put it, and replaces it only at the version read", async () => {
    const world = boardWorld();
    const ctx = ctxFor(world);
    const first = (await boardTools.put_board_frame.run(ctx, { project_id: PROJECT, path: "directions/one.html", title: "One", size: "square_post", html: html('<h1 id="headline">One</h1>') })) as { frame: { x: number; page: string; kind: string } };
    expect(first.frame).toMatchObject({ x: 0, page: "Main", kind: "design" });
    const second = (await boardTools.put_board_frame.run(ctx, { project_id: PROJECT, path: "directions/two.html", title: "Two", size: "square_post", html: html('<h1 id="headline">Two</h1>') })) as { frame: { x: number } };
    expect(second.frame.x).toBe(1080 + 80);
    // Someone moved it onto another page, as a postcard.
    Object.assign(world.tables.assistant_board_frames![0]!, { x: 400, y: 900, page: "Print", kind: "postcard" });

    await expect(boardTools.put_board_frame.run(ctx, { project_id: PROJECT, path: "directions/one.html", title: "One", size: "square_post", html: html('<h1 id="headline">One, warmer</h1>') })).rejects.toThrow(
      /already on this board, at version 1[\s\S]*expected_version 1/,
    );
    expect(world.tables.assistant_project_files![0]!.content).toContain(">One<");

    const listed = (await boardTools.list_board_frames.run(ctx, { project_id: PROJECT })) as { frames: Array<{ path: string; version: number | null }> };
    expect(listed.frames.find((frame) => frame.path === "directions/one.html")!.version).toBe(1);
    const revised = (await boardTools.put_board_frame.run(ctx, { project_id: PROJECT, path: "directions/one.html", title: "One", size: "square_post", expected_version: 1, html: html('<h1 id="headline">One, warmer</h1>') })) as { frame: Record<string, unknown> };
    expect(revised.frame).toMatchObject({ x: 400, y: 900, page: "Print", kind: "postcard" });
    // The answer's card names the design and opens it, rather than showing directions/one.html.
    expect((revised as Record<symbol, unknown>)[PROJECT_FILE_EDIT]).toMatchObject({ path: "directions/one.html", frame: { project_id: PROJECT, title: "One", kind: "postcard" } });
    expect(world.rpcs.at(-1)!.args).toMatchObject({ p_x: null, p_y: null, p_page: null, p_kind: null, p_expected_version: 1 });
  });

  it("picking a direction saves typed memory and leaves only that frame picked", async () => {
    const world = boardWorld();
    world.tables.assistant_board_frames!.push(
      { id: FRAME_A, project_id: PROJECT, company_id: "co1", path: "directions/one.html", title: "Warm", kind: "design", x: 0, y: 0, width: 1080, height: 1080, page: "Main", picked: true, meta: {} },
      { id: FRAME_B, project_id: PROJECT, company_id: "co1", path: "directions/two.html", title: "Plain", kind: "design", x: 1200, y: 0, width: 1080, height: 1080, page: "Main", picked: false, meta: {} },
    );
    const result = (await boardTools.pick_board_design.run(ctxFor(world), {
      project_id: PROJECT,
      frame_id: FRAME_B,
      design_memory: {
        colors: [{ role: "paper", hex: "#fff" }, { role: "accent", hex: "#2F6F4F" }],
        typography: { heading: { family: "Figtree", weight: "700" }, body: { family: "Figtree" } },
        shape: { radius: "18px", spacing: "wide" },
        tone: { voice: "plain and local", keywords: ["warm", "straightforward"], avoid: [] },
        decisions: ["Big service photograph first"],
      },
    })) as { design_memory: { source?: { path?: string; title?: string; frame_id?: string } }; summary: string };

    expect(world.tables.assistant_projects![0]!.design_memory.colors).toHaveLength(2);
    expect(world.tables.assistant_projects![0]!.design_memory.colors[0].hex).toBe("#ffffff");
    expect(result.design_memory.source).toMatchObject({ frame_id: FRAME_B, path: "directions/two.html", title: "Plain" });
    expect(world.tables.assistant_board_frames!.find((row) => row.id === FRAME_A)!.picked).toBe(false);
    expect(world.tables.assistant_board_frames!.find((row) => row.id === FRAME_B)!.picked).toBe(true);
    expect(result.summary).toContain("accent #2f6f4f");
  });

  it("refuses a pick with prose-shaped or empty memory", async () => {
    const world = boardWorld();
    world.tables.assistant_board_frames!.push({ id: FRAME_A, project_id: PROJECT, company_id: "co1", path: "directions/one.html", title: "Warm", kind: "design", x: 0, y: 0, width: 1080, height: 1080, page: "Main", picked: false, meta: {} });
    await expect(boardTools.pick_board_design.run(ctxFor(world), { project_id: PROJECT, frame_id: FRAME_A, design_memory: { notes: "green and friendly" } as never })).rejects.toThrow(/typed design memory/);
    await expect(boardTools.pick_board_design.run(ctxFor(world), { project_id: PROJECT, frame_id: FRAME_A, design_memory: { colors: [{ role: "accent", hex: "#2f6f4f" }] } as never })).rejects.toThrow(/typed design memory/);
    expect(world.tables.assistant_projects![0]!.design_memory).toEqual({});
    expect(world.tables.assistant_board_frames![0]!.picked).toBe(false);
  });

  // Told only that it was "an object", Claude sent colors as names and hexes, a font as a word and the tone as a
  // sentence, was refused seven times without being told which field was wrong, and gave the website up.
  it("names the fields of design memory to the model, and says which one is wrong", () => {
    const input = boardTools.pick_board_design.input;
    const schema = JSON.stringify(z.toJSONSchema(input, { io: "input" }));
    for (const field of ["role", "hex", "heading", "body", "family", "radius", "spacing", "voice", "decisions"]) expect(schema).toContain(`"${field}"`);
    // A shirt or a sign has no corner rounding or spacing to write down.
    expect(input.shape.design_memory.safeParse({ colors: [{ role: "ink", hex: "#f2b705" }], typography: { heading: { family: "Anton" }, body: { family: "Oswald" } }, shape: { layout: "two stacked words over a road line" }, tone: { voice: "plain" } }).success).toBe(true);
    const guessed = input.safeParse({ project_id: PROJECT, frame_id: FRAME_A, design_memory: { colors: { accent: "#f2b705" }, typography: { heading: "Arial", body: "Arial" }, shape: { radius: "6px", spacing: "wide" }, tone: "plain" } });
    expect(guessed.error?.issues.map((issue) => issue.path.join(".")).filter((path) => path.startsWith("design_memory"))).toEqual(["design_memory.colors", "design_memory.typography.heading", "design_memory.typography.body", "design_memory.tone"]);
  });

  it("doesn't read prose-shaped leftover memory as a picked design", async () => {
    const world = boardWorld();
    world.tables.assistant_projects![0]!.design_memory = { notes: "green and friendly" };
    await expect(boardTools.board_design_memory.run(ctxFor(world), { project_id: PROJECT })).rejects.toThrow(/No design has been picked/);
  });

  it("puts a sticky note on the board as its author", async () => {
    const world = boardWorld();
    await boardTools.add_board_note.run(ctxFor(world), { project_id: PROJECT, body: "Use the truck's green", x: 120, y: 180 });
    expect(world.tables.assistant_board_comments![0]).toMatchObject({ project_id: PROJECT, kind: "sticky", body: "Use the truck's green", x: 120, y: 180, author_user_id: "u1" });
  });
});
