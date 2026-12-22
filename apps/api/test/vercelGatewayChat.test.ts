import { LEVEL_PERMISSIONS } from "@crewtavo/core";
import { isRouterModel, type ChatEvent, type ChatPart } from "@crewtavo/core/assistantChat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { checkGatewayKey, forgetGatewayModels, gatewayModel, gatewayModels, gatewayProblem, gatewaySettings, type GatewayModel } from "../src/integrations/vercelGateway";

// Vercel AI Gateway is scripted: each chat request takes the next of `replies` and keeps what it was sent.
const state = vi.hoisted(() => ({
  replies: [] as Array<{ status?: number; body: unknown }>,
  requests: [] as Array<Record<string, any>>,
  used: [] as Array<Record<string, unknown>>,
}));
vi.mock("../src/assistant-tools", async () => {
  const { z } = await import("zod");
  return { TOOLS: { list_jobs: { description: "List jobs", input: z.object({}), run: async () => [{ id: "j1", title: "Smith roof repair" }] } } };
});
const { browsableModels, carryOn, chatModelFor, chatModels, serviceOf } = await import("../src/services/assistantChat");
const { keyFingerprint, serviceEntries } = await import("../src/services/chatParts");
type Turn = Parameters<typeof carryOn>[0];
type Row = Turn["answer"];

const admin = {
  from: (table: string) => ({
    update: () => ({ eq: async () => ({ error: null }) }),
    insert: async (row: Record<string, unknown>) => (table === "ai_usage" && state.used.push(row), { error: null }),
  }),
};
const GLM: GatewayModel = { id: "zai/glm-5.3", name: "GLM 5.3", maker: "Z.ai", context: 1_000_000, price: { in: 1.4, out: 4.4 }, efforts: ["low", "high", "max"], photos: false, files: false, pass: true };
const PAID: GatewayModel = { id: "acme/big-1", name: "Big 1", maker: "Acme", context: 200_000, price: { in: 1, out: 4 }, efforts: null, photos: true, files: true, pass: false };
const none = { claude: null, chatgpt: null, openrouter: null, ollama: null, preferred: "claude" as const, only: null, aliases: [], plan: null };
const vercel = (passOnly: boolean, models = passOnly ? [GLM] : [GLM, PAID]) => ({ ...none, vercel: { apiKey: "vck", passOnly, models } });
const row = (fields: Partial<Row>): Row => ({ id: "a1", chat_id: "c1", role: "assistant", reply_to: "q1", current: true, text: "", context: null, files: [], note: null, steps: [], changes: [], thought: null, state: "working", model: "vercel:zai/glm-5.3", transcript: [], parts: [], pending: null, created_at: "2026-12-21T15:00:00Z", ...fields });
function turn(events: ChatEvent[], passOnly = false, model = "vercel:zai/glm-5.3"): Turn {
  const env = {} as Env;
  const services = vercel(passOnly);
  return {
    env,
    admin: admin as unknown as Turn["admin"],
    ctx: { env, userId: "u1", companyId: "co1", access: null, role: "owner", permissions: [...LEVEL_PERMISSIONS.owner] } as unknown as Turn["ctx"],
    access: { level: "ask", areas: [] },
    readOnly: false,
    model: chatModelFor(env, services, model)!,
    thinking: "standard",
    services,
    history: [row({ id: "q1", role: "user", reply_to: null, text: "What's open for Smith?" })],
    answer: row({ model }),
    emit: (event) => events.push(event),
  };
}
const usage = { prompt_tokens: 1000, completion_tokens: 100 };
const said = (content: string, gateway?: unknown) => ({ body: { choices: [{ finish_reason: "stop", message: { content, ...(gateway ? { provider_metadata: { gateway } } : {}) } }], usage } });

beforeEach(() => {
  state.replies = [];
  state.requests = [];
  state.used = [];
  vi.stubGlobal("fetch", async (url: string, init: { body: string; headers: Record<string, string> }) => {
    state.requests.push({ url, key: init.headers.Authorization, ...JSON.parse(init.body) });
    const { status = 200, body } = state.replies.shift()!;
    return new Response(JSON.stringify(body), { status });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("the AI chat on a Vercel AI Gateway model", () => {
  it("asks by Vercel's own id, sends its reasoning back after a tool, and counts Token Pass's answers as free", async () => {
    const call = { id: "call_1", type: "function", function: { name: "list_jobs", arguments: "{}" } };
    const details = [{ type: "reasoning.text", text: "Smith's jobs first." }];
    const pass = { routing: { finalProvider: "token-pass" }, cost: "0.0018" };
    state.replies = [
      { body: { choices: [{ finish_reason: "tool_calls", message: { content: null, reasoning: "Smith's jobs first.", reasoning_details: details, tool_calls: [call], provider_metadata: { gateway: pass } } }], usage } },
      said("One job is open.", { routing: { finalProvider: "baseten" }, cost: "0.0025" }),
    ];
    const t = turn([]);
    await carryOn(t);
    const [first, second] = state.requests;
    expect(first).toMatchObject({ url: "https://ai-gateway.vercel.sh/v1/chat/completions", key: "Bearer vck", model: "zai/glm-5.3", reasoning: { effort: "low" } });
    // Every model allowed: Vercel picks the pass first by itself, and may go on to the credits.
    expect(first).not.toHaveProperty("providerOptions");
    expect(second!.messages.slice(2)).toEqual([
      { role: "assistant", content: null, tool_calls: [call], reasoning_details: details },
      { role: "tool", tool_call_id: "call_1", content: expect.stringContaining("Smith roof repair") },
    ]);
    expect(t.answer).toMatchObject({ state: "done", text: "One job is open." });
    expect(state.used.map((u) => [u.model, u.cost_usd])).toEqual([["vercel:zai/glm-5.3", 0], ["vercel:zai/glm-5.3", 0.0025]]);
  });

  it("counts the model's list price when Vercel doesn't say what it charged", async () => {
    state.replies = [said("Hi.")];
    await carryOn(turn([], false, "vercel:acme/big-1"));
    expect(state.requests[0]).not.toHaveProperty("reasoning");
    expect(state.used[0]!.cost_usd).toBeCloseTo((1000 * 1 + 100 * 4) / 1_000_000, 12);
  });

  it("kept to Token Pass, lets Vercel use nothing else, and never counts a cost", async () => {
    state.replies = [said("Hi.")];
    await carryOn(turn([], true));
    expect(state.requests[0]!.providerOptions).toEqual({ gateway: { only: ["token-pass"] } });
    expect(state.used[0]!.cost_usd).toBe(0);
  });

  it("tells Token Pass's limits apart from a bad key and from no credit", async () => {
    const words = async (status: number, message: string) => {
      state.replies = [{ status, body: { error: { message, type: "x" } } }];
      const events: ChatEvent[] = [];
      await carryOn(turn(events));
      return (events.find((e) => e.type === "error") as { message: string }).message;
    };
    expect(await words(401, "Authentication failed")).toMatch(/key on the Apps page didn't work/);
    expect(await words(402, "Insufficient funds")).toMatch(/out of AI Gateway credit/);
    expect(await words(429, "Your Vercel Token Pass 5-hour limit is used up.")).toMatch(/these five hours/);
    expect(await words(403, "Your Vercel Token Pass credits are used up until your next billing cycle.")).toMatch(/next billing month/);
    expect(await words(403, "This model requires an active Vercel Token Pass.")).toMatch(/no active Token Pass/);
    expect(await words(403, "This API key is scoped to Vercel Token Pass and can only be used with Token Pass models.")).toMatch(/doesn't cover GLM 5.3/);
    expect(gatewayProblem(403, "Nope").kind).toBe("blocked");
    expect(gatewayProblem(429).kind).toBe("busy");
  });

  it("takes back its own reasoning only on the same model and key, in its own shape", () => {
    const key = keyFingerprint("vercel", vercel(false));
    expect(key).not.toBe(keyFingerprint("vercel", { ...vercel(false), vercel: { apiKey: "other" } }));
    const parts: ChatPart[] = [
      { type: "thinking", text: "Hm.", native: { service: "vercel", model: "vercel:zai/glm-5.3", key, data: [{ type: "reasoning.text", text: "Hm." }] } },
      { type: "tool-call", id: "c1", name: "list_jobs", input: {} },
    ];
    const calls = [{ id: "c1", type: "function", function: { name: "list_jobs", arguments: "{}" } }];
    expect(serviceEntries("vercel", parts, key, "vercel:zai/glm-5.3")).toEqual([{ role: "assistant", content: null, reasoning_details: [{ type: "reasoning.text", text: "Hm." }], tool_calls: calls }]);
    expect(serviceEntries("openrouter", parts, key, "zai/glm-5.3")).toEqual([{ role: "assistant", content: null, tool_calls: calls }]);
  });
});

describe("Vercel AI Gateway's models", () => {
  it("are apart from OpenRouter's of the same name, and say which Token Pass covers and what they can't take", () => {
    const env = {} as Env;
    expect([serviceOf("vercel:zai/glm-5.3"), serviceOf("zai/glm-5.3"), isRouterModel("vercel:zai/glm-5.3")]).toEqual(["vercel", "openrouter", false]);
    expect(browsableModels(vercel(false))).toEqual([
      { id: "vercel:zai/glm-5.3", service: "vercel", name: "GLM 5.3", about: "", maker: "Z.ai", context: 1_000_000, price: { in: 1.4, out: 4.4 }, pass: true, cant: ["photos", "pdfs"] },
      { id: "vercel:acme/big-1", service: "vercel", name: "Big 1", about: "", maker: "Acme", context: 200_000, price: { in: 1, out: 4 } },
    ]);
    // Kept to the pass: no price by the token, and a model it doesn't cover isn't taken by id either.
    expect(chatModels(env, vercel(true)).models[0]).not.toHaveProperty("price");
    expect(chatModelFor(env, vercel(true), "vercel:acme/big-1")).toBeNull();
    expect(chatModelFor(env, vercel(false, []), "vercel:acme/big-1")).toMatchObject({ service: "vercel", name: "big-1" });
    expect(chatModelFor(env, { ...none, vercel: null }, "vercel:acme/big-1")).toBeNull();
    expect(chatModels(env, vercel(false)).model).toBe("vercel:zai/glm-5.3");
  });

  it("are read from Vercel's list: chat models with tools, none for batches or gone", async () => {
    const listed = { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", type: "language", owned_by: "deepseek", context_window: 1048576, tags: ["tool-use"], modalities: { input: ["text", "image", "pdf"] }, reasoning_options: [{ type: "toggle" }, { type: "effort", values: ["none", "low", "high"] }], pricing: { input: "0.0000003", output: "0.0000012" } };
    expect(gatewayModel(listed)).toMatchObject({ name: "DeepSeek V4.1 Flash", maker: "DeepSeek", efforts: ["low", "high"], photos: true, files: true, pass: true });
    expect(gatewayModel(listed)!.price!.in).toBeCloseTo(0.3);
    for (const gone of [{ id: "deepseek/x-batch" }, { type: "embedding" }, { tags: ["vision"] }, { deprecated_at: 1_700_000_000 }]) expect(gatewayModel({ ...listed, ...gone })).toBeNull();

    forgetGatewayModels();
    const data = [{ ...listed, id: "acme/old", released: 1 }, { ...listed, id: "acme/new", released: 2 }, listed, { ...listed, id: "moonshotai/kimi-k3.1-pro" }];
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ data })));
    expect((await gatewayModels({})).map((m) => m.id)).toEqual(["moonshotai/kimi-k3.1-pro", "deepseek/deepseek-v4.1-flash", "acme/new", "acme/old"]);
    forgetGatewayModels();
  });
});

describe("a Vercel AI Gateway key", () => {
  it("is refused when Vercel doesn't know it, and known for one that's Token Pass only", async () => {
    const answers = async (status: number) => {
      vi.stubGlobal("fetch", async () => new Response("{}", { status }));
      return checkGatewayKey({}, "vck_test_key");
    };
    expect(await answers(200)).toEqual({ scoped: false });
    expect(await answers(403)).toEqual({ scoped: true });
    expect(await answers(401)).toEqual({ problem: expect.stringMatching(/didn't accept that key/) });
    expect(await answers(500)).toEqual({ problem: expect.stringMatching(/just now/) });
    expect(gatewaySettings({ pass_only: false, scoped: true })).toEqual({ pass_only: true, scoped: true });
    expect(gatewaySettings(null)).toEqual({ pass_only: false, scoped: false });
  });
});
