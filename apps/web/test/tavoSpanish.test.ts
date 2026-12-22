/**
 * Tavo's screens in Spanish: the composer, a thread, the model browser and chat's settings page read in
 * Spanish with the language switch on, and exactly as they did in English with it off.
 */
import type { ChatModel } from "@crewtavo/core/assistantChat";
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { assistantKeys, contextWords, streamFrom, type AssistantOptions, type ChatPrefs } from "../src/features/assistant/data";
import { greetingFor } from "../src/features/assistant/AssistantPage";
import { Composer, LEVELS } from "../src/features/assistant/Composer";
import { ModelBrowser, modelGroups } from "../src/features/assistant/ModelBrowser";
import { thoughtFor, Thread } from "../src/features/assistant/Thread";
import { ChatSettingsPage } from "../src/features/chat/ChatSettingsPage";
import { chatKeys } from "../src/features/chat/data";

const session = { company: { id: "co", settings: { team_chat: { enabled: true } } }, role: "owner", userId: "u1", permissions: [], profile: { full_name: "Dana Lee" } };
vi.mock("../src/lib/session", async (original) => ({ ...(await original<typeof import("../src/lib/session")>()), useSession: () => session }));

vi.mock("../src/lib/api", async (original) => ({ ...(await original<typeof import("../src/lib/api")>()), supabase: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }) }));

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});
const spanish = () => {
  setLanguageChoice(true);
  setLocale("es");
};

const claude: ChatModel = { id: "claude-sonnet-5-5", service: "claude", name: "Sonnet 5.5", about: "Quick and capable, for most asks" };
const options: AssistantOptions = { on: true, off_reason: null, read_only: false, limit: "full", models: [claude], model: claude.id, areas: [], name: "Dana" };
const prefs: ChatPrefs = { model: claude.id, thinking: "standard", access: { level: "ask", areas: [] }, recent: [] };

const page = (client: QueryClient, ui: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(StaticRouter, { location: "/" }, ui)));

describe("a question to Tavo", () => {
  it("says which language its person uses, as every other request does, so the answer and its cards are in it", async () => {
    const asked: Array<string | null> = [];
    vi.stubGlobal("fetch", async (_url: string, init: { headers: Record<string, string> }) => (asked.push(new Headers(init.headers).get("x-crewtavo-locale")), new Response("event: done\ndata: {}\n\n", { headers: { "content-type": "text/event-stream" } })));
    try {
      await streamFrom("/assistant/ask", {}, () => undefined).catch(() => undefined);
      spanish();
      await streamFrom("/assistant/ask", {}, () => undefined).catch(() => undefined);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(asked).toEqual(["en", "es"]);
  });
});

describe("the composer", () => {
  const html = () => page(new QueryClient(), createElement(Composer, { options, prefs, setPrefs: () => undefined, model: claude, busy: false, onSend: async () => true }));

  it("reads in English with the switch off", () => {
    const out = html();
    expect(out).toContain("Ask Tavo");
    expect(out).toContain("Attach photos or files");
    expect(out).toContain("Ask first");
  });

  it("reads in Spanish with the switch on", () => {
    spanish();
    const out = html();
    expect(out).toContain("Pregúntale a Tavo");
    expect(out).toContain("Adjuntar fotos o archivos");
    expect(out).toContain("Preguntar primero");
    expect(out).not.toContain("Attach photos or files");
  });

  it("puts a level's words and a model's note into Spanish, and the record it asks about", () => {
    expect(LEVELS.read.about).toBe("Reads and answers. Changes nothing.");
    expect(contextWords({ label: "Quote #12 · Smith roof" })).toBe("Quote #12 · Smith roof");
    spanish();
    expect(contextWords({ label: "Quote #12 · Smith roof" })).toBe("Cotización #12 · Smith roof");
    expect(contextWords({ label: "This job" })).toBe("Este trabajo");
    expect(contextWords({ label: "Dana's Lawn Care" })).toBe("Dana's Lawn Care");
  });
});

describe("a thread", () => {
  it("says how long it thought, in each language", () => {
    expect(thoughtFor(65_000)).toBe("Thought for 1m 5s");
    expect(thoughtFor(12_300)).toBe("Thought for 12s");
    spanish();
    expect(thoughtFor(65_000)).toBe("Pensó 1 min 5 s");
    expect(thoughtFor(400)).toBe("Pensó un momento");
  });

  it("greets in the language of the screen, with the weekday written in it", () => {
    const sunday = new Date(2026, 11, 6, 11, 15);
    expect(greetingFor(sunday, "Dana", 0.99)).toBe("Happy Sunday, Dana");
    spanish();
    expect(greetingFor(sunday, "Dana", 0.99)).toBe("Feliz domingo, Dana");
    expect(greetingFor(new Date(2026, 11, 3, 1, 15), "", 0)).toBe("¿Trabajando hasta tarde?");
  });

  it("asks for an OK in Spanish, counts the changes and says what was skipped", () => {
    const change = (id: string, state: "waiting" | "skipped" | "failed") => ({ id, tool: "schedule_visit", label: "Schedule a visit", summary: "Visit for Ana on Thursday", details: [] as Array<[string, string]>, state });
    const base = { files: [], context: null, steps: [], thought: null, model: claude.id, created_at: "2026-12-06T10:00:00Z" };
    const question = { ...base, id: "q1", role: "user" as const, reply_to: null, current: true, text: "Book Ana", changes: [], state: "done" as const };
    const answer = { ...base, id: "a1", role: "assistant" as const, reply_to: "q1", current: true, text: "", changes: [change("c1", "waiting"), change("c2", "waiting"), change("c3", "skipped"), change("c4", "failed")], state: "waiting" as const };
    const html = () => page(new QueryClient(), createElement(Thread, { messages: [question, answer], models: [claude], busy: false, actions: { retry: () => undefined, decide: () => undefined, show: () => undefined, build: () => undefined } }));
    const english = html();
    expect(english).toContain("Needs your OK");
    expect(english).toContain("2 changes");
    expect(english).toContain("Approve 2 of 2");
    expect(english).toContain("Skipped: Schedule a visit");
    expect(english).toContain("didn&#x27;t work.");
    spanish();
    const out = html();
    expect(out).toContain("Necesita tu aprobación");
    expect(out).toContain("2 cambios");
    expect(out).toContain("Aprobar 2 de 2");
    expect(out).toContain("Omitido: Programar una visita");
    expect(out).toContain("no funcionó.");
  });
});

describe("the model browser", () => {
  const model = (id: string, name: string, maker: string): ChatModel => ({ id, service: "openrouter", name, about: "", maker, context: 200_000, price: { in: 1, out: 4 } });
  const all = [model("acme/a", "Alpha", "Acme"), model("acme/b", "Bravo", "Acme")];

  it("counts what a search found in each language", () => {
    expect(modelGroups(all, [], "acme")[0]!.title).toBe("2 models");
    expect(modelGroups(all, [], "alpha")[0]!.title).toBe("1 model");
    spanish();
    expect(modelGroups(all, [], "acme")[0]!.title).toBe("2 modelos");
    expect(modelGroups(all, [], "alpha")[0]!.title).toBe("1 modelo");
  });

  it("is titled in Spanish with the switch on, with the context and the price", () => {
    const html = () => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
      client.setQueryData([...assistantKeys.all("co"), "models"], all);
      return page(client, createElement(ModelBrowser, { open: true, onClose: () => undefined, current: null, recent: [], onPick: () => undefined }));
    };
    expect(html()).toContain("Search by model or maker");
    spanish();
    const out = html();
    expect(out).toContain("Buscar por modelo o fabricante");
    expect(out).toContain("200K de contexto");
    expect(out).toContain("Todos los modelos");
  });
});

describe("chat's settings page", () => {
  const settings = {
    channels: [{ id: "ch1", kind: "text", name: "general", category: "Company", topic: null, crew_id: null, position: 0, archived: false }],
    rules: [],
    settings: [],
    roles: [
      { key: "owner", label: "Owner", custom: false, base_role: "owner", description: null, people: [{ id: "u1", name: "Dana Lee", color: null, photo: null }] },
      { key: "crew_lead", label: "Crew lead", custom: false, base_role: "crew_lead", description: null, people: [] },
    ],
    crews: [],
  };
  const html = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(chatKeys.settings("co"), settings);
    return page(client, createElement(ChatSettingsPage));
  };

  it("reads in English with the switch off", () => {
    const out = html();
    expect(out).toContain("Built-in roles");
    expect(out).toContain("Channel access");
    expect(out).toContain("Crew lead");
  });

  it("reads in Spanish with the switch on, the built-in roles by their Spanish names", () => {
    spanish();
    const out = html();
    expect(out).toContain("Roles integrados");
    expect(out).toContain("Acceso a los canales");
    expect(out).toContain("Jefe de cuadrilla");
    expect(out).toContain("Dueño");
    expect(out).not.toContain("Built-in roles");
  });
});
