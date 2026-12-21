/**
 * Scheduled prompts are part of Tavo's beta: with the server's switch off (CREWTAVO_TAVO_BETA), the
 * scheduler's minute leaves them exactly as they are — none is claimed, advanced, turned off or run,
 * and no AI budget is spent — and Settings shows nothing to stop them with, so nothing may run.
 */
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { memoryClient, memoryDb } from "./fixtures/memoryDb";

const current = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => current.db }));

import { fireDuePrompts } from "../src/services/assistantPrompts";

const env = (over: Partial<Env> = {}): Env => ({ SUPABASE_URL: "https://example.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_test", APP_URL: "https://ops.example.com", ...over });

describe("the scheduler's minute for scheduled prompts", () => {
  it("with Tavo's beta off, claims nothing: due prompts stay due, untouched, and nothing runs", async () => {
    const world = memoryDb({ assistant_scheduled_prompts: [{ id: "p1", company_id: "co1", user_id: "u1", prompt: "weekly push", timezone: "America/Chicago", fire_at: "2026-01-01T13:00:00Z", every_unit: "week", active: true }] });
    world.rpc.assistant_prompts_claim = () => [world.tables.assistant_scheduled_prompts![0]];
    current.db = memoryClient(world);
    expect(await fireDuePrompts(env())).toEqual({ fired: 0, dropped: 0 });
    expect(await fireDuePrompts(env({ CREWTAVO_TAVO_BETA: "0" }))).toEqual({ fired: 0, dropped: 0 });
    expect(world.rpcs.map((call) => call.fn)).not.toContain("assistant_prompts_claim");
    expect(world.tables.assistant_chats ?? []).toHaveLength(0);
  });

  it("with it on, claims what's due", async () => {
    const world = memoryDb();
    world.rpc.assistant_prompts_claim = () => [];
    current.db = memoryClient(world);
    expect(await fireDuePrompts(env({ CREWTAVO_TAVO_BETA: "1" }))).toEqual({ fired: 0, dropped: 0 });
    expect(world.rpcs.map((call) => call.fn)).toContain("assistant_prompts_claim");
  });
});
