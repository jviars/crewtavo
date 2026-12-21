/**
 * Tavo's campaign tools as the model calls them. The memory database doesn't stand in for row-level
 * security (supabase/tests does); here what matters is what the tools write and refuse.
 */
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { campaignTools } from "../src/assistant-tools/campaigns";
import type { ToolContext } from "../src/assistant-tools/tool";
import { memoryClient, memoryDb, type MemoryDb } from "./fixtures/memoryDb";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const DESIGN = { colors: { primary: "#1d4a2a" }, typography: { heading: "Georgia" }, tone: "plain", decisions: ["picked"] };

function campaignWorld(): MemoryDb {
  const world = memoryDb({
    assistant_projects: [{ id: PROJECT, company_id: "co1", user_id: "u1", kind: "campaign", personal: false, title: "Spring push", design_memory: DESIGN }],
    assistant_project_files: [],
    assistant_board_frames: [],
  });
  world.rpc.assistant_board_frame_change = (args, db) => {
    const files = db.tables.assistant_project_files!;
    let file = files.find((row) => row.project_id === args.p_project_id && row.path === args.p_path);
    if (!file) files.push((file = { id: `file-${files.length + 1}`, project_id: args.p_project_id, path: args.p_path, version: 0, deleted: false }));
    file.content = args.p_html;
    file.version += 1;
    const frames = db.tables.assistant_board_frames!;
    let frame = frames.find((row) => row.project_id === args.p_project_id && row.path === args.p_path);
    if (!frame) frames.push((frame = { id: `frame-${frames.length + 1}`, project_id: args.p_project_id, path: args.p_path, picked: false }));
    Object.assign(frame, { title: args.p_title, kind: args.p_kind, page: args.p_page, x: args.p_x, y: args.p_y, width: args.p_width, height: args.p_height });
    return { file: { file_id: file.id, path: file.path, previous_path: null, version: file.version, change: "write", added: 1, removed: 0 }, frame };
  };
  return world;
}

function ctxFor(world: MemoryDb, over: Partial<ToolContext> = {}): ToolContext {
  return {
    db: memoryClient(world) as unknown as ToolContext["db"],
    env: {} as Env,
    userId: "u1",
    companyId: "co1",
    timezone: "America/Chicago",
    role: "owner",
    permissions: ["marketing"],
    access: null,
    origin: "http://localhost",
    assistants: { enabled: true, read_only: false },
    ...over,
  };
}

const page = (body: string) => `<!doctype html><html><head><title>Piece</title></head><body>${body}</body></html>`;

describe("writing a campaign piece", () => {
  it("keeps an email's links to the web, which a post's picture has no use for", async () => {
    const world = campaignWorld();
    const ctx = ctxFor(world);
    const body = '<a id="book" href="https://riverbend.example.com/book?season=spring&amp;src=email">Book now</a> <a href="javascript:alert(1)">x</a>';
    await campaignTools.put_campaign_piece.run(ctx, { project_id: PROJECT, path: "pieces/email.html", title: "Email", kind: "email", html: page(body) });
    await campaignTools.put_campaign_piece.run(ctx, { project_id: PROJECT, path: "pieces/post.html", title: "Post", kind: "post", html: page(body) });
    const content = (path: string) => world.tables.assistant_project_files!.find((file) => file.path === path)!.content as string;
    expect(content("pieces/email.html")).toContain('href="https://riverbend.example.com/book?season=spring&amp;src=email"');
    expect(content("pieces/email.html")).not.toContain("javascript:");
    expect(content("pieces/post.html")).not.toContain("riverbend.example.com");
  });
});

describe("who works on a campaign's pieces", () => {
  it("only someone with marketing, as the campaign itself", async () => {
    const world = campaignWorld();
    const crew = ctxFor(world, { role: "field_crew", permissions: ["schedule"] });
    await expect(
      campaignTools.put_campaign_piece.run(crew, { project_id: PROJECT, path: "pieces/post.html", title: "Post", kind: "post", html: page("x") }),
    ).rejects.toThrow(/role in Crewtavo doesn't allow that/);
    await expect(campaignTools.check_campaign.run(crew, { project_id: PROJECT })).rejects.toThrow(/role in Crewtavo doesn't allow that/);
    expect(world.tables.assistant_project_files).toEqual([]);
    const office = ctxFor(world, { role: "office", permissions: ["marketing"] });
    await campaignTools.put_campaign_piece.run(office, { project_id: PROJECT, path: "pieces/post.html", title: "Post", kind: "post", html: page("x") });
    expect(world.tables.assistant_project_files).toHaveLength(1);
  });
});
