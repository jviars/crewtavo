/**
 * The board routes exist only with the Tavo beta switch on: with it off every install answers as
 * it did before boards, 404, whoever is signed in. The database's rules for boards are in
 * supabase/tests; here the memory database stands in for it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguageChoice } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { app } from "../src/app";
import type { Env } from "../src/env";
import { forgetStorageUsage } from "../src/lib/storageLimits";
import { memoryClient, memoryDb } from "./fixtures/memoryDb";

const current = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<typeof import("../src/lib/supabase")>()),
  adminClient: () => current.db,
  userClient: () => current.db,
}));

const COMPANY = "8b000000-0000-4000-8000-000000000001";
const OWNER = "8b000000-0000-4000-8000-000000000002";
const CREW = "8b000000-0000-4000-8000-000000000003";
const BOARD = "8b000000-0000-4000-8000-000000000010";

const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  APP_URL: "https://ops.example.com",
  CREWTAVO_SINGLE_COMPANY: "1",
};
const beta: Env = { ...env, CREWTAVO_TAVO_BETA: "1" };

function world(who: string) {
  const db = memoryDb(
    {
      memberships: [
        { company_id: COMPANY, user_id: OWNER, role: "owner", active: true },
        { company_id: COMPANY, user_id: CREW, role: "field_crew", active: true },
      ],
      assistant_projects: [{ id: BOARD, company_id: COMPANY, user_id: OWNER, kind: "board", title: "Spring", personal: false }],
      assistant_project_files: [{ id: "f1", project_id: BOARD, path: "directions/one.html", kind: "page", content: `<h1 id="t">Hi</h1>`, version: 1, deleted: false }],
    },
    {},
    { assistant_projects: { id: "8b000000-0000-4000-8000-000000000099" } },
  );
  current.db = memoryClient(db, { sub: who, role: "authenticated" });
  return db;
}

const headers = { Authorization: "Bearer token", "X-Company-Id": COMPANY, "Content-Type": "application/json" };
const post = (path: string, body: unknown, on: Env) => app.request(`/api${path}`, { method: "POST", headers, body: JSON.stringify(body) }, on);

describe("the board routes", () => {
  it("aren't there with the beta switch off, for anyone", async () => {
    const db = world(OWNER);
    expect((await post("/assistant/boards", { title: "New" }, env)).status).toBe(404);
    expect((await post(`/assistant/boards/${BOARD}/word-edit`, { path: "directions/one.html", selector: "#t", text: "Hello", expected_version: 1 }, env)).status).toBe(404);
    expect((await post(`/assistant/boards/${BOARD}/picture`, { path: "pictures/a.jpg", data: "/9j/4AAQSkZJRgABAQAAAQABAAD" }, env)).status).toBe(404);
    expect((await post(`/assistant/boards/${BOARD}/place-picture`, { path: "directions/one.html", picture_path: "pictures/a.jpg", selector: "#t", expected_version: 1 }, env)).status).toBe(404);
    expect(db.tables.assistant_projects).toHaveLength(1);
    expect(db.tables.assistant_project_files![0]!.content).toBe(`<h1 id="t">Hi</h1>`);
  });

  it("make a company board for Marketing and a private one for anyone else, with the switch on", async () => {
    const owner = world(OWNER);
    const made = await post("/assistant/boards", { title: "  Spring flyer  " }, beta);
    expect(made.status).toBe(201);
    expect(await made.json()).toEqual({ id: "8b000000-0000-4000-8000-000000000099" });
    expect(owner.tables.assistant_projects!.at(-1)).toMatchObject({ company_id: COMPANY, user_id: OWNER, kind: "board", personal: false, title: "Spring flyer" });

    const crew = world(CREW);
    expect((await post("/assistant/boards", { title: "Mine" }, beta)).status).toBe(201);
    expect(crew.tables.assistant_projects!.at(-1)).toMatchObject({ user_id: CREW, personal: true });
    expect((await post("/assistant/boards", { title: "   " }, beta)).status).toBe(400);
  });
});

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 40 }, (_, i) => i)]).toString("base64");
const FRAME = `<main><h1 id="t">Hi</h1><img id="hero" src="crewtavo:file/8b000000-0000-4000-8000-0000000000aa"></main>`;

/** The board's picture and frame writes, acted out as the database's functions do them. */
function pictureWorld(snapshot: { company_used: number; company_limit: number | null }, frameWrite: "works" | "fails" = "works") {
  const db = world(OWNER);
  db.tables.assistant_project_files = [{ id: "f1", project_id: BOARD, path: "directions/one.html", kind: "page", content: FRAME, version: 3, deleted: false }];
  db.tables.assistant_project_file_versions = [];
  db.rpc.storage_snapshot = () => [{ ...snapshot, user_used: 0, user_limit: null, user_is_owner: true }];
  db.rpc.assistant_project_picture_change = (args, world) => {
    const id = "8b000000-0000-4000-8000-0000000000bb";
    world.tables.assistant_project_files!.push({ id, project_id: args.p_project_id, path: args.p_path, kind: "picture", storage_path: args.p_storage_path, version: 1, deleted: false });
    world.tables.assistant_project_file_versions!.push({ file_id: id, project_id: args.p_project_id, version: 1, path: args.p_path, storage_path: args.p_storage_path, change: "create" });
    return { file_id: id, path: args.p_path, version: 1, change: "create" };
  };
  db.rpc.assistant_project_file_change = (args, world) => {
    if (frameWrite === "fails") throw new Error("The file changed since it was read. Read it again before editing it.");
    const file = world.tables.assistant_project_files!.find((row) => row.path === args.p_path)!;
    file.content = args.p_content;
    file.version++;
    return { file_id: file.id, path: file.path, version: file.version, change: "edit" };
  };
  return db;
}

const photo = (place: Record<string, unknown> | undefined) => ({ path: "pictures/hero-1.jpg", data: JPEG, type: "image/jpeg", ...(place ? { place } : {}) });

describe("a photo dropped on a board", () => {
  beforeEach(() => forgetStorageUsage());

  it("goes into its slot in one step and counts toward the company's storage", async () => {
    const db = pictureWorld({ company_used: 1000, company_limit: null });
    const answer = await post(`/assistant/boards/${BOARD}/picture`, photo({ path: "directions/one.html", selector: "#hero", expected_version: 3 }), beta);
    expect(answer.status).toBe(200);
    expect(db.rpcs.map((call) => call.fn)).toEqual(["storage_snapshot", "assistant_project_picture_change", "assistant_project_file_change"]);
    expect(Object.keys(db.files)).toHaveLength(1);
    expect(db.tables.assistant_project_files!.find((row) => row.path === "directions/one.html")!.content).toContain("crewtavo:file/8b000000-0000-4000-8000-0000000000bb");
  });

  it("is refused before it's stored when the company's storage is full", async () => {
    const db = pictureWorld({ company_used: 5_000_000, company_limit: 5_000_000 });
    const answer = await post(`/assistant/boards/${BOARD}/picture`, photo({ path: "directions/one.html", selector: "#hero", expected_version: 3 }), beta);
    expect(answer.status).toBe(507);
    expect(Object.keys(db.files)).toHaveLength(0);
    expect(db.tables.assistant_project_files).toHaveLength(1);
  });

  it("is refused before it's stored when the spot isn't a picture slot or the frame changed", async () => {
    const db = pictureWorld({ company_used: 0, company_limit: null });
    expect((await post(`/assistant/boards/${BOARD}/picture`, photo({ path: "directions/one.html", selector: "#t", expected_version: 3 }), beta)).status).toBe(422);
    expect((await post(`/assistant/boards/${BOARD}/picture`, photo({ path: "directions/one.html", selector: "#hero", expected_version: 2 }), beta)).status).toBe(409);
    expect(Object.keys(db.files)).toHaveLength(0);
    expect(db.tables.assistant_project_files).toHaveLength(1);
  });

  it("isn't left behind as an unused picture when it can't be placed", async () => {
    const db = pictureWorld({ company_used: 0, company_limit: null }, "fails");
    const answer = await post(`/assistant/boards/${BOARD}/picture`, photo({ path: "directions/one.html", selector: "#hero", expected_version: 3 }), beta);
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(Object.keys(db.files)).toHaveLength(0);
    expect(db.tables.assistant_project_files!.map((row) => row.path)).toEqual(["directions/one.html"]);
    expect(db.tables.assistant_project_file_versions).toHaveLength(0);
    expect(db.tables.assistant_project_files![0]!.content).toBe(FRAME);
  });
});


const CHAT = "8b000000-0000-4000-8000-000000000050";
const ANSWER = "8b000000-0000-4000-8000-000000000051";
const LATER = "8b000000-0000-4000-8000-000000000052";
const OFFICE = "8b000000-0000-4000-8000-000000000004";

/** A shared board whose files the project-file function changes as the database does, signed by whoever is signed in. */
function undoWorld() {
  const db = world(OWNER);
  db.tables.memberships!.push({ company_id: COMPANY, user_id: OFFICE, role: "office", active: true });
  db.tables.assistant_chats = [{ id: CHAT, company_id: COMPANY, user_id: OWNER, title: "Spring", web: false }];
  db.tables.assistant_messages = [
    { id: ANSWER, chat_id: CHAT, role: "assistant" },
    { id: LATER, chat_id: CHAT, role: "assistant" },
  ];
  db.tables.assistant_project_files = [];
  db.tables.assistant_project_file_versions = [];
  let who = OWNER;
  let ids = 0;
  db.rpc.assistant_project_file_change = (args, world) => {
    const files = world.tables.assistant_project_files!;
    const file = files.filter((row) => row.project_id === args.p_project_id && row.path === args.p_path).sort((a, b) => Number(a.deleted) - Number(b.deleted))[0];
    let row = file;
    let change: string;
    if (!row) {
      row = { id: `8b000000-0000-4000-8000-0000000001${String(++ids).padStart(2, "0")}`, project_id: args.p_project_id, path: args.p_path, kind: "text", content: args.p_content, version: 1, deleted: false };
      files.push(row);
      change = "create";
    } else {
      row.version++;
      if (args.p_action === "delete") ((row.deleted = true), (change = "delete"));
      else if (args.p_action === "move") ((row.path = args.p_new_path), (change = "move"));
      else ((change = row.deleted ? "create" : args.p_action), (row.deleted = false), (row.content = args.p_content));
    }
    world.tables.assistant_project_file_versions!.push({
      file_id: row.id,
      project_id: row.project_id,
      version: row.version,
      path: row.path,
      content: row.content,
      storage_path: null,
      change,
      answer_id: args.p_answer_id ?? null,
      actor_user_id: who,
    });
    if (args.p_action === "delete") row.content = null;
    return { file_id: row.id, path: row.path, version: row.version, change };
  };
  const as = (person: string, answer: string | null, action: string, path: string, content?: string, newPath?: string) => {
    who = person;
    db.rpc.assistant_project_file_change!({ p_project_id: BOARD, p_path: path, p_action: action, p_content: content, p_new_path: newPath, p_answer_id: answer }, db);
    who = OWNER;
  };
  return { db, as };
}

const undo = () => post(`/assistant/chats/${CHAT}/project/undo`, { answer_id: ANSWER }, beta);
const live = (db: ReturnType<typeof world>, path: string) => db.tables.assistant_project_files!.find((row) => row.path === path && !row.deleted);

describe("Undo to here on a shared board", () => {
  it("puts back only the files that answer changed, and leaves what teammates added", async () => {
    const { db, as } = undoWorld();
    as(OWNER, ANSWER, "write", "directions/one.html", "<h1>First</h1>");
    as(OWNER, ANSWER, "write", "directions/one.html", "<h1>As the answer left it</h1>");
    as(OWNER, LATER, "write", "directions/one.html", "<h1>A later answer</h1>");
    as(OWNER, LATER, "write", "notes/later.txt", "kept\n");
    as(OFFICE, null, "write", "directions/two.html", "<h1>A teammate's frame</h1>");
    // Read back in any order, the answer's newest version is still the restore point.
    db.tables.assistant_project_file_versions!.reverse();

    const answer = await undo();
    expect(answer.status).toBe(200);
    expect(live(db, "directions/one.html")!.content).toBe("<h1>As the answer left it</h1>");
    expect(live(db, "directions/two.html")!.content).toBe("<h1>A teammate's frame</h1>");
    expect(live(db, "notes/later.txt")!.content).toBe("kept\n");
  });

  it("brings back a file the answer made that was deleted later, and moves one back", async () => {
    const { db, as } = undoWorld();
    as(OWNER, ANSWER, "write", "directions/one.html", "<h1>One</h1>");
    as(OWNER, ANSWER, "write", "directions/three.html", "<h1>Three</h1>");
    as(OWNER, LATER, "delete", "directions/one.html");
    as(OWNER, LATER, "move", "directions/three.html", undefined, "old/three.html");
    expect((await undo()).status).toBe(200);
    expect(live(db, "directions/one.html")!.content).toBe("<h1>One</h1>");
    expect(live(db, "directions/three.html")!.content).toBe("<h1>Three</h1>");
    expect(live(db, "old/three.html")).toBeUndefined();
  });

  it("refuses, changing nothing, when someone else changed one of those files since", async () => {
    const { db, as } = undoWorld();
    as(OWNER, ANSWER, "write", "directions/one.html", "<h1>One</h1>");
    as(OWNER, ANSWER, "write", "directions/two.html", "<h1>Two</h1>");
    as(OWNER, LATER, "write", "directions/two.html", "<h1>Two, later</h1>");
    as(OFFICE, null, "edit", "directions/one.html", "<h1>One, warmer</h1>");
    const before = db.tables.assistant_project_file_versions!.length;
    const answer = await undo();
    expect(answer.status).toBe(409);
    expect((await answer.json()).error).toMatch(/Someone else changed directions\/one\.html after this answer/);
    expect(db.tables.assistant_project_file_versions).toHaveLength(before);
    expect(live(db, "directions/one.html")!.content).toBe("<h1>One, warmer</h1>");
    expect(live(db, "directions/two.html")!.content).toBe("<h1>Two, later</h1>");
  });
});

describe("why a word or picture change on a board was refused", () => {
  installSpanish();
  afterEach(() => setLanguageChoice(false));

  it("is said in Spanish to someone using Crewtavo in Spanish", async () => {
    setLanguageChoice(true);
    world(OWNER);
    const spanish = (path: string, body: unknown) => app.request(`/api${path}`, { method: "POST", headers: { ...headers, "x-crewtavo-locale": "es" }, body: JSON.stringify(body) }, beta);
    const said = async (path: string, body: unknown) => ((await (await spanish(path, body)).json()) as { error: string }).error;
    expect(await said(`/assistant/boards/${BOARD}/word-edit`, { path: "directions/one.html", selector: "t!", text: "Hola", expected_version: 1 })).toBe("Primero elige un elemento del marco.");
    expect(await said(`/assistant/boards/${BOARD}/word-edit`, { path: "directions/one.html", selector: "#gone", text: "Hola", expected_version: 1 })).toBe("Ese elemento ya no está en el marco. Selecciónalo de nuevo.");
    expect(await said(`/assistant/boards/${BOARD}/word-edit`, { path: "directions/one.html", selector: "#t", text: "Hola", words: { text: "Adiós", nth: 0 }, expected_version: 1 })).toBe("Ese texto ya no está en el marco. Selecciónalo de nuevo.");
  });

  it("has Spanish for each message the frame edits can give", async () => {
    const { replaceBoardPicture, replaceBoardText } = await import("../src/services/boardHtml");
    const { translator } = await import("@crewtavo/core/i18n");
    setLanguageChoice(true);
    const es = translator("es");
    const page = `<html><body><h1 id="t">Hi <em>there</em></h1><img id="hero" src="crewtavo:file/8b000000-0000-4000-8000-0000000000aa"></body></html>`;
    const refusals = [
      () => replaceBoardText(page, "t!", "x"),
      () => replaceBoardText(page, "#gone", "x"),
      () => replaceBoardText(page, "#t", " "),
      () => replaceBoardText(page, "#t", "x"),
      () => replaceBoardText(page, "#t", "x", { text: "Bye", nth: 0 }),
      () => replaceBoardPicture(page, "#hero", "https://example.com/a.png"),
      () => replaceBoardPicture(page, "#t", "crewtavo:file/8b000000-0000-4000-8000-0000000000aa"),
    ];
    for (const refuse of refusals) {
      let said = "";
      try {
        refuse();
      } catch (error) {
        said = (error as Error).message;
      }
      expect(said).not.toBe("");
      expect(es(said), said).not.toBe(said);
    }
  });
});
