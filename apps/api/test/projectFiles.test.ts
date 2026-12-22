/**
 * Tavo's project-file tools. The real multi-row write is SQL's (supabase/tests); here the memory
 * database acts it out so the exact-edit rules and the edit metadata the thread shows are tested.
 */
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { boardProjectMentioned, chatProjectFor, lastWorkedIn, movedOn, movedTo, PROJECT_FILE_EDIT, projectFileTools } from "../src/assistant-tools/projectFiles";
import { boardTools } from "../src/assistant-tools/boards";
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
    ctx.chatProject = chatProjectFor(ctx, "c1", "a1", { beside: boardProjectMentioned(history) });
    await projectFileTools.write_file.run(ctx, { path: "notes.txt", content: "private\n" });
    expect(world.tables.assistant_project_files![0]).toMatchObject({ project_id: "my-scratch", path: "notes.txt" });

    // Asked about the board, or by naming it, the write goes there.
    const asked = ctxFor(world);
    asked.chatProject = chatProjectFor(asked, "c1", "a2", { beside: boardProjectMentioned([...history, { role: "user", mentions: [{ kind: "board", id: "shared-board" }] }]) });
    expect(await asked.chatProject.ensure()).toBe("shared-board");
    await projectFileTools.write_file.run(ctx, { project_id: "shared-board", path: "named.txt", content: "for the team\n" });
    expect(world.tables.assistant_project_files!.find((row) => row.path === "named.txt")).toMatchObject({ project_id: "shared-board" });

    // The chat that made a board is the board's own chat: its file work goes into that board.
    world.tables.assistant_projects!.push({ id: "own-board", company_id: "co1", user_id: "u1", chat_id: "c9", kind: "board", personal: false, updated_at: "2026-12-21" });
    const own = ctxFor(world);
    own.chatProject = chatProjectFor(own, "c9", "a4", { beside: boardProjectMentioned(history) });
    expect(await own.chatProject.ensure()).toBe("own-board");

    // A scratch project's id passed off as a board mention isn't a board.
    const fake = ctxFor(world);
    fake.chatProject = chatProjectFor(fake, "c1", "a3", { beside: "my-scratch" });
    await expect(fake.chatProject.ensure()).rejects.toThrow(/isn't there anymore/);
  });

  it("ties every board a chat makes to it, and draws on the newest unless told which", async () => {
    const defaults = { id: "b1" };
    const world = memoryDb({ assistant_projects: [] }, {}, { assistant_projects: defaults });
    const ctx = ctxFor(world);
    ctx.chatProject = chatProjectFor(ctx, "c1", "a1");
    const make = async (title: string) => ((await boardTools.create_board.run(ctx, { title, shared: true })) as { board: { id: string } }).board.id;
    const first = await make("Business card");
    expect(await ctx.chatProject.ensure()).toBe(first);
    defaults.id = "b2";
    const second = await make("Crew shirts");
    expect(second).not.toBe(first);
    expect(world.tables.assistant_projects!.map((row) => row.chat_id)).toEqual(["c1", "c1"]);
    expect(await ctx.chatProject.ensure()).toBe(second);
  });

  it("carries on where the answer had moved to, after a question asked beside another board", async () => {
    const defaults = { id: "cards" };
    const world = memoryDb({ assistant_projects: [{ id: "shirts", company_id: "co1", user_id: "u1", chat_id: "c1", kind: "board", title: "Shirts", personal: false }] }, {}, { assistant_projects: defaults });
    const beside = { beside: "shirts" };
    const ctx = ctxFor(world);
    ctx.chatProject = chatProjectFor(ctx, "c1", "a1", beside);
    const made = await boardTools.create_board.run(ctx, { title: "Business card", shared: true });
    expect(await ctx.chatProject.ensure()).toBe("cards");
    // What the answer keeps of that step is all the next server has.
    const steps = [{ tool: "create_board", ok: true, project_id: movedTo("create_board", JSON.stringify(made)) }, { tool: "design_guide", ok: true }];
    expect(movedTo("list_boards", JSON.stringify(made))).toBeUndefined();
    expect(await chatProjectFor(ctx, "c1", "a1", { ...beside, moved: movedOn(steps) }).ensure()).toBe("cards");
    // The next question there is about the board it's beside again.
    expect(await chatProjectFor(ctx, "c1", "a2", { ...beside, moved: movedOn([]), lately: lastWorkedIn([{ steps }]) }).ensure()).toBe("shirts");
  });

  it("goes on with the board the chat last worked in, and never a teammate's it only named once", async () => {
    const world = worldWithProjectRpc();
    const row = (id: string, kind: string, day: string, chat = "c1") => ({ id, company_id: "co1", user_id: "u1", chat_id: chat, kind, title: id, personal: false, created_at: day, updated_at: day });
    // Newest first, as the database gives them.
    world.tables.assistant_projects = [row("theirs", "board", "2026-12-22", "other"), row("cards", "board", "2026-12-21"), row("site", "website", "2026-12-20")];
    const drew = (project: string) => ({ steps: [{ tool: "put_board_frame", ok: true, file_edit: { frame: { id: "f", project_id: project, title: "", kind: "design" } } as never }] });
    const at = (...answers: Array<{ steps: Array<{ tool: string; ok: boolean; project_id?: string }> }>) => chatProjectFor(ctxFor(world), "c1", "a9", { lately: lastWorkedIn(answers) });
    expect(await at().ensure()).toBe("cards");
    expect(await at(drew("cards"), drew("site")).ensure()).toBe("site");
    expect(await at(drew("site"), drew("theirs")).ensure()).toBe("cards");
    expect(await at(drew("site"), { steps: [{ tool: "create_board", ok: true, project_id: "cards" }] }).ensure()).toBe("cards");
    expect(await at(drew("cards"), { steps: [{ tool: "read_file", ok: true }] }).ensure()).toBe("cards");

    // The website is still the chat's website after a card was drawn; beside a board, only that board's own.
    expect(await at(drew("cards")).latest("website")).toBe("site");
    expect(await chatProjectFor(ctxFor(world), "c1", "a9", { beside: "cards" }).latest("website")).toBeNull();

    // The website's stylesheet isn't written onto the card's board by mistake.
    world.tables.assistant_project_files = [{ id: "f1", project_id: "site", company_id: "co1", path: "site.css", content: "a{}", version: 1, deleted: false }];
    const ctx = ctxFor(world);
    ctx.chatProject = at(drew("cards"));
    for (const run of [() => projectFileTools.write_file.run(ctx, { path: "site.css", content: "b{}" }), () => projectFileTools.read_file.run(ctx, { path: "site.css", start: 0, length: 100 })]) await expect(run()).rejects.toThrow(/site\.css is in site \(project_id site\), not in the project being worked in\..*or cards/);
    await projectFileTools.write_file.run(ctx, { path: "site.css", content: "b{}", project_id: "site" });
    await projectFileTools.write_file.run(ctx, { path: "card.css", content: "c{}" });
    expect(world.tables.assistant_project_files!.map((file) => [file.project_id, file.path])).toEqual([["site", "site.css"], ["cards", "card.css"]]);
    await expect(projectFileTools.read_file.run(ctx, { path: "nothing.css", start: 0, length: 100 })).rejects.toThrow("nothing.css isn't in this project.");

    // With two websites neither is taken for the one meant, and a file both have is said to be in both.
    world.tables.assistant_projects!.push(row("elm", "website", "2026-12-19"));
    world.tables.assistant_project_files!.push({ ...world.tables.assistant_project_files![0]!, id: "f2", project_id: "elm" });
    await expect(at(drew("cards")).latest("website")).rejects.toThrow("This chat has several websites. Say which with project_id: site is site, elm is elm.");
    await expect(projectFileTools.read_file.run(ctx, { path: "site.css", start: 0, length: 100 })).rejects.toThrow("site.css is in site (project_id site) and in elm (project_id elm)");
  });

  it("isn't sent anywhere by a try of an answer the person put aside", () => {
    const made = (project_id: string, current: boolean) => ({ steps: [{ tool: "create_board", ok: true, project_id }], current });
    expect(lastWorkedIn([made("first", true), made("second", false)])).toBe("first");
    expect(lastWorkedIn([made("second", false)])).toBeNull();
  });

  it("says where a file is that the answer was working on before it made a board, and never starts a second one there", async () => {
    const world = worldWithProjectRpc();
    const project = (id: string, kind: string, chat: string | null = "c1") => ({ id, company_id: "co1", user_id: "u1", chat_id: chat, kind, title: id, personal: false });
    world.tables.assistant_projects = [project("scratch", "scratch"), project("site", "website", null), project("older", "website")];
    const files = () => world.tables.assistant_project_files!.map((file) => `${file.project_id}/${file.path}`);
    const write = (ctx: ToolContext, path: string, project_id?: string) => projectFileTools.write_file.run(ctx, { path, content: "x", project_id });
    const read = (ctx: ToolContext, path: string) => projectFileTools.read_file.run(ctx, { path, start: 0, length: 100 });

    // The chat's own notes, then a board.
    world.tables.assistant_projects = [project("scratch", "scratch")];
    const ctx = ctxFor(world);
    ctx.chatProject = chatProjectFor(ctx, "c1", "a1");
    await write(ctx, "notes.md");
    world.tables.assistant_projects.push(project("cards", "board"));
    ctx.chatProject.workIn!("cards");
    ctx.chatProject.workIn!("cards"); // told twice: by the tool, and as its step is kept
    for (const run of [read(ctx, "notes.md"), write(ctx, "notes.md")]) await expect(run).rejects.toThrow("notes.md is in scratch (project_id scratch)");
    expect(files()).toEqual(["scratch/notes.md"]);

    // Beside another chat's website, then a board; the stylesheet of an older website of this chat holds nothing up.
    world.tables.assistant_projects.push(project("site", "website", null), project("older", "website"));
    await write(ctx, "site.css", "site");
    await write(ctx, "print.css", "older");
    const next = ctxFor(world);
    next.chatProject = chatProjectFor(next, "c1", "a2", { beside: "site" });
    next.chatProject.workIn!("cards");
    await expect(write(next, "site.css")).rejects.toThrow("site.css is in site (project_id site)");
    await expect(read(next, "print.css")).rejects.toThrow("print.css is in older (project_id older)");
    await write(next, "print.css");
    // The same after a question, when all that's left is where it had moved to.
    const later = ctxFor(world);
    later.chatProject = chatProjectFor(later, "c1", "a2", { beside: "site", moved: "cards" });
    await expect(write(later, "site.css")).rejects.toThrow("site.css is in site (project_id site)");
    expect(files()).toEqual(["scratch/notes.md", "site/site.css", "older/print.css", "cards/print.css"]);
  });

  it("doesn't start another design where the one it read isn't", async () => {
    const world = worldWithProjectRpc();
    const board = (id: string) => ({ id, company_id: "co1", user_id: "u1", chat_id: "c1", kind: "board", title: id, personal: false, design_project_id: null, design_memory: {} });
    world.tables.assistant_projects = [board("cards"), board("shirts")];
    world.tables.assistant_board_frames = [{ id: "fr", project_id: "shirts", path: "shirt/road.html", width: 1200, height: 1200 }];
    world.tables.assistant_project_files = [{ id: "f", project_id: "shirts", company_id: "co1", path: "shirt/road.html", content: "<p>Road crew shirt</p>", version: 3, deleted: false }];
    const ctx = ctxFor(world);
    ctx.chatProject = chatProjectFor(ctx, "c1", "a1", { lately: "cards" });
    const put = (more: Record<string, unknown>) => boardTools.put_board_frame.run(ctx, { path: "shirt/road.html", title: "Road", html: "<p>A darker red shirt</p>", ...more } as never);
    // Before a size is asked for, which one being replaced already has.
    for (const more of [{ expected_version: 3 }, { expected_version: 3, width: 1200, height: 1200 }]) await expect(put(more)).rejects.toThrow(/shirt\/road\.html is in shirts \(project_id shirts\).*Leave expected_version out for a new one/);
    await expect(put({ expected_version: 1, path: "shirt/new.html", width: 1200, height: 1200 })).rejects.toThrow("Leave expected_version out for a new one.");
    expect(world.tables.assistant_project_files).toHaveLength(1);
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
