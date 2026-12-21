/**
 * The board routes exist only with the Tavo beta switch on: with it off every install answers as
 * it did before boards, 404, whoever is signed in. The database's rules for boards are in
 * supabase/tests; here the memory database stands in for it.
 */
import { describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";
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
