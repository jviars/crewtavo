/**
 * First run of a Crewtavo instance (one business per Railway project or docker compose stack; see
 * deploy/README.md):
 *   GET  /api/setup        whether the instance is ready, for the "Finish setting up" screen
 *                          (apps/web/src/features/setup). Public, so it only ever says whether
 *                          each piece is in place, never a value.
 *   POST /api/setup/owner  creates the owner's account, once: sign-ups are closed in an instance,
 *                          so the first person to open it sets it up and invites everyone else.
 *                          Answers with the owner's spare keys (lib/recovery.ts), shown once.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { platformOf } from "../lib/address";
import { HttpError, readJson } from "../lib/http";
import { allow } from "../lib/limit";
import { replaceSpareKeys } from "../lib/recovery";
import { startup, type StartupProblem } from "../lib/startup";
import { adminClient } from "../lib/supabase";
import { clientIp } from "../lib/visitor";

export type Platform = "railway" | "compose" | "server";
export type DatabaseStatus = "ok" | "starting" | "not_connected" | "wrong_keys" | "unreachable" | "empty" | "migration_failed";

export const setup = new Hono<AppEnv>();

let cached: { at: number; key: string; database: DatabaseStatus } | null = null;

// One Firebase project holds one company, so an instance is always single-company.
const singleCompany = (_env: Env) => true;

setup.get("/setup", async (c) => {
  const env = c.env;
  const connected = Boolean(env.FIREBASE_PROJECT_ID && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY);
  const run = startup();
  let migration: { problem?: StartupProblem; detail?: string } | null = null;
  let database: DatabaseStatus;
  if (run?.state === "checking") database = "starting";
  else if (run?.state === "failed") {
    database = "migration_failed";
    // Only the first part of the error: this page is public, and Firebase's own words are in the
    // server's log.
    migration = { problem: run.problem, detail: run.detail?.split(": ")[0] };
  } else database = connected ? await databaseStatus(env) : "not_connected";

  const ready = database === "ok";
  return c.json(
    {
      ready,
      platform: platformOf(env) satisfies Platform,
      database,
      migration,
      /** No account yet: the first visitor creates the owner's (POST /api/setup/owner). */
      needsOwner: ready && singleCompany(env) ? !(await anyUser(env)) : false,
    },
    200,
    { "Cache-Control": "no-store" },
  );
});

setup.post("/setup/owner", async (c) => {
  const env = c.env;
  if (!singleCompany(env)) throw new HttpError(404, "Not found");
  const body = await readJson(
    c,
    z.object({ full_name: z.string().trim().min(2, "Enter your name.").max(120), email: z.email(), password: z.string().min(8, "Use at least 8 characters.").max(200) }),
  );
  const ip = clientIp(c);
  if (!(await allow(env, `setup-owner:${ip}`, 10, 3600))) throw new HttpError(429, "Too many tries. Wait a few minutes and try again.");
  // The owner's profile is made when the account is created (lib/fireauth.ts), so Firebase must answer first.
  if (startup()?.state === "checking" || (await databaseStatus(env)) !== "ok") throw new HttpError(503, "Crewtavo is still starting. Try again in a moment.");
  if (await anyUser(env)) throw new HttpError(409, "This Crewtavo is already set up. Sign in instead.");

  const admin = adminClient(env);
  const { data, error } = await admin.auth.admin.createUser({ email: body.email.trim().toLowerCase(), password: body.password, email_confirm: true, user_metadata: { full_name: body.full_name } });
  if (error || !data.user) {
    console.error("Owner account failed", error);
    throw new HttpError(400, "Couldn't create the account. Check the email address and try again.");
  }
  // Two people setting up at the same moment: the first account wins (each sees both, so only the
  // later one steps back).
  const { data: list } = await admin.auth.admin.listUsers({ page: 1, perPage: 50 });
  const first = [...(list?.users ?? [])].sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? "") || a.id.localeCompare(b.id))[0];
  if (first && first.id !== data.user.id) {
    await admin.auth.admin.deleteUser(data.user.id);
    throw new HttpError(409, "Someone else just set up this Crewtavo. Sign in instead.");
  }
  // The owner's spare keys, shown once on the next screen, for getting back in without email.
  const spareKeys = await replaceSpareKeys(env, data.user.id).catch((err) => {
    console.error(err);
    return null; // They can make them later in Settings → Profile.
  });
  return c.json({ ok: true, spare_keys: spareKeys }, 201);
});

async function anyUser(env: Env): Promise<boolean> {
  const { data, error } = await adminClient(env).auth.admin.listUsers({ page: 1, perPage: 1 });
  if (error) throw new HttpError(503, "Crewtavo is still starting. Try again in a moment.");
  return data.users.length > 0;
}

/** Can the server reach Firebase with these settings? Cached for a few seconds. */
async function databaseStatus(env: Env): Promise<DatabaseStatus> {
  const key = `${env.FIREBASE_PROJECT_ID}|${env.FIREBASE_CLIENT_EMAIL}`;
  if (cached && cached.key === key && Date.now() - cached.at < 10_000) return cached.database;
  const database = await checkDatabase(env);
  cached = { at: Date.now(), key, database };
  return database;
}

async function checkDatabase(env: Env): Promise<DatabaseStatus> {
  try {
    // Auth answers, and Firestore answers: the companies collection reads.
    const { data, error } = await adminClient(env).auth.admin.listUsers({ page: 1, perPage: 1 });
    if (error) return "wrong_keys";
    void data;
    const { error: readError, status } = await adminClient(env).from("companies").select("id").limit(1);
    if (!readError) return "ok";
    if (status === 401 || status === 403) return "wrong_keys";
    // Firestore is schema-less: a fresh project reads fine (an empty collection), so any other
    // read error means Firebase isn't reachable.
    return "unreachable";
  } catch {
    return "unreachable";
  }
}
