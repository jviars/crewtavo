/**
 * Railway connected while Crewtavo deployed (services/railway.ts, "Connected while it deployed"):
 * crewtavo.com's guided setup hands a project token to POST /api/setup/railway, it waits,
 * encrypted, until the business is created, and becomes that business's Railway connection, so
 * the owner is never sent to Railway a second time. A stand-in answers for Supabase's tables and
 * for Railway, and keeps what each was asked.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";
import { decryptJson } from "../src/lib/crypto";
import { adminClient } from "../src/lib/supabase";
import { connectFromSetup } from "../src/services/railway";

type Row = Record<string, unknown>;
const PROJECT = "00000000-0000-4000-8000-00000000a001";
const ENVIRONMENT = "00000000-0000-4000-8000-00000000a003";
const TOKEN = "3f1c9a52-7d0e-4b1a-9c55-2f6f0e8a7b10";
/** A second token for the same project, as a setup left open in two tabs would make. */
const SECOND = "9b2d4c11-0a6f-4e2b-8d37-5c1e7f9a3b44";
const CO = "00000000-0000-4000-8000-0000000000c1";
const OWNER = "00000000-0000-4000-8000-0000000000a1";

let n = 0;
/** A Crewtavo on Railway with its own database address, so nothing is remembered between tests. */
const railwayEnv = (): Env => ({
  SUPABASE_URL: `http://127.0.0.1:${9100 + ++n}`,
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  CREWTAVO_SINGLE_COMPANY: "1",
  RAILWAY_PROJECT_ID: PROJECT,
  RAILWAY_ENVIRONMENT_ID: ENVIRONMENT,
  RAILWAY_SERVICE_ID: "00000000-0000-4000-8000-00000000a002",
  RAILWAY_PROJECT_NAME: "Crewtavo",
});

/**
 * Supabase's tables, as PostgREST answers for them, and Railway's API, which knows TOKEN and SECOND,
 * both for `tokenProject`. `railway` counts the calls made to Railway.
 */
function world(tables: Record<string, Row[]> = {}, tokenProject = PROJECT) {
  const seen = { railway: 0, tokens: [] as string[] };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (url.host === "backboard.railway.com") {
      seen.railway++;
      const sent = new Headers(init?.headers).get("Project-Access-Token") ?? "";
      seen.tokens.push(sent);
      if (sent !== TOKEN && sent !== SECOND) return Response.json({ errors: [{ message: "Not Authorized" }] });
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      if (query.includes("projectToken")) return Response.json({ data: { projectToken: { projectId: tokenProject, environmentId: ENVIRONMENT } } });
      return Response.json({ data: { project: { name: "Crewtavo", services: { edges: [] } } } });
    }
    if (url.pathname === "/auth/v1/settings") return Response.json({});
    if (url.pathname === "/auth/v1/admin/users") return Response.json({ users: [], aud: "authenticated" });
    if (url.pathname === "/rest/v1/rpc/rate_limit_hit") return Response.json(true);
    const table = url.pathname.match(/^\/rest\/v1\/(\w+)$/)?.[1];
    if (!table) throw new Error(`unexpected ${method} ${url}`);
    const rows = (tables[table] ??= []);
    const filters = [...url.searchParams].filter(([, value]) => value.startsWith("eq.")).map(([column, value]) => [column, value.slice(3)] as const);
    const match = (row: Row) => filters.every(([column, value]) => String(row[column]) === value);
    if (method === "GET") return Response.json(rows.filter(match));
    if (method === "DELETE") {
      tables[table] = rows.filter((row) => !match(row));
      return new Response(null, { status: 204 });
    }
    if (method === "POST") {
      const row = JSON.parse(String(init?.body)) as Row;
      const keys = (url.searchParams.get("on_conflict") ?? (table === "app_secrets" ? "name" : "company_id,provider")).split(",");
      const at = rows.findIndex((r) => keys.every((k) => r[k] === row[k]));
      const keep = (new Headers(init?.headers).get("Prefer") ?? "").includes("ignore-duplicates");
      if (at < 0) rows.push(row);
      else if (!keep) rows[at] = { ...rows[at], ...row };
      return new Response(null, { status: 201 });
    }
    throw new Error(`unexpected ${method} ${url}`);
  });
  return { tables, seen };
}

const status = async (env: Env) => ((await (await app.request("/api/setup", {}, env)).json()) as { railwayToken: string | null }).railwayToken;
const hand = (env: Env, token: unknown = TOKEN) =>
  app.request("/api/setup/railway", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) }, env);

afterEach(() => vi.unstubAllGlobals());

describe("GET /api/setup, railwayToken", () => {
  it("wants a token on a new Crewtavo on Railway, and says when one is waiting", async () => {
    world();
    expect(await status(railwayEnv())).toBe("wanted");
    world({ app_secrets: [{ name: "railway_setup", ciphertext: "v1.x.y" }] });
    expect(await status(railwayEnv())).toBe("held");
  });

  it("says a business was connected with one, and nothing once the owner connected it themselves", async () => {
    world({ companies: [{ id: CO }], integrations: [{ company_id: CO, provider: "railway", status: "connected", settings: { method: "token", by: "setup" } }] });
    expect(await status(railwayEnv())).toBe("used");
    world({ companies: [{ id: CO }], integrations: [{ company_id: CO, provider: "railway", status: "connected", settings: { method: "oauth" } }] });
    expect(await status(railwayEnv())).toBeNull();
    world({ companies: [{ id: CO }] });
    expect(await status(railwayEnv())).toBeNull();
  });

  it("is nothing off Railway", async () => {
    world();
    const { RAILWAY_PROJECT_ID: _p, RAILWAY_ENVIRONMENT_ID: _e, RAILWAY_SERVICE_ID: _s, ...compose } = railwayEnv();
    expect(await status(compose)).toBeNull();
  });
});

describe("POST /api/setup/railway", () => {
  it("keeps a token Railway says is for this project, encrypted, and then wants no other", async () => {
    const { tables, seen } = world();
    const env = railwayEnv();
    expect((await hand(env)).status).toBe(201);
    expect(tables.app_secrets).toHaveLength(1);
    const kept = tables.app_secrets![0] as { name: string; ciphertext: string };
    expect(kept.ciphertext).not.toContain(TOKEN);
    expect(await decryptJson(env, kept.ciphertext)).toEqual({ token: TOKEN });
    expect(seen.tokens.every((t) => t === TOKEN)).toBe(true);
    expect(await status(env)).toBe("held");
    // Another token, even a good one for this project, is turned away, and Railway isn't asked about it.
    const asked = seen.railway;
    expect((await hand(env, SECOND)).status).toBe(409);
    expect(seen.railway).toBe(asked);
    expect(await decryptJson(env, (tables.app_secrets![0] as { ciphertext: string }).ciphertext)).toEqual({ token: TOKEN });
  });

  it("says yes to the same token again, when its first answer got lost on the way back", async () => {
    const { tables, seen } = world();
    const env = railwayEnv();
    expect((await hand(env)).status).toBe(201);
    const asked = seen.railway;
    expect((await hand(env)).status).toBe(201);
    expect(seen.railway).toBe(asked);
    expect(tables.app_secrets).toHaveLength(1);
  });

  it("turns away a token for another project, and one Railway doesn't know", async () => {
    const other = world({}, "00000000-0000-4000-8000-00000000beef");
    const res = await hand(railwayEnv());
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/different Railway project/);
    expect(other.tables.app_secrets ?? []).toHaveLength(0);

    const unknown = world();
    expect((await hand(railwayEnv(), "11111111-2222-4333-8444-555555555555")).status).toBe(400);
    expect(unknown.tables.app_secrets ?? []).toHaveLength(0);
  });

  it("never sends Railway something that isn't shaped like a token", async () => {
    const { seen } = world();
    for (const bad of ["short", "has spaces in the middle of it", "line\nbreak-0000000000", "x".repeat(401), 42]) {
      expect((await hand(railwayEnv(), bad)).status).toBe(400);
    }
    expect(seen.railway).toBe(0);
  });

  it("is closed once there's a business, and doesn't exist off Railway", async () => {
    const { seen } = world({ companies: [{ id: CO }] });
    expect((await hand(railwayEnv())).status).toBe(409);
    expect(seen.railway).toBe(0);
    const { RAILWAY_PROJECT_ID: _p, RAILWAY_ENVIRONMENT_ID: _e, RAILWAY_SERVICE_ID: _s, ...compose } = railwayEnv();
    expect((await hand(compose)).status).toBe(404);
    expect((await hand({ ...railwayEnv(), CREWTAVO_SINGLE_COMPANY: undefined })).status).toBe(404);
  });
});

describe("connectFromSetup", () => {
  it("makes the waiting token the new business's Railway connection, without asking Railway again", async () => {
    const env = railwayEnv();
    const { tables, seen } = world();
    expect((await hand(env)).status).toBe(201);
    const asked = seen.railway;
    tables.companies = [{ id: CO }];

    expect(await connectFromSetup(env, adminClient(env), CO, OWNER)).toBe(true);
    expect(seen.railway).toBe(asked);
    expect(tables.integrations).toEqual([expect.objectContaining({ company_id: CO, provider: "railway", status: "connected", connected_by: OWNER, settings: { method: "token", by: "setup" } })]);
    const secret = tables.integration_secrets![0] as { ciphertext: string };
    expect(await decryptJson(env, secret.ciphertext)).toEqual({ api_key: TOKEN, extra: { method: "token" } });
    // It stops waiting, and setup's screens are told it was used.
    expect(tables.app_secrets).toHaveLength(0);
    expect(await status(env)).toBe("used");
  });

  it("does nothing when no token came, as on a Crewtavo deployed from Railway's template page", async () => {
    const env = railwayEnv();
    const { tables } = world({ companies: [{ id: CO }] });
    expect(await connectFromSetup(env, adminClient(env), CO, OWNER)).toBe(false);
    expect(tables.integrations ?? []).toHaveLength(0);
  });

  it("lets the business be created when the token can't be read, and stops holding it", async () => {
    const env = railwayEnv();
    const { tables } = world({ app_secrets: [{ name: "railway_setup", ciphertext: "v1.not.ours" }] });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await connectFromSetup(env, adminClient(env), CO, OWNER)).toBe(false);
    quiet.mockRestore();
    expect(tables.integrations ?? []).toHaveLength(0);
    expect(tables.app_secrets).toHaveLength(0);
  });
});
