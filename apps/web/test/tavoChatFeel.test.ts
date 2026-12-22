/**
 * How Tavo's chat feels with the beta switch on, brought in line with ChatGPT's: one line says what an
 * answer is doing while it works (shimmering), and folds to how long it worked once its run ends; the
 * / menu lists what's typed in the order Return picks it. With the switch off the thread reads as it
 * always has.
 */
import type { ChatMessage, ChatModel, ChatRun } from "@crewtavo/core/assistantChat";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session: { company: { id: string; settings: Record<string, unknown> }; role: string; userId: string; permissions: string[]; profile: { full_name: string }; config?: { features: { tavoBeta: boolean } } } = {
  company: { id: "co", settings: {} },
  role: "owner",
  userId: "u1",
  permissions: [],
  profile: { full_name: "Dana Lee" },
};
vi.mock("../src/lib/session", async (original) => ({ ...(await original<typeof import("../src/lib/session")>()), useSession: () => session }));
vi.mock("../src/lib/html", () => ({ sanitizeHtml: (html: string) => html, isAppPath: (href: string) => href.startsWith("/") }));

const { Thread } = await import("../src/features/assistant/Thread");
const { wireEvents } = await import("../src/features/assistant/data");
const { commandForSend, commandMenuChoices } = await import("../src/features/assistant/Composer");
const { finishedAway } = await import("../src/features/assistant/AssistantPage");
const { designStarted } = await import("../src/features/assistant/Conversation");

const claude: ChatModel = { id: "claude-sonnet-5-5", service: "claude", name: "Sonnet 5.5", about: "Quick and capable, for most asks" };
const base = { files: [], context: null, model: claude.id, created_at: new Date().toISOString(), changes: [], current: true };
const question = { ...base, id: "q1", role: "user" as const, reply_to: null, text: "Who owes us?", steps: [], thought: null, state: "done" as const } as ChatMessage;
const answer = (over: Partial<ChatMessage>) => ({ ...base, id: "a1", role: "assistant" as const, reply_to: "q1", text: "", steps: [], thought: null, state: "working" as const, ...over }) as ChatMessage;
const run = (over: Partial<ChatRun>): ChatRun => ({ id: "r1", chat_id: "c1", answer_id: "a1", kind: "answer", status: "running", pause_reason: null, stop_requested: false, rounds: 1, cost_usd: 0, created_at: "2026-12-21T10:00:00Z", updated_at: "2026-12-21T10:00:12Z", ...over });
const actions = { retry: () => undefined, decide: () => undefined, show: () => undefined, build: () => undefined };
const html = (message: ChatMessage, chatRun: ChatRun | null = null) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(StaticRouter, { location: "/" }, createElement(Thread, { messages: [question, message], models: [claude], busy: message.state === "working", actions, chatId: "c1", run: chatRun }))));
const lines = (out: string) => (out.match(/role="status"/g) ?? []).length;

describe("what the chat says of a try that didn't work, and of what's done", () => {
  beforeEach(() => {
    session.config = { features: { tavoBeta: true } };
  });
  const refused = { tool: "put_website_page", label: "Wrote a website page", ok: false };

  it("says it's trying another way, where the line read as if nothing had happened", () => {
    expect(html(answer({ steps: [refused] }), run({}))).toContain(">Trying another way<");
    // Before anything is done, and after a try that worked, it reads as before.
    expect(html(answer({}), run({}))).toContain(">Thinking<");
    expect(html(answer({ steps: [refused, { ...refused, ok: true }] }), run({}))).toContain(">Wrote a website page<");
  });

  it("doesn't repeat a change that has its own line under the answer, and says that one was made", () => {
    const change = { id: "t1", tool: "remember", label: "Save to memory", summary: "Save to memory", details: [], state: "done" as const };
    const out = html(answer({ steps: [{ tool: "remember", call_id: "t1", label: "Saved to memory", ok: true, changed: true }], changes: [change] }), run({}));
    expect(out.match(/Saved to memory/g)).toHaveLength(1);
    expect(out).not.toContain("Save to memory");
    expect(out).toContain(">Thinking<");
    session.config = { features: { tavoBeta: false } };
    expect(html(answer({ changes: [change], state: "done" }))).toContain("Save to memory");
  });

  it("folds a long message to its start, and leaves a short one whole", () => {
    const list = Array.from({ length: 25 }, (_, i) => `Person ${i}\t555-01${i}`).join("\n");
    const asked = (text: string) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(StaticRouter, { location: "/" }, createElement(Thread, { messages: [{ ...question, text }], models: [claude], busy: false, actions, chatId: "c1", run: null }))));
    expect(asked(list)).toContain("Show more");
    expect(asked(list)).toContain("Person 24");
    expect(asked("Who owes us?")).not.toContain("Show more");
    session.config = { features: { tavoBeta: false } };
    expect(asked(list)).not.toContain("Show more");
  });
});

describe("Tavo's working line, with the beta switch on", () => {
  beforeEach(() => {
    session.config = { features: { tavoBeta: true } };
  });

  it("says Thinking once, shimmering, before anything else happens", () => {
    const out = html(answer({}), run({}));
    expect(out).toContain(">Thinking<");
    expect(out).toContain("shimmer");
    expect(out).not.toContain("Thinking…");
    expect(out).not.toContain("Worked for");
    expect(lines(out)).toBe(1);
  });

  it("shows the step it's on as the one line, and no running clock beside it", () => {
    const out = html(answer({ thought: { text: "Look at invoices.", ms: 4000 }, steps: [{ tool: "list_invoices", label: "Listed invoices", ok: true }] }), run({}));
    expect(out).toContain("Listed invoices");
    expect(out).not.toContain("Thought for");
    expect(out).not.toContain("Worked for");
    expect(out).not.toContain(">Working<");
    expect(lines(out)).toBe(1);
  });

  // A sheet's rows take the model a while to write, and nothing else comes until they're whole: the
  // line used to sit on "Thinking" for all of it. The server says what's begun, and its step ends it.
  it("says what it's making from the moment a slow tool begins, and what it made once that's done", () => {
    const wired = wireEvents(new QueryClient(), "co", "c1", undefined, () => undefined);
    const working = answer({});
    wired.handle({ type: "start", chat: { id: "c1", title: "Clients" }, question, answer: working });
    expect(html(working, run({}))).toContain(">Thinking<");
    wired.handle({ type: "doing", tool: "export_to_spreadsheet", label: "Making a spreadsheet" });
    const during = html(working, run({}));
    expect(during).toContain(">Making a spreadsheet<");
    expect(during).toContain("shimmer");
    expect(during).not.toContain(">Thinking<");
    expect(lines(during)).toBe(1);
    const step = { tool: "export_to_spreadsheet", label: "Made a spreadsheet", ok: true };
    wired.handle({ type: "step", step });
    const after = html(answer({ steps: [step] }), run({}));
    expect(after).toContain(">Made a spreadsheet<");
    expect(after).not.toContain("Making a spreadsheet");
    wired.finish();
  });

  it("drops what was under way when the answer ends without that tool's step", () => {
    const wired = wireEvents(new QueryClient(), "co", "c1", undefined, () => undefined);
    const working = answer({});
    wired.handle({ type: "start", chat: { id: "c1", title: "Clients" }, question, answer: working });
    wired.handle({ type: "doing", tool: "import_clients", label: "Getting clients ready to import" });
    expect(html(working, run({}))).toContain("Getting clients ready to import");
    // It stopped to ask for an OK: nothing is under way while it waits.
    wired.handle({ type: "done", answer: answer({ state: "waiting" }) });
    expect(html(working, run({}))).not.toContain("Getting clients ready to import");
    wired.finish();
  });

  it("folds to how long it worked and what it cost once its run ends", () => {
    const done = answer({ state: "done", text: "Two clients owe you.", thought: { text: "Look at invoices.", ms: 4000 }, steps: [{ tool: "list_invoices", label: "Listed invoices", ok: true }] });
    const out = html(done, run({ status: "done", cost_usd: 0.01, ended_at: "2026-12-21T10:00:12Z" }));
    expect(out).toContain("Worked for 12s · 1¢");
    expect(out).toContain('aria-expanded="false"');
    expect(out).not.toContain("shimmer");
    expect(out).not.toContain("Thought for");
  });

  it("says how long it thought when there's no run to time", () => {
    const out = html(answer({ state: "done", text: "Two clients owe you.", thought: { text: "Look at invoices.", ms: 4000 } }));
    expect(out).toContain("Thought for 4s");
    expect(out).not.toContain("Worked for");
  });

  it("still says when a paused run waits for Crewtavo to be opened", () => {
    const out = html(answer({ steps: [{ tool: "list_invoices", label: "Listed invoices", ok: true }] }), run({ status: "paused" }));
    expect(out).toContain("Open Crewtavo to carry on.");
    expect(out).not.toContain("Worked for");
  });
});

describe("Tavo's working line, with the beta switch off", () => {
  beforeEach(() => {
    session.config = { features: { tavoBeta: false } };
  });

  it("reads exactly as before: thinking with its dots, no shimmer", () => {
    const out = html(answer({}));
    expect(out).toContain("Thinking<span aria-hidden=\"true\">…</span>");
    expect(out).not.toContain("shimmer");
  });

  it("keeps the thought and the steps as their own lines", () => {
    const out = html(answer({ state: "done", text: "Two clients owe you.", thought: { text: "Look at invoices.", ms: 4000 }, steps: [{ tool: "list_invoices", label: "Listed invoices", ok: true }] }));
    expect(out).toContain("Thought for 4s");
    expect(out).toContain("Listed invoices");
  });
});

describe("the / menu", () => {
  const row = (id: string, name: string, personal: boolean, description = "") => ({ id, name, personal, description, template: `${name} $ARGUMENTS`, plan: false, helper: false, enabled: true });

  it("puts the names that start with what's typed before those that only mention it", () => {
    const names = commandMenuChoices([], "po").map((choice) => choice.name);
    expect(names.slice(0, 2)).toEqual(["post", "postcard"]);
    expect(names).toContain("campaign");
    expect(names.indexOf("campaign")).toBeGreaterThan(names.indexOf("postcard"));
  });

  it("lists rows in the order the menu draws them, so the row lit is the row Return picks", () => {
    const names = commandMenuChoices([row("1", "mine", true), row("2", "ours", false), row("3", "also-mine", true)], null).map((choice) => choice.name);
    expect(names.slice(-3)).toEqual(["ours", "mine", "also-mine"]);
  });
});

describe("/research", () => {
  it("asks for the web, and isn't offered to someone whose role may not search it", () => {
    expect(commandMenuChoices([], "research").map((choice) => choice.name)).toContain("research");
    expect(commandMenuChoices([], "research", false).map((choice) => choice.name)).not.toContain("research");
    const sent = commandForSend("/research what others charge for mulch", [], true);
    expect(sent).toMatchObject({ web: true, command: { name: "research", arguments: "what others charge for mulch" } });
    expect(sent.command!.template).toContain("$ARGUMENTS");
    expect(commandForSend("/research mulch", [], false)).toEqual({});
    expect(commandForSend("/walk", [], true).web).toBeUndefined();
  });
});

describe("/design", () => {
  const message = (fields: Record<string, unknown>) => ({ steps: [], changes: [], files: [], state: "done", ...fields }) as never;
  const drew = (action: string, frame: unknown = { id: "f1", project_id: "b1" }) => ({ tool: "put_board_frame", ok: true, file_edit: { file_id: "x", path: "directions/a.html", action, frame } });

  it("is for anything, and is design work only", () => {
    const sent = commandForSend("/design a yard sign for spring", [], true);
    expect(sent.command).toMatchObject({ name: "design", arguments: "a yard sign for spring", plan: false });
    expect(sent.command!.template).toMatch(/don't turn it into a website or offer one/);
    expect(sent.web).toBeUndefined();
    expect(commandMenuChoices([], "design", false).map((choice) => choice.name)[0]).toBe("design");
  });

  it("opens its board once the first design is drawn, and only for a /design", () => {
    const asked = (text: string, steps: unknown[]) => designStarted([message({ id: "q1", role: "user", text }), message({ id: "a1", role: "assistant", reply_to: "q1", state: "working", steps })]);
    expect(asked("/design a flyer", [])).toBeNull();
    expect(asked("/design a flyer", [{ tool: "create_board", ok: true }, drew("create")])).toBe("b1");
    expect(asked("/design", [drew("create")])).toBe("b1");
    // A change to a design that's there, a file that isn't one, and any other ask stay in the chat.
    expect(asked("/design make it bigger", [drew("edit")])).toBeNull();
    expect(asked("/design a flyer", [drew("create", null)])).toBeNull();
    expect(asked("Make me a flyer", [drew("create")])).toBeNull();
    expect(asked("/designs please", [drew("create")])).toBeNull();
    expect(designStarted([])).toBeNull();
  });
});

describe("the chat list", () => {
  it("marks a chat whose run finished while another was open, and not the one being watched", () => {
    expect(finishedAway(["a", "b", "c"], ["c"], "b")).toEqual(["a"]);
    expect(finishedAway(["a"], ["a"], null)).toEqual([]);
    expect(finishedAway([], [], "a")).toEqual([]);
  });
});
