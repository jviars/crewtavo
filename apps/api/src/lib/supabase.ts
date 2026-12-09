/**
 * Database clients — Firebase edition.
 *
 * This module keeps the exact exports and signatures the rest of the codebase uses
 * (209 files import it), but the engine underneath is Firestore + Firebase Auth
 * instead of Supabase/PostgREST/GoTrue (see lib/firedb.ts, lib/fireauth.ts,
 * lib/firestorage.ts). No call site changes.
 *
 *   - userClient(env, token): verifies the Firebase ID token, then returns a client
 *     scoped to the caller's companies (the Firestore equivalent of Postgres RLS).
 *   - aiChatClient: the same, with the X-Crewtavo-AI header's server-side guard
 *     applied in lib/assistants.ts (there is no Postgres private.ai_acting any more).
 *   - adminClient(env): the Admin SDK with no scoping — callers must filter by
 *     company_id explicitly, exactly as before with the service-role key.
 */
import type { Database } from "@crewtavo/core";
import type { Env } from "../env";
import { HttpError } from "./http";
import { FireDb } from "./firedb.js";
import { firestore as firestoreHandle } from "./firebase.js";

/** Acts as the signed-in user; Firestore scoping decides what it can see and change. */
export type Db = FireDb;

/** The Firebase ID token is the only key the browser needs; kept for error messages. */
export function publishableKey(env: Env): string {
  if (!env.FIREBASE_PROJECT_ID) {
    throw new HttpError(500, "Crewtavo isn't fully set up yet (missing the Firebase settings). Ask whoever installed it to finish setup.");
  }
  return "firebase";
}

async function userCompanyIds(db: FireDb, userId: string): Promise<string[]> {
  const { data } = await db
    .from("memberships")
    .select("company_id")
    .eq("user_id", userId)
    .eq("active", true);
  return (data ?? []).map((m) => m.company_id as string);
}

export async function userClient(env: Env, accessToken: string, headers: Record<string, string> = {}): Promise<Db> {
  const fs = firestoreHandle(env);
  // Verify first: an invalid token must fail here, before any data is touched.
  const auth = new FireDb(fs, env, "admin").auth;
  const claims = await auth.getClaims(accessToken);
  if (claims.error || !claims.data) {
    throw new HttpError(401, "Your session has expired. Sign in again.");
  }
  const userId = claims.data.claims.sub;
  const adminDb = new FireDb(fs, env, "admin");
  const companyIds = await userCompanyIds(adminDb, userId);
  void headers;
  return new FireDb(fs, env, "user", { userId, companyIds });
}

/**
 * Acts as the signed-in user for Crewtavo's own AI chat: the same scoping as userClient,
 * plus the AI-chat guard in lib/assistants.ts.
 */
export const aiChatClient = (env: Env, accessToken: string): Promise<Db> =>
  userClient(env, accessToken, { "X-Crewtavo-AI": "chat" }).then((db) => {
    db.aiChat = true;
    return db;
  });

/**
 * Bypasses scoping. Only for work with no signed-in user (webhooks, cron, signed client
 * links, public booking forms) and for the encrypted secrets table. Always filter by
 * company_id explicitly.
 */
export function adminClient(env: Env): Db {
  return new FireDb(firestoreHandle(env), env, "admin");
}

// Re-exported so existing imports keep working.
export { FireDb } from "./firedb.js";
export type { Database };
