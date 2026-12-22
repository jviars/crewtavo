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
  /** The choice as it's saved now, whatever the answer began with. */
  passOnly: false,
}));
vi.mock("../src/assistant-tools", async () => {
  const { z } = await import("zod");
  return { TOOLS: { list_jobs: { description: "List jobs", input: z.object({}), run: async () => [{ id: "j1", title: "Smith roof repair" }] } } };
});
const { browsableModels, carryOn, chatModelFor, chatModels, modelNamed, serviceOf } = await import("../src/services/assistantChat");
const { keyFingerprint, serviceEntries } = await import("../src/services/chatParts");
type Turn = Parameters<typeof carryOn>[0];
type Row = Turn["answer"];

/** Vercel AI Gateway's row, which every ask reads the choice from again. */
const kept = { eq: () => kept, maybeSingle: async () => ({ data: { settings: { pass_only: state.passOnly } }, error: null }) };
const admin = {
  from: (table: string) => ({
    select: () => kept,
    update: () => ({ eq: async () => ({ error: null }) }),
    insert: async (row: Record<string, unknown>) => (table === "ai_usage" && state.used.push(row), { error: null }),
  }),
};
const GLM: GatewayModel = { id: "zai/glm-5.3", name: "GLM 5.3", maker: "Z.ai", context: 1_000_000, price: { in: 1.4, out: 4.4 }, efforts: ["low", "high", "max"], photos: false, files: false, pass: true };
const PAID: GatewayModel = { id: "acme/big-1", name: "Big 1", maker: "Acme", context: 200_000, price: { in: 1, out: 4 }, efforts: null, photos: true, files: true, pass: false };
const none = { claude: null, chatgpt: null, openrouter: null, ollama: null, preferred: "claude" as const, only: null, aliases: [], plan: null };
const vercel = (passOnly: boolean, models = passOnly ? [GLM] : [GLM, PAID]) => ({ ...none, vercel: { apiKey: "vck", passOnly, models } });
const row = (fields: Partial<Row>): Row => ({ id: "a1", chat_id: "c1", role: "assistant", reply_to: "q1", current: true, text: "", context: null, files: [], note: null, steps: [], changes: [], thought: null, state: "working", model: "vercel:zai/glm-5.3", transcript: [], parts: [], pending: null, created_at: "2026-12-21T15:00:00Z", ...fields });
function turn(events: ChatEvent[], passOnly = false, model = "vercel:zai/glm-5.3", more: Partial<Turn> = {}): Turn {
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
    ...more,
  };
}
const usage = { prompt_tokens: 1000, completion_tokens: 100 };
const said = (content: string, gateway?: unknown) => ({ body: { choices: [{ finish_reason: "stop", message: { content, ...(gateway ? { provider_metadata: { gateway } } : {}) } }], usage } });

beforeEach(() => {
  state.replies = [];
  state.requests = [];
  state.used = [];
  state.passOnly = false;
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
    // Every model allowed: Vercel picks the pass first by itself, and may go on to the credits. Never to a company that trains its AI on what it's sent.
    expect(first!.providerOptions).toEqual({ gateway: { caching: "auto", disallowPromptTraining: true } });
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
    expect(state.requests[0]!.providerOptions).toEqual({ gateway: { caching: "auto", disallowPromptTraining: true, only: ["token-pass"] } });
    expect(state.used[0]!.cost_usd).toBe(0);
  });

  it("kept to Token Pass partway through an answer, bills no credits from the next step", async () => {
    // No run here, as in Team chat, a helper, or the chat with the beta off: each ask reads the choice for itself.
    const call = { id: "call_1", type: "function", function: { name: "not_a_tool", arguments: "{}" } };
    const calling = { body: { choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [call] } }], usage } };
    const ask = async (model: string) => {
      state.passOnly = false;
      state.requests = [];
      state.replies = [calling, said("Done.")];
      const respond = globalThis.fetch;
      vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => (state.requests.length === 0 && queueMicrotask(() => (state.passOnly = true)), respond(...args)));
      const events: ChatEvent[] = [];
      await carryOn(turn(events, false, model));
      return [state.requests.map((r) => (r.providerOptions as { gateway: { only?: string[] } }).gateway.only), (events.find((e) => e.type === "error") as { message: string } | undefined)?.message];
    };
    expect(await ask("vercel:zai/glm-5.3")).toEqual([[undefined, ["token-pass"]], undefined]);
    expect(await ask("vercel:acme/big-1")).toEqual([[undefined], "Vercel Token Pass doesn't cover Big 1. Pick another model."]);
  });

  it("kept to Token Pass, never asks for a model the pass doesn't cover", async () => {
    const events: ChatEvent[] = [];
    await carryOn(turn(events, false, "vercel:acme/big-1", { services: vercel(true) }));
    expect(state.requests).toEqual([]);
    expect(events.find((e) => e.type === "error")).toMatchObject({ message: "Vercel Token Pass doesn't cover Big 1. Pick another model." });
  });

  it("counts what another provider charged even kept to Token Pass, since a rule of the Vercel team's own can send it there", async () => {
    for (const [gateway, cost] of [[{ routing: { finalProvider: "baseten" }, cost: "0.25" }, 0.25], [{ cost: "0.25" }, 0]] as const) {
      state.used = [];
      state.replies = [said("Hi.", gateway)];
      await carryOn(turn([], true));
      expect(state.used[0]!.cost_usd).toBe(cost);
    }
  });

  it("counts a stopped answer at list price, and at nothing when it's kept to Token Pass", async () => {
    for (const [passOnly, cost] of [[false, 1.4], [true, 0]] as const) {
      const stopping = new AbortController();
      vi.stubGlobal("fetch", async (_url: string, init: { signal: AbortSignal }) => {
        stopping.abort();
        throw init.signal.reason;
      });
      state.used = [];
      await carryOn(turn([], passOnly, undefined, { stopped: stopping.signal }));
      expect(state.used).toHaveLength(1);
      expect(state.used[0]!.input_tokens).toBeGreaterThan(0);
      expect(state.used[0]!.cost_usd).toBeCloseTo(((state.used[0]!.input_tokens as number) * cost) / 1_000_000, 12);
    }
  });

  it("tells Token Pass's limits apart from a bad key and from no credit", async () => {
    const heard = async (status: number, body: unknown, passOnly = false, services: Partial<Turn["services"]> = {}) => {
      state.replies = [{ status, body }];
      const events: ChatEvent[] = [];
      const t = turn(events, passOnly);
      await carryOn({ ...t, services: { ...t.services, ...services } });
      return (events.find((e) => e.type === "error") as { message: string }).message;
    };
    // Vercel sends a refusal in either of two shapes, and both say the same here.
    const words = async (status: number, message: string, type = "x") => {
      const [one, other] = [await heard(status, { error: { message, type } }), await heard(status, { error: message, type, statusCode: status })];
      expect(other).toBe(one);
      return one;
    };
    expect(await words(401, "Authentication failed")).toMatch(/key on the Apps page didn't work/);
    expect(await words(402, "Insufficient funds")).toMatch(/out of AI Gateway credit/);
    expect(await words(429, "Your Vercel Token Pass 5-hour limit is used up.")).toMatch(/these five hours/);
    expect(await words(403, "Your Vercel Token Pass credits are used up until your next billing cycle.")).toMatch(/next billing month/);
    expect(await words(403, "This model requires an active Vercel Token Pass.")).toMatch(/no active Token Pass/);
    expect(await words(403, "Add a card to go on.", "customer_verification_required")).toMatch(/payment method on file/);
    expect(await words(403, "This model is not available on the free tier.")).toMatch(/GLM 5.3 needs AI Gateway credit you've bought/);
    expect(await words(400, "No providers that disallow prompt training available for model: zai/glm-5.3.", "invalid_request_error")).toMatch(/couldn't take this ask/);
    // Every model Token Pass covers shares its limit: with only those to pick, the way on is the choice on the app's page.
    const limit = { error: { message: "Your Vercel Token Pass 5-hour limit is used up. It resets at 5 PM.", type: "rate_limit_exceeded" } };
    expect(await heard(429, limit, true)).toMatch(/Try again later, or have an owner or admin allow every model/);
    expect(await heard(429, limit, true, { claude: { apiKey: "k" } })).toMatch(/pick a model it doesn't cover/);
    // With only covered models to pick, whatever keys there are, or only a company's own name for one, there's no other to send them to.
    for (const menu of [{ only: ["vercel:zai/glm-5.3"] }, { only: ["vercel:zai/glm-5.3"], aliases: [{ key: "tavo", name: "Tavo", about: "", model: "vercel:zai/glm-5.3" }] }]) {
      expect(await heard(429, limit, true, { claude: { apiKey: "k" }, ...menu })).toMatch(/have an owner or admin allow every model/);
    }
    // With every model allowed, Vercel goes on to the credits by itself: it says this only when they can't pay.
    expect(await heard(429, limit)).toMatch(/your AI Gateway credits couldn't take over/);
    // Kept to Token Pass, what stands in the way may be the pass, a balance or a budget.
    for (const [status, type] of [[400, "invalid_request_error"], [402, "insufficient_funds"]] as const) expect(await heard(status, { error: "No.", type }, true)).toMatch(/Check your Token Pass, your credit balance and any budget/);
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

  it("never become the company's usual model just by being added, unless there's no other", () => {
    const env = {} as Env;
    const ollama = { url: "http://192.168.1.20:11434", apiKey: null, models: [{ name: "qwen3:8b", size: "8B", context: 40_960, vision: false, thinks: false, remote: false }] } as unknown as NonNullable<Turn["services"]["ollama"]>;
    const offered = chatModels(env, { ...vercel(false), ollama });
    expect(offered.models.map((m) => m.service)).toEqual(["vercel", "vercel", "ollama"]);
    expect(offered.model).toBe("ollama:qwen3:8b");
    // Nor while that computer is off and its list was never read: a prompt nobody is there for waits, rather than going out to Vercel.
    expect(chatModels(env, { ...vercel(false), ollama: { ...ollama, models: [], unread: true } })).toMatchObject({ models: [{ service: "vercel" }, { service: "vercel" }], model: null });
    // An Ollama with nothing the company allows isn't one that's off.
    expect(chatModels(env, { ...vercel(false), ollama: { ...ollama, models: [] } }).model).toBe("vercel:zai/glm-5.3");
  });

  it("kept to Token Pass, leave out a company's own name for one it doesn't cover, even when it's the only name", () => {
    const env = {} as Env;
    const named = (model: string) => ({ ...vercel(true, model === "vercel:zai/glm-5.3" ? [GLM] : []), only: [model], aliases: [{ key: "smart", name: "Smart", about: "", model }] });
    expect(chatModels(env, named("vercel:acme/big-1"))).toEqual({ models: [], model: null });
    expect(chatModelFor(env, named("vercel:acme/big-1"), "alias:smart")).toBeNull();
    expect(chatModels(env, named("vercel:zai/glm-5.3")).model).toBe("alias:smart");
  });

  it("past the menu's few keep their name, what they can't read and how much they hold when an answer carries on", () => {
    const env = {} as Env;
    const many = Array.from({ length: 6 }, (_, i): GatewayModel => ({ ...GLM, id: `acme/m${i}`, name: `M${i}`, pass: false }));
    const services = vercel(false, many);
    expect(chatModels(env, services).models.some((m) => m.id === "vercel:acme/m5")).toBe(false);
    expect(modelNamed(env, services, "vercel:acme/m5")).toMatchObject({ id: "vercel:acme/m5", name: "M5", context: 1_000_000, cant: ["photos", "pdfs"] });
    // The company's own name for it stays; one that's gone is known by its id alone.
    expect(modelNamed(env, { ...services, only: ["vercel:acme/m5"], aliases: [{ key: "a", name: "Tavo", about: "", model: "vercel:acme/m5" }] }, "vercel:acme/m5")).toMatchObject({ id: "vercel:acme/m5", name: "Tavo" });
    expect(modelNamed(env, services, "vercel:acme/gone")).toEqual({ id: "vercel:acme/gone", service: "vercel", name: "vercel:acme/gone", about: "" });
  });

  it("are read from Vercel's list: chat models with tools, none for batches, too small, or only from companies that may train on what they get", async () => {
    const listed = { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", type: "language", owned_by: "deepseek", context_window: 1048576, tags: ["tool-use"], modalities: { input: ["text", "image", "pdf"] }, reasoning_options: [{ type: "toggle" }, { type: "effort", values: ["none", "low", "high"] }], pricing: { input: "0.0000003", output: "0.0000012" } };
    expect(gatewayModel(listed)).toMatchObject({ name: "DeepSeek V4.1 Flash", maker: "DeepSeek", efforts: ["low", "high"], photos: true, files: true, pass: true });
    expect(gatewayModel(listed)!.price!.in).toBeCloseTo(0.3);
    for (const gone of [{ id: "deepseek/x-batch" }, { type: "embedding" }, { tags: ["vision"] }, { context_window: 40_960 }, { id: "acme/x", no_training: "none" }]) expect(gatewayModel({ ...listed, ...gone })).toBeNull();
    // Token Pass's own never train on it, whatever the list says; and what the list leaves out isn't held against a model.
    expect(gatewayModel({ ...listed, no_training: "none" })).not.toBeNull();
    expect(gatewayModel({ ...listed, id: "acme/x", no_training: "some", context_window: undefined })).toMatchObject({ context: 0 });

    forgetGatewayModels();
    const data = [{ ...listed, id: "acme/old", released: 1 }, { ...listed, id: "acme/new", released: 2 }, listed, { ...listed, id: "moonshotai/kimi-k3.1-pro" }];
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ data })));
    expect((await gatewayModels({})).map((m) => m.id)).toEqual(["moonshotai/kimi-k3.1-pro", "deepseek/deepseek-v4.1-flash", "acme/new", "acme/old"]);

    // Two with one name (Vercel has had GPT 5.2 and its Pro so) say which they are.
    forgetGatewayModels();
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ data: [{ ...listed, id: "acme/a-1", name: "A 1" }, { ...listed, id: "acme/a-1-pro", name: "A 1 " }, { ...listed, id: "acme/b", name: "B" }] })));
    expect((await gatewayModels({})).map((m) => m.name)).toEqual(["A 1 (a-1)", "A 1 (a-1-pro)", "B"]);
    forgetGatewayModels();
  });
});

describe("a Vercel AI Gateway key", () => {
  it("is refused when Vercel doesn't know it, and known for one that's Token Pass only", async () => {
    const answers = async (status: number, body: unknown = {}) => {
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status }));
      return checkGatewayKey({}, "vck_test_key");
    };
    expect(await answers(200)).toEqual({ scoped: false, noPass: false });
    expect(await answers(200, { balance: "5", token_pass: { remaining: null } })).toEqual({ scoped: false, noPass: false });
    expect(await answers(200, { balance: "5", token_pass: null })).toEqual({ scoped: false, noPass: true });
    expect(await answers(403)).toEqual({ scoped: true, noPass: false });
    expect(await answers(403, { error: { message: "Add a card", type: "customer_verification_required" } })).toEqual({ problem: expect.stringMatching(/payment method on file/) });
    expect(await answers(401)).toEqual({ problem: expect.stringMatching(/didn't accept that key/) });
    expect(await answers(500)).toEqual({ problem: expect.stringMatching(/just now/) });
    expect(gatewaySettings({ pass_only: false, scoped: true })).toEqual({ pass_only: true, scoped: true });
    expect(gatewaySettings(null)).toEqual({ pass_only: false, scoped: false });
  });
});
