/**
 * Claude with most of Tavo's tools held back (the Tavo beta): only the most-used are in front of it,
 * and it searches for the rest. These check what an ask carries, that a chat written before this (or
 * by another AI service) and one whose tools have narrowed are both still accepted, that a search
 * shows nowhere, and that an ask Claude turns down goes once more the old way. The tools are the
 * real ones; Claude is scripted.
 */
import { LEVEL_PERMISSIONS } from "@crewtavo/core";
import type { ChatEvent } from "@crewtavo/core/assistantChat";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { memoryClient, memoryDb } from "./fixtures/memoryDb";

type Block = Record<string, unknown>;
const state = vi.hoisted(() => ({
  replies: [] as Array<{ content: Block[]; stop_reason: string } | { refuse: number }>,
  requests: [] as Array<Record<string, any>>,
  reported: [] as unknown[],
}));
vi.mock("@anthropic-ai/sdk", async (original) => {
  const real = (await original()) as { default: (new (o: unknown) => object) & { APIError: { generate: (status: number, body: unknown, message: string | undefined, headers: Headers) => Error } } };
  class Scripted extends real.default {
    constructor(options: unknown) {
      super(options);
      (this as unknown as { beta: unknown }).beta = {
        messages: {
          stream: (params: Record<string, unknown>) => {
            state.requests.push(structuredClone(params));
            const reply = state.replies.shift()!;
            if ("refuse" in reply) {
              const refused = real.default.APIError.generate(reply.refuse, { type: "error", error: { type: "invalid_request_error", message: "Tool reference 'gone_tool' not found in available tools" } }, undefined, new Headers());
              return {
                // eslint-disable-next-line require-yield
                async *[Symbol.asyncIterator]() {
                  throw refused;
                },
                finalMessage: async () => {
                  throw refused;
                },
              };
            }
            const message = { id: "msg", type: "message", role: "assistant", model: params.model, usage: { input_tokens: 900, output_tokens: 20 }, ...reply };
            return {
              async *[Symbol.asyncIterator]() {
                yield { type: "message_start", message: { model: params.model, usage: { input_tokens: 900, output_tokens: 1 } } };
                for (const [index, block] of message.content.entries()) {
                  yield { type: "content_block_start", index, content_block: block.type === "text" ? { type: "text", text: "" } : block };
                  if (block.type === "text") yield { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } };
                }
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
vi.mock("../src/lib/monitoring", async (original) => ({ ...(await original<typeof import("../src/lib/monitoring")>()), reportError: (error: unknown) => void state.reported.push(error) }));

const { carryOn, claudeAsk, CLAUDE_LOADED_TOOLS, promptPrefixChars, systemFor, toolsOffered } = await import("../src/services/assistantChat");
type Turn = Parameters<typeof carryOn>[0];
type Row = Turn["answer"];

const admin = {
  from: () => ({
    select: () => {
      const chain: Record<string, unknown> = { eq: () => chain, maybeSingle: async () => ({ data: null, error: null }), then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve) };
      return chain;
    },
    update: (fields: Record<string, unknown>) => {
      let selected = false;
      const chain: Record<string, unknown> = { eq: () => chain, in: () => chain, select: () => ((selected = true), chain), then: (resolve: (value: unknown) => unknown) => Promise.resolve({ ...(selected ? { data: [fields] } : {}), error: null }).then(resolve) };
      return chain;
    },
    insert: async () => ({ error: null }),
  }),
};
const row = (fields: Partial<Row>): Row => ({ id: "a1", chat_id: "c1", role: "assistant", reply_to: "q1", current: true, text: "", files: [], context: null, note: null, steps: [], changes: [], thought: null, state: "working", model: "claude-sonnet-5-5", transcript: [], parts: [], pending: null, created_at: "2026-12-21T15:00:00Z", ...fields });

/** An owner's turn in their own chat with Tavo, memory on: every tool there is. */
function turn(beta: boolean, events: ChatEvent[] = []): Turn {
  const env = (beta ? { CREWTAVO_TAVO_BETA: "1" } : {}) as Env;
  return {
    env,
    admin: admin as unknown as Turn["admin"],
    ctx: { env, userId: "u1", companyId: "co1", access: null, role: "owner", permissions: [...LEVEL_PERMISSIONS.owner], chatMemory: { chatId: "c1" } } as unknown as Turn["ctx"],
    access: { level: "full", areas: [] },
    readOnly: false,
    model: { id: "claude-sonnet-5-5", service: "claude", name: "Sonnet 5.5", about: "" },
    thinking: "standard",
    services: { claude: { apiKey: "key" }, chatgpt: null, openrouter: null, vercel: null, preferred: "claude", ollama: null, only: null, aliases: [], plan: null },
    history: [row({ id: "q1", role: "user", reply_to: null, text: "Who owes us money?", note: "It's Monday." })],
    answer: row({}),
    emit: (event) => events.push(event),
  };
}

const asked = [{ role: "user", content: "Make a job for the Ruiz driveway." }];
const search = (id: string, query: string, found: string[]): Block[] => [
  { type: "server_tool_use", id, name: "tool_search_tool_bm25", input: { query } },
  { type: "tool_search_tool_result", tool_use_id: id, content: { type: "tool_search_tool_search_result", tool_references: found.map((tool_name) => ({ type: "tool_reference", tool_name })) } },
];
const named = (tools: Array<Record<string, any>>) => tools.filter((tool) => !tool.type);
const heldBack = (tools: Array<Record<string, any>>) => named(tools).filter((tool) => tool.defer_loading === true).map((tool) => tool.name as string);

beforeEach(() => {
  state.replies = [];
  state.requests = [];
  state.reported = [];
});

describe("what an ask to Claude carries, with the Tavo beta on", () => {
  it("declares every tool the person is offered, holding back all but the most-used", () => {
    const t = turn(true);
    const offered = toolsOffered(t).map((d) => d.name);
    const ask = claudeAsk(t, asked);
    const tools = ask.tools as unknown as Array<Record<string, any>>;
    expect(ask.held).toBe(true);
    // The search tool first and never held back; every definition still there, in the order it had.
    expect(tools[0]).toEqual({ type: "tool_search_tool_bm25_20251119", name: "tool_search_tool_bm25" });
    expect(named(tools).map((tool) => tool.name)).toEqual(offered);
    expect(heldBack(tools)).toEqual(offered.filter((name) => !CLAUDE_LOADED_TOOLS.has(name)));
    expect(heldBack(tools).length).toBeGreaterThan(150);
    // Claude refuses a cache mark on a held-back tool, and an ask with every tool held back.
    expect(tools.some((tool) => "cache_control" in tool)).toBe(false);
    expect(named(tools).some((tool) => !tool.defer_loading)).toBe(true);
    // What it reads before it searches is a small part of what it was sent before.
    const read = JSON.stringify(named(tools).filter((tool) => !tool.defer_loading)).length;
    expect(read).toBeLessThan(JSON.stringify(named(tools)).length * 0.15);
    expect(ask.messages).toBe(asked);
  });

  it("tells Claude the name of every tool it doesn't hold, and how to load one", () => {
    const t = turn(true);
    const ask = claudeAsk(t, asked);
    expect(ask.system.startsWith(systemFor(t))).toBe(true);
    const note = ask.system.slice(systemFor(t).length);
    expect(note).toContain("tool_search_tool_bm25");
    for (const name of heldBack(ask.tools as unknown as Array<Record<string, any>>)) expect(note, name).toContain(name);
    expect(note).not.toContain("search_clients");
    // The names are a few thousand characters, not the 200,000 the definitions are.
    expect(note.length).toBeLessThan(6_000);
  });

  it("names only real tools as always loaded, so a renamed one can't drop out unseen", () => {
    // As a check of ongoing work, the one place finish_check is offered.
    const t = turn(true);
    t.ctx.chatCheck = { promptId: "p1", chatId: "c1", unattended: true };
    t.ctx.chatOngoing = { bot: "b1" };
    const offered = new Set(toolsOffered(t).map((d) => d.name));
    expect([...CLAUDE_LOADED_TOOLS].filter((name) => !offered.has(name))).toEqual([]);
  });

  it("keeps Claude's own web tools last and loaded when the web is on", () => {
    const t = turn(true);
    t.web = { read: false, urls: new Set() } as unknown as Turn["web"];
    const tools = claudeAsk(t, asked).tools as unknown as Array<Record<string, any>>;
    expect(tools.slice(-2).map((tool) => tool.name)).toEqual(["web_search", "web_fetch"]);
    expect(tools.slice(-2).some((tool) => "defer_loading" in tool)).toBe(false);
  });

  it("counts only what Claude reads when judging how full the window is", () => {
    const held = turn(true);
    const whole = turn(true);
    whole.toolsWhole = true;
    expect(promptPrefixChars(held)).toBeLessThan(promptPrefixChars(whole) / 3);
    // A held-back tool the chat has called is in the conversation by now, and counted.
    const called = turn(true);
    called.answer.parts = [{ type: "tool-call", id: "t1", name: "create_job", input: {} }];
    const job = toolsOffered(called).find((d) => d.name === "create_job")!;
    expect(promptPrefixChars(called) - promptPrefixChars(held)).toBe(JSON.stringify(job).length);
  });
});

describe("with the beta off, or too few tools to hold back", () => {
  it("sends every tool whole and the instructions alone, as it always has", () => {
    const t = turn(false);
    const ask = claudeAsk(t, asked);
    const tools = ask.tools as unknown as Array<Record<string, any>>;
    expect(ask.held).toBe(false);
    expect(tools.map((tool) => tool.name)).toEqual(toolsOffered(t).map((d) => d.name));
    expect(tools.some((tool) => "defer_loading" in tool || tool.type)).toBe(false);
    expect(ask.system).toBe(systemFor(t));
    expect(ask.messages).toBe(asked);
  });

  it("holds nothing back for someone offered few tools beyond the loaded ones", () => {
    const t = turn(true);
    // A helper in plan mode in Team chat is offered the least there is.
    const few = toolsOffered(t).filter((d) => CLAUDE_LOADED_TOOLS.has(d.name)).length;
    expect(few).toBeGreaterThan(10);
    t.ctx = { ...t.ctx, role: "field", permissions: [] } as unknown as Turn["ctx"];
    t.helper = true;
    t.teamChat = true;
    const offered = toolsOffered(t);
    const ask = claudeAsk(t, asked);
    expect(ask.held).toBe(offered.filter((d) => !CLAUDE_LOADED_TOOLS.has(d.name)).length >= 20);
    if (!ask.held) expect((ask.tools as unknown as Array<Record<string, any>>).some((tool) => tool.type || tool.defer_loading)).toBe(false);
  });

  it("takes Claude's searches out of a chat that has them, since there is no search tool for them to belong to", () => {
    const history = [
      ...asked,
      { role: "assistant", content: [{ type: "text", text: "Let me find that." }, ...search("srvtoolu_1", "create job", ["create_job"]), { type: "tool_use", id: "toolu_1", name: "create_job", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "Made." }] },
      { role: "assistant", content: search("srvtoolu_2", "nothing", []) },
    ];
    const before = structuredClone(history);
    const ask = claudeAsk(turn(false), history);
    const sent = JSON.stringify(ask.messages);
    expect(sent).not.toContain("tool_search");
    expect(sent).not.toContain("tool_reference");
    // Its call and the result stay; an entry that was only a search still says something.
    expect((ask.messages[1] as { content: Block[] }).content.map((b) => b.type)).toEqual(["text", "tool_use"]);
    expect((ask.messages[3] as { content: Block[] }).content).toEqual([{ type: "text", text: "(Looked for a tool.)" }]);
    expect(history).toEqual(before);
  });
});

describe("a chat written before tools were held back, or by another AI service", () => {
  it("keeps a tool loaded that the chat already calls without a search having found it", () => {
    const history = [...asked, { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "create_job", input: {} }] }, { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "Made." }] }];
    const tools = claudeAsk(turn(true), history).tools as unknown as Array<Record<string, any>>;
    expect(heldBack(tools)).not.toContain("create_job");
    expect(heldBack(tools)).toContain("update_job");
    // The same choice every time that chat is sent, so what Claude cached for it still matches.
    expect(claudeAsk(turn(true), history).tools).toEqual(tools);
  });

  it("leaves a tool held back once a search has found it: the search is what loads it", () => {
    const history = [...asked, { role: "assistant", content: [...search("srvtoolu_1", "create job", ["create_job"]), { type: "tool_use", id: "toolu_1", name: "create_job", input: {} }] }];
    const ask = claudeAsk(turn(true), history);
    expect(heldBack(ask.tools as unknown as Array<Record<string, any>>)).toContain("create_job");
    expect(ask.messages).toBe(history);
  });

  it("keeps a tool loaded that was called before the search that found it", () => {
    const history = [
      ...asked,
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "create_job", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "Made." }] },
      { role: "assistant", content: [...search("srvtoolu_1", "jobs", ["create_job", "update_job"]), { type: "tool_use", id: "toolu_2", name: "update_job", input: {} }] },
    ];
    const held = heldBack(claudeAsk(turn(true), history).tools as unknown as Array<Record<string, any>>);
    expect(held).not.toContain("create_job");
    expect(held).toContain("update_job");
  });
});

describe("a chat whose tools have narrowed since a search", () => {
  it("cuts what the search found to the tools this ask declares, and changes nothing else", () => {
    const history = [
      ...asked,
      { role: "assistant", content: [{ type: "text", text: "Finding the tools." }, ...search("srvtoolu_1", "job", ["create_job", "list_checklists", "a_tool_since_renamed"]), { type: "tool_use", id: "toolu_1", name: "create_job", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "Made." }] },
      { role: "assistant", content: search("srvtoolu_2", "checklists", ["list_checklists"]) },
    ];
    const before = structuredClone(history);
    // Planning offers nothing that changes a record, so create_job isn't declared in this ask.
    const planning = turn(true);
    planning.plan = true;
    const ask = claudeAsk(planning, history);
    const declared = new Set((ask.tools as unknown as Array<Record<string, any>>).map((tool) => tool.name));
    expect(declared.has("create_job")).toBe(false);
    expect(declared.has("list_checklists")).toBe(true);
    const found = (entry: unknown) => ((entry as { content: Block[] }).content.find((b) => b.type === "tool_search_tool_result") as { content: { type: string; tool_references: Array<{ tool_name: string }> } }).content;
    expect(found(ask.messages[1])).toEqual({ type: "tool_search_tool_search_result", tool_references: [{ type: "tool_reference", tool_name: "list_checklists" }] });
    // Every name Claude is handed back is one it is given.
    for (const entry of ask.messages) for (const ref of JSON.stringify(entry).matchAll(/"tool_name":"([^"]+)"/g)) expect(declared.has(ref[1]!), ref[1]).toBe(true);
    // The entries that named nothing missing are the very same ones, and the saved chat is untouched.
    expect(ask.messages[2]).toBe(history[2]);
    expect(ask.messages[3]).toBe(history[3]);
    expect(history).toEqual(before);
    // Back out of the plan, create_job is found again: only the tool that no longer exists stays cut.
    expect(found(claudeAsk(turn(true), history).messages[1]).tool_references.map((ref) => ref.tool_name)).toEqual(["create_job", "list_checklists"]);
  });
});

describe("an answer in which Claude searches for a tool", () => {
  it("shows no step for the search and keeps it out of what another service would read, but sends it back to Claude", async () => {
    state.replies = [{ content: [...search("srvtoolu_1", "weather rules", ["list_weather_rules"]), { type: "text", text: "You have no weather rules." }], stop_reason: "end_turn" }];
    const events: ChatEvent[] = [];
    const t = turn(true, events);
    await carryOn(t);
    expect(t.answer).toMatchObject({ state: "done", text: "You have no weather rules.", steps: [] });
    expect(events.some((e) => e.type === "step")).toBe(false);
    expect(t.answer.parts.map((part) => part.type)).toEqual(["text"]);
    expect(JSON.stringify(t.answer.transcript)).toContain("tool_search_tool_search_result");
    expect(state.requests[0]!.tools[0]).toMatchObject({ type: "tool_search_tool_bm25_20251119" });
    expect(state.requests[0]!.system).toContain("Not loaded yet:");
  });

  it("asks once more with every tool whole when Claude turns the ask down, and for the rest of that answer", async () => {
    state.replies = [{ refuse: 400 }, { content: [{ type: "text", text: "Three clients owe you." }], stop_reason: "end_turn" }];
    const t = turn(true);
    await carryOn(t);
    expect(state.requests).toHaveLength(2);
    expect(state.requests[0]!.tools.some((tool: Record<string, unknown>) => tool.defer_loading)).toBe(true);
    expect(state.requests[1]!.tools.some((tool: Record<string, unknown>) => tool.defer_loading || tool.type)).toBe(false);
    expect(state.requests[1]!.system).toBe(systemFor(t));
    expect(state.requests[1]!.messages).toEqual(state.requests[0]!.messages);
    expect(t.toolsWhole).toBe(true);
    expect(t.answer).toMatchObject({ state: "done", text: "Three clients owe you." });
    // It's reported, so a refusal nobody saw on screen is still seen.
    expect(state.reported).toHaveLength(1);
  });

  it("shortens a long chat with every tool whole when Claude turns the shortening down, and answers the same way", async () => {
    const qa = (n: number) => [
      row({ id: `q${n}`, role: "user", reply_to: null, text: `Question ${n} ${"details ".repeat(80)}`, note: null, created_at: `2026-12-03T15:0${n}:00Z` }),
      row({ id: `a${n}`, reply_to: `q${n}`, text: `Answer ${n}`, state: "done", transcript: [{ role: "assistant", content: `Answer ${n}` }], created_at: `2026-12-03T15:0${n}:30Z` }),
    ];
    const world = memoryDb({ assistant_chats: [{ id: "c1", compaction: null }], assistant_messages: [], assistant_call_ledger: [] });
    const t = turn(true);
    t.admin = memoryClient(world) as unknown as Turn["admin"];
    t.history = [...qa(0), ...qa(1), ...qa(2), row({ id: "q3", role: "user", reply_to: null, text: "Carry on", note: null })];
    t.answer.reply_to = "q3";
    // A window this chat is far past, so it is shortened before the answer is asked for.
    t.model = { ...t.model, context: 1000 };
    state.replies = [
      { refuse: 400 },
      { content: [{ type: "compaction", content: "## The task\nSmith's work.", encrypted_content: "encrypted", signature: "signed" }], stop_reason: "compaction" },
      { content: [{ type: "text", text: "Carried on." }], stop_reason: "end_turn" },
    ];
    await carryOn(t);
    expect(state.requests).toHaveLength(3);
    const held = (request: Record<string, any>) => request.tools.some((tool: Record<string, unknown>) => tool.defer_loading || tool.type);
    expect(state.requests.map((request) => [Boolean(request.compaction), held(request)])).toEqual([[true, true], [true, false], [false, false]]);
    expect(world.tables.assistant_chats![0]!.compaction).toMatchObject({ text: expect.stringContaining("## The task") });
    expect(t.answer).toMatchObject({ state: "done", text: "Carried on." });
    expect(state.reported).toHaveLength(1);
  });

  it("doesn't ask twice when the ask was already whole, or failed for another reason", async () => {
    state.replies = [{ refuse: 400 }];
    const off = turn(false);
    await carryOn(off);
    expect(state.requests).toHaveLength(1);
    expect(off.answer.state).toBe("failed");

    state.requests = [];
    state.replies = [{ refuse: 529 }];
    const busy = turn(true);
    await carryOn(busy);
    expect(state.requests).toHaveLength(1);
    expect(busy.toolsWhole).toBeUndefined();
  });
});
