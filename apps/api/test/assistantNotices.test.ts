/**
 * Tavo tells someone how its work in their chat ended when they weren't looking at it: a run that
 * finished, needs an OK, has a question, couldn't finish or waits for them. Someone with the chat
 * in view isn't told, nor someone who pressed Stop.
 */
import { setLanguageChoice, translator } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateNotice } from "@crewtavo/core/i18n/patterns";
import { notificationTopic } from "@crewtavo/core/notifications";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import type { MessageRow } from "../src/services/assistantChat";
import { memoryClient, memoryDb, type MemoryDb } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => memoryClient(() => world.db) }));
vi.mock("../src/lib/monitoring", async (original) => ({ ...(await original<typeof import("../src/lib/monitoring")>()), reportError: () => undefined }));

const { plainAnswer, runNotice } = await import("../src/services/assistantNotices");
const { createRun } = await import("../src/services/assistantRuns");

const answer = (over: Partial<MessageRow>): MessageRow => ({ id: "a1", text: "", steps: [], changes: [], questions: [], state: "done", pending: null, ...over }) as unknown as MessageRow;

describe("what a stopped run says", () => {
  it("is its own last words when it finished, without the marks they were written with", () => {
    const text = "Looking at the request first.\n\n## Quote ready\n\n**Smith roof** comes to `$4,200`:\n\n| Line | Price |\n|---|---|\n| Tear-off | $900 |\n\n- See [quote #12](/quotes/12)";
    const steps = [{ tool: "get_request", label: "Looked at a request", ok: true, at: "Looking at the request first.".length }];
    expect(runNotice("done", answer({ text, steps } as never), "Draft a quote")).toEqual({ title: "Tavo finished: Draft a quote", body: "Quote ready Smith roof comes to $4,200: See quote #12" });
  });

  it("names what waits for an OK, and the question it asks", () => {
    const pending = { calls: [{ id: "c1" }] } as never;
    const change = { id: "c1", tool: "create_quote", label: "Create a quote", summary: "Create a quote for Ana Ortiz, $4,200", details: [], state: "waiting" as const };
    expect(runNotice("done", answer({ state: "waiting", pending, changes: [change] }), "Quote")).toEqual({ title: "Tavo needs your OK: Quote", body: "Create a quote for Ana Ortiz, $4,200" });
    const plain = { ...change, summary: change.label, details: [["Request", "Request #12"], ["Title", "Spring cleanup"]] };
    expect(runNotice("done", answer({ state: "waiting", pending, changes: [plain] } as never), "Quote")?.body).toBe("Create a quote: Spring cleanup");
    const question = { id: "q1", call_id: "c1", question: "Which roof, the house or the shed?", options: [], multi_select: false, state: "waiting" as const };
    expect(runNotice("done", answer({ state: "waiting", pending, questions: [question] }), "Quote")).toEqual({ title: "Tavo has a question: Quote", body: "Which roof, the house or the shed?" });
  });

  it("is nothing for a run its person stopped", () => {
    expect(runNotice("stopped", answer({}), "Quote")).toBeNull();
  });

  it("is cut at a word when it's long", () => {
    const words = plainAnswer("mulch ".repeat(100));
    expect(words.length).toBeLessThanOrEqual(220);
    expect(words.endsWith("mulch…")).toBe(true);
  });
});

describe("in Spanish", () => {
  installSpanish();
  afterEach(() => setLanguageChoice(false));
  const read = (notice: { title: string; body: string | null }) => translateNotice(translator("es").locale, { kind: "tavo", ...notice });

  it("has every title, and leaves the chat's name and Tavo's words as they are", () => {
    setLanguageChoice(true);
    expect(read(runNotice("failed", null, "Weekly push")!)).toMatchObject({ title: "Tavo no pudo terminar: Weekly push", body: "Abre el chat para ver hasta dónde llegó." });
    expect(read(runNotice("paused", null, "Weekly push")!)).toMatchObject({ title: "Tavo te está esperando: Weekly push", body: "Abre el chat y sigue." });
    expect(read({ title: "Tavo finished: Weekly push", body: "Three quotes are old." })).toMatchObject({ title: "Tavo terminó: Weekly push", body: "Three quotes are old." });
    for (const title of ["Tavo needs your OK: x", "Tavo has a question: x"]) expect(read({ title, body: null }).title).not.toBe(title);
  });
});

describe("who is told", () => {
  // Without a sign-in of its own to act with, a run pauses at once: enough to see who hears about it.
  const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_test", APP_URL: "https://ops.example.com" } as Env;
  const start = async (unattended: boolean) => {
    world.db = memoryDb({
      notifications: [],
      assistant_runs: [],
      assistant_chats: [{ id: "chat-1", company_id: "co1", user_id: "u1", title: "Weekly push", web: true }],
      assistant_messages: [{ id: "a1", chat_id: "chat-1", role: "assistant", state: "working" }],
    });
    await createRun(env, {
      companyId: "co1", userId: "u1", chatId: "chat-1", answerId: "a1", kind: "answer", actorToken: "",
      payload: { question_id: "00000000-0000-4000-8000-0000000000f1", model: "m", thinking: "standard", access: { level: "ask", areas: [] }, web: true, origin: "", plan: false, ...(unattended && { unattended }) },
    });
    await vi.waitFor(() => expect(world.db.tables.assistant_runs![0]!.status).not.toBe("running"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    return world.db.tables.notifications!;
  };

  it("is the person whose run started with nobody there, with a link to the chat", async () => {
    expect(await start(true)).toMatchObject([{ company_id: "co1", user_id: "u1", kind: "tavo", title: "Tavo is waiting for you: Weekly push", link: "/assistant/chat-1" }]);
  });

  it("isn't someone who has just asked and is still there", async () => {
    expect(await start(false)).toEqual([]);
  });

  it("goes to their phone as their other alerts do", () => {
    expect(notificationTopic("tavo")).toBe("alerts");
  });
});
