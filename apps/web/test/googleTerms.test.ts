/**
 * The notice Google asks an app that uses Google Maps to give: the Crewtavo Terms say the app
 * includes Google Maps features and content and whose terms they come under, with both links, and
 * Settings → Maps says the same under the Google key. And the terms' version follows the text, so
 * owners and admins agree again when it changes.
 */
import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GOOGLE_MAPS_TERMS_URL, GOOGLE_PRIVACY_URL, TERMS_VERSION } from "@crewtavo/core/terms";
import { describe, expect, it, vi } from "vitest";
import { MapsSettings } from "../src/features/settings/MapsSettings";

vi.stubGlobal("location", { origin: "https://crew.kilo.test" });

const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../src/lib/session", () => ({
  useSession: () => session.current,
}));

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const terms = read("../../../TERMS");
/** The file's paragraphs as sentences on one line each, as the app flows them to read. */
const flowed = terms.replace(/\n +/g, " ");

/** Settings → Maps as it renders, with the company settings given (a Google key or not). */
const renderMaps = (maps: Record<string, unknown>) => {
  session.current = {
    userId: "user-1",
    role: "owner",
    permissions: [],
    company: { id: "company-1", name: "Kilo Gardens", settings: {} },
    profile: { full_name: "Fran Field", email: "fran@kilo.test", phone: null, color: null },
    config: { singleCompany: true },
    refresh: async () => undefined,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  client.setQueryData(["company", "company-1", "settings"], { maps });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MapsSettings)));
};

describe("the Google Maps notice", () => {
  it("is in the Crewtavo Terms, with Google's two links", () => {
    expect(GOOGLE_MAPS_TERMS_URL).toBe("https://maps.google.com/help/terms_maps/");
    expect(GOOGLE_PRIVACY_URL).toBe("https://policies.google.com/privacy");
    expect(flowed).toContain("Crewtavo includes Google Maps features and content.");
    expect(flowed).toContain(`subject to the then-current versions of the Google Maps/Google Earth Additional Terms of Service at ${GOOGLE_MAPS_TERMS_URL} and the Google Privacy Policy at ${GOOGLE_PRIVACY_URL}.`);
  });

  it("keeps the terms' version line with the version people agree to, and the file readable at 100 characters", () => {
    expect(terms.split("\n")[1]).toBe(`Version ${TERMS_VERSION}`);
    expect(terms.split("\n").every((line) => line.length <= 100)).toBe(true);
  });

  it("is under the Google key in Settings → Maps, key or no key, with both links", () => {
    for (const maps of [{}, { google_key: "AIzaSyD4iE2nVnW3k5q7eXxampleKey" }]) {
      const page = renderMaps(maps);
      expect(page).toContain("Google Maps features and content in Crewtavo are subject to the");
      expect(page).toContain(`href="${GOOGLE_MAPS_TERMS_URL}"`);
      expect(page).toContain(`href="${GOOGLE_PRIVACY_URL}"`);
      expect(page).toContain("Google Maps/Google Earth Additional Terms of Service");
      expect(page).toContain("Google Privacy Policy");
    }
  });

  it("comes after the key's own settings when there is one", () => {
    const page = renderMaps({ google_key: "AIzaSyD4iE2nVnW3k5q7eXxampleKey", google_places: true });
    const switches = page.indexOf("Suggest addresses from Google");
    const notice = page.indexOf("Google Maps features and content in Crewtavo");
    expect(switches).toBeGreaterThan(-1);
    expect(notice).toBeGreaterThan(switches);
  });
});
