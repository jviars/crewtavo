/**
 * The server's Supabase clients (lib/supabase.ts): one service-role client for each project and
 * key, shared by every caller, and requests to the database and Auth that give up when nothing
 * answers, rather than holding up a scheduled task for good. Storage moves whole files and isn't
 * timed.
 */
import type { Database } from "@crewtavo/core";
import { createClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { adminClient, timedFetch, userClient } from "../src/lib/supabase";

const URL_ = "https://abcd1234.supabase.co";
const env: Env = { SUPABASE_URL: URL_, SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" };

/** fetch that answers only when its signal gives up, as a connection that died without closing. */
function hangs() {
  const seen: Array<{ url: string; signal: AbortSignal | undefined }> = [];
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), signal: init?.signal ?? undefined });
    return new Promise((_, reject) => {
      if (init?.signal?.aborted) reject(init.signal.reason);
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
    });
  });
  return seen;
}

afterEach(() => vi.unstubAllGlobals());

describe("the service-role client", () => {
  it("is made once for each project and key, and shared", () => {
    expect(adminClient(env)).toBe(adminClient({ ...env }));
    expect(adminClient(env)).not.toBe(adminClient({ ...env, SUPABASE_SECRET_KEY: "sb_secret_other" }));
    expect(adminClient(env)).not.toBe(adminClient({ ...env, SUPABASE_URL: "https://efgh5678.supabase.co" }));
  });

  it("uses whatever fetch is in place when it asks, not the one there when it was made", async () => {
    const admin = adminClient(env);
    vi.stubGlobal("fetch", async () => Response.json([{ id: "first" }]));
    expect((await admin.from("companies").select("id")).data).toEqual([{ id: "first" }]);
    vi.stubGlobal("fetch", async () => Response.json([{ id: "second" }]));
    expect((await admin.from("companies").select("id")).data).toEqual([{ id: "second" }]);
  });
});

describe("requests that nothing answers", () => {
  it("give up on the database and Auth, as an error the caller reads, and aren't sent again", async () => {
    const seen = hangs();
    const db = createClient<Database>(URL_, "sb_secret_test", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: timedFetch(URL_, 50) } });
    const read = await db.from("companies").select("id");
    expect(read.error?.message).toContain("No answer within 0.05 seconds");
    const auth = await db.auth.admin.getUserById("00000000-0000-4000-8000-000000000001");
    expect(auth.error).toBeTruthy();
    // A read that times out isn't one supabase-js tries again: once each.
    expect(seen.map((s) => new URL(s.url).pathname)).toEqual(["/rest/v1/companies", "/auth/v1/admin/users/00000000-0000-4000-8000-000000000001"]);
  });

  it("leave Storage alone: a file can take as long as it takes", async () => {
    const seen: Array<AbortSignal | undefined> = [];
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init?.signal ?? undefined);
      return Response.json({ signedURL: "/object/sign/files/a.pdf?token=t" });
    });
    await adminClient(env).storage.from("files").createSignedUrl("a.pdf", 60);
    expect(seen).toEqual([undefined]);
  });

  it("still stop when the caller's own signal does", async () => {
    const seen = hangs();
    const mine = new AbortController();
    // A query is sent when it's awaited.
    const read = adminClient(env).from("companies").select("id").abortSignal(mine.signal).then((r) => r);
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    mine.abort();
    expect((await read).error?.message).toMatch(/abort/i);
    expect(seen[0]?.signal?.aborted).toBe(true);
  });

  it("time out for the signed-in person's client too", async () => {
    const seen = hangs();
    const mine = new AbortController();
    const read = userClient(env, "token").from("companies").select("id").abortSignal(mine.signal).then((r) => r);
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    // Not the caller's signal as it was: one that the timeout ends too.
    expect(seen[0]?.signal).not.toBe(mine.signal);
    expect(seen[0]?.signal?.aborted).toBe(false);
    mine.abort();
    await read;
  });
});
