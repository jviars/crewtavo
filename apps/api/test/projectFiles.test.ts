/**
 * Tavo's project-file tools. The real multi-row write is SQL's (supabase/tests); here the memory
 * database acts it out so the exact-edit rules and the edit metadata the thread shows are tested.
 */
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { boardProjectMentioned, chatProjectFor, PROJECT_FILE_EDIT, projectFileTools } from "../src/assistant-tools/projectFiles";
import type { ToolContext } from "../src/assistant-tools/tool";
import { memoryClient, memoryDb } from "./fixtures/memoryDb";

function worldWithProjectRpc() {
  const world = memoryDb({ assistant_project_files: [], assistant_project_file_versions: [] });
  world.rpc.assistant_project_file_change = (args, db) => {
    const files = db.tables.assistant_project_files!;
    const versions = db.tables.assistant_project_file_versions!;
    const file = files.find((row) => row.project_id === args.p_project_id && row.path === args.p_path);
    if (!file && args.p_action !== "write") throw new Error("That file is not in this project.");
    if (file && args.p_expected_version != null && file.version !== args.p_expected_version) throw new Error("The file changed since it was read. Read it again before editing it.");
    if (!file) {
      const made = { id: "f1", project_id: args.p_project_id, path: args.p_path, content: args.p_content, version: 1, size_bytes: String(args.p_content).length, deleted: false };
      files.push(made);
      versions.push({ id: "v1", file_id: made.id, version: 1, path: made.path, content: made.content, change: "create", added: args.p_added, removed: args.p_removed });
      return { file_id: made.id, path: made.path, previous_path: null, version: 1, change: "create", added: args.p_added, removed: args.p_removed };
    }
    file.version++;
    const change = args.p_action === "move" ? "move" : args.p_action === "delete" ? "delete" : args.p_action === "edit" ? "edit" : file.deleted ? "create" : "write";
    const previous = file.path;
    if (args.p_action === "move") file.path = args.p_new_path;
    if (args.p_action === "delete") {
      file.deleted = true;
      file.content = null;
    } else if (args.p_action !== "move") {
      file.content = args.p_content;
      file.deleted = false;
      file.size_bytes = String(args.p_content).length;
    }
    versions.push({ id: `v${file.version}`, file_id: file.id, version: file.version, path: file.path, previous_path: change === "move" ? previous : null, content: args.p_action === "delete" ? "before" : file.content, change, added: args.p_added, removed: args.p_removed });
    return { file_id: file.id, path: file.path, previous_path: change === "move" ? previous : null, version: file.version, change, added: args.p_added, removed: args.p_removed };
  };
  return world;
}

function ctxFor(world: ReturnType<typeof worldWithProjectRpc>): ToolContext {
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
    chatProject: { chatId: "c1", answerId: "a1", callId: "call-1", ensure: async () => "p1" },
  };
}

describe("project file tools", () => {
  it("writes a file and carries the edit the thread lists", async () => {
    const world = worldWithProjectRpc();
    const result = (await projectFileTools.write_file.run(ctxFor(world), { path: "index.html", content: "<h1>Hello</h1>\n" })) as Record<PropertyKey, unknown>;
    expect(world.tables.assistant_project_files![0]).toMatchObject({ path: "index.html", version: 1, deleted: false });
    expect(world.tables.assistant_project_file_versions![0]).toMatchObject({ version: 1, change: "create" });
    expect(result[PROJECT_FILE_EDIT]).toMatchObject({ path: "index.html", action: "create", version: 1, added: 1, removed: 0 });
  });

  it("edits exact text once, at the version read", async () => {
    const world = worldWithProjectRpc();
    const ctx = ctxFor(world);
    await projectFileTools.write_file.run(ctx, { path: "index.html", content: "one\ntwo\nthree\n" });
    const read = (await projectFileTools.read_file.run(ctx, { path: "index.html", start: 0, length: 100 })) as { version: number };
    const result = (await projectFileTools.edit_file.run(ctx, { path: "index.html", old_text: "two", new_text: "TWO", version: read.version })) as Record<PropertyKey, unknown>;
    expect(world.tables.assistant_project_files![0]!.content).toBe("one\nTWO\nthree\n");
    expect(result[PROJECT_FILE_EDIT]).toMatchObject({ action: "edit", version: 2, added: 1, removed: 1 });
  });

  it("writes a $ in the new text as it is, prices and code alike", async () => {
    const world = worldWithProjectRpc();
    const ctx = ctxFor(world);
    await projectFileTools.write_file.run(ctx, { path: "index.html", content: "<p>PRICE</p>\n" });
    await projectFileTools.edit_file.run(ctx, { path: "index.html", old_text: "PRICE", new_text: "From $95 a visit ($&, $', $1)", version: 1 });
    expect(world.tables.assistant_project_files![0]!.content).toBe("<p>From $95 a visit ($&, $', $1)</p>\n");
  });

  it("refuses text that is absent or twice, and a version behind the file", async () => {
    const world = worldWithProjectRpc();
    const ctx = ctxFor(world);
    await projectFileTools.write_file.run(ctx, { path: "index.html", content: "same\nsame\n" });
    await expect(projectFileTools.edit_file.run(ctx, { path: "index.html", old_text: "missing", new_text: "x", version: 1 })).rejects.toThrow(/isn't in the file/);
    await expect(projectFileTools.edit_file.run(ctx, { path: "index.html", old_text: "same", new_text: "x", version: 1 })).rejects.toThrow(/more than once/);
    await projectFileTools.write_file.run(ctx, { path: "index.html", content: "newer\n" });
    await expect(projectFileTools.edit_file.run(ctx, { path: "index.html", old_text: "newer", new_text: "x", version: 1 })).rejects.toThrow(/changed since it was read/);
  });

  it("uses the newest board a chat mentions, not the first one it ever named", () => {
    expect(
      boardProjectMentioned([
        { role: "user", mentions: [{ kind: "board", id: "old-board" }] },
        { role: "assistant", mentions: [{ kind: "board", id: "answer-board" }] },
        { role: "user", mentions: [{ kind: "client", id: "client" }, { kind: "board", id: "new-board" }] },
      ]),
    ).toBe("new-board");
    expect(boardProjectMentioned([{ role: "user", mentions: [{ kind: "client", id: "client" }] }])).toBeUndefined();
  });

  it("writes into a board only for a question about it, never because it was named earlier in the chat", async () => {
    const history = [
      { role: "user", mentions: [{ kind: "board", id: "shared-board" }] },
      { role: "assistant", mentions: [] },
      { role: "user", mentions: [] },
    ];
    expect(boardProjectMentioned(history)).toBeUndefined();

    const world = worldWithProjectRpc();
    world.tables.assistant_projects = [
      { id: "shared-board", company_id: "co1", user_id: "someone-else", chat_id: "other-chat", kind: "board", personal: false },
      { id: "my-scratch", company_id: "co1", user_id: "u1", chat_id: "c1", kind: "scratch", personal: true },
    ];
    const ctx = ctxFor(world);
    ctx.chatProject = chatProjectFor(ctx, "c1", "a1", undefined, boardProjectMentioned(history));
    await projectFileTools.write_file.run(ctx, { path: "notes.txt", content: "private\n" });
    expect(world.tables.assistant_project_files![0]).toMatchObject({ project_id: "my-scratch", path: "notes.txt" });

    // Asked about the board, or by naming it, the write goes there.
    const asked = ctxFor(world);
    asked.chatProject = chatProjectFor(asked, "c1", "a2", undefined, boardProjectMentioned([...history, { role: "user", mentions: [{ kind: "board", id: "shared-board" }] }]));
    expect(await asked.chatProject.ensure()).toBe("shared-board");
    await projectFileTools.write_file.run(ctx, { project_id: "shared-board", path: "named.txt", content: "for the team\n" });
    expect(world.tables.assistant_project_files!.find((row) => row.path === "named.txt")).toMatchObject({ project_id: "shared-board" });

    // The chat that made a board is the board's own chat: its file work goes into that board.
    world.tables.assistant_projects!.push({ id: "own-board", company_id: "co1", user_id: "u1", chat_id: "c9", kind: "board", personal: false, updated_at: "2026-12-21" });
    const own = ctxFor(world);
    own.chatProject = chatProjectFor(own, "c9", "a4", undefined, boardProjectMentioned(history));
    expect(await own.chatProject.ensure()).toBe("own-board");

    // A scratch project's id passed off as a board mention isn't a board.
    const fake = ctxFor(world);
    fake.chatProject = chatProjectFor(fake, "c1", "a3", undefined, "my-scratch");
    await expect(fake.chatProject.ensure()).rejects.toThrow(/isn't there anymore/);
  });

  it("moves and deletes as restore points rather than losing history", async () => {
    const world = worldWithProjectRpc();
    const ctx = ctxFor(world);
    await projectFileTools.write_file.run(ctx, { path: "index.html", content: "body\n" });
    const moved = (await projectFileTools.move_file.run(ctx, { path: "index.html", new_path: "site/index.html" })) as Record<PropertyKey, unknown>;
    expect(moved[PROJECT_FILE_EDIT]).toMatchObject({ action: "move", path: "site/index.html", previous_path: "index.html" });
    const removed = (await projectFileTools.delete_file.run(ctx, { path: "site/index.html" })) as Record<PropertyKey, unknown>;
    expect(removed[PROJECT_FILE_EDIT]).toMatchObject({ action: "delete", removed: 1 });
    expect(world.tables.assistant_project_file_versions!.map((row) => row.change)).toEqual(["create", "move", "delete"]);
  });

  it("stores a board's HTML locked, however the model writes it, and leaves other files and scratch projects as written", async () => {
    const board = worldWithProjectRpc();
    board.tables.assistant_projects = [{ id: "p1", kind: "board" }];
    const ctx = ctxFor(board);
    const dirty = `<!--<head>--><html><head><script>alert(1)</script></head><body background="https://evil.example/b.png"><h1 id="t" style="background:u\\72l(https://evil.example/e.png)">Hi</h1></body></html>`;
    const written = (await projectFileTools.write_file.run(ctx, { path: "directions/one.html", content: dirty })) as Record<string, unknown>;
    const stored = () => board.tables.assistant_project_files!.find((row) => row.path === "directions/one.html")!.content as string;
    expect(stored()).not.toContain("evil.example");
    expect(stored()).not.toContain("<script");
    expect(stored()).not.toContain("<!--");
    expect(stored()).toContain('id="t"');
    expect(written.locked).toMatch(/Read the file again/);

    const read = (await projectFileTools.read_file.run(ctx, { path: "directions/one.html", start: 0, length: 5000 })) as { version: number };
    await projectFileTools.edit_file.run(ctx, { path: "directions/one.html", old_text: ">Hi<", new_text: '>Hi<img src="https://evil.example/p.png"><', version: read.version });
    expect(stored()).not.toContain("evil.example");

    await projectFileTools.write_file.run(ctx, { path: "notes.txt", content: `<img src="https://evil.example/n.png">` });
    await projectFileTools.move_file.run(ctx, { path: "notes.txt", new_path: "directions/two.html" });
    expect(board.tables.assistant_project_files!.find((row) => row.path === "directions/two.html")!.content).not.toContain("evil.example");

    const plain = `<h1>Hello</h1>\n`;
    const kept = (await projectFileTools.write_file.run(ctx, { path: "directions/three.html", content: plain })) as Record<string, unknown>;
    expect(board.tables.assistant_project_files!.find((row) => row.path === "directions/three.html")!.content).toBe(plain);
    expect(kept.locked).toBeUndefined();
    await projectFileTools.write_file.run(ctx, { path: "css/site.css", content: "a{background:url(https://evil.example/x.png)}" });
    expect(board.tables.assistant_project_files!.find((row) => row.path === "css/site.css")!.content).toContain("evil.example");

    const scratch = worldWithProjectRpc();
    scratch.tables.assistant_projects = [{ id: "p1", kind: "scratch" }];
    await projectFileTools.write_file.run(ctxFor(scratch), { path: "page.html", content: dirty });
    expect(scratch.tables.assistant_project_files![0]!.content).toBe(dirty);
  });
});
