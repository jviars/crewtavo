import { LEVEL_PERMISSIONS } from "@crewtavo/core";
import type { ChatEvent, ChatModel } from "@crewtavo/core/assistantChat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { OLLAMA_CLOUD, type OllamaModel } from "../src/integrations/ollama";
import type { RouterModel } from "../src/integrations/openrouter";

/**
 * The Phase 1 trial: a chat with tool calls is switched between services and back. It must keep
 * its tool history, and Claude must still be handed its own thinking blocks. Every service is
 * scripted — Claude through its SDK, the rest through fetch — and each answer is really written
 * by carryOn before the next service is asked to carry on from it, so what round-trips is what
 * was stored, not a fixture written by hand.
 */
type Block = Record<string, unknown>;
const state = vi.hoisted(() => ({
  claudeReplies: [] as Array<{ content: Block[]; stop_reason: string }>,
  claudeRequests: [] as Array<Record<string, any>>,
  fetches: [] as Array<Record<string, any>>,
  // Scripted responses per service, keyed by the host they're sent to.
  replies: {} as Record<string, Array<{ status?: number; body: unknown }>>,
  ran: [] as Array<{ tool: string; args: unknown }>,
}));
vi.mock("@anthropic-ai/sdk", async (original) => {
  const real = (await original()) as { default: new (o: unknown) => object };
  class Scripted extends real.default {
    constructor(options: unknown) {
      super(options);
      (this as unknown as { beta: unknown }).beta = {
        messages: {
          stream: (params: Record<string, unknown>) => {
            state.claudeRequests.push(structuredClone(params));
            const message = { id: "msg", type: "message", role: "assistant", ...state.claudeReplies.shift()! };
            const events = message.content.flatMap((block, index): Block[] =>
              block.type === "text"
                ? [
                    { type: "content_block_start", index, content_block: { type: "text", text: "" } },
                    { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } },
                  ]
                : block.type === "thinking"
                  ? [
                      { type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature: "" } },
                      { type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: block.thinking } },
                      { type: "content_block_stop", index },
                    ]
                  : [{ type: "content_block_start", index, content_block: block }],
            );
            return {
              async *[Symbol.asyncIterator]() {
                yield { type: "message_start", message: { model: params.model, usage: { input_tokens: 900, output_tokens: 1 } } };
                for (const event of events) yield event;
              },
              finalMessage: async () => message,
            };
          },
        },
      };
    }
  }
  return { ...real, default: Scripted };
});
vi.mock("../src/integrations/chatgptPlan", async (original) => {
  const real = (await original()) as Record<string, unknown>;
  // The sign-in is the plan tests' own ground: here the token is simply there.
  return { ...real, planAccess: async () => "plan-token" };
});
vi.mock("../src/assistant-tools", async () => {
  const { z } = await import("zod");
  return {
    TOOLS: {
      list_jobs: { description: "List jobs", input: z.object({ status: z.string().optional() }), run: async (_ctx: unknown, args: unknown) => (state.ran.push({ tool: "list_jobs", args }), [{ id: "j1", title: "Smith roof repair" }]) },
      add_note: { description: "Add a note", area: "records", input: z.object({ text: z.string() }), run: async (_ctx: unknown, args: unknown) => (state.ran.push({ tool: "add_note", args }), { id: "n1" }) },
      // A change whose card pins what it will run (as a campaign send pins its piece and count).
      pinned_note: {
        description: "Add a pinned note",
        area: "records",
        input: z.object({ text: z.string(), version: z.string().optional() }),
        pin: async () => ({ version: "as-on-the-card" }),
        run: async (_ctx: unknown, args: unknown) => (state.ran.push({ tool: "pinned_note", args }), { id: "n2" }),
      },
      unpinnable_note: {
        description: "Add a note that can't be pinned",
        area: "records",
        input: z.object({ text: z.string() }),
        pin: async () => {
          throw new Error("That piece isn't on the board anymore.");
        },
        run: async (_ctx: unknown, args: unknown) => (state.ran.push({ tool: "unpinnable_note", args }), { id: "n3" }),
      },
    },
  };
});
const { carryOn } = await import("../src/services/assistantChat");
type Turn = Parameters<typeof carryOn>[0];
type Row = Turn["answer"];

const admin = {
  from: () => ({
    update: () => ({ eq: async () => ({ error: null }) }),
    insert: async () => ({ error: null }),
  }),
};

const row = (fields: Partial<Row>): Row => ({
  id: "a1",
  chat_id: "c1",
  role: "assistant",
  reply_to: "q1",
  current: true,
  text: "",
  context: null,
  files: [],
  note: null,
  steps: [],
  changes: [],
  thought: null,
  state: "working",
  model: null,
  transcript: [],
  parts: [],
  pending: null,
  created_at: "2026-12-20T15:00:00Z",
  ...fields,
});

const QUICK: RouterModel = { id: "acme/quick-1", name: "Quick 1", maker: "Acme", context: 200_000, price: { in: 1, out: 4 }, efforts: ["medium"], photos: true, files: false };
const SEES: OllamaModel = { name: "qwen3:8b", size: "8B", context: 0, vision: true, thinking: true, remote: false };

const MODELS: Record<"claude" | "chatgpt" | "openrouter" | "ollama" | "plan", ChatModel> = {
  claude: { id: "claude-sonnet-5-5", service: "claude", name: "Sonnet 5.5", about: "" },
  chatgpt: { id: "gpt-5", service: "chatgpt", name: "GPT 5", about: "" },
  openrouter: { id: "acme/quick-1", service: "openrouter", name: "Quick 1", about: "" },
  ollama: { id: "ollama:qwen3:8b", service: "ollama", name: "qwen3:8b", about: "", cant: ["pdfs"] },
  plan: { id: "plan:gpt-5", service: "plan", name: "GPT 5 on your plan", about: "" },
};

function turn(model: ChatModel, history: Row[], answerId: string): Turn {
  const env = {} as Env;
  return {
    env,
    admin: admin as unknown as Turn["admin"],
    ctx: { env, userId: "u1", companyId: "co1", access: null, role: "owner", permissions: [...LEVEL_PERMISSIONS.owner] } as unknown as Turn["ctx"],
    access: { level: "ask", areas: [] },
    readOnly: false,
    model: model as Turn["model"],
    thinking: "standard",
    services: {
      claude: { apiKey: "claude-key" },
      chatgpt: { apiKey: "openai-key", settings: {} },
      openrouter: { apiKey: "or-key", models: [QUICK] }, vercel: null,
      ollama: { url: OLLAMA_CLOUD, apiKey: "ol-key", models: [SEES] },
      preferred: "claude",
      only: null,
      aliases: [],
      plan: { person: { userId: "u1", companyId: "co1" } as never, models: [], model: null, unsupported: [] },
    },
    history,
    answer: row({ id: answerId, reply_to: history.filter((r) => r.role === "user").at(-1)?.id ?? null, model: model.id }),
    emit: () => {},
  };
}

const question = (id: string, text: string) => row({ id, role: "user", reply_to: null, text });
const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({ type: "tool_use", id, name, input });

/** The scripted reply a fetch service gives next, by the host it's sent to. */
function script(host: string, ...bodies: unknown[]) {
  state.replies[host] = [...(state.replies[host] ?? []), ...bodies.map((body) => ({ body }))];
}
const openAiSays = (...output: unknown[][]) => script("api.openai.com", ...output.map((items) => ({ status: "completed", model: "gpt-5", usage: { input_tokens: 100, output_tokens: 10 }, output: items })));
const planSays = openAiSays;
const routerSays = (...messages: unknown[]) =>
  script(
    "openrouter.ai",
    ...messages.map((message) => ({ model: "acme/quick-1", choices: [{ finish_reason: (message as { tool_calls?: unknown[] }).tool_calls ? "tool_calls" : "stop", message }], usage: { prompt_tokens: 100, completion_tokens: 10, cost: 0 } })),
  );
const ollamaSays = (...messages: unknown[]) => script("ollama.com", ...messages.map((message) => ({ message, done_reason: "stop", prompt_eval_count: 100, eval_count: 10, eval_duration: 1e9 })));
const sent = (host: string) => state.fetches.filter((f) => f.url.includes(host)).map((f) => f.input ?? f.messages);

beforeEach(() => {
  state.claudeReplies = [];
  state.claudeRequests = [];
  state.fetches = [];
  state.replies = {};
  state.ran = [];
  vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    state.fetches.push({ url: String(url), ...body });
    const host = ["api.openai.com", "openrouter.ai", "ollama.com"].find((h) => String(url).includes(h))!;
    const next = (state.replies[host] ?? []).shift();
    if (!next) throw new Error(`unscripted fetch to ${url}`);
    // A plan's answer streams: the same response, as the events the wire would carry.
    if (body.stream === true) {
      const response = next.body as { output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }> };
      const events: string[] = [];
      for (const item of response.output ?? []) {
        if (item.type !== "message") continue;
        for (const part of item.content ?? []) if (part.type === "output_text" && part.text) events.push(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: part.text })}`);
      }
      events.push(`data: ${JSON.stringify({ type: "response.completed", response: next.body })}`);
      return new Response(`${events.join("\n\n")}\n\n`, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("a chat with tool calls switched between services and back", () => {
  it("keeps its tool history on every service, and Claude its own thinking when it's back", async () => {
    // Claude answers first: it thinks (a signed block), looks the jobs up, and answers.
    state.claudeReplies = [
      { content: [{ type: "thinking", thinking: "Smith's jobs first.", signature: "sig-1" }, toolUse("t1", "list_jobs", { status: "open" })], stop_reason: "tool_use" },
      { content: [{ type: "text", text: "One job is open: Smith roof repair." }], stop_reason: "end_turn" },
    ];
    const t1 = turn(MODELS.claude, [question("q1", "What's open for Smith?")], "a1");
    await carryOn(t1);
    expect(t1.answer.state).toBe("done");
    // Its pieces: the thinking with its signed block kept whole, the call, what came back, the words.
    expect(t1.answer.parts.map((p) => p.type)).toEqual(["thinking", "tool-call", "tool-result", "text"]);
    expect(t1.answer.parts[0]).toMatchObject({ native: { service: "claude", model: "claude-sonnet-5-5" } });

    // The chat moves to ChatGPT. It's asked with the question and the answer before it as its own
    // items: the call and its result carry over, Claude's thinking never does.
    openAiSays(
      [{ type: "reasoning", id: "rs_1", encrypted_content: "sealed-reasoning", summary: [{ type: "summary_text", text: "Look again." }] }, { type: "function_call", call_id: "fc1", name: "list_jobs", arguments: '{"status":"open"}' }],
      [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Still one open job." }] }],
    );
    const t2 = turn(MODELS.chatgpt, [question("q1", "What's open for Smith?"), t1.answer, question("q2", "And now?")], "a2");
    await carryOn(t2);
    expect(t2.answer.state).toBe("done");
    const input = sent("api.openai.com")[0] as Array<Record<string, unknown>>;
    expect(input.some((item) => item.type === "function_call" && item.call_id === "t1" && item.name === "list_jobs")).toBe(true);
    expect(input.some((item) => item.type === "function_call_output" && item.call_id === "t1")).toBe(true);
    expect(input.some((item) => item.type === "message" && JSON.stringify(item).includes("One job is open: Smith roof repair."))).toBe(true);
    expect(input.filter((item) => item.type === "reasoning")).toEqual([]);
    expect(JSON.stringify(input)).not.toContain("sig-1");

    // Back to Claude. Its own answer goes back exactly as it was — the signed thinking block with
    // it — and the answer ChatGPT wrote carries its tool history over as Claude's own blocks.
    state.claudeReplies = [{ content: [{ type: "text", text: "As I said, one job." }], stop_reason: "end_turn" }];
    const t3 = turn(MODELS.claude, [question("q1", "What's open for Smith?"), t1.answer, question("q2", "And now?"), t2.answer, question("q3", "You're sure?")], "a3");
    await carryOn(t3);
    const messages = state.claudeRequests.at(-1)!.messages as Array<{ role: string; content: unknown }>;
    const firstAnswer = messages.find((m) => m.role === "assistant" && Array.isArray(m.content) && (m.content as Block[]).some((b) => b.type === "tool_use" && b.id === "t1"));
    expect(firstAnswer).toBeTruthy();
    expect(JSON.stringify(firstAnswer)).toContain("sig-1");
    expect(JSON.stringify(firstAnswer)).toContain("Smith's jobs first.");
    // ChatGPT's call is there as a Claude tool_use, its result as the tool_result after it.
    const carried = messages.find((m) => m.role === "assistant" && Array.isArray(m.content) && (m.content as Block[]).some((b) => b.type === "tool_use" && b.id === "fc1"));
    expect(carried).toBeTruthy();
    const result = messages.find((m) => m.role === "user" && Array.isArray(m.content) && (m.content as Block[]).some((b) => b.type === "tool_result" && b.tool_use_id === "fc1"));
    expect(result).toBeTruthy();
    // ChatGPT's sealed reasoning is nowhere: it isn't Claude's, and only the same model and key ever hears it.
    expect(JSON.stringify(messages)).not.toContain("sealed-reasoning");
    expect(JSON.stringify(messages)).toContain("Still one open job.");
  });

  it("keeps a ChatGPT plan answer's sealed reasoning for the plan alone, never the company's key", async () => {
    planSays(
      [{ type: "reasoning", id: "rs_p1", encrypted_content: "sealed-on-plan", summary: [{ type: "summary_text", text: "Look first." }] }, { type: "function_call", call_id: "fp1", name: "list_jobs", arguments: '{"status":"open"}' }],
      [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "One job is open." }] }],
    );
    const t1 = turn(MODELS.plan, [question("q1", "What's open?")], "a1");
    await carryOn(t1);
    expect(t1.answer.state).toBe("done");
    expect(t1.answer.parts.map((p) => p.type)).toEqual(["thinking", "tool-call", "tool-result", "text"]);
    expect(t1.answer.parts[0]).toMatchObject({ native: { service: "plan", model: "plan:gpt-5" } });

    // Asked again on the same plan, its own answer goes back as it was, the sealed reasoning with it.
    planSays([{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Still one." }] }]);
    const t2 = turn(MODELS.plan, [question("q1", "What's open?"), t1.answer, question("q2", "And now?")], "a2");
    await carryOn(t2);
    const again = sent("api.openai.com").at(-1) as Array<Record<string, unknown>>;
    expect(JSON.stringify(again)).toContain("sealed-on-plan");
    expect(again.some((item) => item.type === "function_call" && item.call_id === "fp1")).toBe(true);

    // Moved to the company's own ChatGPT key, the tool history carries over but the sealed reasoning
    // never does: it was the plan's, and the person's sign-in isn't the company's key.
    openAiSays([{ type: "message", role: "assistant", content: [{ type: "output_text", text: "One job, as said." }] }]);
    const before = sent("api.openai.com").length;
    const t3 = turn(MODELS.chatgpt, [question("q1", "What's open?"), t1.answer, question("q2", "And now?")], "a3");
    await carryOn(t3);
    const moved = sent("api.openai.com")[before] as Array<Record<string, unknown>>;
    expect(moved.some((item) => item.type === "function_call" && item.call_id === "fp1")).toBe(true);
    expect(moved.some((item) => item.type === "function_call_output" && item.call_id === "fp1")).toBe(true);
    expect(JSON.stringify(moved)).not.toContain("sealed-on-plan");
    expect(JSON.stringify(moved)).toContain("One job is open.");
  });

  it("carries an OpenRouter answer's tool history to Ollama, and an Ollama answer's to Claude with the ids it can take", async () => {
    routerSays(
      { role: "assistant", content: null, reasoning_details: [{ type: "reasoning.text", text: "Look first." }], tool_calls: [{ id: "call_1", type: "function", function: { name: "list_jobs", arguments: '{"status":"open"}' } }] },
      { role: "assistant", content: "One job is open." },
    );
    const t1 = turn(MODELS.openrouter, [question("q1", "What's open?")], "a1");
    await carryOn(t1);
    expect(t1.answer.parts.map((p) => p.type)).toEqual(["thinking", "tool-call", "tool-result", "text"]);

    // To Ollama: the call has no id to carry (Ollama makes its own), the result goes by the tool's name.
    ollamaSays({ role: "assistant", content: "Still one." });
    const t2 = turn(MODELS.ollama, [question("q1", "What's open?"), t1.answer, question("q2", "And now?")], "a2");
    await carryOn(t2);
    const messages = sent("ollama.com")[0] as Array<Record<string, unknown>>;
    const assistant = messages.find((m) => m.role === "assistant" && Array.isArray(m.tool_calls));
    expect(assistant).toMatchObject({ tool_calls: [{ function: { name: "list_jobs", arguments: { status: "open" } } }] });
    expect(messages.some((m) => m.role === "tool" && m.tool_name === "list_jobs")).toBe(true);
    // Another model's reasoning is never sent.
    expect(JSON.stringify(messages)).not.toContain("reasoning_details");

    // And an Ollama answer to Claude: its made-up ids hold colons, which Claude can't take.
    state.claudeReplies = [{ content: [{ type: "text", text: "Right." }], stop_reason: "end_turn" }];
    const withOllamaAnswer = row({
      id: "a0",
      reply_to: "q0",
      state: "done",
      model: "ollama:qwen3:8b",
      text: "One job is open.",
      transcript: [],
      parts: [
        { type: "tool-call", id: "abc-123:list_jobs", name: "list_jobs", input: { status: "open" } },
        { type: "tool-result", id: "abc-123:list_jobs", name: "list_jobs", ok: true, text: '[{"id":"j1"}]' },
        { type: "text", text: "One job is open." },
      ],
    });
    const t3 = turn(MODELS.claude, [question("q0", "What's open?"), withOllamaAnswer, question("q1", "Sure?")], "a3");
    await carryOn(t3);
    const sent3 = JSON.stringify(state.claudeRequests.at(-1)!.messages);
    expect(sent3).toContain("abc-123_list_jobs");
    expect(sent3).not.toContain("abc-123:list_jobs");
  });

  it("keeps the tool history moving between two OpenRouter models, the reasoning details left with the first", async () => {
    routerSays(
      { role: "assistant", content: null, reasoning_details: [{ type: "reasoning.text", text: "Look first." }], tool_calls: [{ id: "call_1", type: "function", function: { name: "list_jobs", arguments: '{}' } }] },
      { role: "assistant", content: "One job." },
    );
    const t1 = turn(MODELS.openrouter, [question("q1", "What's open?")], "a1");
    await carryOn(t1);
    routerSays({ role: "assistant", content: "Still one." });
    const other = { ...MODELS.openrouter, id: "acme/quick-2" };
    const before = sent("openrouter.ai").length;
    const t2 = turn(other, [question("q1", "What's open?"), t1.answer, question("q2", "And now?")], "a2");
    await carryOn(t2);
    const second = sent("openrouter.ai")[before] as Array<Record<string, unknown>>;
    const carried = second.find((m) => m.role === "assistant" && Array.isArray(m.tool_calls));
    expect(carried).toBeTruthy();
    expect(carried).not.toHaveProperty("reasoning_details");
    expect(second.some((m) => m.role === "tool" && m.tool_call_id === "call_1")).toBe(true);
  });

  it("reads an answer from before the pieces as its words, as it always did", async () => {
    const legacy = row({
      id: "a0",
      reply_to: "q0",
      state: "done",
      model: "claude-sonnet-5-5",
      text: "One job is open.",
      transcript: [{ role: "assistant", content: [{ type: "text", text: "One job is open." }, toolUse("t0", "list_jobs", {})] }, { role: "user", content: [{ type: "tool_result", tool_use_id: "t0", content: "[]" }] }],
      parts: [],
    });
    openAiSays([{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Thanks." }] }]);
    const t = turn(MODELS.chatgpt, [question("q0", "What's open?"), legacy, question("q1", "Thanks")], "a1");
    await carryOn(t);
    const input = sent("api.openai.com")[0] as Array<Record<string, unknown>>;
    // No pieces: it goes back as its words alone, the old way — no tool history invented for it.
    expect(input.some((item) => item.role === "assistant" && JSON.stringify(item).includes("One job is open."))).toBe(true);
    expect(input.filter((item) => item.type === "function_call")).toEqual([]);
  });

  it("keeps the OK'd changes in the pieces in the order they were called", async () => {
    state.claudeReplies = [
      { content: [toolUse("t1", "list_jobs", {}), toolUse("t2", "add_note", { text: "Wants gutters", change_summary: "Add a note" })], stop_reason: "tool_use" },
      { content: [{ type: "text", text: "Done, the note is on." }], stop_reason: "end_turn" },
    ];
    const t1 = turn(MODELS.claude, [question("q1", "Note that Smith wants gutters")], "a1");
    await carryOn(t1);
    expect(t1.answer.state).toBe("waiting");
    const { decide } = await import("../src/services/assistantChat");
    await decide(t1, new Set(["t2"]));
    expect(t1.answer.state).toBe("done");
    // The look-up ran at once and the note after its OK: the pieces carry both results in the calls' order.
    const results = t1.answer.parts.filter((p) => p.type === "tool-result");
    expect(results.map((p) => [p.id, p.ok])).toEqual([
      ["t1", true],
      ["t2", true],
    ]);
    expect(t1.answer.parts.map((p) => p.type)).toEqual(["tool-call", "tool-call", "tool-result", "tool-result", "text"]);
  });

  it("runs a change after its OK with what its card pinned, whatever the model writes", async () => {
    state.claudeReplies = [
      { content: [toolUse("t1", "pinned_note", { text: "Spring push", version: "the-models-own", change_summary: "Add a note" })], stop_reason: "tool_use" },
      { content: [{ type: "text", text: "Done." }], stop_reason: "end_turn" },
    ];
    const t1 = turn(MODELS.claude, [question("q1", "Add the spring note")], "a1");
    await carryOn(t1);
    expect(t1.answer.state).toBe("waiting");
    // The saved call, the one the OK runs, carries the pin.
    expect(t1.answer.pending?.calls[0]?.input).toMatchObject({ text: "Spring push", version: "as-on-the-card" });
    const { decide } = await import("../src/services/assistantChat");
    await decide(t1, new Set(["t1"]));
    expect(state.ran).toEqual([{ tool: "pinned_note", args: { text: "Spring push", version: "as-on-the-card" } }]);
  });

  it("shows no card for a change that can't be pinned, and tells the model why", async () => {
    state.claudeReplies = [
      { content: [toolUse("t1", "unpinnable_note", { text: "Spring push", change_summary: "Add a note" })], stop_reason: "tool_use" },
      { content: [{ type: "text", text: "The piece is gone." }], stop_reason: "end_turn" },
    ];
    const t1 = turn(MODELS.claude, [question("q1", "Add the spring note")], "a1");
    await carryOn(t1);
    expect(t1.answer.state).toBe("done");
    expect(t1.answer.changes).toEqual([]);
    expect(state.ran).toEqual([]);
    const result = t1.answer.parts.find((p) => p.type === "tool-result") as { ok: boolean; text: string } | undefined;
    expect(result).toMatchObject({ ok: false, text: "That piece isn't on the board anymore." });
  });
});
