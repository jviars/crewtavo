/**
 * The browser tests turn Spanish on with a switch that exists only in their own builds (see
 * playwright.config.ts): the web build in mode "spanish-test" (src/testSpanish.ts) and the API started
 * with CREWTAVO_TEST_SPANISH=1 (apps/api/src/server.ts). This keeps it out of anything that ships:
 * no build path may mention either name, the server bundle defines the variable as "" (so esbuild
 * drops the line), and the web gate reads exactly MODE === "spanish-test".
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");
const NAMES = /spanish-test|CREWTAVO_TEST_SPANISH/;

describe("the test-only switch for Spanish", () => {
  it("is named by no production build path", () => {
    for (const path of ["Dockerfile", "package.json", "apps/web/package.json", "apps/web/vite.config.ts"]) {
      expect(read(path), path).not.toMatch(NAMES);
    }
    // The server build may name it only to define it away.
    const build = read("scripts/build-server.mjs").split("\n").filter((line) => !line.includes("define:"));
    expect(build.join("\n")).not.toMatch(NAMES);
  });

  it("is compiled out of the server bundle by defining it as an empty string", () => {
    const build = read("scripts/build-server.mjs");
    expect(build).toContain(`define: { "process.env.CREWTAVO_TEST_SPANISH": '""' }`);
    // In the options every bundle shares, not in one build only.
    expect(build.indexOf("const common = {")).toBeLessThan(build.indexOf("process.env.CREWTAVO_TEST_SPANISH"));
    expect(build.indexOf("process.env.CREWTAVO_TEST_SPANISH")).toBeLessThan(build.indexOf("const shipped"));
    expect(build).toContain("...common");
  });

  it("is read by the web only from the build's mode", () => {
    const gate = read("apps/web/src/testSpanish.ts")
      .split("\n")
      .filter((line) => line.trim() && !line.startsWith("//"));
    expect(gate).toEqual([
      'import { setLanguageChoice } from "@crewtavo/core/i18n";',
      'if (import.meta.env.MODE === "spanish-test") setLanguageChoice(true);',
    ]);
  });

  it("runs before the app reads the language: it is the web entry's first import", () => {
    const first = read("apps/web/src/main.tsx").split("\n").find((line) => line.startsWith("import "));
    expect(first).toBe('import "./testSpanish";');
  });

  it("is read by the API only as a variable set to 1", () => {
    const lines = read("apps/api/src/server.ts").split("\n").filter((line) => line.includes("CREWTAVO_TEST_SPANISH") && !line.trim().startsWith("//"));
    expect(lines).toEqual(['if (process.env.CREWTAVO_TEST_SPANISH === "1") setLanguageChoice(true);']);
  });

  it("is no longer needed for the choice itself, which is on in the source since 2026-12-19", () => {
    expect(read("packages/core/src/i18n/index.ts")).toMatch(/^let choosing = true;$/m);
  });
});
