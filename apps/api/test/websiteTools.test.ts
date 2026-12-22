/**
 * Building a website from a design board: the website is a project of its own, so the board stays a
 * place to design anything. What's written after it starts goes to the website, wherever it was asked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import type { ToolContext } from "../src/assistant-tools/tool";
import { memoryClient, memoryDb, type MemoryDb } from "./fixtures/memoryDb";

const current = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => current.db }));

const { boardTools } = await import("../src/assistant-tools/boards");
const { campaignTools } = await import("../src/assistant-tools/campaigns");
const { movedOn, chatProjectFor, projectFileTools } = await import("../src/assistant-tools/projectFiles");
const { websiteTools } = await import("../src/assistant-tools/websites");

const BOARD = "8b000000-0000-4000-8000-000000000001";
const PICK = "8b000000-0000-4000-8000-000000000002";
const HERO = "8b000000-0000-4000-8000-000000000003";
const SPARE = "8b000000-0000-4000-8000-000000000004";
/** The website the board gets: the database would number it. */
const SITE = "8b000000-0000-4000-8000-000000000006";
const OLD_SITE = "8b000000-0000-4000-8000-000000000005";
const MEMORY = {
  colors: [{ role: "primary", hex: "#2f6b3c" }],
  typography: { heading: { family: "Georgia, serif" }, body: { family: "Helvetica, sans-serif" } },
  shape: { radius: "6px", spacing: "roomy" },
  tone: { voice: "plain and warm", keywords: ["neighborly"], avoid: [] },
  assets: { photos: [], fonts: [] },
  pages: [],
  decisions: [],
  source: { frame_id: PICK, path: "directions/fresh-cut.html", title: "Fresh Cut" },
};
const PICK_HTML = `<!doctype html><html><head><title>Fresh Cut</title></head><body><header id="top" style="color:#2f6b3c">Riverbend</header><section><img id="hero" src="crewtavo:file/${HERO}"></section><footer>Call us</footer></body></html>`;
const page = (body = "") => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>Riverbend Lawn</title><link rel="stylesheet" href="site.css"></head><body><header>Riverbend</header><section>${body}Lawns</section><footer>Call us</footer></body></html>`;

let world: MemoryDb;
let ids = 0;
beforeEach(() => {
  ids = 0;
  world = memoryDb(
    {
      companies: [{ id: "co1" }],
      assistant_projects: [{ id: BOARD, company_id: "co1", user_id: "u1", chat_id: "chat1", kind: "board", personal: false, title: "Spring look", design_memory: MEMORY, design_project_id: null, created_at: "2026-12-20" }],
      assistant_project_files: [
        { id: "f1", project_id: BOARD, company_id: "co1", path: "directions/fresh-cut.html", kind: "text", content: PICK_HTML, version: 1, deleted: false },
        { id: HERO, project_id: BOARD, company_id: "co1", path: "pictures/hero.jpg", kind: "picture", storage_path: `co1/assistant-projects/${BOARD}/hero.jpg`, version: 1, deleted: false },
        { id: SPARE, project_id: BOARD, company_id: "co1", path: "pictures/spare.jpg", kind: "picture", storage_path: `co1/assistant-projects/${BOARD}/spare.jpg`, version: 1, deleted: false },
      ],
      assistant_board_frames: [{ id: PICK, project_id: BOARD, company_id: "co1", path: "directions/fresh-cut.html", title: "Fresh Cut", kind: "design", page: "Main", x: 0, y: 0, width: 1440, height: 1000, picked: true }],
    },
    {},
    { assistant_projects: { id: SITE, design_project_id: null, created_at: "2026-12-21" } },
  );
  world.files[`co1/assistant-projects/${BOARD}/hero.jpg`] = new Uint8Array([1, 2, 3]);
  world.files[`co1/assistant-projects/${BOARD}/spare.jpg`] = new Uint8Array([4]);
  const file = (args: Record<string, any>, fields: Record<string, unknown>) => {
    const rows = world.tables.assistant_project_files!;
    let row = rows.find((r) => r.project_id === args.p_project_id && r.path === args.p_path && !r.deleted);
    const change = row ? "write" : "create";
    if (!row) rows.push((row = { id: `8c000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`, project_id: args.p_project_id, company_id: "co1", path: args.p_path, version: 0, deleted: false }));
    Object.assign(row, fields, { version: row.version + 1 });
    return { file_id: row.id, path: row.path, previous_path: null, version: row.version, change, added: 0, removed: 0 };
  };
  world.rpc.assistant_project_file_change = (args) => file(args, { kind: "text", content: args.p_content });
  world.rpc.assistant_project_picture_change = (args) => file(args, { kind: "picture", storage_path: args.p_storage_path });
  world.rpc.assistant_board_frame_change = (args) => {
    const written = file(args, { kind: "text", content: args.p_html });
    const frames = world.tables.assistant_board_frames!;
    let frame = frames.find((r) => r.project_id === args.p_project_id && r.path === args.p_path);
    if (!frame) frames.push((frame = { id: `frame-${frames.length + 1}`, project_id: args.p_project_id, path: args.p_path, picked: false }));
    Object.assign(frame, { title: args.p_title, kind: args.p_kind ?? frame.kind ?? "design", page: args.p_page ?? frame.page ?? "Main", x: args.p_x ?? frame.x ?? 0, y: args.p_y ?? 0, width: args.p_width, height: args.p_height });
    return { file: written, frame };
  };
  current.db = memoryClient(world);
});

function ctxFor(beside?: string, moved: string | boolean = false, chat = "chat1", lately: string | null = null): ToolContext {
  const ctx = { db: memoryClient(world), env: {} as Env, userId: "u1", companyId: "co1", timezone: "America/Chicago", role: "owner", permissions: ["marketing"], access: null, origin: "http://localhost", assistants: { enabled: true, read_only: false } } as unknown as ToolContext;
  ctx.chatProject = chatProjectFor(ctx, chat, "answer1", { beside, moved, lately });
  return ctx;
}
const put = (ctx: ToolContext, path: string, html = page()) => websiteTools.put_website_page.run(ctx, { path, title: path, html, width: 1440, height: 1000 }) as Promise<{ frame: { project_id: string; x: number } }>;
const projects = (kind: string) => world.tables.assistant_projects!.filter((p) => p.kind === kind);

describe("starting a website from a board", () => {
  it("makes a project of its own that follows the picked design, and leaves the board a board", async () => {
    const started = (await websiteTools.start_website.run(ctxFor(BOARD), {})) as { project: { id: string; title: string }; url: string; design: unknown; pictures: Array<{ path: string; picture_ref: string }> };
    expect(world.tables.assistant_projects!.find((p) => p.id === BOARD)).toMatchObject({ kind: "board", title: "Spring look" });
    expect(projects("website")).toMatchObject([{ id: started.project.id, title: "Spring look website", personal: false, chat_id: "chat1", design_project_id: BOARD, design_memory: MEMORY }]);
    expect(started.url).toBe(`/assistant/boards/${started.project.id}`);
    expect(started.design).toEqual({ project_id: BOARD, path: "directions/fresh-cut.html", title: "Fresh Cut" });
    // The picture the design shows is the website's own now, under a reference of its own; one it doesn't show stays behind.
    expect(started.pictures).toHaveLength(1);
    const copy = world.tables.assistant_project_files!.find((f) => f.project_id === started.project.id)!;
    expect(started.pictures[0]).toEqual({ path: "pictures/hero.jpg", picture_ref: `crewtavo:file/${copy.id}` });
    expect(copy.id).not.toBe(HERO);
    expect(copy.storage_path).toMatch(new RegExp(`^co1/assistant-projects/${started.project.id}/[0-9a-f-]+\\.jpg$`));
    expect([...world.files[copy.storage_path]!]).toEqual([1, 2, 3]);
  });

  it("sends every page and file after it to the website, though the question was asked beside the board", async () => {
    const ctx = ctxFor(BOARD);
    await expect(put(ctx, "index.html")).rejects.toThrow(/Call start_website/);
    await projectFileTools.write_file.run(ctx, { path: "notes.txt", content: "for the board" });
    await websiteTools.start_website.run(ctx, {});
    const site = projects("website")[0]!.id;
    // As the runner does: each call has its own copy of the context.
    const next = { ...ctx, chatProject: { ...ctx.chatProject!, callId: "c2" } };
    await projectFileTools.write_file.run(next, { path: "site.css", content: "body{color:#2f6b3c;font-family:Georgia, serif;display:flex}" });
    expect((await put(next, "index.html")).frame).toMatchObject({ project_id: site, x: 0 });
    expect((await put(next, "about.html")).frame).toMatchObject({ project_id: site, x: 1520 });
    const at = (project: string) => world.tables.assistant_project_files!.filter((f) => f.project_id === project && f.kind === "text").map((f) => f.path);
    expect(at(site)).toEqual(["site.css", "index.html", "about.html"]);
    expect(at(BOARD)).toEqual(["directions/fresh-cut.html", "notes.txt"]);
    // The finish check still compares with the pick, on the board.
    const check = (await websiteTools.check_website.run(next, {})) as { ok: boolean; problems: string[]; finish: { sections: { picked: number }; close: boolean } };
    expect(check.finish).toMatchObject({ sections: { picked: 3 }, close: true });
    expect(check.problems).toEqual([]);
  });

  it("picks up at the website when the answer carries on after a restart, and at the board for the next question there", async () => {
    await websiteTools.start_website.run(ctxFor(BOARD), {});
    const site = projects("website")[0]!.id;
    expect(await ctxFor(BOARD, true).chatProject!.ensure()).toBe(site);
    expect(await ctxFor(BOARD).chatProject!.ensure()).toBe(BOARD);
    expect((await put(ctxFor(BOARD), "index.html")).frame.project_id).toBe(site);
    const ok = (tool: string, ok = true, project_id?: string) => ({ tool, ok, project_id });
    expect(movedOn([ok("start_website")])).toBe(true);
    expect(movedOn([ok("start_website", false)])).toBe(false);
    expect(movedOn([ok("start_website"), ok("start_campaign")])).toBe(false);
    expect(movedOn(null)).toBe(false);
    expect(movedOn([ok("start_website", true, "site"), ok("put_website_page")])).toBe("site");
  });

  it("finds the website this board already has, brings it the design picked now, and never replaces its pictures", async () => {
    const first = (await websiteTools.start_website.run(ctxFor(BOARD), { title: "Riverbend" })) as { project: { id: string }; pictures: unknown };
    const picked = { ...MEMORY, tone: { ...MEMORY.tone, voice: "bold" } };
    world.tables.assistant_projects!.find((p) => p.id === BOARD)!.design_memory = picked;
    const files = world.tables.assistant_project_files!.length;
    const again = (await websiteTools.start_website.run(ctxFor(BOARD), { title: "Another" })) as { project: { id: string; title: string }; pictures: unknown };
    expect(again.project).toMatchObject({ id: first.project.id, title: "Riverbend" });
    expect(again.pictures).toEqual(first.pictures);
    expect(projects("website")).toMatchObject([{ design_memory: { tone: { voice: "bold" } } }]);
    expect(world.tables.assistant_project_files).toHaveLength(files);
  });

  it("needs a picked design, and carries on with a website built before boards and websites were apart", async () => {
    world.tables.assistant_projects!.push({ id: OLD_SITE, company_id: "co1", user_id: "u1", chat_id: "chat2", kind: "website", personal: false, title: "Old site", design_memory: MEMORY, design_project_id: null, created_at: "2026-12-19" });
    expect(await websiteTools.start_website.run(ctxFor(OLD_SITE, false, "chat2"), {})).toMatchObject({ project: { id: OLD_SITE }, url: `/assistant/boards/${OLD_SITE}` });
    expect(projects("website")).toHaveLength(1);
    // Named while the chat was last on something else, what's written next goes to that website.
    const elsewhere = ctxFor(undefined, false, "chat1", BOARD);
    await websiteTools.start_website.run(elsewhere, { project_id: OLD_SITE });
    expect(await elsewhere.chatProject!.ensure()).toBe(OLD_SITE);
    world.tables.assistant_projects!.find((p) => p.id === BOARD)!.design_memory = {};
    await expect(websiteTools.start_website.run(ctxFor(BOARD), {})).rejects.toThrow(/Pick one design first/);
  });
});

describe("design work asked for beside a website", () => {
  const draw = (ctx: ToolContext, path: string, more: Record<string, unknown> = {}) => boardTools.put_board_frame.run(ctx, { path, title: "Post", html: page(), width: 1080, height: 1080, ...more } as never) as Promise<{ project_id: string }>;

  it("goes on the board it came from, while the site's own pages are rewritten in place", async () => {
    await websiteTools.start_website.run(ctxFor(BOARD), {});
    const site = projects("website")[0]!.id;
    await put(ctxFor(site), "index.html");
    expect((await draw(ctxFor(site), "posts/spring.html", { kind: "post" })).project_id).toBe(BOARD);
    expect((await draw(ctxFor(site), "index.html", { expected_version: 1 })).project_id).toBe(site);
    await campaignTools.start_campaign.run(ctxFor(site), {});
    expect(world.tables.assistant_projects!.map((p) => p.kind).sort()).toEqual(["campaign", "website"]);
    // A campaign's board can have a website too: it's found, not made again.
    expect(((await websiteTools.start_website.run(ctxFor(BOARD), {})) as { project: { id: string } }).project.id).toBe(site);
  });

  it("changes only what the website follows when its design is edited there", async () => {
    await websiteTools.start_website.run(ctxFor(BOARD), {});
    const site = projects("website")[0]!.id;
    const { source: _source, ...typed } = MEMORY;
    await boardTools.pick_board_design.run(ctxFor(site), { frame_id: PICK, design_memory: { ...typed, colors: [{ role: "primary", hex: "#113355" }] } } as never);
    const memoryOf = (id: string) => world.tables.assistant_projects!.find((p) => p.id === id)!.design_memory;
    expect(memoryOf(site)).toMatchObject({ colors: [{ hex: "#113355" }], source: { path: "directions/fresh-cut.html", title: "Fresh Cut" } });
    expect(memoryOf(BOARD).colors).toEqual(MEMORY.colors);
  });

  it("lists the board and its website, each as what it is", async () => {
    await websiteTools.start_website.run(ctxFor(BOARD), {});
    const listed = (await boardTools.list_boards.run(ctxFor(BOARD), { limit: 20 })) as { boards: Array<{ id: string; kind: string; designed_on?: string; frames: number }> };
    expect(listed.boards.map((b) => [b.kind, b.designed_on ?? null, b.frames])).toEqual([["board", null, 1], ["website", BOARD, 0]]);
  });
});
