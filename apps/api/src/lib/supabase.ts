import type { Database } from "@crewtavo/core";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../env";
import { HttpError } from "./http";
import { msg } from "@crewtavo/core/i18n";

const AUTH_OPTIONS = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } as const;

/**
 * How long one request to the database (/rest/v1) or to Auth (/auth/v1) may take before it's given
 * up on, so one that hangs (a connection that died without closing) can't hold up a scheduled task,
 * or a person's request, for good. Generous on purpose: a hosted Supabase project stops a statement
 * after 2 minutes by default, and the longest calls the API makes (trash_purge, merge_clients,
 * apply_price_change, web_rollup, the outbox's and the recurrence task's batches) take seconds.
 * Backups don't come through here (pg_dump does them), and Storage (/storage/v1) isn't timed: it
 * moves whole files, and its callers set their own limits.
 */
export const DB_REQUEST_TIMEOUT_MS = 5 * 60_000;

/**
 * fetch for a client of the project at `url`: its database and Auth requests stop after `ms`, or
 * when the caller's own signal says so, whichever is first; anything else goes as it came.
 */
export function timedFetch(url: string, ms = DB_REQUEST_TIMEOUT_MS): typeof fetch {
  // Worked out on the first request: createClient says what's wrong with an address that isn't one.
  let timed: string[] | undefined;
  return (input, init) => {
    timed ??= ["rest/v1/", "auth/v1/"].map((path) => new URL(path, url.endsWith("/") ? url : `${url}/`).href);
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!timed.some((prefix) => target.startsWith(prefix))) return fetch(input, init);
    const given = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const timeout = AbortSignal.timeout(ms);
    return fetch(input, { ...init, signal: given ? AbortSignal.any([given, timeout]) : timeout }).catch((error: unknown) => {
      // As an abort, which supabase-js answers with { error }. A TimeoutError on a read it would
      // send three more times, for 20 minutes in all.
      if (timeout.aborted && !given?.aborted) throw new DOMException(`No answer within ${ms / 1000} seconds`, "AbortError");
      throw error;
    });
  };
}

export function publishableKey(env: Env): string {
  const key = env.SUPABASE_PUBLISHABLE_KEY ?? env.SUPABASE_ANON_KEY;
  if (!env.SUPABASE_URL || !key) throw new HttpError(500, msg("Crewtavo isn't fully set up yet (missing the database settings). Ask whoever installed it to finish setup."));
  return key;
}

/** Acts as the signed-in user; Postgres RLS decides what it can see and change. */
export type Db = SupabaseClient<Database>;

export function userClient(env: Env, accessToken: string, headers: Record<string, string> = {}): Db {
  return createClient<Database>(env.SUPABASE_URL, publishableKey(env), {
    auth: AUTH_OPTIONS,
    global: { headers: { ...headers, Authorization: `Bearer ${accessToken}` }, fetch: timedFetch(env.SUPABASE_URL) },
  });
}

/**
 * Acts as the signed-in user for Crewtavo's own AI chat: the database holds the request to its
 * guards against what an AI reads, as it does an assistant connected from outside
 * (private.ai_acting, 20261203100300_ai_chat_guards.sql).
 */
export const aiChatClient = (env: Env, accessToken: string): Db => userClient(env, accessToken, { "X-Crewtavo-AI": "chat" });

/**
 * One for each project and key, made the first time it's asked for, rather than one for each of
 * hundreds of calls, each with its own Auth and Realtime. It holds no one's session (what it asks
 * of Auth, the admin API and the emailed links in routes/account.ts, keeps none), and nothing sets
 * its headers or opens a channel on it, so every caller can share it.
 */
const admins = new Map<string, Db>();

/**
 * Bypasses RLS. For what the person's own client (c.var.db) can't do: in a signed-in request, the
 * reads and writes RLS doesn't give their role (another member's profile, the business's settings,
 * a notification for someone else), and work with no signed-in person (webhooks, scheduled tasks,
 * signed client links, public booking forms), and the encrypted secrets table.
 *
 * Nothing stops it reaching another business's rows, so every query is limited to the business
 * that's been checked, or to rows already read under that limit. In a signed-in request that's
 * c.var.companyId, which requireCompany sets once it has found the person's active membership there
 * (requireApiKey sets it on /api/v1, for the key's business), never a company id from the request
 * that nothing has checked. Without a person, it's the business the signed link, key or form names.
 *
 * Wherever RLS lets the person do the work, use their own client instead.
 */
export function adminClient(env: Env): Db {
  const key = env.SUPABASE_SECRET_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY;
  if (!env.SUPABASE_URL || !key) throw new HttpError(500, msg("Crewtavo isn't fully set up yet (missing the database secret key). Ask whoever installed it to finish setup."));
  const id = `${env.SUPABASE_URL}\n${key}`;
  let admin = admins.get(id);
  if (!admin) admins.set(id, (admin = createClient<Database>(env.SUPABASE_URL, key, { auth: AUTH_OPTIONS, global: { fetch: timedFetch(env.SUPABASE_URL) } })));
  return admin;
}
