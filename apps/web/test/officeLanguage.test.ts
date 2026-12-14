/**
 * The office's side of a client's language (package 2 of docs/spanish-support-work-left.md): the
 * client form's Preferred language field, the business's own Language in Settings → Company, and
 * the client import's Language / Idioma column. All three stay hidden or unfollowed while nobody
 * may choose a language (languageChoice off), and saving then can't erase a language already saved.
 */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NewClientDialog, toRow, type ClientFields } from "../src/features/clients/ClientForm";

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../src/lib/session", () => ({
  useSession: () => session.current,
  hasRole: () => true,
  can: () => true,
  isSub: () => false,
}));
const db = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));
vi.mock("../src/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/api")>()),
  api: { get: async () => ({}), put: async () => ({}), post: async () => ({}) },
  supabase: () => ({
    from: (table: string) => {
      if (table === "companies") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: { name: "Radford Lawn Care", slug: "radford", phone: null, email: null, website: null, address: {}, timezone: "America/New_York", currency: "USD", country: "US", trade_preset: "lawn_exterior" },
                error: null,
              }),
            }),
          }),
        };
      }
      // Every other table: a chain that answers empty rows however it's narrowed down.
      const empty = Promise.resolve({ data: [], error: null });
      const chain: Record<string, unknown> = {};
      return new Proxy(chain, {
        get: (target, prop) => {
          if (prop === "then") return empty.then.bind(empty);
          if (!(prop in target)) target[prop as string] = () => new Proxy(target, { get: (t, p) => (p === "then" ? empty.then.bind(empty) : t[p as string] ?? (() => new Proxy(t, { get: (tt, pp) => (pp === "then" ? empty.then.bind(empty) : tt[pp as string]) }))) });
          return target[prop as string];
        },
      });
    },
    rpc: async (fn: string) => (fn === "company_settings" ? { data: structuredClone(db.settings), error: null } : { data: null, error: null }),
  }),
}));

const COMPANY = "0f0f0f0f-0000-4000-8000-0000000000aa";
const asOffice = () => {
  session.current = {
    role: "office",
    permissions: [],
    userId: "u-me",
    company: { id: COMPANY, name: "Radford Lawn Care", trade_preset: "lawn_exterior", timezone: "America/New_York", country: "US", settings: {} },
    config: { singleCompany: true, platform: "railway", features: { email: true, sms: true } },
    refresh: async () => undefined,
  };
};

/** What a screen says, without its tags. */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

function render(element: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, element)));
}

const fields: ClientFields = { display_name: "Ana Ruiz", company_name: "", email: "", phone: "", lead_source: "", status: "active", locale: "es", tags: [], notes: "", custom: {} };

describe("the client form's language field", () => {
  it("is offered when anyone may choose a language, and missing while nobody may", () => {
    asOffice();
    setLanguageChoice(false);
    expect(text(render(createElement(NewClientDialog, { open: true, onClose: () => undefined, onCreated: () => undefined })))).not.toContain("Preferred language");
    setLanguageChoice(true);
    expect(text(render(createElement(NewClientDialog, { open: true, onClose: () => undefined, onCreated: () => undefined })))).toContain("Preferred language");
  });

  it("saves the client's language only while a choice exists, so saving with it off can't erase one", () => {
    setLanguageChoice(true);
    expect(toRow(fields)).toMatchObject({ locale: "es" });
    expect(toRow({ ...fields, locale: "" })).toMatchObject({ locale: null });
    setLanguageChoice(false);
    expect(toRow(fields)).not.toHaveProperty("locale");
  });
});
describe("the business's own language in Settings → Company", () => {
  // Settings screens fill their form in an effect, which a static render never runs, so what the
  // screen does with the language is checked in its source, as settingsMerge.test.ts checks saving.
  const code = readFileSync(fileURLToPath(new URL("../src/features/settings/CompanySettings.tsx", import.meta.url)), "utf8");

  it("offers it only while anyone may choose a language", () => {
    expect(code).toContain("languageChoice() && (");
    expect(code).toContain('locale: s.locale === "es" ? "es" : "en"');
  });

  it("saves it under settings.locale only while a choice exists, so saving other settings can't undo it", () => {
    expect(code).toContain('...(languageChoice() && { locale: v.locale === "es" ? "es" : "en" })');
    expect(code).toContain('rpc("merge_company_settings"');
  });

  it("reads a Language or Idioma column only while anyone may choose a language", () => {
    const dialog = readFileSync(fileURLToPath(new URL("../src/features/clients/ImportClientsDialog.tsx", import.meta.url)), "utf8");
    expect(dialog).toContain('TARGETS.filter((t) => t.key !== "locale")');
    expect(dialog).toContain("if (!languageChoice()) delete guessed.locale;");
  });
});
