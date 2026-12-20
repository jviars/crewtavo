/**
 * Spanish a part at a time (lib/spanish.ts, scripts/spanishParts.mjs): the first download stays
 * small, every file with words for people belongs to the app's first file or to a screen, and every
 * line a screen shows is in the first download or its area's part.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { listFiles } from "../../../scripts/i18n.mjs";
import { analyse, FIRST_BUDGET, firstSize, isSpanishChunk, type Found } from "../../../scripts/spanishParts.mjs";

let found: Found;
beforeAll(() => {
  found = analyse();
}, 60_000);

describe("Spanish by screen", () => {
  it("downloads well under the whole catalog before the first screen", () => {
    const first = firstSize(found);
    expect(first.lines + first.patterns, "the first Spanish download, compressed: what core pulls in (scripts/spanishParts.mjs) grew").toBeLessThan(FIRST_BUDGET);
  });

  it("finds every screen the app loads on its own, each with lines of its own", () => {
    // The screens of routes.tsx, the pages before the app (session.tsx), Tavo's side panel.
    for (const screen of ["home", "settings", "field", "hub", "signIn", "setup", "onboarding", "assistantPanel", "measure", "consent"]) expect(found.screens.has(screen), screen).toBe(true);
    expect(found.screens.get("settings")!.size).toBeGreaterThan(10);
  });

  it("reaches every file of the web app that has words for people", () => {
    const orphans = listFiles(["apps/web/src"]).filter((file) => !found.reached.has(file) && found.keysOf(file).length > 0);
    expect(orphans, "files whose lines no screen would load: imported in a way scripts/spanishParts.mjs doesn't follow?").toEqual([]);
  });

  it("has every line a screen shows in the first download or in its area's part", () => {
    for (const [screen, files] of found.screens) {
      const area = new Set(found.areas.get(found.areaOfScreen.get(screen)!) ?? []);
      for (const [file, keys] of files) for (const key of keys) expect(found.first.has(key) || area.has(key), `${screen}: ${file} "${key}"`).toBe(true);
    }
    for (const [area, keys] of found.areas) for (const key of keys) expect(found.first.has(key), `${area} "${key}"`).toBe(false);
  });

  it("gives each area one part, shared by its screens", () => {
    expect(found.areaOfScreen.get("roofing")).toBe("roofing");
    expect(found.areaOfScreen.get("roofVisit")).toBe("roofing");
    expect(found.areaOfScreen.get("hub")).toBe("hub");
    expect(found.areaOfScreen.get("signIn")).toBe("auth");
  });

  it("names the build's files of Spanish lines, and only those, es-…", () => {
    expect(isSpanishChunk(["\0virtual:spanish-first"])).toBe(true);
    expect(isSpanishChunk(["\0virtual:spanish-area:hub"])).toBe(true);
    expect(isSpanishChunk(["\0virtual:spanish-area:hub", "/src/features/hub/HubPage.tsx"])).toBe(false);
    expect(isSpanishChunk([])).toBe(false);
  });
});
