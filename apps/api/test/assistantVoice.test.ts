/** A recording written out for Tavo's message box (routes/assistantVoice.ts), with OpenAI stood in for. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";
import { memoryClient, memoryDb } from "./fixtures/memoryDb";

const current = vi.hoisted(() => ({ db: null as unknown, key: "sk-test" as string | null, limit: true }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<typeof import("../src/lib/supabase")>()),
  adminClient: () => current.db,
  userClient: () => current.db,
}));
vi.mock("../src/integrations/tokens", async (original) => ({
  ...(await original<typeof import("../src/integrations/tokens")>()),
  loadSecret: async () => (current.key ? { api_key: current.key } : null),
}));
vi.mock("../src/lib/limit", async (original) => ({ ...(await original<typeof import("../src/lib/limit")>()), allowStrict: async () => current.limit }));

const COMPANY = "8c000000-0000-4000-8000-000000000001";
const OWNER = "8c000000-0000-4000-8000-000000000002";
const env: Env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test", APP_URL: "https://ops.example.com", CREWTAVO_SINGLE_COMPANY: "1" };
const beta: Env = { ...env, CREWTAVO_TAVO_BETA: "1" };

function world(settings: Record<string, unknown> = {}) {
  const db = memoryDb({ memberships: [{ company_id: COMPANY, user_id: OWNER, role: "owner", active: true }], companies: [{ id: COMPANY, name: "Acme", settings }], ai_usage: [] }, {}, {});
  current.db = memoryClient(db, { sub: OWNER, role: "authenticated" });
  return db;
}

const asked: Array<{ url: string; form: FormData }> = [];
let answer: () => Response;
const send = (on: Env, file: Blob = new Blob([new Uint8Array(60_000)], { type: "audio/webm;codecs=opus" }), seconds = 30) => {
  const body = new FormData();
  body.append("audio", file, "recording.webm");
  return app.request(`/api/assistant/voice?seconds=${seconds}`, { method: "POST", headers: { Authorization: "Bearer token", "X-Company-Id": COMPANY }, body }, on);
};
const problem = (status: number, code: string) => () => Response.json({ error: { message: code, code, type: code } }, { status });

beforeEach(() => {
  asked.length = 0;
  current.key = "sk-test";
  current.limit = true;
  answer = () => Response.json({ text: " Four yards of mulch. " });
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    asked.push({ url: String(url), form: init?.body as FormData });
    return answer();
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("writing out a recording for Tavo", () => {
  it("isn't there with the beta switch off", async () => {
    world();
    expect((await send(env)).status).toBe(404);
    expect(asked).toHaveLength(0);
  });

  it("goes to OpenAI on the company's key, comes back as words, and its cost is counted", async () => {
    const db = world();
    const response = await send(beta);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ words: "Four yards of mulch." });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.url).toContain("/audio/transcriptions");
    expect(asked[0]!.form.get("model")).toBe("gpt-transcribe");
    expect(db.tables.ai_usage).toHaveLength(1);
    expect(db.tables.ai_usage![0]).toMatchObject({ company_id: COMPANY, user_id: OWNER, model: "gpt-transcribe" });
    expect(Number(db.tables.ai_usage![0]!.cost_usd)).toBeCloseTo(0.00225, 5);
  });

  it("sends nothing without a key, past the hour's limit, or when it isn't a recording", async () => {
    world();
    current.key = null;
    expect((await send(beta)).status).toBe(501);
    current.key = "sk-test";
    current.limit = false;
    expect((await send(beta)).status).toBe(429);
    current.limit = true;
    expect((await send(beta, new Blob(["<html>"], { type: "text/html" }))).status).toBe(400);
    expect((await send(beta, new Blob([], { type: "audio/webm" }))).status).toBe(400);
    expect((await send(beta, new Blob([new Uint8Array(9 * 1024 * 1024)], { type: "audio/webm" }))).status).toBe(413);
    expect(asked).toHaveLength(0);
  });

  it("answers 400 for what only a person can put right, and leaves what may pass to be tried again", async () => {
    const db = world();
    answer = problem(401, "invalid_api_key");
    expect((await send(beta)).status).toBe(400);
    answer = problem(429, "insufficient_quota");
    expect((await send(beta)).status).toBe(400);
    answer = problem(429, "rate_limit_exceeded");
    expect((await send(beta)).status).toBe(429);
    answer = problem(500, "server_error");
    expect((await send(beta)).status).toBeGreaterThanOrEqual(500);
    expect(db.tables.ai_usage).toHaveLength(0);
  });
});
