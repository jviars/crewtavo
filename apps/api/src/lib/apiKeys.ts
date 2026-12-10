/**
 * API keys (Settings → API and webhooks): what a business's own tools send to /api/v1, as
 * `Authorization: Bearer ctk_…`. A key is shown once when it's made and kept only as its SHA-256
 * (public.api_keys), so neither a copy of the database nor anyone at the business can read it back.
 *
 * A key acts for its business, not a person, with the server's own key (adminClient), every query
 * scoped to the key's company: it reads what the API offers and adds records only in the areas it was
 * given (packages/core/src/api.ts). It's limited to API_KEY_PER_MINUTE requests a minute, and it's
 * never anyone's sign-in: Crewtavo's other routes (requireUser) refuse it, so it gets no link that
 * opens Crewtavo without signing in, as an AI assistant gets none (noAssistants.ts).
 */
import { API_KEY_PER_MINUTE, API_KEY_PREFIX, API_KEY_SHOWN, toApiKeyAccess, type ApiKeyAccess } from "@crewtavo/core";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../env";
import { bearerToken } from "./auth";
import { HttpError } from "./http";
import { allow } from "./limit";
import { reportError } from "./monitoring";
import { adminClient } from "./supabase";

/** The key a request came with, once it's known to be good. */
export interface ApiKeyContext {
  id: string;
  name: string;
  companyId: string;
  access: ApiKeyAccess;
}

/** A new key: `ctk_` and 48 hex characters (24 random bytes). */
export function newApiKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return API_KEY_PREFIX + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The start of a key, shown to tell keys apart. */
export const apiKeyPrefix = (key: string) => key.slice(0, API_KEY_SHOWN);

/** What's kept of a key: its SHA-256, as hex. A key is 192 random bits, so nothing slower is needed. */
export async function hashApiKey(key: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Whether a bearer token is shaped like one of our keys (not a sign-in's token). */
export const looksLikeApiKey = (token: string | null | undefined): token is string => Boolean(token && /^ctk_[0-9a-f]{48}$/.test(token));

export const NO_KEY = "Send your Crewtavo API key as a bearer token: Authorization: Bearer ctk_… An owner or admin makes keys in Settings → API and webhooks.";
export const BAD_KEY = "That API key isn't one Crewtavo knows. It may have been revoked, or copied only in part.";
export const TOO_MANY = `This API key has made more than ${API_KEY_PER_MINUTE} requests in the last minute. Wait a minute and try again.`;

/** A key's last use is written at most once a minute, not on every request. */
const TOUCH_EVERY_MS = 60_000;

/**
 * Checks the request's key, counts it against the key's limit, and puts the key and its company on
 * the request (c.var.apiKey, c.var.companyId). Answers 401 for no key or one that isn't good, 429
 * past the limit.
 */
export const requireApiKey = createMiddleware<AppEnv>(async (c, next) => {
  const token = bearerToken(c.req.header("authorization"));
  if (!token) throw new HttpError(401, NO_KEY);
  if (!looksLikeApiKey(token)) throw new HttpError(401, BAD_KEY);
  const admin = adminClient(c.env);
  const { data: key, error } = await admin
    .from("api_keys")
    .select("id, company_id, name, level, areas, revoked_at, last_used_at")
    .eq("key_hash", await hashApiKey(token))
    .maybeSingle();
  if (error) throw new HttpError(503, "Crewtavo couldn't check the key just now. Try again in a moment.");
  if (!key || key.revoked_at) throw new HttpError(401, BAD_KEY);
  if (!(await allow(c.env, `api-key:${key.id}`, API_KEY_PER_MINUTE, 60))) {
    c.header("Retry-After", "60");
    throw new HttpError(429, TOO_MANY);
  }
  if (!key.last_used_at || Date.now() - Date.parse(key.last_used_at) > TOUCH_EVERY_MS) {
    const touched = await admin.from("api_keys").update({ last_used_at: new Date().toISOString() }).eq("id", key.id);
    if (touched.error) reportError(new Error(`Couldn't note an API key's use: ${touched.error.message}`));
  }
  c.set("apiKey", { id: key.id, name: key.name, companyId: key.company_id, access: toApiKeyAccess(key) });
  c.set("companyId", key.company_id);
  await next();
});
