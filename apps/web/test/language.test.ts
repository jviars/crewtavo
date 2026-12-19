/**
 * Whose language the app is in (lib/i18n.tsx): always the signed-in person's own, never one left on
 * a shared device by whoever used it before; a language picked on the sign-in page is saved with
 * the person who then signs in; opening in Spanish never hangs on its file; a language that can't
 * be kept doesn't reload the page for ever; and dates follow the language of the screen.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getLocale, LOCALES, setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getToasts } from "../src/lib/toast";

const {
  askedHere, canReloadInto, clientLocale, deviceLocale, followProfile, forgetLanguageAtSignOut, inEnglish, intlLocale, languageAtSignIn, loadSpanish, noteAsked, onSpanishScreen, openingLocale,
  pickAtSignIn, pickedAtSignIn, PICK_LASTS_MS, screenIntlLocale, screenLang, setBeforeTheApp, showScreenLang, spanishDidntLoad, startLocale, switchLocale, tellIfSpanishDidntLoad,
} = await import("../src/lib/i18n");
const { formatDay } = await import("../src/lib/format");
const { api } = await import("../src/lib/api");
const { publicFetch } = await import("../src/lib/publicApi");

installSpanish();

/** A device's storage, which a test can fill up (nothing more can be written). */
function storageOf(store: Map<string, string>, state: { full: boolean }) {
  return {
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (state.full) throw new Error("QuotaExceededError");
      store.set(k, v);
    },
    removeItem: (k: string) => void store.delete(k),
  };
}

const device = new Map<string, string>();
const tab = new Map<string, string>();
const state = { full: false };
const reload = vi.fn();
const page = { pathname: "/field", search: "", reload };
const SIGNED_IN = "sb-crew-auth-token";

beforeEach(() => {
  device.clear();
  tab.clear();
  state.full = false;
  reload.mockClear();
  Object.assign(page, { pathname: "/field", search: "" });
  const local = storageOf(device, state);
  // Object.keys(localStorage) is how a saved sign-in is found.
  vi.stubGlobal("localStorage", new Proxy(local, { ownKeys: () => [...device.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }));
  vi.stubGlobal("sessionStorage", storageOf(tab, state));
  vi.stubGlobal("window", { location: page });
  vi.stubGlobal("document", { documentElement: { lang: "en" } });
  setLocale("en");
  setLanguageChoice(true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setLocale("en");
  setLanguageChoice(false);
});

/** Their profile's language is saved by the server; here, by the test. */
const saving = () => {
  const saved: string[] = [];
  return { saved, save: async (locale: string) => void saved.push(locale) };
};

describe("with no choice of language", () => {
  beforeEach(() => setLanguageChoice(false));

  it("opens in English, whatever the device kept for whoever is signed in", async () => {
    device.set(SIGNED_IN, "{}");
    device.set("crewtavo.locale", "es");
    const load = vi.fn();
    await startLocale();
    expect(getLocale()).toBe("en");
    expect(load).not.toHaveBeenCalled();
  });

  it("stays in English for someone whose profile says Spanish, and keeps nothing of it on the device", async () => {
    device.set(SIGNED_IN, "{}");
    device.set("crewtavo.locale", "es");
    await startLocale();
    const maria = saving();
    await followProfile("es", maria.save);
    expect(reload).not.toHaveBeenCalled();
    expect(maria.saved).toEqual([]);
    expect(deviceLocale()).toBeNull();
    expect(getLocale()).toBe("en");
  });
});

describe("the database's language checks", () => {
  it("stay in step with LOCALES", () => {
    const schema = (path: string) => readFileSync(fileURLToPath(new URL(`../../../supabase/schema/${path}`, import.meta.url)), "utf8");
    const checkedLocales = (table: string, constraint: string) => {
      const line = schema(`public/tables/${table}.sql`).split("\n").find((row) => row.includes(`CONSTRAINT ${constraint}`));
      expect(line, `${table}.${constraint}`).toBeTruthy();
      return [...line!.matchAll(/'([a-z]{2})'::text/g)].map((match) => match[1]);
    };
    expect(checkedLocales("profiles", "profiles_locale_check")).toEqual([...LOCALES]);
    expect(checkedLocales("clients", "clients_locale_check")).toEqual([...LOCALES]);
    expect(checkedLocales("companies", "companies_locale_check")).toEqual([...LOCALES]);
  });
});

describe("the language on API requests", () => {
  it("goes with them only while people may choose a language", async () => {
    const sent: Array<Record<string, string> | undefined> = [];
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(init?.headers as Record<string, string> | undefined);
      return Response.json({ ok: true });
    });
    setLocale("es");
    await api.get("/try");
    expect(sent[0]?.["X-Crewtavo-Locale"]).toBe("es");
    setLanguageChoice(false);
    await api.get("/try");
    expect(sent[1]?.["X-Crewtavo-Locale"]).toBeUndefined();
  });

  it("goes with public client requests too, and a fixed server error is Spanish even before the server knows the page's language", async () => {
    const sent: Array<Record<string, string> | undefined> = [];
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(init?.headers as Record<string, string> | undefined);
      return Response.json({ error: "That code isn't valid. Check the spelling and try again." }, { status: 400 });
    });
    setLocale("es");
    await expect(publicFetch("/try")).rejects.toMatchObject({ message: "Ese código no es válido. Revise la ortografía e intente de nuevo." });
    expect(sent[0]?.["X-Crewtavo-Locale"]).toBe("es");
    setLocale("en");
    setLanguageChoice(false);
    await expect(publicFetch("/try")).rejects.toMatchObject({ message: "That code isn't valid. Check the spelling and try again." });
    expect(sent[1]?.["X-Crewtavo-Locale"]).toBeUndefined();
  });
});

describe("a shared device", () => {
  it("is English for the next person: Maria's Spanish leaves with her when she signs out", async () => {
    // Maria, who uses Spanish, signed in on the shop tablet: it holds her language, and that My day asked her.
    device.set(SIGNED_IN, "{}");
    await startLocale();
    await followProfile("es", saving().save);
    noteAsked("maria");
    expect(deviceLocale()).toBe("es");
    // (The page reloads into her Spanish.)
    expect(reload).toHaveBeenCalledTimes(1);
    reload.mockClear();
    setLocale("es");

    // She signs out.
    device.delete(SIGNED_IN);
    forgetLanguageAtSignOut();
    expect(deviceLocale()).toBeNull();
    expect(askedHere("maria")).toBe(false);
    expect(getLocale()).toBe("en");
    expect([...device.keys()].filter((k) => k.startsWith("crewtavo.locale"))).toEqual([]);

    // Bob, who never chose a language, signs in: English, nothing reloads into Spanish, nothing is saved for him.
    device.set(SIGNED_IN, "{}");
    const bob = saving();
    await followProfile(null, bob.save);
    expect(reload).not.toHaveBeenCalled();
    expect(bob.saved).toEqual([]);
    expect(deviceLocale()).toBeNull();
    expect(askedHere("bob")).toBe(false);
  });

  it("doesn't open in a language left on it by someone before (an older version never cleared it)", async () => {
    device.set("crewtavo.locale", "es");
    await startLocale();
    expect(getLocale()).toBe("en");
    expect(deviceLocale()).toBeNull();
    expect(openingLocale("es", false, null)).toBe("en");
    // Signed in, it's theirs; picked on the sign-in page a moment ago, it's for whoever signs in next.
    expect(openingLocale("es", true, null)).toBe("es");
    expect(openingLocale("es", false, "es")).toBe("es");
    expect(openingLocale(null, true, null)).toBe("en");
  });

  it("opens a client's page in English until its data says whose language it is, never in a staff member's left on the device", async () => {
    device.set(SIGNED_IN, "{}");
    device.set("crewtavo.locale", "es");
    page.pathname = "/hub/tok";
    await startLocale();
    expect(getLocale()).toBe("en");
    expect(document.documentElement.lang).toBe("en");
  });

  it("puts someone who is signed in with no choice of their own back in English, once, when the device still holds another's Spanish", async () => {
    // Bob signed in before the update, on a tablet Maria had left in Spanish: it opens in Spanish for him.
    device.set(SIGNED_IN, "{}");
    device.set("crewtavo.locale", "es");
    await startLocale();
    expect(getLocale()).toBe("es");
    await followProfile(null, saving().save);
    expect(deviceLocale()).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("changes nothing while the server is one from before languages (mid-update): it says nothing about theirs", async () => {
    device.set(SIGNED_IN, "{}");
    device.set("crewtavo.locale", "es");
    await startLocale();
    const none = saving();
    await followProfile(undefined, none.save);
    expect(deviceLocale()).toBe("es");
    expect(reload).not.toHaveBeenCalled();
    expect(none.saved).toEqual([]);
  });

  it("asks each person for themselves on My day", () => {
    noteAsked("maria");
    expect(askedHere("maria")).toBe(true);
    expect(askedHere("bob")).toBe(false);
  });
});

describe("a language picked on the sign-in page", () => {
  it("belongs to the person who then signs in: saved with them, so their bell and their pushes agree", async () => {
    pickAtSignIn("es");
    expect(deviceLocale()).toBe("es");
    expect(pickedAtSignIn()).toBe("es");
    // The page reloads into it; then Ana signs in. She had never chosen.
    expect(reload).toHaveBeenCalledTimes(1);
    setLocale("es");
    await startLocale().catch(() => undefined);
    const ana = saving();
    await followProfile(null, ana.save);
    expect(ana.saved).toEqual(["es"]);
    expect(deviceLocale()).toBe("es");
    // Used up: it isn't there for anyone after her.
    expect(pickedAtSignIn()).toBeNull();
  });

  it("is their newest choice, over what they chose before; the same choice saves nothing", () => {
    expect(languageAtSignIn("en", "es")).toEqual({ locale: "es", save: true });
    expect(languageAtSignIn("es", "es")).toEqual({ locale: "es", save: false });
    expect(languageAtSignIn(null, "en")).toEqual({ locale: "en", save: true });
    // No pick: their own, else English.
    expect(languageAtSignIn("es", null)).toEqual({ locale: "es", save: false });
    expect(languageAtSignIn(null, null)).toEqual({ locale: "en", save: false });
    expect(languageAtSignIn(undefined, null)).toEqual({ locale: "en", save: false });
  });

  it("never carries to the next person: it lapses when nobody signs in, and goes at sign-out", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-13T15:00:00Z"));
    pickAtSignIn("es");
    expect(pickedAtSignIn()).toBe("es");
    // Whoever picked it walked away. Bob signs in that afternoon.
    vi.setSystemTime(new Date(Date.parse("2026-11-13T15:00:00Z") + PICK_LASTS_MS + 1));
    expect(pickedAtSignIn()).toBeNull();
    await startLocale();
    expect(getLocale()).toBe("en");
    const bob = saving();
    await followProfile(null, bob.save);
    expect(bob.saved).toEqual([]);
    expect(deviceLocale()).toBeNull();

    pickAtSignIn("es");
    forgetLanguageAtSignOut();
    expect(pickedAtSignIn()).toBeNull();
  });

  it("is tried again later when it couldn't be saved with them, and their screens are in it meanwhile", async () => {
    pickAtSignIn("es");
    await followProfile(null, async () => {
      throw new Error("Failed to fetch");
    });
    expect(deviceLocale()).toBe("es");
    expect(pickedAtSignIn()).toBe("es");
    const later = saving();
    await followProfile(null, later.save);
    expect(later.saved).toEqual(["es"]);
  });
});

describe("opening the app in Spanish", () => {
  const lines = { installSpanish: () => undefined };

  it("doesn't hang on a blank screen: past a few seconds it opens in English", async () => {
    vi.useFakeTimers();
    // One bar: the file never arrives.
    const opening = loadSpanish(() => new Promise(() => undefined), 4000);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await opening).toBe(false);
    expect(getLocale()).toBe("en");
  });

  it("opens in English when the file can't be had at all, and in Spanish when it comes", async () => {
    expect(await loadSpanish(() => Promise.reject(new TypeError("Failed to fetch")), 4000)).toBe(false);
    expect(getLocale()).toBe("en");
    expect(await loadSpanish(async () => lines, 4000)).toBe(true);
    expect(getLocale()).toBe("es");
  });

  it("says so once, with a way to try again, and choosing Español again tries again", async () => {
    // Signed in as someone who uses Spanish, and the file didn't load: the app is in English.
    device.set(SIGNED_IN, "{}");
    device.set("crewtavo.locale", "es");
    vi.doMock("@crewtavo/core/i18n/es", () => {
      throw new Error("Failed to fetch dynamically imported module");
    });
    await startLocale();
    vi.doUnmock("@crewtavo/core/i18n/es");
    expect(getLocale()).toBe("en");
    expect(spanishDidntLoad()).toBe(true);

    const before = getToasts().length;
    tellIfSpanishDidntLoad();
    const told = getToasts().slice(before);
    expect(told).toHaveLength(1);
    expect(told[0]!.title).toBe("No se pudo cargar el español");
    expect(told[0]!.description).toContain("Crewtavo is in English for now");
    told[0]!.action!.onClick();
    expect(reload).toHaveBeenCalledTimes(1);
    // Not again at every reload of the same visit to the app.
    tellIfSpanishDidntLoad();
    expect(getToasts().slice(before)).toHaveLength(1);

    // The Español switch (the sign-in page's, or Settings → Profile): the app isn't in it, so it tries again.
    reload.mockClear();
    tab.delete("crewtavo.locale-reloaded");
    switchLocale("es");
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("a language the device can't keep", () => {
  it("doesn't reload for ever: with storage full, the page stays as it is", async () => {
    device.set(SIGNED_IN, "{}");
    await startLocale();
    state.full = true;
    // Their profile says Spanish, the device can't hold it: a reload would open in English again, and reload again.
    await followProfile("es", saving().save);
    expect(reload).not.toHaveBeenCalled();
    switchLocale("es");
    expect(reload).not.toHaveBeenCalled();
  });

  it("doesn't reload twice in a row into a language it still isn't in", () => {
    const now = Date.parse("2026-11-13T15:00:00Z");
    expect(canReloadInto("es", "es", null, now)).toBe(true);
    expect(canReloadInto("es", null, null, now)).toBe(false);
    expect(canReloadInto("en", null, null, now)).toBe(true);
    expect(canReloadInto("es", "es", `es:${now - 3_000}`, now)).toBe(false);
    // Into the other language, or a while later: fine.
    expect(canReloadInto("en", "en", `es:${now - 3_000}`, now)).toBe(true);
    expect(canReloadInto("es", "es", `es:${now - 60_000}`, now)).toBe(true);
  });
});

describe("the language the page says it's in (<html lang>)", () => {
  it("is Spanish on the crew's screens for someone using Spanish, and English on the office's, which still are", () => {
    for (const path of ["/field", "/field/visits/v1", "/chat", "/kb/p1", "/schedule", "/timesheets", "/paperwork/tok", "/inventory", "/inventory/locations/l1", "/inventory/orders/o1", "/", "/requests", "/requests/r1", "/clients", "/clients/c1", "/clients/duplicates", "/pipeline", "/jobs", "/jobs/j1", "/quotes", "/quotes/q1", "/invoices", "/invoices/i1", "/payouts", "/measure", "/paving", "/paving/p1", "/paving/calculator", "/paving/calculator/setup", "/paving/worksheets/w1", "/roofing", "/roofing/r1", "/roofing/packages", "/roofing/catalog", "/packages", "/snow", "/snow/report/v1", "/finance", "/metrics", "/equipment", "/equipment/e1", "/drive", "/drive/trash", "/automations", "/automations/r1", "/applicants", "/applicants/a1", "/booking", "/website", "/marketing", "/marketing/campaigns/c1", "/subs", "/subs/s1", "/subs/1099", "/apps", "/apps/stripe", "/kb", "/kb/new", "/kb/insights", "/kb/p1/edit", "/license"]) {
      expect(screenLang("es", path), path).toBe("es");
      expect(screenLang("en", path), path).toBe("en");
    }
    // The iPad site visit is the homeowner's screen, so it says their language too.
    for (const path of ["/roofing/r1/visit", "/roofing/r1/sign", "/roofing/r1/signed"]) expect(screenLang("es", path), path).toBe("es");
    for (const path of ["/chat/settings"]) expect(screenLang("es", path), path).toBe("en");
    expect(screenLang("es", "/settings", "?tab=profile")).toBe("es");
    expect(screenLang("es", "/settings", "?tab=company")).toBe("es");
    expect(screenLang("es", "/settings", "?tab=team")).toBe("es");
    expect(screenLang("es", "/settings", "?tab=custom-fields")).toBe("es");
    expect(screenLang("es", "/settings", "?tab=api")).toBe("es");
    expect(screenLang("es", "/settings", "?tab=maps")).toBe("es");
    expect(screenLang("es", "/settings", "?tab=license")).toBe("es");
  });

  it("is Spanish on the sign-in page for someone who picked Spanish there, whatever the address", () => {
    expect(screenLang("es", "/", "", false)).toBe("es");
    expect(screenLang("es", "/invoices/i1", "", false)).toBe("es");
    expect(screenLang("en", "/", "", false)).toBe("en");
  });

  it("follows the client on the pages clients open once they can choose a language, and stays English while they can't", () => {
    for (const path of ["/hub/tok", "/book/acme/estimate", "/u/tok", "/refer/tok", "/s/tok"]) {
      expect(screenLang("es", path), path).toBe("es");
      expect(screenLang("es", path, "", false), path).toBe("es");
      expect(screenIntlLocale("es", path), path).toBe("es-US");
      setLanguageChoice(false);
      expect(screenLang("es", path), path).toBe("en");
      expect(screenIntlLocale("es", path), path).toBe("en-US");
      setLanguageChoice(true);
    }
  });

  it("follows the screen as someone moves between them, and is right as the app opens", async () => {
    setLocale("es");
    showScreenLang("/field");
    expect(document.documentElement.lang).toBe("es");
    // Into the office: the words are English, and so is what a screen reader is told.
    showScreenLang("/chat/settings");
    expect(document.documentElement.lang).toBe("en");
    showScreenLang("/timesheets");
    expect(document.documentElement.lang).toBe("es");
    // Opening straight onto an office screen, signed in with Spanish on the device.
    device.set(SIGNED_IN, "{}");
    device.set("crewtavo.locale", "es");
    page.pathname = "/chat/settings";
    await startLocale();
    expect(getLocale()).toBe("es");
    expect(document.documentElement.lang).toBe("en");
    page.pathname = "/field";
    await startLocale();
    expect(document.documentElement.lang).toBe("es");
  });

  it("is set by the app's shell at every move, and the navigation says it's in Spanish on an English screen", async () => {
    const { readFileSync } = await import("node:fs");
    const shell = readFileSync(new URL("../src/components/shell/AppShell.tsx", import.meta.url), "utf8");
    expect(shell).toContain("showScreenLang(location.pathname, location.search);");
    expect(shell).toContain("}, [location.pathname, location.search]);");
    expect(shell).toContain('const shellLang = getLocale() === "es" ? "es" : undefined;');
    for (const part of ['<aside className="sidebar" id="sidebar" aria-label={t("Primary")} lang={shellLang} data-tip={icons ? "right" : undefined}>', '<header className="topbar" data-scrolled={scrolled || undefined} lang={shellLang}>', 'lang={shellLang} data-typing']) expect(shell).toContain(part);
    // And the sign-in page says its own.
    expect(readFileSync(new URL("../src/features/auth/LoginPage.tsx", import.meta.url), "utf8")).toContain("useEffect(() => showScreenLang(window.location.pathname, window.location.search, false), []);");
  });
});

describe("a client page's language", () => {
  it("is the client's own first, then the business's, then a Spanish browser only where there's no client yet", () => {
    vi.stubGlobal("navigator", { languages: ["es-US"], language: "es-US" });
    expect(clientLocale("es", "en", true)).toBe("es");
    expect(clientLocale("en", "es", true)).toBe("en");
    expect(clientLocale(null, "es", true)).toBe("es");
    expect(clientLocale(null, null, true)).toBe("es");
    // Only the booking form falls back to the browser: a client's own page never does.
    expect(clientLocale(null, null, false)).toBe("en");
    vi.stubGlobal("navigator", { languages: ["en-US"], language: "en-US" });
    expect(clientLocale(null, null, true)).toBe("en");
    setLanguageChoice(false);
    expect(clientLocale("es", "es", true)).toBe("en");
  });
});

describe("dates and times", () => {
  it("are Spanish on the screens that are in Spanish, and English on the office's, for someone using Spanish", () => {
    for (const path of ["/field", "/field/visits/v1", "/field/jobs", "/chat", "/chat/c1", "/kb", "/kb/p1", "/schedule", "/timesheets", "/messages", "/paperwork/tok", "/inventory", "/inventory/locations/l1", "/inventory/orders/o1", "/oauth/consent", "/", "/requests/r1", "/clients", "/clients/c1", "/pipeline", "/jobs", "/jobs/j1", "/quotes", "/quotes/q1", "/invoices", "/invoices/i1", "/payouts", "/measure", "/paving", "/paving/p1", "/paving/calculator", "/paving/calculator/setup", "/paving/worksheets/w1", "/roofing", "/roofing/r1", "/roofing/packages", "/roofing/catalog", "/packages", "/snow", "/snow/report/v1", "/finance", "/metrics", "/equipment", "/equipment/e1", "/drive", "/drive/trash", "/automations", "/automations/r1", "/applicants", "/applicants/a1", "/booking", "/website", "/marketing", "/marketing/postcards/p1", "/marketing/showcases/s1", "/subs", "/subs/s1", "/subs/1099", "/apps", "/apps/stripe", "/kb/new", "/kb/insights", "/kb/p1/edit", "/license"]) {
      expect(screenIntlLocale("es", path), path).toBe("es-US");
      expect(screenIntlLocale("en", path), path).toBe("en-US");
    }
    for (const path of ["/chat/settings"]) {
      expect(screenIntlLocale("es", path), path).toBe("en-US");
    }
    expect(onSpanishScreen("/messages")).toBe(true);
    // Settings: the tabs a one-person business opens are in Spanish, the rest of the office's aren't.
    for (const tab of ["profile", "company", "payments", "schedule", "prices", "memberships", "templates", "contracts", "client-notifications", "email", "calendars", "zones", "address", "hosting", "storage", "data", "team", "roles", "crews", "sales-areas", "custom-fields", "checklists", "weather", "assistants", "api", "maps", "license"]) {
      expect(onSpanishScreen("/settings", `?tab=${tab}`), tab).toBe(true);
    }
    expect(onSpanishScreen("/settings", "")).toBe(true);
    // An unknown tab opens Company or Profile.
    expect(onSpanishScreen("/settings", "?tab=nothing")).toBe(true);
  });

  it("are Spanish on the screens before the app (setup, onboarding), which have no route of their own, only while one shows", () => {
    // Without BeforeApp an office path that is still English stays English; with it, the setup screen shown there is Spanish.
    expect(screenIntlLocale("es", "/chat/settings")).toBe("en-US");
    setBeforeTheApp(true);
    try {
      expect(screenIntlLocale("es", "/chat/settings")).toBe("es-US");
      expect(screenLang("es", "/chat/settings", "", true)).toBe("es");
      expect(screenLang("en", "/chat/settings")).toBe("en");
      expect(screenIntlLocale("en", "/chat/settings")).toBe("en-US");
    } finally {
      setBeforeTheApp(false);
    }
    expect(screenIntlLocale("es", "/chat/settings")).toBe("en-US");
    // session.tsx puts it under every screen it shows before the app.
    expect(readFileSync(new URL("../src/lib/session.tsx", import.meta.url), "utf8")).toContain("<Suspense fallback={fallback}><BeforeApp />{children}</Suspense>");
  });

  it("follow the screen as it's drawn", () => {
    setLocale("es");
    page.pathname = "/field";
    expect(intlLocale()).toBe("es-US");
    expect(formatDay("2026-10-15T12:00:00")).toBe("jue, 15 de oct");
    page.pathname = "/chat/settings";
    expect(intlLocale()).toBe("en-US");
    expect(formatDay("2026-10-15T12:00:00")).toBe("Thu, Oct 15");
    page.pathname = "/finance";
    expect(intlLocale()).toBe("es-US");
  });

  it("are always English in a file that's downloaded, whatever screen it's made on", () => {
    setLocale("es");
    page.pathname = "/timesheets";
    expect(formatDay("2026-10-15T12:00:00")).toBe("jue, 15 de oct");
    expect(inEnglish(() => formatDay("2026-10-15T12:00:00"))).toBe("Thu, Oct 15");
    // And back to the screen's once the file is made, also when making it fails.
    expect(() => inEnglish(() => { throw new Error("no"); })).toThrow("no");
    expect(intlLocale()).toBe("es-US");
  });
});
