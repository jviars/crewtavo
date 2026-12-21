/**
 * A run started with nobody there (a scheduled prompt) on a Crewtavo that can't make the person's
 * sign-in itself (no JWT_SECRET): it waits for them, paused with "Open Crewtavo to carry on", as a
 * run whose page was closed does, rather than ending failed and losing what was asked.
 */
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { memoryClient, memoryDb, type MemoryDb } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => memoryClient(() => world.db) }));
vi.mock("../src/lib/monitoring", async (original) => ({ ...(await original<typeof import("../src/lib/monitoring")>()), reportError: () => undefined }));

const { createRun, PRESENCE_PAUSE } = await import("../src/services/assistantRuns");

const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_test", APP_URL: "https://ops.example.com" } as Env;

describe("an unattended run where Crewtavo can't sign in as the person", () => {
  it("pauses for them instead of failing, and its answer stays waiting", async () => {
    world.db = memoryDb({
      assistant_runs: [],
      assistant_chats: [{ id: "chat-1", company_id: "co1", user_id: "u1", title: "weekly push", web: true }],
      assistant_messages: [
        { id: "00000000-0000-4000-8000-0000000000f1", chat_id: "chat-1", role: "user", text: "weekly push" },
        { id: "a1", chat_id: "chat-1", role: "assistant", reply_to: "00000000-0000-4000-8000-0000000000f1", state: "working" },
      ],
    });
    await createRun(env, {
      companyId: "co1",
      userId: "u1",
      chatId: "chat-1",
      answerId: "a1",
      kind: "answer",
      actorToken: "",
      payload: { question_id: "00000000-0000-4000-8000-0000000000f1", model: "m", thinking: "standard", access: { level: "ask", areas: [] }, web: true, origin: "", plan: false } as never,
    });
    await vi.waitFor(() => expect(world.db.tables.assistant_runs![0]!.status).not.toBe("running"));
    expect(world.db.tables.assistant_runs![0]).toMatchObject({ status: "paused", pause_reason: PRESENCE_PAUSE });
    expect(world.db.tables.assistant_messages!.find((m) => m.id === "a1")!.state).toBe("working");
  });
});
