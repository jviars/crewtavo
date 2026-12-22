/**
 * Tavo and its bots on the other AI services: OpenAI's key, OpenRouter and Vercel AI Gateway. An owner's tools are more
 * than OpenAI's models take at once, so these check what an ask carries, that the tools left out are
 * read about and run through the two that stand for them, that a change made that way waits on the
 * same card (and passes the same second look on Auto), and that a refusal for too many is asked
 * again. The tools are the real ones; the services are scripted.
 */
import { LEVEL_PERMISSIONS, type Role } from "@crewtavo/core";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import type { ChatEvent } from "@crewtavo/core/assistantChat";
import { memoryClient, memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const state = vi.hoisted(() => ({ db: null as unknown as MemoryDb, replies: [] as Array<{ status?: number; body: unknown }>, requests: [] as Array<Record<string, any>> }));
vi.mock("../src/lib/supabase", async (original) => {
  const client = () => memoryClient(() => state.db, { sub: "00000000-0000-4000-8000-00000000000a", role: "authenticated" });
  return { ...(await original<typeof import("../src/lib/supabase")>()), adminClient: client, userClient: client, aiChatClient: client };
});
const { carryOn, MALFORMED_ARGS, promptPrefixChars, toolsOffered } = await import("../src/services/assistantChat");
type Turn = Parameters<typeof carryOn>[0];
type Message = Turn["answer"];

const CO = "00000000-0000-4000-8000-0000000000c0";
const ME = "00000000-0000-4000-8000-00000000000a";
const BOT = "00000000-0000-4000-8000-0000000000b1";
const NORTH = "00000000-0000-4000-8000-0000000000e1";
const message = (fields: Row): Row => ({ chat_id: BOT, role: "assistant", reply_to: null, current: true, text: "", files: [], mentions: [], context: null, note: null, steps: [], changes: [], questions: [], thought: null, state: "done", model: "acme/quick-1", transcript: [], parts: [], pending: null, compaction: null, created_at: "2026-12-21T15:00:00Z", ...fields });

/** The person writes `text` in the bot's conversation, answered by the service with the scripted replies. */
async function write(service: "openrouter" | "vercel" | "chatgpt", text: string, replies: typeof state.replies, { beta = true, auto = false, role = "owner", clocks = [], ...over }: Partial<Turn> & { beta?: boolean; auto?: boolean; role?: Role; clocks?: Row[] } = {}) {
  const env = { SUPABASE_URL: "https://example.supabase.co", ...(beta ? { CREWTAVO_TAVO_BETA: "1" } : {}) } as Env;
  const question = message({ id: "00000000-0000-4000-8000-000000000001", role: "user", text, note: "It's Monday." });
  const answer = message({ id: "00000000-0000-4000-8000-000000000002", reply_to: question.id, state: "working" });
  state.db = memoryDb({
    companies: [{ id: CO, name: "Green Yards", timezone: "America/Chicago", settings: {}, address: {} }],
    memberships: [{ company_id: CO, user_id: ME, role, role_id: null, custom_role: null, active: true }],
    profiles: [{ user_id: ME, full_name: "Ora Owner", locale: "en" }],
    crews: [{ id: NORTH, company_id: CO, name: "North crew", color: "#123456", active: true, crew_members: [] }],
    assistant_chats: [{ id: BOT, bot_id: BOT, company_id: CO, user_id: ME, title: "Tavo", bot_look: "tavo", bot_about: "", bot_auto: auto, quiet: false, web: false }],
    assistant_messages: [question, answer], assistant_call_ledger: [], assistant_scheduled_prompts: [], assistant_memories: [], assistant_runs: [], ai_usage: [], time_entries: clocks,
  });
  state.replies = replies;
  state.requests = [];
  const db = memoryClient(() => state.db) as unknown as Turn["admin"];
  const model = service === "openrouter" ? { id: "acme/quick-1", service, name: "Quick 1", about: "" } : service === "vercel" ? { id: "vercel:zai/glm-5.3", service, name: "GLM 5.3", about: "" } : { id: "gpt-6.1-sol", service, name: "GPT 6.1", about: "" };
  const turn = {
    env, admin: db,
    ctx: { env, db, userId: ME, companyId: CO, timezone: "America/Chicago", access: null, role, permissions: [...LEVEL_PERMISSIONS[role]], ...(beta ? { chatMemory: { chatId: BOT }, chatOngoing: { bot: BOT } } : {}) },
    access: { level: "ask", areas: [] }, readOnly: false, locale: "en", model, thinking: "off",
    services: { claude: null, chatgpt: { apiKey: "sk", settings: {} }, openrouter: { apiKey: "or", models: [{ id: "acme/quick-1", name: "Quick 1", maker: "Acme", context: 200_000, price: { in: 1, out: 4 }, efforts: null, photos: false, files: false }] }, vercel: { apiKey: "vck", passOnly: true, models: [{ id: "zai/glm-5.3", name: "GLM 5.3", maker: "Z.ai", context: 200_000, price: { in: 1, out: 4 }, efforts: null, photos: false, files: false, pass: true }] }, preferred: "chatgpt", ollama: null, only: null, aliases: [], plan: null },
    history: [question] as unknown as Message[], answer: { ...answer } as unknown as Message, emit: (_event: ChatEvent) => undefined, ...over,
  } as unknown as Turn;
  await carryOn(turn);
  return turn;
}
let n = 0;
const routerUses = (...calls: Array<[string, unknown]>) => ({ body: { choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: calls.map(([name, args]) => ({ id: `call_${++n}`, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } })) } }] } });
const routerSays = (content: string) => ({ body: { choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] } });
const openaiUses = (name: string, args: unknown) => ({ body: { status: "completed", output: [{ type: "function_call", id: "fc", call_id: `call_${++n}`, name, arguments: JSON.stringify(args) }] } });
const openaiSays = (text: string) => ({ body: { status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }] } });
const names = (request: Record<string, any>): string[] => (request.tools ?? []).map((t: { name?: string; function?: { name: string } }) => t.function?.name ?? t.name);
/** What the model was told its last call came to. */
const told = (request: Record<string, any>): string => request.messages.filter((m: { role: string }) => m.role === "tool").at(-1).content;
const readsAbout = (content: string | null = null) => {
  const reply = routerUses(["tool_help", { names: ["save_crew"] }]);
  reply.body.choices[0]!.message.content = content as null;
  return reply;
};
/** A run, as the beta answers in: an empty reply is asked again there. */
const aRun = (over: Row = {}) => ({ run: { id: "00000000-0000-4000-8000-0000000000f1", durableIdentity: true, state: {}, noteState: async () => undefined, noteCost: async () => undefined, noteRound: async () => undefined, ...over } }) as unknown as Partial<Turn>;
const crew = (over: Row = {}) => ({ crew_id: NORTH, name: "North route", change_summary: "Rename North crew", ...over });

beforeEach(() => {
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    state.requests.push({ url, ...JSON.parse(init.body) });
    const { status = 200, body } = state.replies.shift()!;
    return new Response(JSON.stringify(body), { status });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("Tavo's tools on another AI service", () => {
  it("are few enough to be taken, with the rest named, read about and run through two more", async () => {
    const turn = await write("openrouter", "Which crews do we have?", [routerUses(["tool_help", { names: ["list_crews", "no_such_tool"] }]), routerUses(["use_tool", { name: "list_crews", arguments: "{}" }]), routerSays("Just North crew.")]);
    const [first, second, third] = state.requests;
    expect(toolsOffered(turn).length).toBeGreaterThan(128);
    expect(names(first!).length).toBeLessThan(60);
    expect(names(first!)).toEqual(expect.arrayContaining(["get_schedule", "search_clients", "save_ongoing_work", "tool_help", "use_tool"]));
    // Every tool that isn't given whole is on the list, once, and nothing else is.
    const system = first!.messages[0].content as string;
    const listed = [...system.slice(system.indexOf("## Your other tools")).matchAll(/^- (\w+): /gm)].map((m) => m[1]);
    expect([...listed, ...names(first!).filter((name) => !["tool_help", "use_tool"].includes(name))].sort()).toEqual(toolsOffered(turn).map((d) => d.name).sort());
    // What it asked about is answered in the same step, on the end of what was sent.
    expect(second!.messages.slice(0, first!.messages.length)).toEqual(first!.messages);
    expect(second!.messages.at(-1)).toMatchObject({ role: "tool", content: expect.stringMatching(/"name":"list_crews".*\nThere's no tool named no_such_tool/s) });
    expect(second!.tools).toEqual(first!.tools);
    // It's the crews tool that ran, that shows as a step, and that the conversation keeps.
    expect(third!.messages.at(-1)).toMatchObject({ role: "tool", content: expect.stringContaining("North crew") });
    expect(turn.answer).toMatchObject({ state: "done", text: "Just North crew." });
    expect(turn.answer.steps.map((s) => s.tool)).toEqual(["list_crews"]);
    expect(turn.answer.parts!.filter((p) => p.type === "tool-call").map((p) => (p as { name: string }).name)).toEqual(["list_crews"]);
    // And the size it's taken to be is the size of what goes.
    expect(promptPrefixChars(turn)).toBeLessThan(90_000);
  });

  it("ask before a change the same way, on a card that's the tool's own", async () => {
    const turn = await write("openrouter", "Rename North crew to North route", [routerUses(["use_tool", { name: "save_crew", arguments: JSON.stringify(crew()) }]), routerSays("Here it is.")]);
    expect(turn.answer.state).toBe("waiting");
    expect(turn.answer.changes).toMatchObject([{ tool: "save_crew", state: "waiting", summary: "Rename North crew" }]);
    expect(turn.answer.pending!.calls).toMatchObject([{ name: "save_crew", input: crew() }]);
    expect(state.db.tables.crews![0]!.name).toBe("North crew");
  });

  it("are held to the same second look on Auto, which carries no tools at all", async () => {
    for (const [verdict, made] of [["FITS", true], ["ASK", false]] as const) {
      const turn = await write("openrouter", "Rename North crew to North route", [routerUses(["use_tool", { name: "save_crew", arguments: JSON.stringify(crew()) }]), routerSays(verdict), routerSays("Done.")], { auto: true, limit: "full" });
      const look = state.requests.find((r) => String(r.messages[0].content).includes("FITS"))!;
      expect(look).not.toHaveProperty("tools");
      expect(look).not.toHaveProperty("tool_choice");
      expect(JSON.stringify(look.messages)).toContain("North route");
      expect(turn.answer.state).toBe(made ? "done" : "waiting");
      expect(state.db.tables.crews![0]!.name).toBe(made ? "North route" : "North crew");
    }
  });

  it("say what was wrong with a call that can't be read, and never keep a name no service takes back", async () => {
    const turn = await write("openrouter", "Rename it", [routerUses(["use_tool", { name: "save_crew", arguments: '{"name": ' }], ["use_tool", { arguments: "{}" }], ["use_tool", { name: "drop table; --", arguments: "{}" }]), routerSays("I couldn't do that.")]);
    expect(turn.answer.state).toBe("done");
    expect(state.db.tables.crews![0]!.name).toBe("North crew");
    expect(turn.answer.parts!.flatMap((p) => (p.type === "tool-call" ? [p.name] : []))).toEqual(["save_crew", "use_tool", "use_tool"]);
    expect(state.requests[1]!.messages.filter((m: { role: string }) => m.role === "tool")).toHaveLength(3);
  });

  it("run nothing when what they take is written anywhere but inside the arguments, and say so", async () => {
    // Clocking out takes nothing it must have: without the person it was given, it would stop the asker's own clock.
    const SAM = "00000000-0000-4000-8000-0000000000aa";
    const clocks = () => [ME, SAM].map((user_id, i) => ({ id: `t${i}`, company_id: CO, user_id, category: "visit", visit_id: null, started_at: "2026-12-22T14:00:00Z", ended_at: null }));
    const sam = { user_id: SAM, change_summary: "Clock Sam out" };
    const wrong: unknown[] = [{ name: "clock_out", ...sam }, { name: "clock_out", arguments: null, ...sam }, { name: "clock_out", arguments: "", ...sam }, { name: "clock_out", arguments: "{}", ...sam }, { name: "clock_out", arguments: [sam] }, { name: "clock_out", arguments: JSON.stringify(JSON.stringify(sam)) }, { name: "clock_out", arguments: 7 }];
    for (const service of ["vercel", "openrouter"] as const) for (const level of ["ask", "full"] as const) for (const use of wrong) {
      const turn = await write(service, "Clock Sam out", [routerUses(["use_tool", use]), routerSays("I couldn't.")], { clocks: clocks(), access: { level, areas: [] } });
      expect(turn.answer).toMatchObject({ state: "done", text: "I couldn't.", changes: [] });
      expect(state.db.tables.time_entries!.map((t) => t.ended_at)).toEqual([null, null]);
      expect(told(state.requests[1]!)).toBe(MALFORMED_ARGS);
      expect(turn.answer.parts!.find((p) => p.type === "tool-call")).toMatchObject({ name: "clock_out", input: {}, malformed: true });
    }
    const chatgpt = await write("chatgpt", "Clock Sam out", [openaiUses("use_tool", wrong[0]), openaiSays("I couldn't.")], { clocks: clocks(), access: { level: "full", areas: [] } });
    expect(chatgpt.answer).toMatchObject({ state: "done", changes: [] });
    expect(state.db.tables.time_entries!.map((t) => t.ended_at)).toEqual([null, null]);
    expect(state.requests[1]!.input.at(-1).output).toBe(MALFORMED_ARGS);
    // Written as it's asked to be, as text or as it is, it does what was asked.
    for (const args of [JSON.stringify(sam), sam]) {
      await write("vercel", "Clock Sam out", [routerUses(["use_tool", { name: "clock_out", arguments: args }]), routerSays("Done.")], { clocks: clocks(), access: { level: "full", areas: [] } });
      expect(state.db.tables.time_entries!.map((t) => Boolean(t.ended_at))).toEqual([false, true]);
    }
    // A tool that needs nothing may be called with only its name.
    for (const use of [{ name: "list_crews" }, { name: "list_crews", arguments: "" }, { name: "list_crews", arguments: null }]) {
      await write("vercel", "Which crews?", [routerUses(["use_tool", use]), routerSays("North crew.")]);
      expect(told(state.requests[1]!)).toContain("North crew");
    }
    // The same goes for a tool that's given whole: JSON written as text twice isn't run as if it asked for nothing.
    await write("vercel", "Which jobs are done?", [routerUses(["list_jobs", JSON.stringify(JSON.stringify({ status: "completed" }))]), routerSays("I couldn't look.")]);
    expect(told(state.requests[1]!)).toBe(MALFORMED_ARGS);
  });

  it("don't end the answer on the words before a look-up that came to nothing", async () => {
    const turn = await write("vercel", "Rename North crew", [readsAbout("Let me check how."), routerSays(""), routerSays("It needs a new name.")], aRun());
    expect(state.requests).toHaveLength(3);
    expect(turn.answer).toMatchObject({ state: "done", text: "Let me check how.\n\nIt needs a new name." });
    // Words after the look-up are the answer, as they were.
    const answered = await write("vercel", "Rename North crew", [readsAbout("Let me check how."), routerSays("It needs a new name.")], aRun());
    expect(state.requests).toHaveLength(2);
    expect(answered.answer.state).toBe("done");
    // Only ever reading: a run asks again and then says it stopped, and an answer with no run says so at once.
    const reading = await write("vercel", "Hello", Array.from({ length: 18 }, () => readsAbout("Let me check.")), aRun());
    expect(state.requests).toHaveLength(18);
    expect(reading.answer.state).toBe("failed");
    const plain = await write("vercel", "Hello", Array.from({ length: 6 }, () => readsAbout()), { beta: false });
    expect(plain.answer.state).toBe("done");
    expect(plain.answer.text).toContain("more steps than I take in one go");
  });

  it("aren't read about any further once the run is another server's", async () => {
    const handoff = new AbortController();
    const reply = readsAbout();
    const turn = await write("vercel", "Hello", [{ get body() { handoff.abort(); return reply.body; } }, readsAbout(), readsAbout()], aRun({ handoff: handoff.signal }));
    expect(state.requests).toHaveLength(1);
    expect(turn.answer.state).toBe("working");
  });

  it("leave no empty message behind when a call is cut off before it was finished", async () => {
    const cut = routerUses(["use_tool", '{"name": "save_cr']);
    cut.body.choices[0]!.finish_reason = "length";
    await write("vercel", "Rename North crew", [cut, routerSays("Here it is.")], aRun());
    expect(state.requests[1]!.messages.filter((m: { role: string }) => m.role === "assistant")).toEqual([{ role: "assistant", content: "" }]);
  });

  it("are never more than OpenAI's and Google's models take, whoever asks and from wherever", async () => {
    for (const service of ["openrouter", "vercel"] as const) for (const beta of [true, false]) for (const role of Object.keys(LEVEL_PERMISSIONS) as Role[]) for (const where of [{}, { teamChat: true }, { plan: true }, { helper: true, plan: true }]) {
      await write(service, "Hello", [routerSays("Hi.")], { beta, role, ...where });
      expect(names(state.requests[0]!).length, `${role} on ${service}, beta ${beta}, ${JSON.stringify(where)}`).toBeLessThanOrEqual(128);
    }
  });

  it("stop being read about after a few times, rather than going on for ever", async () => {
    const turn = await write("openrouter", "Hello", Array.from({ length: 6 }, () => routerUses(["tool_help", { names: ["save_crew"] }])));
    expect(state.requests).toHaveLength(6);
    expect(turn.answer.state).not.toBe("working");
  });

  it("go to Vercel AI Gateway the same way, with its second look and its cards", async () => {
    const asked = await write("vercel", "Which crews do we have?", [routerUses(["tool_help", { names: ["list_crews"] }]), routerUses(["use_tool", { name: "list_crews", arguments: "{}" }]), routerSays("Just North crew.")]);
    expect(names(state.requests[0]!).length).toBeLessThan(60);
    expect(state.requests[0]!.messages[0].content).toContain("## Your other tools");
    expect(asked.answer).toMatchObject({ state: "done", text: "Just North crew." });
    expect(asked.answer.steps.map((s) => s.tool)).toEqual(["list_crews"]);
    const card = await write("vercel", "Rename North crew to North route", [routerUses(["use_tool", { name: "save_crew", arguments: JSON.stringify(crew()) }]), routerSays("Here it is.")]);
    expect(card.answer.changes).toMatchObject([{ tool: "save_crew", state: "waiting" }]);
    const auto = await write("vercel", "Rename North crew to North route", [routerUses(["use_tool", { name: "save_crew", arguments: JSON.stringify(crew()) }]), routerSays("FITS"), routerSays("Done.")], { auto: true, limit: "full" });
    expect(state.requests.find((r) => String(r.messages[0].content).includes("FITS"))).not.toHaveProperty("tools");
    expect(auto.answer.state).toBe("done");
    expect(state.db.tables.crews![0]!.name).toBe("North route");
  });

  it("go to OpenAI the same way", async () => {
    const turn = await write("chatgpt", "Which crews do we have?", [openaiUses("tool_help", { names: ["list_crews"] }), openaiUses("use_tool", { name: "list_crews", arguments: {} }), openaiSays("North crew.")]);
    expect(names(state.requests[0]!).length).toBeLessThan(60);
    expect(state.requests[1]!.input.at(-1)).toMatchObject({ type: "function_call_output", output: expect.stringContaining('"name":"list_crews"') });
    expect(state.requests[2]!.input.at(-1)).toMatchObject({ type: "function_call_output", output: expect.stringContaining("North crew") });
    expect(turn.answer).toMatchObject({ state: "done", text: "North crew." });
  });

  it("with the beta off go whole to OpenAI as they always have, until it says there are too many", async () => {
    const refused = { status: 400, body: { error: { type: "invalid_request_error", code: "array_above_max_length", param: "tools", message: "Invalid 'tools': array too long." } } };
    const whole = await write("chatgpt", "Hello", [openaiSays("Hi.")], { beta: false });
    expect(names(state.requests[0]!)).toEqual(toolsOffered(whole).map((d) => d.name));
    const again = await write("chatgpt", "Hello", [refused, openaiSays("Hi.")], { beta: false });
    expect(names(state.requests[0]!).length).toBeGreaterThan(128);
    expect(names(state.requests[1]!).length).toBeLessThan(60);
    expect(again.answer).toMatchObject({ state: "done", text: "Hi." });
    // On OpenRouter and Vercel, where the refusal doesn't say what it was about, a list that long is never sent.
    for (const service of ["openrouter", "vercel"] as const) {
      await write(service, "Hello", [routerSays("Hi.")], { beta: false });
      expect(names(state.requests[0]!).length).toBeLessThan(60);
    }
  });
});
