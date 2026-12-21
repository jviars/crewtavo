/**
 * The piece pictures the browser draws for a campaign board: the upload route is the only way a
 * rendition row is written. People can't write the table themselves (the grant is gone:
 * supabase/tests/assistant_campaigns_test.sql), so here the person's own client refuses as the
 * database would, and the route still saves the picture and its row.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import type { MemoryDb } from "./fixtures/memoryDb";
import { memoryDb } from "./fixtures/memoryDb";

const COMPANY = "00000000-0000-4000-8000-0000000000d1";
const PROJECT = "00000000-0000-4000-8000-0000000000d2";
const USER = "00000000-0000-4000-8000-0000000000a1";
const PATH = "pieces/post.html";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb, userWrites: [] as string[] }));
vi.mock("../src/lib/supabase", async (original) => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  const denied = { data: null, error: { code: "42501", message: "permission denied for table assistant_campaign_renditions" } };
  // The person's own client: reads as usual; writing renditions is refused, as the revoked grant does.
  const user = () => {
    const client = memoryClient(() => world.db, { sub: USER, role: "authenticated" });
    return {
      ...client,
      from: (table: string) => {
        const query = client.from(table);
        if (table !== "assistant_campaign_renditions") return query;
        return new Proxy(query, {
          get(target, key, receiver) {
            if (key === "insert" || key === "upsert" || key === "update") {
              world.userWrites.push(String(key));
              const refused = Object.assign(Promise.resolve(denied), { eq: () => Promise.resolve(denied), select: () => Promise.resolve(denied) });
              return () => refused;
            }
            return Reflect.get(target, key, receiver);
          },
        });
      },
    };
  };
  return { ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => memoryClient(() => world.db), userClient: user };
});
vi.mock("../src/lib/limit", async (original) => ({ ...(await original<typeof import("../src/lib/limit")>()), allow: async () => true }));
vi.mock("../src/lib/auth", async (original) => ({
  ...(await original<typeof import("../src/lib/auth")>()),
  requireUser: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    const { userClient } = await import("../src/lib/supabase");
    c.set("userId", USER);
    c.set("db", userClient({} as Env, "token"));
    await next();
  },
  requireCompany: () => async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set("companyId", COMPANY);
    c.set("role", "office");
    c.set("permissions", ["marketing"]);
    await next();
  },
}));

const { app } = await import("../src/app");

const env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  APP_URL: "https://ops.example.com",
  CREWTAVO_TAVO_BETA: "1",
} as Env;

beforeEach(() => {
  world.userWrites = [];
  world.db = memoryDb({
    assistant_projects: [{ id: PROJECT, company_id: COMPANY, user_id: USER, kind: "campaign", title: "Spring push" }],
    assistant_project_files: [{ project_id: PROJECT, path: PATH, kind: "file", content: "<html><body>post</body></html>", version: 3, deleted: false }],
    assistant_board_frames: [{ id: "f1", project_id: PROJECT, path: PATH, kind: "post", width: 1080, height: 1080 }],
    assistant_campaign_renditions: [],
  });
});

const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(200).fill(1), 0xff, 0xd9]);

const upload = (fields: Record<string, string>) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  body.set("picture", new File([jpeg()], "piece.jpg", { type: "image/jpeg" }));
  return app.request(`/api/assistant/campaigns/${PROJECT}/renditions`, { method: "POST", headers: { Authorization: "Bearer token", "X-Company-Id": COMPANY }, body }, env);
};

describe("POST /api/assistant/campaigns/:project/renditions", () => {
  it("saves the piece's picture and its row in the piece's own place, though the person can't write the table", async () => {
    const res = await upload({ path: PATH, file_version: "3", width: "2160", height: "2160" });
    expect(res.status).toBe(201);
    const stored = `${COMPANY}/assistant-projects/${PROJECT}/renditions/pieces-post.html-v3.jpg`;
    expect(world.db.tables.assistant_campaign_renditions).toEqual([
      expect.objectContaining({ project_id: PROJECT, company_id: COMPANY, path: PATH, file_version: 3, storage_path: stored, width: 2160, height: 2160, created_by: USER }),
    ]);
    expect(world.db.files[stored]).toBeDefined();
    expect(world.userWrites).toEqual([]);
  });

  it("still refuses a picture of a version the piece isn't at", async () => {
    const res = await upload({ path: PATH, file_version: "2", width: "2160", height: "2160" });
    expect(res.status).toBe(409);
    expect(world.db.tables.assistant_campaign_renditions).toEqual([]);
  });
});

describe("GET /api/public/campaign-art/...", () => {
  const CAMPAIGN = "00000000-0000-4000-8000-0000000000e1";
  const FILE = "00000000-0000-4000-8000-0000000000e2.jpg";
  const art = (over: Partial<Env> = {}) => app.request(`/api/public/campaign-art/${COMPANY}/${CAMPAIGN}/${FILE}`, {}, { ...env, ...over } as Env);
  beforeEach(() => {
    world.db.files[`${COMPANY}/campaign-art/${CAMPAIGN}/${FILE}`] = jpeg() as Uint8Array<ArrayBuffer>;
  });

  it("serves a campaign email's copied picture", async () => {
    const res = await art();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
  });

  it("is part of Tavo's beta: with the switch off, Crewtavo serves nothing here, as before", async () => {
    expect((await art({ CREWTAVO_TAVO_BETA: undefined })).status).toBe(404);
  });
});
