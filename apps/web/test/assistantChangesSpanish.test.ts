/**
 * What Tavo's cards say about its steps and the changes it asks about or made, in Spanish, from what the
 * API wrote in English and a chat keeps (core ASSISTANT_TOOL_LABELS, assistantChat changeLabel and changeDetails),
 * and exactly as it wrote them in English. A name or a note somebody typed is never touched.
 */
import type { ChatChange } from "@crewtavo/core/assistantChat";
import { ASSISTANT_CHANGE_LABELS, ASSISTANT_TOOL_LABELS } from "@crewtavo/core/assistantWords";
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { changeWords, detailName, detailValue, hasOwnSummary, stepWords, summaryWords } from "../src/features/assistant/changeWords";
import { Thread } from "../src/features/assistant/Thread";

const session = { company: { id: "co", settings: {} }, role: "owner", userId: "u1", permissions: [], profile: { full_name: "Dana Lee" } };
vi.mock("../src/lib/session", async (original) => ({ ...(await original<typeof import("../src/lib/session")>()), useSession: () => session }));

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});
const spanish = () => {
  setLanguageChoice(true);
  setLocale("es");
};

const change = (over: Partial<ChatChange> = {}): ChatChange => ({ id: "c1", tool: "create_visit", label: "Schedule a visit", summary: "Visit for Ana on Thursday", details: [], state: "waiting", ...over });

describe("a step and a change's name", () => {
  it("are as the API wrote them in English", () => {
    expect(stepWords({ label: "Looked at a client" })).toBe("Looked at a client");
    expect(changeWords(change())).toBe("Schedule a visit");
  });

  it("read in Spanish, for every tool that looks or changes something", () => {
    spanish();
    for (const label of Object.values(ASSISTANT_TOOL_LABELS)) expect(stepWords({ label }), label).not.toBe(label);
    for (const label of Object.values(ASSISTANT_CHANGE_LABELS)) expect(changeWords({ label }), label).not.toBe(label);
    expect(stepWords({ label: "Looked at a client" })).toBe("Vio un cliente");
    expect(changeWords(change())).toBe("Programar una visita");
    expect(changeWords(change({ label: "Send an invoice" }))).toBe("Enviar una factura");
  });

  it("show the AI's own words as they are, and the change's name when it had none", () => {
    spanish();
    expect(summaryWords(change())).toBe("Visit for Ana on Thursday");
    expect(summaryWords(change({ summary: "Schedule a visit" }))).toBe("Programar una visita");
  });
});

describe("the lines on a change's card", () => {
  const details = (key: string, value: string) => [detailName(key), detailValue(key, value)];

  it("are as the API wrote them in English", () => {
    expect(details("Starts on", "2026-12-20")).toEqual(["Starts on", "2026-12-20"]);
    expect(details("Enabled", "Yes")).toEqual(["Enabled", "Yes"]);
    expect(details("Goes to", "1 clients")).toEqual(["Goes to", "1 clients"]);
  });

  it("read in Spanish where Crewtavo wrote the words, and leave what was typed alone", () => {
    spanish();
    expect(details("Starts on", "2026-12-20")).toEqual(["Empieza el", "2026-12-20"]);
    expect(details("Line1", "418 Birch Ln")).toEqual(["Línea 1", "418 Birch Ln"]);
    expect(details("Enabled", "Yes")).toEqual(["Activado", "Sí"]);
    expect(details("Client", "Not found (id ending 4f2a)")).toEqual(["Cliente", "No se encontró (id que termina en 4f2a)"]);
    expect(details("Goes to", "12 clients")).toEqual(["Va a", "12 clientes"]);
    expect(details("And", "3 more fields")).toEqual(["Y", "3 campos más"]);
    // A name or a note somebody typed stays as they wrote it, even when it looks like one of the words.
    expect(details("Notes", "Name: Mow the back lot")).toEqual(["Notas", "Name: Mow the back lot"]);
    expect(details("Mystery field", "As typed")).toEqual(["Mystery field", "As typed"]);
  });

  it("read a list of items that Crewtavo built from named parts", () => {
    spanish();
    // One named part alone reads as one where the whole value is Crewtavo's own.
    expect(detailValue("Repeat", "Every months: 3")).toBe("Cada (meses): 3");
    expect(detailValue("Lines", "Description: Mow · Quantity: 2 · Unit price: 40\nDescription: Edge · Quantity: 1\nand 3 more")).toBe(
      "Descripción: Mow · Cantidad: 2 · Precio unitario: 40\nDescripción: Edge · Cantidad: 1\ny 3 más",
    );
    expect(detailValue("Address", "City: Springfield, Region: IL")).toBe("Ciudad: Springfield, Estado o región: IL");
    expect(detailValue("Message", "Hello… (and 120 more characters)")).toBe("Hello… (y 120 caracteres más)");
  });
});

describe("a thread's card", () => {
  const claude = { id: "claude-sonnet-5-5", service: "claude" as const, name: "Sonnet 5.5", about: "" };
  const page = (ui: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(StaticRouter, { location: "/" }, ui)));
  const base = { files: [], context: null, thought: null, model: claude.id, created_at: "2026-12-06T10:00:00Z" };
  const question = { ...base, id: "q1", role: "user" as const, reply_to: null, current: true, text: "Book Ana", changes: [], steps: [], state: "done" as const };
  const answer = (changes: ChatChange[]) => ({ ...base, id: "a1", role: "assistant" as const, reply_to: "q1", current: true, text: "", changes, steps: [{ tool: "get_client", label: "Looked at a client", ok: true }], state: "waiting" as const });
  const html = (changes: ChatChange[]) => page(createElement(Thread, { messages: [question, answer(changes)], models: [claude], busy: false, actions: { retry: () => undefined, decide: () => undefined, show: () => undefined, build: () => undefined } }));
  const card = change({ details: [["Starts on", "2026-12-20"], ["Enabled", "Yes"]] });

  it("says a change's name once when the AI gave it no words of its own", () => {
    // The server writes the name in the words' place; shown under itself it read "Save to memory" then “Save to memory”.
    const named = (state: ChatChange["state"], id: string) => change({ id, tool: "remember", label: "Save to memory", summary: "Save to memory", state });
    expect(hasOwnSummary(named("waiting", "c1"))).toBe(false);
    expect(hasOwnSummary(change())).toBe(true);
    const waiting = html([named("waiting", "c1")]);
    expect(waiting.split("Save to memory").length - 1).toBe(1);
    expect(waiting).not.toContain("“Save to memory”");
    const done = html([named("done", "c2")]);
    expect(done).not.toContain("Save to memory: “Save to memory”");
    expect(done).not.toContain("“Save to memory”");
    // With words of its own, both still show: the name, and what the AI said it would do.
    const own = html([card, change({ id: "c2", state: "done" })]);
    expect(own).toContain("“Visit for Ana on Thursday”");
    expect(own).toContain("Schedule a visit: “Visit for Ana on Thursday”");
  });

  it("is in English as before", () => {
    const out = html([card]);
    expect(out).toContain("Schedule a visit");
    expect(out).toContain("Starts on");
    expect(out).toContain("Looked at a client");
  });

  it("is in Spanish: the steps, the change's name, its lines and how it ended", () => {
    spanish();
    const out = html([card, change({ id: "c2", state: "done" }), change({ id: "c3", state: "failed", label: "Send an invoice", summary: "" })]);
    expect(out).toContain("Vio un cliente");
    expect(out).toContain("Programar una visita");
    expect(out).toContain("Empieza el");
    expect(out).toContain("Activado");
    expect(out).toContain("Sí");
    expect(out).toContain("Enviar una factura");
    expect(out).not.toContain("Starts on");
    expect(out).not.toContain("Looked at a client");
  });
});
