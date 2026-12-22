/**
 * What Tavo's chat shows of its work, with the beta switch on: what it said on the way folds away with
 * its steps, a message sent while it worked sits where it was read, what it made in a project is a card
 * with the design's name, and the docks above the box show only what's still to follow.
 */
import type { ChatMessage, ChatModel, ChatRun, ChatStep } from "@crewtavo/core/assistantChat";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import { describe, expect, it, vi } from "vitest";

const session = { company: { id: "co", settings: {} }, role: "owner", userId: "u1", permissions: [], profile: { full_name: "Dana Lee" }, config: { features: { tavoBeta: true } } };
vi.mock("../src/lib/session", async (original) => ({ ...(await original<typeof import("../src/lib/session")>()), useSession: () => session }));
vi.mock("../src/lib/html", () => ({ sanitizeHtml: (html: string) => html, isAppPath: (href: string) => href.startsWith("/") }));

const { Thread, workedFor } = await import("../src/features/assistant/Thread");
const { AgentDocks } = await import("../src/features/assistant/AgentDocks");
const { assistantKeys, MESSAGE_FIELDS, wireEvents, workedByAnswer } = await import("../src/features/assistant/data");
const { wholeEdits } = await import("../src/features/assistant/ProjectEdits");
const { detailLine } = await import("../src/features/assistant/changeWords");

const claude: ChatModel = { id: "claude-sonnet-5-5", service: "claude", name: "Sonnet 5.5", about: "" };
const base = { files: [], context: null, model: claude.id, created_at: new Date().toISOString(), changes: [], current: true, steps: [], thought: null };
const said = (id: string, text: string) => ({ ...base, id, role: "user", reply_to: null, text, state: "done" }) as ChatMessage;
const answer = (over: Partial<ChatMessage>) => ({ ...base, id: "a1", role: "assistant", reply_to: "q1", text: "", state: "done", ...over }) as ChatMessage;
const step = (tool: string, call_id: string, at: number, over: Partial<ChatStep> = {}): ChatStep => ({ tool, call_id, label: tool, ok: true, at, ...over });
const run = (over: Partial<ChatRun>): ChatRun => ({ id: "r1", chat_id: "c1", answer_id: "a1", kind: "answer", status: "running", pause_reason: null, stop_requested: false, rounds: 1, cost_usd: 0, created_at: "2026-12-21T10:00:00Z", updated_at: "2026-12-21T10:00:12Z", ...over });
const actions = { retry: () => undefined, decide: () => undefined, show: () => undefined, build: () => undefined };
const drawn = (element: ReactElement) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(StaticRouter, { location: "/" }, element)));
const thread = (messages: ChatMessage[], chatRun: ChatRun | null = null, busy = false) => drawn(createElement(Thread, { messages, models: [claude], busy, actions, chatId: "c1", run: chatRun }));

describe("a message sent while Tavo works", () => {
  const first = "Your price sheet is ready.";
  const messages = [
    said("q1", "Make a price sheet"),
    answer({ text: `${first}\n\nAdded patching.`, steps: [step("export_to_pdf", "t1", 0), step("read_sent_message", "q2", first.length), step("export_to_pdf", "t2", first.length)] }),
    said("q2", "Add patching too"),
  ];

  it("shows once, between what was answered before it and after it", () => {
    const out = thread(messages);
    const at = ["Make a price sheet", first, "Add patching too", "Added patching."].map((words) => out.indexOf(words));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(-1);
    expect(out.split("Add patching too")).toHaveLength(2);
    // Ask again belongs to the whole answer, once, at its end.
    expect(out.match(/aria-label="Ask again"/g)).toHaveLength(1);
  });

  it("stays at the end, as sent, until Tavo has read it", () => {
    const out = thread([messages[0]!, answer({ state: "working", steps: [step("list_services", "t1", 0)] }), messages[2]!], run({}), true);
    expect(out.indexOf("list_services")).toBeLessThan(out.indexOf("Add patching too"));
  });
});

describe("two streams of one answer", () => {
  const chat = { id: "c1", title: "Price sheet" };
  const rows = (client: QueryClient) => client.getQueryData<ChatMessage[]>(assistantKeys.messages("co", "c1"))!;
  const text = (client: QueryClient) => rows(client).find((row) => row.role === "assistant")!.text;
  const opened = (client: QueryClient) => wireEvents(client, "co", "c1", undefined, () => undefined);
  const working = (over: Partial<ChatMessage> = {}) => answer({ state: "working", ...over });

  // Sending "Put our phone number at the top as well" partway opened a second stream beside the first.
  it("write each word and step once, and add the message sent", () => {
    const client = new QueryClient();
    const first = opened(client);
    first.handle({ type: "start", chat, question: said("q1", "Make a price sheet"), answer: working() });
    first.handle({ type: "text", text: "Your price sheet " });
    const second = opened(client);
    // What the server had saved by then is behind what's on screen.
    second.handle({ type: "start", chat, question: said("q2", "Add patching too"), answer: working({ text: "Your" }) });
    for (const stream of [first, second]) {
      stream.handle({ type: "step", step: step("read_sent_message", "q2", 17) });
      stream.handle({ type: "text", text: "is ready." });
    }
    expect(rows(client).map((row) => row.id)).toEqual(["q1", "a1", "q2"]);
    expect(text(client)).toBe("Your price sheet is ready.");
    expect(rows(client).find((row) => row.id === "a1")!.steps).toHaveLength(1);
    // The one beside it closing doesn't end the answer; the answer's own stream does.
    second.finish();
    first.handle({ type: "text", text: " Patching is in." });
    expect(text(client)).toBe("Your price sheet is ready. Patching is in.");
    first.handle({ type: "done", answer: answer({ text: "All of it." }) });
    first.finish();
    expect(text(client)).toBe("All of it.");
  });

  // Sent as the last words were being written, a message was taken by no step, and sat there unanswered.
  it("go on to the message's own answer when the first one ended without taking it", () => {
    const client = new QueryClient();
    const first = opened(client);
    first.handle({ type: "start", chat, question: said("q1", "Make a price sheet"), answer: working() });
    const second = opened(client);
    second.handle({ type: "start", chat, question: said("q2", "Add patching too"), answer: working() });
    for (const stream of [first, second]) stream.handle({ type: "done", answer: answer({ text: "Your price sheet is ready." }) });
    second.handle({ type: "start", chat, question: said("q2", "Add patching too"), answer: working({ id: "a2", reply_to: "q2" }) });
    second.handle({ type: "text", text: "Patching is in." });
    // The first one's stream closing after that ends nothing of the second's, and doesn't have the chat
    // read again: a read begun before the new answer was saved would take it off the page.
    const reread = vi.spyOn(client, "invalidateQueries");
    const readAgain = () => reread.mock.calls.some(([what]) => (what!.queryKey as string[]).includes("messages"));
    first.finish();
    expect(readAgain()).toBe(false);
    second.handle({ type: "text", text: " $4 a foot." });
    expect(rows(client).map((row) => [row.id, row.role === "assistant" ? row.text : null, row.current])).toEqual([
      ["q1", null, true],
      ["a1", "Your price sheet is ready.", true],
      ["q2", null, true],
      ["a2", "Patching is in. $4 a foot.", true],
    ]);
    // The last one to close does.
    second.handle({ type: "done", answer: answer({ id: "a2", reply_to: "q2", text: "Patching is in. $4 a foot." }) });
    second.finish();
    expect(readAgain()).toBe(true);
  });

  it("carry on from a whole answer when the first one drops", () => {
    const client = new QueryClient();
    const first = opened(client);
    first.handle({ type: "start", chat, question: said("q1", "Make a price sheet"), answer: working() });
    const second = opened(client);
    second.handle({ type: "start", chat, question: said("q2", "Add patching too"), answer: working() });
    first.handle({ type: "text", text: "One two" });
    first.finish();
    second.handle({ type: "text", text: " four" });
    expect(text(client)).toBe("One two");
    second.handle({ type: "start", chat, question: null, answer: working({ text: "One two three four" }) });
    second.handle({ type: "text", text: " five" });
    expect(text(client)).toBe("One two three four five");
    second.finish();
  });

  it("let an OK given the moment it asked write on", () => {
    const client = new QueryClient();
    const first = opened(client);
    first.handle({ type: "start", chat, question: said("q1", "Book it"), answer: working() });
    first.handle({ type: "done", answer: answer({ state: "waiting", text: "Shall I?" }) });
    const second = opened(client);
    second.handle({ type: "start", chat, question: null, answer: working({ text: "Shall I?" }) });
    second.handle({ type: "text", text: " Booked." });
    expect(text(client)).toBe("Shall I? Booked.");
    first.finish();
    second.handle({ type: "text", text: " Done." });
    expect(text(client)).toBe("Shall I? Booked. Done.");
    second.finish();
  });
});

describe("what it said on the way", () => {
  it("folds away with the steps, so the answer is only its last words", () => {
    const note = "Checking who owes you.";
    const out = thread([said("q1", "Who owes us?"), answer({ text: `${note}\n\nTwo clients do.`, steps: [step("list_invoices", "t1", note.length)] })]);
    expect(out).toContain("Two clients do.");
    expect(out).not.toContain(note);
  });
});

describe("what it made in a project", () => {
  const edit = (version: number, action: "create" | "edit", frame = true) => ({ file_id: "f1", path: "directions/spring.html", action, version, added: 1, removed: 0, ...(frame ? { frame: { id: "fr1", project_id: "p1", title: "Spring flyer", kind: "flyer" } } : {}) });

  it("is a card with the design's name, once, however often it was written", () => {
    const out = thread([said("q1", "A flyer"), answer({ text: "Done.", steps: [step("put_board_frame", "t1", 0, { file_edit: edit(1, "create") }), step("put_board_frame", "t2", 0, { file_edit: edit(2, "edit") })] })]);
    expect(out.match(/aria-label="Open Spring flyer"/g)).toHaveLength(1);
    expect(out).toContain(">Flyer<");
    expect(out).not.toContain("directions/spring.html");
  });

  it("says Updated for a design an earlier answer made, and keeps the row for any other file", () => {
    expect(thread([said("q1", "Bigger"), answer({ text: "Done.", steps: [step("edit_file", "t1", 0, { file_edit: edit(3, "edit") })] })])).toContain("Flyer · Updated");
    expect(thread([said("q1", "Bigger"), answer({ text: "Done.", steps: [step("edit_file", "t1", 0, { file_edit: edit(3, "edit", false) })] })])).toContain("directions/spring.html");
  });
});

describe("a project file written more than once in an answer", () => {
  it("is one row with all its lines, and still New when the answer made it", () => {
    const edit = (version: number, action: "create" | "edit" | "delete", added: number, removed: number) => ({ file_id: "f2", path: "site.css", action, version, added, removed });
    expect(wholeEdits([edit(1, "create", 27, 0), edit(2, "edit", 1, 1), edit(3, "edit", 1, 1)])).toEqual([{ ...edit(3, "create", 27, 0), from: 1 }]);
    expect(wholeEdits([edit(4, "edit", 2, 0), edit(5, "delete", 0, 29)])).toEqual([{ ...edit(5, "delete", 2, 29), from: 4 }]);
  });
});

describe("the docks above the message box", () => {
  const docks = (chatRun: ChatRun | null, message: ChatMessage | null = null) => drawn(createElement(AgentDocks, { run: chatRun, answer: message, busy: false, onDecide: () => undefined }));
  const todos = (status: "done" | "in_progress") => [{ content: "Check quotes", status: "done" as const }, { content: "Draw the flyer", status }];

  it("show the to-dos while there's something on them to follow, and go once it's all done", () => {
    expect(docks(run({ todos: todos("in_progress") }))).toContain("1 of 2");
    expect(docks(run({ todos: todos("done") }))).toContain("2 of 2");
    expect(docks(run({ status: "done", todos: todos("done") }))).toBe("");
    // Stopped partway, what's left is still worth seeing.
    expect(docks(run({ status: "stopped", todos: todos("in_progress") }))).toContain("1 of 2");
  });

  it("ask one question at a time", () => {
    const q = (id: string, question: string) => ({ id, question, options: [{ label: "Yes" }, { label: "No" }], state: "waiting" });
    const out = docks(null, answer({ state: "waiting", questions: [q("t1:0", "Which crew?"), q("t1:1", "Which day?")] as unknown as ChatMessage["questions"] }));
    expect(out).toContain("Which crew?");
    expect(out).not.toContain("Which day?");
  });
});

describe("the words around an answer", () => {
  it("read every column a message is drawn from, its questions with them", () => {
    expect(MESSAGE_FIELDS).toMatchObject({ questions: true, steps: true, sources: true });
  });

  it("add up the runs that wrote one answer, and leave out one still going", () => {
    const row = (answer_id: string, from: string, to: string | null, cost_usd: number) => ({ answer_id, status: to ? ("done" as const) : ("running" as const), cost_usd, created_at: `2026-12-21T10:00:${from}Z`, ended_at: to && `2026-12-21T10:00:${to}Z` });
    expect(workedByAnswer([row("a1", "00", "05", 0.02), row("a1", "20", "27", 0.01), row("a2", "30", null, 0.01)])).toEqual({ a1: { ms: 12_000, cost: 0.03 } });
    expect([400, 12_000, 60_000, 192_000].map(workedFor)).toEqual(["1s", "12s", "1m", "3m 12s"]);
  });

  it("put a change's date, time and length as the rest of the app does", () => {
    expect(detailLine("Duration min", "15")).toEqual(["Duration", "15 min"]);
    expect(detailLine("Date", "2026-12-22")[1]).toBe("Tue, Dec 22, 2026");
    expect(detailLine("Title", "Look at the lot")).toEqual(["Title", "Look at the lot"]);
    expect(detailLine("Visit", "Lot sweeping · 2026-12-23\nPatch · 2026-12-24")).toEqual(["Visit", "Lot sweeping · Wed, Dec 23, 2026\nPatch · Thu, Dec 24, 2026"]);
    // A route's plan, day by day; what someone typed with a day in it stays as they typed it.
    expect(detailLine("Plan", "Date: 2026-12-23 · Crew: Alpha · Miles before: 12\nDate: 2026-12-24 · Crew: Alpha")[1]).toBe("Date: Wed, Dec 23, 2026 · Crew: Alpha · Miles before: 12\nDate: Thu, Dec 24, 2026 · Crew: Alpha");
    expect(detailLine("Title", "Mow · 2026-12-23")[1]).toBe("Mow · 2026-12-23");
    expect(detailLine("Visits put back", "2026-12-24 · Alpha · Birch Lane: Mow: 9:00 AM → 8:00 AM")[1]).toBe("Thu, Dec 24, 2026 · Alpha · Birch Lane: Mow: 9:00 AM → 8:00 AM");
    expect(detailLine("Change", "add to plan")).toEqual(["Change", "Put on the plan"]);
    expect(detailLine("Priority", "after_the_others")).toEqual(["Priority", "After the others"]);
    expect(detailLine("Not done because", "no_access")).toEqual(["Not done because", "Locked gate or no access"]);
    // What a storm bills, by how much fell: one with no depth is for anything deeper.
    expect(detailLine("Storm prices", "Up to inches: 3 · Price: 125\nPrice: 210")).toEqual(["Storm prices", "Up to 3 in: $125.00\nAnything deeper: $210.00"]);
    expect(detailLine("Shift series", "Yes")).toEqual(["Days after it", "Move along with it"]);
    expect(detailLine("Shift series", "No")).toEqual(["Days after it", "Stay where they are"]);
  });
});
