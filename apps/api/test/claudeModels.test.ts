import { pickedModel } from "@crewtavo/core/assistantChat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { BUILT_IN_CLAUDE, claudeModels, claudeModelsFrom, claudeNow, forgetClaudeModels } from "../src/integrations/claudeModels";
import { chatModelFor, chatModels, type ChatServices } from "../src/services/assistantChat";

const env = {} as Env;
const thinks = (supported: boolean) => ({ thinking: { supported, types: { adaptive: { supported } } } }) as never;
const model = (id: string, name: string, line: string | null, lifecycle = "active", adaptive = true) => ({ id, display_name: `Claude ${name}`, line, lifecycle, capabilities: thinks(adaptive) }) as never;
/** Anthropic's list some months on, newest first: a Sonnet newer than this version of Crewtavo knows, and older ones on their way out. */
const LATER = [
  model("claude-sonnet-5-8", "Sonnet 5.8", "sonnet"),
  model("claude-mythos-6", "Mythos 6", "mythos"),
  model("claude-opus-5-6", "Opus 5.6", "opus"),
  model("claude-sonnet-5-6", "Sonnet 5.6", "sonnet"),
  model("claude-haiku-5-5", "Haiku 5.5", "haiku"),
  model("claude-opus-5-5", "Opus 5.5", "opus", "deprecated"),
  model("claude-sonnet-5-5", "Sonnet 5.5", "sonnet", "retired"),
  model("claude-haiku-4-5", "Haiku 4.5", "haiku", "active", false),
];
const services = (fields: Partial<ChatServices> = {}): ChatServices => ({ claude: { apiKey: "k", models: claudeModelsFrom(LATER)! }, chatgpt: null, openrouter: null, vercel: null, ollama: null, preferred: "claude", only: null, aliases: [], plan: null, ...fields });
const ids = (s: ChatServices) => chatModels(env, s).models.map((m) => m.id);

describe("the Claude models offered", () => {
  it("are the newest Opus, Sonnet and Haiku on Anthropic's list, by its names, with what each took over from", () => {
    const now = claudeModelsFrom(LATER)!;
    expect(now.newest.map((m) => [m.id, m.name, m.replaces])).toEqual([
      ["claude-opus-5-6", "Opus 5.6", ["claude-opus-5-5"]],
      ["claude-sonnet-5-8", "Sonnet 5.8", ["claude-sonnet-5-6", "claude-sonnet-5-5"]],
      ["claude-haiku-5-5", "Haiku 5.5", ["claude-haiku-4-5"]],
    ]);
    // Retired, or can't think as Tavo asks: not something a chat can still run on.
    expect(now.earlier.map((m) => m.id)).toEqual(["claude-opus-5-5", "claude-sonnet-5-6"]);
  });

  it("keep chats starting on the Sonnet Crewtavo was tried with while it's served, beside the newer one", () => {
    expect(ids(services())).toEqual(["claude-opus-5-6", "claude-sonnet-5-8", "claude-sonnet-5-6", "claude-haiku-5-5"]);
    expect(chatModels(env, services()).model).toBe("claude-sonnet-5-6");
    // Once Anthropic has retired it, the newest is where everyone starts.
    const without = claudeModelsFrom(LATER.map((m: { id: string }) => (m.id === "claude-sonnet-5-6" ? { ...m, lifecycle: "retired" } : m)) as never)!;
    const later = services({ claude: { apiKey: "k", models: without } });
    expect(ids(later)).toEqual(["claude-opus-5-6", "claude-sonnet-5-8", "claude-haiku-5-5"]);
    expect(chatModels(env, later).model).toBe("claude-sonnet-5-8");
  });

  it("say nothing of a list with no Opus, Sonnet or Haiku in it", () => {
    expect(claudeModelsFrom([])).toBeNull();
    expect(claudeModelsFrom([{ id: "claude-x", display_name: "X" } as never])).toBeNull();
  });
});

describe("a choice made before the newest came out", () => {
  it("of a person's moves to the newest of its kind, and an ask that still names it is answered", () => {
    const { models } = chatModels(env, services());
    expect(pickedModel(models, "claude-opus-5-5")?.id).toBe("claude-opus-5-6");
    expect(pickedModel(models, "claude-sonnet-5-5")?.id).toBe("claude-sonnet-5-8");
    expect(pickedModel(models, "gone")).toBeUndefined();
    // From a page left open: as it was asked while it's served, else on the one that took over.
    expect(chatModelFor(env, services(), "claude-opus-5-5")).toMatchObject({ id: "claude-opus-5-5", name: "Opus 5.5" });
    expect(chatModelFor(env, services(), "claude-sonnet-5-5")).toMatchObject({ id: "claude-sonnet-5-8" });
    expect(chatModelFor(env, services(), "claude-nothing-1")).toBeNull();
  });

  it("of the company's keeps the team to exactly that while it's served, and to the newest of its kind after", () => {
    const now = claudeModelsFrom(LATER)!;
    expect(["claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-5-6", "gpt-x"].map((id) => claudeNow(now, id))).toEqual(["claude-opus-5-5", "claude-sonnet-5-8", "claude-opus-5-6", "gpt-x"]);
    const kept = services({ only: ["claude-opus-5-5"], chosen: ["claude-opus-5-5"] });
    expect(ids(kept)).toEqual(["claude-opus-5-5"]);
    expect(chatModels(env, kept).model).toBe("claude-opus-5-5");
    expect(chatModelFor(env, kept, "claude-opus-5-6")).toBeNull();
    // On the page where it's chosen, it's there to untick beside the rest.
    expect(ids(services({ chosen: ["claude-opus-5-5"] }))).toContain("claude-opus-5-5");
    // Behind a name of the company's own.
    const named = services({ aliases: [{ key: "t", name: "Tavo", about: "", model: "claude-opus-5-5" }], only: ["claude-opus-5-5"], chosen: ["claude-opus-5-5"] });
    expect(chatModels(env, named).models).toMatchObject([{ id: "alias:t", name: "Tavo", target: { id: "claude-opus-5-5", name: "Opus 5.5" } }]);
  });
});

describe("reading Anthropic's list", () => {
  let asked: string[];
  let answer: () => Response;
  beforeEach(() => {
    forgetClaudeModels();
    asked = [];
    answer = () => Response.json({ data: LATER, has_more: false, first_id: null, last_id: null });
    vi.stubGlobal("fetch", async (url: string | URL) => (asked.push(String(url)), answer()));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("is once an hour for a key, however many ask, and the last copy answers while a new one is read", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const [first] = await Promise.all([claudeModels(env, "key-1"), claudeModels(env, "key-1")]);
    expect(first.newest[1]!.id).toBe("claude-sonnet-5-8");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("https://api.anthropic.com/v1/models?");
    await claudeModels(env, "key-2");
    expect(asked).toHaveLength(2);
    vi.setSystemTime(Date.now() + 61 * 60_000);
    answer = () => Response.json({ data: [model("claude-sonnet-6", "Sonnet 6", "sonnet"), ...LATER], has_more: false, first_id: null, last_id: null });
    expect((await claudeModels(env, "key-1")).newest[1]!.id).toBe("claude-sonnet-5-8");
    await vi.waitFor(async () => expect((await claudeModels(env, "key-1")).newest[1]!.id).toBe("claude-sonnet-6"));
    expect(asked).toHaveLength(3);
  });

  it("goes by the models Crewtavo was made with when it can't be read, without asking again for each question", async () => {
    answer = () => new Response("down", { status: 503 });
    expect(await claudeModels(env, "key-1")).toBe(BUILT_IN_CLAUDE);
    expect(await claudeModels(env, "key-1")).toBe(BUILT_IN_CLAUDE);
    expect(asked).toHaveLength(1);
    expect(BUILT_IN_CLAUDE.newest.map((m) => m.name)).toEqual(["Opus 5.6", "Sonnet 5.6", "Haiku 5.5"]);
  });
});
