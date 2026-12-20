/** Shared by englishSetup.test.ts and spanishSetup.test.ts: the sign-up and email stand-ins. */
import { TERMS_VERSION } from "@crewtavo/core";
import { vi } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";

export const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
  RESEND_API_KEY: "re_test",
  EMAIL_FROM: "Crewtavo <noreply@example.com>",
};
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
export const userToken = (sub: string) => `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub, role: "authenticated", exp: Math.floor(Date.now() / 1000) + 600 })}.c2ln`;

/** Made-up ids by order of first appearance, so rows can be compared. */
export function steady(rows: unknown): unknown {
  const seen = new Map<string, string>();
  const text = JSON.stringify(rows).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => {
    if (!seen.has(id)) seen.set(id, `id-${seen.size + 1}`);
    return seen.get(id)!;
  });
  return JSON.parse(text);
}

/** What POST /api/companies writes for a trade, in the order it asks. */
export async function signUp(trade: string, extra: Record<string, unknown> = {}) {
  const writes: Array<{ method: string; path: string; body: unknown }> = [];
  const services: Array<{ id: string; name: string }> = [];
  const checklists: Array<{ id: string; name: string }> = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "user-1", aud: "authenticated", role: "authenticated" });
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;
    if (url.pathname === "/rest/v1/rpc/create_company") return Response.json("company-1");
    if (url.pathname === "/rest/v1/companies" && method === "GET") return Response.json({ settings: {} });
    if (method !== "GET") writes.push({ method, path: url.pathname.replace("/rest/v1/", ""), body });
    // The rows asked back with the insert (select("id, name")).
    if (method === "POST" && url.pathname === "/rest/v1/services") {
      const rows = (body as Array<{ id: string; name: string }>).map((r) => ({ id: r.id, name: r.name }));
      services.push(...rows);
      return Response.json(rows, { status: 201 });
    }
    if (method === "POST" && url.pathname === "/rest/v1/checklist_templates") {
      const rows = (body as Array<{ name: string }>).map((r, i) => ({ id: `checklist-${i}`, name: r.name }));
      checklists.push(...rows);
      return Response.json(rows, { status: 201 });
    }
    return Response.json(method === "GET" ? [] : null, { status: method === "POST" ? 201 : 200 });
  });
  const res = await app.request(
    "/api/companies",
    { method: "POST", headers: { Authorization: `Bearer ${userToken("user-1")}`, "Content-Type": "application/json" }, body: JSON.stringify({ name: "Acme", trade_preset: trade, timezone: "America/Chicago", terms_version: TERMS_VERSION, ...extra }) },
    env,
  );
  return { status: res.status, writes: steady(writes) as typeof writes };
}

