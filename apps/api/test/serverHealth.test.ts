/**
 * /api/health on the server itself (server.ts). Railway sends a new deployment traffic once this
 * answers 200, and keeps the previous one serving while it answers 503 (deploy/README.md, Updates),
 * so what it answers in each state of starting up (lib/startup.ts) is what makes an update safe.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { setStartup, type Startup } from "../src/lib/startup";

// server.ts starts listening as it loads; keep hold of the listener to close it afterwards.
const started = vi.hoisted(() => ({ listener: undefined as http.Server | undefined }));
vi.mock("@hono/node-server", async (importOriginal) => {
  const real = await importOriginal<typeof import("@hono/node-server")>();
  return { ...real, serve: (...args: Parameters<typeof real.serve>) => (started.listener = real.serve(...args) as http.Server) };
});

let port = 0;
const web = mkdtempSync(join(tmpdir(), "crewtavo-web-"));
writeFileSync(join(web, "index.html"), "<!doctype html><title>Crewtavo</title>");

beforeAll(async () => {
  port = await new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as AddressInfo;
      probe.close(() => resolve(free));
    });
  });
  // No database address, so the server doesn't run migrations itself: each test sets how they went.
  for (const [name, value] of Object.entries({ PORT: String(port), CREWTAVO_SCHEDULER: "off", CREWTAVO_STATIC_DIR: web, CREWTAVO_VERSION: "0.4.11" })) vi.stubEnv(name, value);
  for (const name of ["SUPABASE_DB_URL", "DATABASE_URL", "JWT_SECRET", "RAILWAY_PROJECT_ID", "RAILWAY_PUBLIC_DOMAIN", "CREWTAVO_SENTRY_DSN", "APP_URL"]) vi.stubEnv(name, "");
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  await import("../src/server");
  const listener = started.listener!;
  if (!listener.listening) await new Promise((resolve) => listener.once("listening", resolve));
});

afterEach(() => setStartup(null));

afterAll(async () => {
  await new Promise((resolve) => started.listener?.close(resolve));
  rmSync(web, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function health(state: Startup | null) {
  setStartup(state);
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    // A connection of its own each time: one kept open would hold up closing the server afterwards.
    http.get({ host: "127.0.0.1", port, path: "/api/health", agent: false }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }));
    }).on("error", reject);
  });
}

it("answers 200 once it's ready, and when nothing has checked Firebase yet", async () => {
  expect(await health(null)).toEqual({ status: 200, body: { ok: true, version: "0.4.11" } });
  expect(await health({ state: "ready" })).toEqual({ status: 200, body: { ok: true, version: "0.4.11" } });
});

it("answers 503 while Firebase is being checked, and after a failed check, so the previous version keeps serving", async () => {
  expect(await health({ state: "checking" })).toEqual({ status: 503, body: { ok: false, version: "0.4.11", starting: true } });
  expect(await health({ state: "failed", firstInstall: false, problem: "unreachable" })).toEqual({ status: 503, body: { ok: false, version: "0.4.11", problem: "unreachable" } });
  expect(await health({ state: "failed", firstInstall: false, problem: "wrong_credentials" })).toMatchObject({ status: 503 });
});

it("answers 503 on a brand-new instance that couldn't reach Firebase either, so its setup page can say why", async () => {
  expect(await health({ state: "failed", firstInstall: true, problem: "wrong_credentials" })).toEqual({ status: 503, body: { ok: false, version: "0.4.11", problem: "wrong_credentials" } });
  expect(await health({ state: "failed", problem: "not_configured" })).toMatchObject({ status: 503 });
});

it("answers 200 once Firebase has answered, whatever the last check said", async () => {
  expect(await health({ state: "ready" })).toEqual({ status: 200, body: { ok: true, version: "0.4.11" } });
});
