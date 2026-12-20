import { describe, expect, it } from "vitest";
import type { ChatPart, ChatService } from "@crewtavo/core/assistantChat";
import { keyFingerprint, resultParts, serviceEntries } from "../src/services/chatParts";

// The conversion on its own: no services mocked, the pieces written by hand. The round trip with
// the services themselves scripted is chatRoundTrip.test.ts.
const KEY = keyFingerprint("claude", { claude: { apiKey: "the-key" } });
const OTHER_KEY = keyFingerprint("claude", { claude: { apiKey: "another-key" } });

const thinking = (service: ChatService, model: string, key: string, data: unknown, text = "Thought it through."): ChatPart => ({ type: "thinking", text, native: { service, model, key, data } });

const PIECES: ChatPart[] = [
  thinking("openrouter", "acme/quick-1", KEY, [{ type: "reasoning.text", text: "Smith first." }], "Smith first."),
  { type: "text", text: "Let me look." },
  { type: "tool-call", id: "uuid-1:list_jobs", name: "list_jobs", input: { status: "open" } },
  { type: "tool-result", id: "uuid-1:list_jobs", name: "list_jobs", ok: true, text: '[{"id":"j1"}]' },
  { type: "tool-call", id: "uuid-2:add_note", name: "add_note", input: { text: "Gutters" } },
  { type: "tool-result", id: "uuid-2:add_note", name: "add_note", ok: false, text: "That change needs your OK." },
  { type: "text", text: "One job is open." },
];

describe("the pieces an answer keeps beside its transcript", () => {
  it("keeps the tool results in the calls' own order, each with its tool's name", () => {
    const parts = resultParts(
      [
        { id: "b", name: "add_note" },
        { id: "a", name: "list_jobs" },
      ],
      { a: { ok: true, text: "found" }, b: { ok: false, text: "no" } },
    );
    expect(parts).toEqual([
      { type: "tool-result", id: "b", name: "add_note", ok: false, text: "no" },
      { type: "tool-result", id: "a", name: "list_jobs", ok: true, text: "found" },
    ]);
  });
});

describe("the pieces as Claude takes them", () => {
  it("carries the calls and results over as its own blocks, their ids cleaned of what it can't take", () => {
    const out = serviceEntries("claude", PIECES, KEY, "claude-sonnet-5-5") as Array<{ role: string; content: unknown }>;
    const [first, firstResult, second, secondResult, said] = out as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    // A result ends its round: the second call is a round of its own, in the message after the first result.
    expect(out.map((m) => m.role)).toEqual(["assistant", "user", "assistant", "user", "assistant"]);
    expect(first.content).toEqual([
      { type: "text", text: "Let me look." },
      { type: "tool_use", id: "uuid-1_list_jobs", name: "list_jobs", input: { status: "open" } },
    ]);
    expect(firstResult.content).toEqual([{ type: "tool_result", tool_use_id: "uuid-1_list_jobs", content: '[{"id":"j1"}]' }]);
    expect(second.content).toEqual([{ type: "tool_use", id: "uuid-2_add_note", name: "add_note", input: { text: "Gutters" } }]);
    expect(secondResult.content).toEqual([{ type: "tool_result", tool_use_id: "uuid-2_add_note", content: "That change needs your OK.", is_error: true }]);
    expect(said.content).toEqual([{ type: "text", text: "One job is open." }]);
  });

  it("never carries another service's thinking, and its own only to the same model and key", () => {
    const block = { type: "thinking", thinking: "Smith first.", signature: "signed" };
    const own = thinking("claude", "claude-sonnet-5-5", KEY, block);
    const pieces: ChatPart[] = [own, { type: "text", text: "Words." }];
    const same = serviceEntries("claude", pieces, KEY, "claude-sonnet-5-5") as Array<{ content: unknown[] }>;
    expect(same[0]!.content).toEqual([block, { type: "text", text: "Words." }]);
    // Another Claude model, or another key, or another service's blob: the thinking doesn't go.
    for (const [key, model, blob] of [
      [KEY, "claude-haiku-5-5", own],
      [OTHER_KEY, "claude-sonnet-5-5", own],
      [KEY, "claude-sonnet-5-5", thinking("openrouter", "claude-sonnet-5-5", KEY, [])],
    ] as const) {
      const out = serviceEntries("claude", [blob, { type: "text", text: "Words." }], key, model) as Array<{ content: unknown[] }>;
      expect(out[0]!.content).toEqual([{ type: "text", text: "Words." }]);
    }
  });

  it("writes a note as the operator, and nothing for a piece of thinking alone", () => {
    const out = serviceEntries("claude", [{ type: "note", text: "Use no more tools." }, thinking("openrouter", "x", KEY, []), { type: "text", text: "Done." }], KEY, "claude-sonnet-5-5");
    expect(out).toEqual([
      { role: "system", content: "Use no more tools." },
      { role: "assistant", content: [{ type: "text", text: "Done." }] },
    ]);
  });
});

describe("the pieces as OpenAI takes them, on a key or a plan", () => {
  it("carries the calls and results over as its items", () => {
    const out = serviceEntries("chatgpt", PIECES, KEY, "gpt-5") as Array<Record<string, unknown>>;
    expect(out).toEqual([
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Let me look." }] },
      { type: "function_call", call_id: "uuid-1:list_jobs", name: "list_jobs", arguments: '{"status":"open"}' },
      { type: "function_call_output", call_id: "uuid-1:list_jobs", output: '[{"id":"j1"}]' },
      { type: "function_call", call_id: "uuid-2:add_note", name: "add_note", arguments: '{"text":"Gutters"}' },
      { type: "function_call_output", call_id: "uuid-2:add_note", output: "That change needs your OK." },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "One job is open." }] },
    ]);
  });

  it("puts a sealed reasoning item back only for the same model and key, and never across key and plan", () => {
    const item = { type: "reasoning", id: "rs_1", encrypted_content: "sealed", summary: [{ type: "summary_text", text: "Smith first." }] };
    const own = thinking("chatgpt", "gpt-5", KEY, item);
    const pieces: ChatPart[] = [own, { type: "text", text: "Words." }];
    expect(serviceEntries("chatgpt", pieces, KEY, "gpt-5")[0]).toEqual(item);
    expect(serviceEntries("chatgpt", pieces, KEY, "gpt-4")).toHaveLength(1);
    expect(serviceEntries("chatgpt", pieces, OTHER_KEY, "gpt-5")).toHaveLength(1);
    // Written on a person's plan, it's never the company key's to read, nor the reverse.
    const planned = thinking("plan", "plan:gpt-5", KEY, item);
    expect(serviceEntries("chatgpt", [planned, { type: "text", text: "Words." }], KEY, "gpt-5")).toHaveLength(1);
    expect(serviceEntries("plan", [own, { type: "text", text: "Words." }], KEY, "plan:gpt-5")).toHaveLength(1);
    expect(serviceEntries("plan", [planned, { type: "text", text: "Words." }], KEY, "plan:gpt-5")[0]).toEqual(item);
  });

  it("writes a note as the developer", () => {
    expect(serviceEntries("chatgpt", [{ type: "note", text: "Use no more tools." }], KEY, "gpt-5")).toEqual([{ role: "developer", content: "Use no more tools." }]);
  });
});

describe("the pieces as OpenRouter takes them", () => {
  it("gathers a round's words, reasoning and calls into one assistant message, the results as tool messages", () => {
    const out = serviceEntries("openrouter", PIECES, KEY, "acme/quick-1") as Array<Record<string, unknown>>;
    expect(out).toEqual([
      {
        role: "assistant",
        content: "Let me look.",
        reasoning_details: [{ type: "reasoning.text", text: "Smith first." }],
        tool_calls: [{ id: "uuid-1:list_jobs", type: "function", function: { name: "list_jobs", arguments: '{"status":"open"}' } }],
      },
      { role: "tool", tool_call_id: "uuid-1:list_jobs", content: '[{"id":"j1"}]' },
      { role: "assistant", content: null, tool_calls: [{ id: "uuid-2:add_note", type: "function", function: { name: "add_note", arguments: '{"text":"Gutters"}' } }] },
      { role: "tool", tool_call_id: "uuid-2:add_note", content: "That change needs your OK." },
      { role: "assistant", content: "One job is open." },
    ]);
  });

  it("keeps the reasoning details only for the very model that wrote them", () => {
    const out = serviceEntries("openrouter", PIECES, KEY, "acme/quick-2") as Array<Record<string, unknown>>;
    expect(out[0]).not.toHaveProperty("reasoning_details");
    expect(serviceEntries("openrouter", PIECES, OTHER_KEY, "acme/quick-1")[0]).not.toHaveProperty("reasoning_details");
  });

  it("writes a note marked as Crewtavo's, for routerMessages to fold into the question", () => {
    expect(serviceEntries("openrouter", [{ type: "note", text: "Use no more tools." }], KEY, "acme/quick-1")).toEqual([{ role: "user", content: "Use no more tools.", crewtavo_note: true }]);
  });
});

describe("the pieces as Ollama takes them", () => {
  it("answers results by the tool's name, its calls without ids, the arguments as objects", () => {
    const out = serviceEntries("ollama", PIECES, KEY, "ollama:qwen3:8b") as Array<Record<string, unknown>>;
    expect(out).toEqual([
      {
        role: "assistant",
        content: "Let me look.",
        tool_calls: [{ function: { name: "list_jobs", arguments: { status: "open" } } }],
      },
      { role: "tool", tool_name: "list_jobs", content: '[{"id":"j1"}]' },
      { role: "assistant", content: "", tool_calls: [{ function: { name: "add_note", arguments: { text: "Gutters" } } }] },
      { role: "tool", tool_name: "add_note", content: "That change needs your OK." },
      { role: "assistant", content: "One job is open." },
    ]);
  });

  it("carries its thinking as words for the same model, and never another model's", () => {
    const own = thinking("ollama", "ollama:qwen3:8b", KEY, "Smith first.", "Smith first.");
    const pieces: ChatPart[] = [own, { type: "text", text: "Words." }];
    const same = serviceEntries("ollama", pieces, KEY, "ollama:qwen3:8b") as Array<Record<string, unknown>>;
    expect(same[0]).toMatchObject({ thinking: "Smith first." });
    expect(serviceEntries("ollama", pieces, KEY, "ollama:gpt-oss:20b")[0]).not.toHaveProperty("thinking");
    const foreign = thinking("openrouter", "ollama:qwen3:8b", KEY, []);
    expect(serviceEntries("ollama", [foreign, { type: "text", text: "Words." }], KEY, "ollama:qwen3:8b")[0]).not.toHaveProperty("thinking");
  });
});
