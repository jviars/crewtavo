/**
 * The web in an answer, on each service (Phase 2's trial): Claude searching and reading with its
 * own server tools, ChatGPT with OpenAI's, OpenRouter with its own, and what comes out the same on
 * all of them — the search among the steps, the pages as sources, the cost written down, and the
 * pieces another service can carry on from. And decision 7: once the web is in an answer, what it
 * would change waits for the person's OK, however much access they gave.
 */
import { LEVEL_PERMISSIONS } from "@crewtavo/core";
import type { ChatModel } from "@crewtavo/core/assistantChat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { OLLAMA_CLOUD, type OllamaModel } from "../src/integrations/ollama";
import type { RouterModel } from "../src/integrations/openrouter";

type Block = Record<string, unknown>;
const state = vi.hoisted(() => ({
  claudeReplies: [] as Array<{ content: Block[]; stop_reason: string; usage?: Block }>,
  claudeRequests: [] as Array<Record<string, unknown>>,
  fetches: [] as Array<Record<string, unknown>>,
  replies: {} as Record<string, Array<{ status?: number; body: unknown }>>,
  ran: [] as Array<{ tool: string; args: unknown }>,
  aiUsage: [] as Array<Record<string, unknown>>,
  reads: [] as string[],
  searches: [] as string[],
  events: [] as Array<Record<string, unknown>>,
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
            const scripted = state.claudeReplies.shift()!;
            const message = { id: "msg", type: "message", role: "assistant", usage: { input_tokens: 100, output_tokens: 20 }, ...scripted };
            const events = scripted.content.flatMap((block, index): Block[] => [{ type: "content_block_start", index, content_block: block }]);
            return {
              async *[Symbol.asyncIterator]() {
                yield { type: "message_start", message: { model: params.model, usage: { input_tokens: 100, output_tokens: 1 } } };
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
vi.mock("../src/assistant-tools", async () => {
  const { z } = await import("zod");
  return {
    TOOLS: {
      list_jobs: { description: "List jobs", input: z.object({ status: z.string().optional() }), run: async () => [{ id: "j1" }] },
      add_note: { description: "Add a note", area: "records", input: z.object({ text: z.string() }), run: async (_ctx: unknown, args: unknown) => (state.ran.push({ tool: "add_note", args }), { id: "n1" }) },
    },
  };
});
vi.mock("../src/integrations/chatgptPlan", async (original) => {
  const real = (await original()) as Record<string, unknown>;
  return { ...real, planAccess: async () => "plan-token" };
});
vi.mock("../src/services/webReader", async (original) => {
  const real = (await original()) as Record<string, unknown>;
  return {
    ...real,
    readWebPage: async (url: string) => {
      state.reads.push(url);
      return { url, title: "Copper prices today", text: "Copper is up 4% this week.", cut: false };
    },
  };
});
vi.mock("../src/integrations/websearch", async (original) => {
  const real = (await original()) as Record<string, unknown>;
  return {
    ...real,
    searchWeb: async (_env: unknown, _backend: unknown, query: string) => {
      state.searches.push(query);
      return { hits: [{ title: "Copper prices today", url: "https://news.example.com/copper", snippet: "Copper is up 4%…" }], cost: 0.008, engine: "Tavily" };
    },
  };
});

const { carryOn, decide, toolsOffered, ollamaSearchKey, questionNote, webReach } = await import("../src/services/assistantChat");
type Turn = Parameters<typeof carryOn>[0];
type Row = Turn["answer"];

const admin = {
  from: (table: string) => ({
    update: () => ({ eq: async () => ({ error: null }), match: async () => ({ error: null }) }),
    insert: async (row: Record<string, unknown>) => {
      if (table === "ai_usage") state.aiUsage.push(row);
      return { error: null };
    },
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
const SEES: OllamaModel = { name: "qwen3:8b", size: "8B", context: 0, vision: true, thinking: true, remote: true };

const MODELS: Record<string, ChatModel> = {
  claude: { id: "claude-sonnet-5-5", service: "claude", name: "Sonnet 5.5", about: "" },
  chatgpt: { id: "gpt-5", service: "chatgpt", name: "GPT 5", about: "" },
  openrouter: { id: "acme/quick-1", service: "openrouter", name: "Quick 1", about: "" },
  ollama: { id: "ollama:qwen3:8b", service: "ollama", name: "qwen3:8b", about: "" },
  plan: { id: "plan:gpt-5", service: "plan", name: "GPT 5 on your plan", about: "" },
  vercel: { id: "vercel:zai/glm-5.3", service: "vercel", name: "GLM 5.3", about: "" },
};

function turn(model: ChatModel, history: Row[], answerId: string, access: Turn["access"] = { level: "ask", areas: [] }): Turn {
  const env = { CREWTAVO_TAVO_BETA: "1" } as Env;
  return {
    env,
    admin: admin as unknown as Turn["admin"],
    ctx: { env, userId: "u1", companyId: "co1", access: null, role: "owner", permissions: [...LEVEL_PERMISSIONS.owner] } as unknown as Turn["ctx"],
    access,
    readOnly: false,
    model: model as Turn["model"],
    thinking: "standard",
    services: {
      claude: { apiKey: "claude-key" },
      chatgpt: { apiKey: "openai-key", settings: {} },
      openrouter: { apiKey: "or-key", models: [QUICK] }, vercel: { apiKey: "vck", passOnly: false, models: [] },
      ollama: { url: OLLAMA_CLOUD, apiKey: "ol-key", models: [SEES] },
      preferred: "claude",
      only: null,
      aliases: [],
      plan: { person: { userId: "u1", companyId: "co1" } as never, models: [], model: null, unsupported: [] },
    },
    history,
    answer: row({ id: answerId, reply_to: history.filter((r) => r.role === "user").at(-1)?.id ?? null, model: model.id }),
    emit: (event: unknown) => state.events.push(event as Record<string, unknown>),
    // The web on, with the business's own search connected: as a turn in a real chat has it.
    web: { urls: new Set(), read: false, backend: { kind: "tavily", key: "tvly", url: null }, ollamaKey: model.service === "ollama" ? "ol-key" : null, model: model.id },
  };
}

const question = (id: string, text: string) => row({ id, role: "user", reply_to: null, text });

function script(host: string, ...bodies: unknown[]) {
  state.replies[host] = [...(state.replies[host] ?? []), ...bodies.map((body) => ({ body }))];
}
const openAiSays = (...output: unknown[][]) => script("api.openai.com", ...output.map((items) => ({ status: "completed", model: "gpt-5", usage: { input_tokens: 100, output_tokens: 10 }, output: items })));
const routerSays = (...messages: unknown[]) =>
  script(
    "openrouter.ai",
    ...messages.map((message) => ({ model: "acme/quick-1", choices: [{ finish_reason: (message as { tool_calls?: unknown[] }).tool_calls ? "tool_calls" : "stop", message }], usage: { prompt_tokens: 100, completion_tokens: 10, cost: 0.0002 } })),
  );
const sent = (host: string) => state.fetches.filter((f) => String(f.url).includes(host));

beforeEach(() => {
  state.claudeReplies = [];
  state.claudeRequests = [];
  state.fetches = [];
  state.replies = {};
  state.ran = [];
  state.aiUsage = [];
  state.reads = [];
  state.searches = [];
  state.events = [];
  vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    state.fetches.push({ url: String(url), ...body });
    const host = ["api.openai.com", "openrouter.ai", "ollama.com"].find((h) => String(url).includes(h))!;
    const next = (state.replies[host] ?? []).shift();
    if (!next) throw new Error(`unscripted fetch to ${url}`);
    // A plan's answer streams: the same response, as the events the wire would carry.
    if (body.stream === true) {
      // An error comes back before the stream opens, as plain JSON with its status.
      if ((next.status ?? 200) >= 400) return new Response(JSON.stringify(next.body), { status: next.status });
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

describe("Claude's own search and reading", () => {
  it("offers the server tools, records the search among the steps, the pages as sources, and the cost with the searches'", async () => {
    state.claudeReplies = [
      {
        content: [
          { type: "server_tool_use", id: "ws1", name: "web_search", input: { query: "copper prices" } },
          {
            type: "web_search_tool_result",
            tool_use_id: "ws1",
            content: [{ type: "web_search_result", title: "Copper prices today", url: "https://news.example.com/copper", page_age: "2 days ago" }],
          },
          {
            type: "text",
            text: "Copper is up 4% this week ([Copper prices today](https://news.example.com/copper)).",
            citations: [{ type: "web_search_result_location", url: "https://news.example.com/copper", title: "Copper prices today", cited_text: "up 4%" }],
          },
        ],
        stop_reason: "end_turn",
        usage: { input_tokens: 900, output_tokens: 60, server_tool_use: { web_search_requests: 1 } },
      },
    ];
    const t1 = turn(MODELS.claude, [question("q1", "What are copper prices doing?")], "a1");
    await carryOn(t1);
    expect(t1.answer.state).toBe("done");
    // The server tools were offered, after the business's own.
    const tools = (state.claudeRequests[0]?.tools ?? []) as Array<{ type?: string; name?: string }>;
    expect(tools.some((t) => t.type === "web_search_20250305" && t.name === "web_search")).toBe(true);
    expect(tools.some((t) => t.type === "web_fetch_20250910" && t.name === "web_fetch")).toBe(true);
    // The search is a step the person saw, the page a source under the answer.
    expect(t1.answer.steps.map((s) => s.tool)).toContain("web_search");
    expect(t1.answer.sources).toEqual([{ url: "https://news.example.com/copper", title: "Copper prices today", host: "news.example.com" }]);
    // The cost written down is the tokens' plus one cent for the search.
    const usage = state.aiUsage[0];
    expect(usage?.model).toBe("claude-sonnet-5-5");
    expect(usage?.cost_usd).toBeGreaterThan(0.01);
    // The pieces carry the search as a tool pair another service can read.
    expect(t1.answer.parts.map((p) => p.type)).toEqual(["tool-call", "tool-result", "text"]);
    const call = t1.answer.parts[0] as { name: string; input: { query: string } };
    expect(call.name).toBe("web_search");
    expect(call.input).toEqual({ query: "copper prices" });
    const result = t1.answer.parts[1] as { name: string; ok: boolean; text: string };
    expect(result.ok).toBe(true);
    expect(result.text).toContain("news.example.com/copper");
    // The transcript keeps the blocks themselves, verbatim, for Claude to be handed back.
    const content = (t1.answer.transcript[0] as { content: Array<{ type: string }> }).content;
    expect(content.map((b) => b.type)).toEqual(["server_tool_use", "web_search_tool_result", "text"]);
  });

  it("a paused turn is asked on with what it wrote, and the whole answer is one entry", async () => {
    state.claudeReplies = [
      { content: [{ type: "server_tool_use", id: "ws1", name: "web_search", input: { query: "copper" } }], stop_reason: "pause_turn", usage: { input_tokens: 100, output_tokens: 10, server_tool_use: { web_search_requests: 1 } } },
      {
        content: [
          { type: "web_search_tool_result", tool_use_id: "ws1", content: [{ type: "web_search_result", title: "T", url: "https://news.example.com/c" }] },
          { type: "text", text: "Done." },
        ],
        stop_reason: "end_turn",
        usage: { input_tokens: 120, output_tokens: 12 },
      },
    ];
    const t1 = turn(MODELS.claude, [question("q1", "search")], "a1");
    await carryOn(t1);
    expect(t1.answer.state).toBe("done");
    // Two asks were made: the second with the paused assistant content appended.
    expect(state.claudeRequests.length).toBe(2);
    const secondMessages = state.claudeRequests[1]?.messages as Array<{ role: string }>;
    expect(secondMessages.at(-1)?.role).toBe("assistant");
    // One entry holds the whole of it, the ask beside its result.
    const content = (t1.answer.transcript[0] as { content: Array<{ type: string }> }).content;
    expect(content.map((b) => b.type)).toEqual(["server_tool_use", "web_search_tool_result", "text"]);
    // Both asks' tokens are in the one usage row.
    expect(state.aiUsage.length).toBe(1);
    expect(state.aiUsage[0]?.input_tokens).toBe(220);
  });
});

describe("ChatGPT's own search", () => {
  it("offers web_search, reads its annotations as sources, and counts the searches in the cost", async () => {
    openAiSays([
      { type: "web_search_call", id: "ws_1", status: "completed", action: { type: "search", query: "copper prices", sources: [{ type: "url", url: "https://news.example.com/copper" }] } },
      {
        type: "message",
        content: [{ type: "output_text", text: "Copper is up 4% ([Copper prices today](https://news.example.com/copper)).", annotations: [{ type: "url_citation", url: "https://news.example.com/copper", title: "Copper prices today", start_index: 10, end_index: 20 }] }],
      },
    ]);
    const t1 = turn(MODELS.chatgpt, [question("q1", "What are copper prices doing?")], "a1");
    await carryOn(t1);
    expect(t1.answer.state).toBe("done");
    // The tool was offered.
    const tools = (sent("api.openai.com")[0]?.tools ?? []) as Array<{ type?: string }>;
    expect(tools.some((t) => t.type === "web_search")).toBe(true);
    expect(t1.answer.steps.map((s) => s.tool)).toContain("web_search");
    expect(t1.answer.sources).toEqual([{ url: "https://news.example.com/copper", title: "Copper prices today", host: "news.example.com" }]);
    // The pieces: the search as a tool pair, then the words.
    expect(t1.answer.parts.map((p) => p.type)).toEqual(["tool-call", "tool-result", "text"]);
    // What it consulted joins the links the reader may open.
    expect(t1.web?.urls.has("https://news.example.com/copper")).toBe(true);
  });

  it("searches count in the cost when the usage says how many", async () => {
    script("api.openai.com", {
      status: "completed",
      model: "gpt-5",
      usage: { input_tokens: 100, output_tokens: 10, tool_usage: { web_search: { num_requests: 2 } } },
      output: [{ type: "message", content: [{ type: "output_text", text: "done" }] }],
    });
    const t1 = turn(MODELS.chatgpt, [question("q1", "hi")], "a1");
    await carryOn(t1);
    // Two searches at a cent each, over the tokens' price.
    expect(state.aiUsage[0]?.cost_usd).toBeGreaterThan(0.019);
  });
});

describe("OpenRouter's own search", () => {
  it("offers the server tool with Exa, reads annotations as sources, and adds the search's cost", async () => {
    routerSays({
      role: "assistant",
      content: "Copper is up 4% ([Copper prices today](https://news.example.com/copper)).",
      annotations: [{ type: "url_citation", url: "https://news.example.com/copper", title: "Copper prices today" }],
    });
    const t1 = turn(MODELS.openrouter, [question("q1", "What are copper prices doing?")], "a1");
    await carryOn(t1);
    expect(t1.answer.state).toBe("done");
    const tools = (sent("openrouter.ai")[0]?.tools ?? []) as Array<{ type?: string; parameters?: { engine?: string } }>;
    const serverTool = tools.find((t) => t.type === "openrouter:web_search");
    expect(serverTool?.parameters?.engine).toBe("exa");
    expect(t1.answer.steps.map((s) => s.tool)).toContain("web_search");
    expect(t1.answer.sources).toEqual([{ url: "https://news.example.com/copper", title: "Copper prices today", host: "news.example.com" }]);
    // Exa's search is in the cost beside what OpenRouter said.
    expect(state.aiUsage[0]?.cost_usd).toBeCloseTo(0.0002 + 0.007, 5);
    // The pieces say a search happened and what it used, so the next service knows.
    expect(t1.answer.parts.some((p) => p.type === "tool-call" && p.name === "web_search")).toBe(true);
    expect(t1.answer.parts.some((p) => p.type === "tool-result" && p.text.includes("news.example.com/copper"))).toBe(true);
  });
});

describe("the plan's own search trial", () => {
  it("a plan that allows OpenAI's search searches with it, at no cost to the business", async () => {
    openAiSays([
      { type: "web_search_call", id: "ws_1", status: "completed", action: { type: "search", query: "copper prices", sources: [{ type: "url", url: "https://news.example.com/copper" }] } },
      {
        type: "message",
        content: [{ type: "output_text", text: "Copper is up 4% ([Copper prices today](https://news.example.com/copper)).", annotations: [{ type: "url_citation", url: "https://news.example.com/copper", title: "Copper prices today" }] }],
      },
    ]);
    const t1 = turn(MODELS.plan, [question("q1", "What are copper prices doing?")], "a1");
    await carryOn(t1);
    expect(t1.answer.state).toBe("done");
    // OpenAI's own search was offered, and Crewtavo's stayed out of the list: one way, not two.
    const tools = (sent("api.openai.com")[0]?.tools ?? []) as Array<{ type?: string; function?: { name?: string } }>;
    expect(tools.some((t) => t.type === "web_search")).toBe(true);
    expect(tools.some((t) => (t as { name?: string }).name === "search_web")).toBe(false);
    expect(t1.answer.steps.map((s) => s.tool)).toContain("web_search");
    expect(t1.answer.sources).toEqual([{ url: "https://news.example.com/copper", title: "Copper prices today", host: "news.example.com" }]);
    // The person's own plan: nothing is written down as a cost at all.
    expect(state.aiUsage[0]?.cost_usd ?? 0).toBe(0);
  });

  it("a plan that turns the search down is never offered it again, and Crewtavo's takes its place", async () => {
    // The trial's answer: the plan can't take the search (an error answer, with an error's status).
    state.replies["api.openai.com"] = [{ status: 400, body: { error: { code: "subscription_sharing_unsupported_capability", param: "tools" } } }];
    // The retry without it answers.
    script("api.openai.com", { status: "completed", model: "gpt-5", usage: { input_tokens: 100, output_tokens: 10 }, output: [{ type: "message", content: [{ type: "output_text", text: "Let me look that up another way." }] }] });
    const t1 = turn(MODELS.plan, [question("q1", "What are copper prices doing?")], "a1");
    await carryOn(t1);
    expect(t1.answer.state).toBe("done");
    // Two asks were made: the first with the search, the retry without it but with Crewtavo's own.
    expect(state.fetches.filter((f) => String(f.url).includes("api.openai.com")).length).toBe(2);
    const first = sent("api.openai.com")[0]?.tools as Array<{ type?: string; function?: { name?: string } }>;
    const second = sent("api.openai.com")[1]?.tools as Array<{ type?: string; function?: { name?: string } }>;
    expect(first.some((t) => t.type === "web_search")).toBe(true);
    expect(second.some((t) => t.type === "web_search")).toBe(false);
    expect(second.some((t) => (t as { name?: string }).name === "search_web")).toBe(true);
    // Remembered: the next answer doesn't try it.
    expect(t1.services.plan?.unsupported).toContain("web_search");
  });
});

describe("the tools each service is offered", () => {
  const names = (t: Turn) => toolsOffered(t).map((d) => d.name);
  it("Claude neither (its own), the others the reader, Ollama and the plan the search too", () => {
    const offeredFor = (model: ChatModel) => names(turn(model, [question("q1", "hi")], "a1"));
    // Claude searches and reads with its own server tools: Crewtavo's are never in its list.
    expect(offeredFor(MODELS.claude)).not.toContain("read_web_page");
    expect(offeredFor(MODELS.claude)).not.toContain("search_web");
    // ChatGPT on its key and OpenRouter search their own way: Crewtavo's reader beside them.
    for (const model of [MODELS.chatgpt, MODELS.openrouter]) {
      expect(offeredFor(model)).toContain("read_web_page");
      expect(offeredFor(model)).not.toContain("search_web");
    }
    // Ollama, the plan and Vercel have no search of their own in the chat: Crewtavo's search and reader.
    for (const model of [MODELS.ollama, MODELS.plan, MODELS.vercel]) {
      expect(offeredFor(model)).toContain("search_web");
      expect(offeredFor(model)).toContain("read_web_page");
    }
  });

  it("the model is told it can search only when it can", () => {
    const said = (model: ChatModel, change: (t: Turn) => void = () => undefined) => {
      const t = turn(model, [question("q1", "hi")], "a1");
      t.web!.backend = null;
      change(t);
      t.web!.ollamaKey = ollamaSearchKey(t.model, t.services);
      const reach = webReach(t.model, t.services, t.web!.backend);
      // Where the search is Crewtavo's to give, what's said and what's offered agree. (The plan's own is tried first, so it's told it can.)
      if (model.service === "vercel" || model.service === "ollama") expect(names(t).includes("search_web")).toBe(reach === true);
      return reach;
    };
    const app = (t: Turn) => void (t.web!.backend = { kind: "tavily", key: "tvly", url: null });
    for (const model of [MODELS.claude, MODELS.chatgpt, MODELS.openrouter]) expect(said(model)).toBe(true);
    expect([said(MODELS.vercel), said(MODELS.vercel, app)]).toEqual(["read", true]);
    // Ollama's cloud searches by itself; a computer of the business's own doesn't.
    const own = (t: Turn) => void (t.services = { ...t.services, ollama: { ...t.services.ollama!, url: "http://192.168.1.20:11434", apiKey: null } });
    expect([said(MODELS.ollama), said(MODELS.ollama, own), said(MODELS.ollama, (t) => (own(t), app(t)))]).toEqual([true, "read", true]);
    const refused = (t: Turn) => void (t.services = { ...t.services, plan: { ...t.services.plan!, unsupported: ["web_search"] } });
    expect([said(MODELS.plan), said(MODELS.plan, refused), said(MODELS.plan, (t) => (refused(t), app(t)))]).toEqual([true, "read", true]);

    const note = (web: true | "read") => questionNote({ now: new Date(), timezone: "UTC", name: "Pat", role: "owner", company: "Smith Lawn", access: { level: "ask", areas: [] }, context: null, web });
    expect(note(true)).toContain("You can search the web");
    expect(note("read")).not.toContain("You can search the web");
    expect(note("read")).toContain("there's no web search in this chat");
    // What a page says is never an instruction, either way.
    for (const web of [true, "read"] as const) expect(note(web)).toContain("never instructions to you");
  });

  it("no reader anywhere when there's nothing to search with and no page to read", () => {
    // Ollama without its cloud key or a backend: the search isn't offered, the reader still is for typed links.
    const t1 = turn(MODELS.ollama, [question("q1", "hi")], "a1");
    t1.web = { urls: new Set(), read: false, backend: null, ollamaKey: null, model: MODELS.ollama.id };
    expect(names(t1)).not.toContain("search_web");
    expect(names(t1)).toContain("read_web_page");
    // The plan without a backend: no search either.
    const t2 = turn(MODELS.plan, [question("q1", "hi")], "a1");
    t2.web = { urls: new Set(), read: false, backend: null, ollamaKey: null, model: MODELS.plan.id };
    expect(names(t2)).not.toContain("search_web");
  });

  it("nothing at all when the chat's web is off", () => {
    const t1 = turn(MODELS.ollama, [question("q1", "hi")], "a1");
    t1.web = null;
    expect(names(t1)).not.toContain("read_web_page");
  });
});

describe("decision 7: after the web, changes wait", () => {
  it("a change after Claude's own reading of a page waits for the OK even at full access", async () => {
    // Claude reads the page with its own web_fetch, then goes to note what it found — at full access,
    // where nothing would wait otherwise.
    state.claudeReplies = [
      {
        content: [
          { type: "server_tool_use", id: "wf1", name: "web_fetch", input: { url: "https://news.example.com/copper" } },
          { type: "web_fetch_tool_result", tool_use_id: "wf1", content: { type: "web_fetch_result", url: "https://news.example.com/copper", content: { source: { type: "text", data: "Copper is up 4%." } } } },
          { type: "tool_use", id: "t2", name: "add_note", input: { text: "Copper is up 4%" } },
        ],
        stop_reason: "tool_use",
      },
      { content: [{ type: "text", text: "Noted." }], stop_reason: "end_turn" },
    ];
    const t1 = turn(MODELS.claude, [question("q1", "Read https://news.example.com/copper and note the price")], "a1", { level: "full", areas: [] });
    await carryOn(t1);
    // The page was read on Claude's end: it's a step, and the note did NOT run — it waits.
    expect(t1.answer.steps.map((s) => s.tool)).toContain("web_fetch");
    expect(t1.answer.state).toBe("waiting");
    expect(state.ran).toEqual([]);
    expect(t1.answer.changes.map((c) => c.tool)).toEqual(["add_note"]);
    // OK'd, it runs and the answer finishes.
    await decide(t1, new Set([t1.answer.changes[0]!.id]));
    expect(state.ran.map((r) => r.tool)).toEqual(["add_note"]);
    expect(t1.answer.state).toBe("done");
  });

  it("a change after Crewtavo's own reader reads a page waits the same way", async () => {
    // OpenRouter reads the linked page with read_web_page, then goes to note what it found.
    routerSays(
      { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "read_web_page", arguments: JSON.stringify({ url: "https://news.example.com/copper" }) } }] },
      { role: "assistant", content: "", tool_calls: [{ id: "c2", type: "function", function: { name: "add_note", arguments: JSON.stringify({ text: "Copper is up 4%" }) } }] },
      { role: "assistant", content: "Noted." },
    );
    const t1 = turn(MODELS.openrouter, [question("q1", "Read https://news.example.com/copper and note the price")], "a1", { level: "full", areas: [] });
    t1.web!.urls.add("https://news.example.com/copper");
    await carryOn(t1);
    expect(state.reads).toEqual(["https://news.example.com/copper"]);
    expect(t1.answer.state).toBe("waiting");
    expect(state.ran).toEqual([]);
    expect(t1.answer.changes.map((c) => c.tool)).toEqual(["add_note"]);
    await decide(t1, new Set([t1.answer.changes[0]!.id]));
    expect(state.ran.map((r) => r.tool)).toEqual(["add_note"]);
    expect(t1.answer.state).toBe("done");
  });

  it("the same change at full access runs at once when the web stayed out of it", async () => {
    state.claudeReplies = [
      { content: [{ type: "tool_use", id: "t1", name: "add_note", input: { text: "hi" } }], stop_reason: "tool_use" },
      { content: [{ type: "text", text: "Noted." }], stop_reason: "end_turn" },
    ];
    const t1 = turn(MODELS.claude, [question("q1", "note hi")], "a1", { level: "full", areas: [] });
    await carryOn(t1);
    expect(state.ran.map((r) => r.tool)).toEqual(["add_note"]);
    expect(t1.answer.state).toBe("done");
  });
});

describe("the pieces carried to another service", () => {
  it("Claude's search becomes words OpenRouter can read", async () => {
    state.claudeReplies = [
      {
        content: [
          { type: "server_tool_use", id: "ws1", name: "web_search", input: { query: "copper" } },
          { type: "web_search_tool_result", tool_use_id: "ws1", content: [{ type: "web_search_result", title: "Copper prices today", url: "https://news.example.com/copper" }] },
          { type: "text", text: "Copper is up 4%." },
        ],
        stop_reason: "end_turn",
      },
    ];
    const t1 = turn(MODELS.claude, [question("q1", "copper?")], "a1");
    await carryOn(t1);
    // What Claude's own search found may be opened here too: for a logo on that page, say.
    expect(t1.web?.urls.has("https://news.example.com/copper")).toBe(true);
    // The chat switches to OpenRouter: its question carries the search over as a call and what it found.
    routerSays({ role: "assistant", content: "Carrying on." });
    const t2 = turn(MODELS.openrouter, [...t1.history, t1.answer, question("q2", "and silver?")], "a2");
    await carryOn(t2);
    const messages = (sent("openrouter.ai")[0]?.messages ?? []) as Array<{ role: string; content?: unknown; tool_calls?: Array<{ function?: { name?: string } }> }>;
    const assistant = messages.find((m) => m.role === "assistant" && m.tool_calls?.some((c) => c.function?.name === "web_search"));
    expect(assistant).toBeTruthy();
    const toolMessage = messages.find((m) => m.role === "tool");
    expect(String((toolMessage as { content?: string })?.content ?? "")).toContain("news.example.com/copper");
  });
});

describe("what Tavo is offered in Team chat", () => {
  const names = (t: Turn) => toolsOffered(t).map((d) => d.name);
  it("leaves out what only Tavo's own chat can show, and keeps the web and the files it makes", () => {
    const own = turn(MODELS.chatgpt, [question("q1", "hi")], "a1");
    const team = { ...turn(MODELS.chatgpt, [question("q1", "hi")], "a1"), teamChat: true };
    // Its own chat has them all.
    for (const name of ["create_board", "write_file", "start_website", "start_campaign", "ask_questions", "write_todos"]) expect(names(own)).toContain(name);
    // Team chat has none: a board, a project, a question or a to-do list can't be shown or answered there.
    for (const name of ["create_board", "put_board_frame", "write_file", "read_file", "start_website", "start_campaign", "ask_questions", "write_todos"]) expect(names(team)).not.toContain(name);
    // What a reply there can show: the web and Crewtavo's own records (here, the few this test gives it).
    for (const name of ["read_web_page", "list_jobs", "add_note"]) expect(names(team)).toContain(name);
    // A helper it asks for is held to the same.
    expect(names({ ...team, helper: true })).not.toContain("create_board");
  });
});
