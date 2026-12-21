/**
 * Tavo's memory on the web: Settings → AI assistants → Memory (features/settings/AssistantTavoTools.tsx)
 * shows only with the beta on. Owners and admins turn it on or off for everyone and manage the
 * business's memories; everyone else reads those, told everyone at the business can; each person
 * keeps their own, with Delete all. Nothing empty is boxed. In the chat, a memory saved or forgotten
 * leads there, and its card says who reads it in the person's language.
 */
import type { ChatMessage } from "@crewtavo/core/assistantChat";
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { detailName, detailValue } from "../src/features/assistant/changeWords";
import { Thread } from "../src/features/assistant/Thread";
import { AssistantMemorySettings } from "../src/features/settings/AssistantTavoTools";

const COMPANY = "0f0f0f0f-0000-4000-8000-000000000000";
const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../src/lib/session", () => ({
  useSession: () => session.current,
  hasRole: (s: { role: string }, ...roles: string[]) => s.role === "owner" || roles.includes(s.role),
}));
vi.mock("../src/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/api")>()),
  api: { get: async () => ({}) },
  supabase: () => ({}),
}));

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

const as = (role: string, options: { beta?: boolean; memory?: boolean } = {}) => {
  session.current = {
    role,
    permissions: [],
    userId: "u-me",
    company: { id: COMPANY, name: "Green Acres", settings: options.memory === false ? { assistants: { memory: false } } : {} },
    config: { features: { tavoBeta: options.beta !== false } },
    refresh: async () => undefined,
  };
};

const MEMORIES = [
  { id: "m1", text: "We never mow on Sundays", personal: false, user_id: "u-owner", created_at: "2026-12-20T10:00:00Z" },
  { id: "m2", text: "Give times in 24-hour format", personal: true, user_id: "u-me", created_at: "2026-12-19T10:00:00Z" },
];

function settings(rows = MEMORIES) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["assistant", COMPANY, "memory-rows"], rows);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(AssistantMemorySettings))));
}
/** The markup of one part of the section, by its test id: up to the next part, or the end. */
function part(html: string, id: string) {
  const start = html.indexOf(`data-testid="${id}"`);
  expect(start).toBeGreaterThan(-1);
  const next = html.indexOf("data-testid=", start + 1);
  return html.slice(start, next === -1 ? undefined : next);
}

describe("Settings → AI assistants → Memory", () => {
  it("is nowhere with the beta off, and not for subcontractors", () => {
    as("owner", { beta: false });
    expect(settings()).toBe("");
    as("subcontractor");
    expect(settings()).toBe("");
  });

  it("is where the chat's link lands", () => {
    as("field_crew");
    expect(settings()).toContain('id="memory"');
  });

  it("lets an owner or admin turn it off for everyone, and manage the business's memories", () => {
    for (const role of ["owner", "admin"]) {
      as(role);
      const html = settings();
      expect(html, role).toContain("Use Tavo&#x27;s memory");
      expect(html, role).toMatch(/<input[^>]*type="checkbox"[^>]*checked=""/);
      expect(part(html, "company-memories"), role).toContain("We never mow on Sundays");
      expect(part(html, "company-memories"), role).toContain('aria-label="Delete this memory"');
      expect(part(html, "company-memories"), role).toContain("keep out anything only some people should see");
    }
  });

  it("shows everyone else the business's memories to read only, and that everyone there reads them", () => {
    for (const role of ["office", "crew_lead", "field_crew"]) {
      as(role);
      const html = settings();
      expect(html, role).not.toContain("Use Tavo&#x27;s memory");
      const company = part(html, "company-memories");
      expect(company, role).toContain("We never mow on Sundays");
      expect(company, role).not.toContain("Delete this memory");
      expect(company, role).toContain("Everyone at the business reads these. Owners and admins add and change them.");
      // Their own: changed, deleted, and all deleted at once.
      const own = part(html, "own-memories");
      expect(own, role).toContain("Give times in 24-hour format");
      expect(own, role).toContain('aria-label="Delete this memory"');
      expect(own, role).toContain("Delete all");
    }
  });

  it("says so when an owner or admin turned it off", () => {
    as("office", { memory: false });
    expect(settings()).toContain("An owner or admin turned Tavo&#x27;s memory off");
    as("owner", { memory: false });
    const html = settings();
    expect(html).toContain("Off: Tavo doesn&#x27;t read or save memories.");
    expect(html).not.toMatch(/<input[^>]*type="checkbox"[^>]*checked=""/);
  });

  it("says quietly when there are none, without a box or Delete all", () => {
    as("office");
    const html = settings([]);
    expect(html).toContain("None yet.");
    expect(html).toContain("None yet. Tell Tavo to remember something in a chat, or add one here.");
    expect(html).not.toContain("Delete all");
    expect(html).not.toContain("empty-state");
  });
});

describe("in the chat", () => {
  const claude = { id: "claude-sonnet-5-5", service: "claude" as const, name: "Sonnet 5.5", about: "" };
  const base = { files: [], context: null, thought: null, model: claude.id, created_at: "2026-12-21T10:00:00Z", changes: [] };
  const thread = (steps: ChatMessage["steps"]) => {
    as("owner");
    const messages = [
      { ...base, id: "q1", role: "user" as const, reply_to: null, current: true, text: "Remember I like 24-hour times", steps: [], state: "done" as const },
      { ...base, id: "a1", role: "assistant" as const, reply_to: "q1", current: true, text: "", steps, state: "done" as const },
    ] as ChatMessage[];
    return renderToStaticMarkup(
      createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(Thread, { messages, models: [claude], busy: false, actions: { retry: () => undefined, decide: () => undefined, show: () => undefined, build: () => undefined } }))),
    );
  };

  it("a memory saved leads to where they're all kept", () => {
    expect(thread([{ tool: "remember", label: "Saved to memory", ok: true, changed: true }])).toContain('href="/settings?tab=assistants#memory"');
    expect(thread([{ tool: "forget", label: "Forgot a memory", ok: true, changed: true }])).toContain("Manage memory");
    expect(thread([{ tool: "remember", label: "Saved to memory", ok: false }])).not.toContain("Manage memory");
    expect(thread([{ tool: "get_client", label: "Looked at a client", ok: true }])).not.toContain("Manage memory");
  });

  it("a memory's card says who reads it, in Spanish too", () => {
    expect([detailName("Who reads it"), detailValue("Who reads it", "Only you")]).toEqual(["Who reads it", "Only you"]);
    setLanguageChoice(true);
    setLocale("es");
    expect([detailName("Memory"), detailValue("Memory", "Give times in 24-hour format")]).toEqual(["Recuerdo", "Give times in 24-hour format"]);
    expect([detailName("Who reads it"), detailValue("Who reads it", "Only you")]).toEqual(["Quién lo lee", "Solo tú"]);
    expect(detailValue("Who reads it", "Everyone at the business")).toBe("Todos en el negocio");
  });
});
