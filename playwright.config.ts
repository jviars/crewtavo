/**
 * Browser tests for the core flows, against the local stack (see "Browser tests" in README.md):
 *   npx supabase start, npm run seed:demo, then `npm run test:browser`.
 * Playwright starts the API (`npm run dev:api` on :8787) unless it's already running, and serves a
 * production build of the web app on :4173 (reusing a running one, except in CI).
 */
import { defineConfig, devices } from "@playwright/test";

const CI = Boolean(process.env.CI);
const WEB = process.env.CREWTAVO_WEB_URL ?? "http://localhost:4173";
const API = process.env.CREWTAVO_API_URL ?? "http://localhost:8787";
// The Spanish runs (e2e/*.es.spec.ts) have servers of their own, so the English runs are untouched: an API
// started with CREWTAVO_TEST_SPANISH=1 and a web build in mode spanish-test (see apps/web/src/testSpanish.ts).
// Neither switch exists in a real build. CREWTAVO_SKIP_SPANISH=1 doesn't start them (for English-only runs).
const ES_API_PORT = process.env.CREWTAVO_ES_API_PORT ?? "8788";
const ES_WEB_PORT = process.env.CREWTAVO_ES_WEB_PORT ?? "4174";
const ES_API = `http://localhost:${ES_API_PORT}`;
const ES_WEB = `http://localhost:${ES_WEB_PORT}`;
const SKIP_SPANISH = process.env.CREWTAVO_SKIP_SPANISH === "1";

export default defineConfig({
  testDir: "e2e",
  outputDir: "e2e/.results",
  // The flows share one demo company; each test makes its own client, so they can run side by side.
  fullyParallel: true,
  workers: CI ? 2 : 4,
  retries: CI ? 1 : 0,
  forbidOnly: CI,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: CI ? [["github"], ["html", { open: "never", outputFolder: "e2e/.report" }]] : [["list"], ["html", { open: "never", outputFolder: "e2e/.report" }]],
  globalTeardown: "./e2e/support/teardown.ts",
  use: {
    baseURL: WEB,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    timezoneId: "America/New_York", // the demo company's time zone, so "today" matches
    locale: "en-US",
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } }, dependencies: ["setup"], testIgnore: [/auth\.setup\.ts/, /\.es\.spec\.ts$/] },
    // Spanish: its own people (made by the tests), no sign-in setup, the Spanish servers below.
    { name: "spanish", use: { ...devices["Desktop Chrome"], locale: "es-US", baseURL: ES_WEB }, testMatch: /\.es\.spec\.ts$/ },
  ],
  webServer: [
    {
      // CI starts the API before seeding the demo company, so it's reused there too.
      command: "npm run dev:api",
      url: `${API}/api/health`,
      reuseExistingServer: true,
      timeout: 120_000,
      stdout: "ignore",
    },
    {
      // A production build, so the tests also cover chunking and screen prefetching. Built as `npm run
      // build` builds it (scripts/vite-build.mjs), with the memory it needs.
      command: "node ../../scripts/vite-build.mjs --logLevel warn && npx vite preview --port 4173 --strictPort",
      cwd: "apps/web",
      url: WEB,
      reuseExistingServer: !CI,
      // The build alone takes about two minutes on CI since the spreadsheet grid came in.
      timeout: 300_000,
      env: { CREWTAVO_API_URL: API },
    },
    ...(SKIP_SPANISH
      ? []
      : [
          {
            // The same API as above (same database), with Spanish on, and no scheduler so two don't run the background tasks.
            command: "npm run dev:api",
            url: `${ES_API}/api/health`,
            reuseExistingServer: true,
            timeout: 120_000,
            stdout: "ignore" as const,
            env: { CREWTAVO_TEST_SPANISH: "1", CREWTAVO_SCHEDULER: "off", CREWTAVO_DEV_API_PORT: ES_API_PORT, CREWTAVO_DEV_OUT: "dist/dev-es" },
          },
          {
            // A production build in mode spanish-test, served on its own port against the Spanish API.
            command: `node ../../scripts/vite-build.mjs --mode spanish-test --outDir dist-spanish-test --logLevel warn && npx vite preview --outDir dist-spanish-test --port ${ES_WEB_PORT} --strictPort`,
            cwd: "apps/web",
            url: ES_WEB,
            reuseExistingServer: !CI,
            timeout: 300_000,
            env: { CREWTAVO_API_URL: ES_API },
          },
        ]),
  ],
});
