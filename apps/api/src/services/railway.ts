/**
 * Crewtavo's access to its own Railway project. crewtavo.com's guided setup hands it over while it
 * deploys (a project token: "Connected while it deployed", below), so most owners are never asked.
 * Otherwise the owner connects it in setup right after deploying (Login with Railway: still signed
 * in to Railway, they press Authorize), or pastes a project token. It's required on Railway: until
 * it's there, the owner is asked at sign-in (railwayNeeded), since the warnings before the trial
 * runs out need it (services/hosting.ts).
 * Crewtavo keeps it, encrypted, until the owner removes it; Settings → Web address and Settings →
 * Hosting use it.
 *
 * OAuth access tokens last an hour and refresh themselves when used; the refresh token lasts a
 * year from when it was issued and rotates on every refresh, so the daily "railway" task refreshes
 * any that haven't been used in a month to keep the connection alive.
 */
import type { AddressOverview } from "@crewtavo/core";
import type { Env } from "../env";
import { railwayLinks } from "../lib/address";
import { mustWrite, noteFailedWrite } from "../lib/dbWrite";
import { decryptJson, encryptJson, safeEqual } from "../lib/crypto";
import { asJson, HttpError } from "../lib/http";
import type { Db } from "../lib/supabase";
import { deleteClient, projectAccess, railwayIds, RailwayError, redeploy, refreshAccess, registerClient, SCOPE, serviceIdByName, serviceVariables, setServiceVariable, type RailwayAccess, type RailwayClient } from "../integrations/railway";
import { platformOf } from "../lib/address";
import { loadSecret, saveSecret, type StoredSecret } from "../integrations/tokens";
import { msg } from "@crewtavo/core/i18n";

/** Refresh tokens that haven't rotated in this long get refreshed by the daily task. */
export const KEEP_ALIVE_MS = 30 * 24 * 60 * 60_000;

const failure = (error: unknown) => (error instanceof Error ? error.message : String(error));

const clientOf = (secret: StoredSecret | null): RailwayClient | null =>
  secret?.extra?.client_id && secret.extra.client_secret && secret.extra.redirect_uri
    ? {
        client_id: secret.extra.client_id,
        client_secret: secret.extra.client_secret,
        redirect_uri: secret.extra.redirect_uri,
        scope: secret.extra.scope,
        registration_access_token: secret.extra.registration_access_token,
        registration_client_uri: secret.extra.registration_client_uri,
      }
    : null;

/** Whether Crewtavo holds Railway access, and the Railway pages for doing things by hand. */
export async function railwayState(env: Env, admin: Db, companyId: string): Promise<Omit<NonNullable<AddressOverview["railway"]>, "domains">> {
  const [{ data: row }, secret] = await Promise.all([
    admin.from("integrations").select("status, settings, last_error").match({ company_id: companyId, provider: "railway" }).maybeSingle(),
    loadSecret(env, admin, companyId, "railway").catch(() => null),
  ]);
  const links = railwayLinks(env);
  return {
    connected: Boolean(row?.status === "connected" && (secret?.access_token || secret?.api_key)),
    oauth: Boolean(links) && (row?.settings as { oauth_refused?: boolean } | null)?.oauth_refused !== true,
    settingsUrl: links?.settingsUrl ?? null,
    variablesUrl: links?.variablesUrl ?? null,
    tokensUrl: links?.tokensUrl ?? null,
    projectName: env.RAILWAY_PROJECT_NAME ?? null,
    error: row && row.status !== "connected" ? row.last_error : null,
  };
}

/** How long "Ask me tomorrow" puts off connecting Railway, for an owner who can't right now. */
export const LATER_MS = 24 * 60 * 60_000;

/**
 * Whether the owner still has to connect Railway: on a one-business instance on Railway, until
 * they have (or after Railway stopped accepting the sign-in), except for a day after "Ask me
 * tomorrow". GET /me says so, and the app asks at sign-in.
 */
export function railwayNeeded(env: Env, row: { status: string } | null, companySettings: unknown, now = Date.now()): boolean {
  if (env.CREWTAVO_SINGLE_COMPANY !== "1" || platformOf(env) !== "railway" || !railwayIds(env)) return false;
  const later = Date.parse(String((companySettings as { railway_later?: string } | null)?.railway_later ?? ""));
  if (later > now) return false;
  return row?.status !== "connected";
}

/** "Ask me tomorrow": the owner can't connect Railway right now (Railway is down, or someone else looks after it). */
export async function connectRailwayLater(admin: Db, companyId: string): Promise<void> {
  const { data } = await admin.from("companies").select("settings").eq("id", companyId).maybeSingle();
  const settings = (data?.settings ?? {}) as Record<string, unknown>;
  const { error } = await admin.from("companies").update({ settings: asJson({ ...settings, railway_later: new Date(Date.now() + LATER_MS).toISOString() }) }).eq("id", companyId);
  if (error) throw new HttpError(500, msg("Couldn't save that. Try again."));
}

/** Keeps why a Railway sign-in failed, for the screen to show (never taken from the address bar). */
export async function noteRailwayError(admin: Db, companyId: string, message: string): Promise<void> {
  const { data: row } = await admin.from("integrations").select("status").match({ company_id: companyId, provider: "railway" }).maybeSingle();
  if (row) await noteFailedWrite(admin.from("integrations").update({ last_error: message }).match({ company_id: companyId, provider: "railway" }), "keep why a Railway sign-in failed", { company_id: companyId });
  else await noteFailedWrite(admin.from("integrations").insert({ company_id: companyId, provider: "railway", status: "disconnected", last_error: message }), "keep why a Railway sign-in failed", { company_id: companyId });
}

/**
 * Railway refused this instance's Login with Railway client itself (invalid_client: removed there,
 * or its secret no longer matches): forget it, so the next Log in with Railway registers a new one
 * rather than sending the same one again every time. Any other refusal keeps it.
 */
export async function forgetRefusedClient(admin: Db, companyId: string, error: unknown): Promise<void> {
  if (!(error instanceof RailwayError) || !/invalid_client|unauthorized_client/.test(error.message)) return;
  // Kept, the next sign-in is refused the same way and this runs again.
  await noteFailedWrite(admin.from("integration_secrets").delete().match({ company_id: companyId, provider: "railway" }), "forget a Railway client Railway refused", { company_id: companyId });
}

/** Railway stopped taking the sign-in (removed there, or it ran out): Settings offers to connect again. */
async function lapsed(admin: Db, companyId: string, error: unknown) {
  await noteFailedWrite(
    admin.from("integrations").update({ status: "error", last_error: `Railway stopped accepting Crewtavo's sign-in (${failure(error)}). Connect Railway again.` }).match({ company_id: companyId, provider: "railway" }),
    "mark Railway's sign-in lapsed",
    { company_id: companyId },
  );
}

async function refreshAndSave(env: Env, admin: Db, companyId: string, secret: StoredSecret, access: RailwayAccess): Promise<RailwayAccess> {
  const client = clientOf(secret);
  if (!client) throw new RailwayError("Crewtavo's Railway sign-in is incomplete. Connect Railway again.");
  try {
    const fresh = await refreshAccess(client, access);
    await saveSecret(env, admin, companyId, "railway", {
      ...secret,
      access_token: fresh.token,
      refresh_token: fresh.refresh_token,
      expires_at: fresh.expires_at,
      extra: { ...secret.extra, refreshed_at: String(Date.now()) },
    });
    return fresh;
  } catch (error) {
    // A refused refresh token won't work later either; anything else (Railway unreachable) might.
    if (error instanceof RailwayError && error.status >= 400 && error.status < 500) {
      // Unless another server (or the daily task) refreshed it meanwhile and saved the new one: Railway
      // refused the old refresh token, not the connection.
      const latest = await loadSecret(env, admin, companyId, "railway").catch(() => null);
      if (latest?.access_token && latest.refresh_token && latest.refresh_token !== secret.refresh_token) {
        return { method: "oauth", token: latest.access_token, refresh_token: latest.refresh_token, expires_at: latest.expires_at };
      }
      await lapsed(admin, companyId, error);
      await forgetRefusedClient(admin, companyId, error);
    }
    throw error;
  }
}

/** Reads of Railway access under way in this server, by company. */
const reading = new Map<string, Promise<RailwayAccess | null>>();

/**
 * One read of a company's Railway access at a time in this server, shared by everyone who asks
 * meanwhile (Settings → Web address and Hosting, a files move, uploads, the daily task). Login with
 * Railway's refresh token changes on every refresh and Railway takes each one only once, so two
 * refreshes at once would both send the same one, and the one Railway refused would mark the
 * connection lapsed although the other had just saved new tokens.
 */
function oneAtATime(companyId: string, read: () => Promise<RailwayAccess | null>): Promise<RailwayAccess | null> {
  const going = reading.get(companyId);
  if (going) return going;
  const shared: Promise<RailwayAccess | null> = read().finally(() => {
    if (reading.get(companyId) === shared) reading.delete(companyId);
  });
  reading.set(companyId, shared);
  return shared;
}

/** Usable Railway access for this company, refreshed when it's about to run out; null without any. */
export function railwayAccess(env: Env, admin: Db, companyId: string): Promise<RailwayAccess | null> {
  return oneAtATime(companyId, () => readRailwayAccess(env, admin, companyId));
}

async function readRailwayAccess(env: Env, admin: Db, companyId: string): Promise<RailwayAccess | null> {
  const [secret, { data: row }] = await Promise.all([
    loadSecret(env, admin, companyId, "railway"),
    admin.from("integrations").select("status").match({ company_id: companyId, provider: "railway" }).maybeSingle(),
  ]);
  if (row?.status !== "connected") return null;
  if (secret?.extra?.method === "token" && secret.api_key) return { method: "token", token: secret.api_key };
  if (!secret?.access_token) return null;
  const access: RailwayAccess = { method: "oauth", token: secret.access_token, refresh_token: secret.refresh_token, expires_at: secret.expires_at };
  if (!access.expires_at || access.expires_at - Date.now() > 120_000) return access;
  return refreshAndSave(env, admin, companyId, secret, access);
}

/** This instance's OAuth client at Railway, registered once per address it signs in from. */
export async function railwayClient(env: Env, admin: Db, companyId: string, redirectUri: string, name: string): Promise<RailwayClient> {
  const secret = await loadSecret(env, admin, companyId, "railway").catch(() => null);
  const known = clientOf(secret);
  // A client from before the scope was recorded asked for SCOPE too; one made for another scope is replaced.
  if (known?.redirect_uri === redirectUri && (!known.scope || known.scope === SCOPE)) return known;
  let client: RailwayClient;
  try {
    client = await registerClient(redirectUri, name);
  } catch (error) {
    // Railway turned the registration down: the screen offers a project token instead from now on.
    const refused = { settings: asJson({ oauth_refused: true }), last_error: failure(error) };
    const { data: row } = await admin.from("integrations").select("status").match({ company_id: companyId, provider: "railway" }).maybeSingle();
    if (row) await noteFailedWrite(admin.from("integrations").update(refused).match({ company_id: companyId, provider: "railway" }), "note that Railway turned the registration down", { company_id: companyId });
    else await noteFailedWrite(admin.from("integrations").insert({ company_id: companyId, provider: "railway", status: "disconnected", ...refused }), "note that Railway turned the registration down", { company_id: companyId });
    throw error;
  }
  if (known) await deleteClient(known);
  await mustWrite(admin.from("integrations").upsert({ company_id: companyId, provider: "railway", status: "disconnected", settings: asJson({}), last_error: null }));
  const { client_id, client_secret, redirect_uri, registration_access_token, registration_client_uri } = client;
  await saveSecret(env, admin, companyId, "railway", {
    extra: { method: "oauth", client_id, client_secret, redirect_uri, scope: SCOPE, ...(registration_access_token ? { registration_access_token } : {}), ...(registration_client_uri ? { registration_client_uri } : {}) },
  });
  return client;
}

/**
 * Keeps the access, after checking it reaches this instance's project. `fromSetup`: the token the
 * guided setup handed over, checked when it arrived (keepSetupToken), so Railway isn't asked again
 * while the business is being created.
 */
export async function saveRailwayAccess(env: Env, admin: Db, companyId: string, userId: string, access: RailwayAccess, how: { fromSetup?: boolean } = {}): Promise<void> {
  if (!how.fromSetup) await projectAccess(env, access);
  const secret = await loadSecret(env, admin, companyId, "railway").catch(() => null);
  const stored: StoredSecret =
    access.method === "token"
      ? { api_key: access.token, extra: { method: "token" } }
      : {
          ...secret,
          access_token: access.token,
          refresh_token: access.refresh_token,
          expires_at: access.expires_at,
          extra: { ...secret?.extra, method: "oauth", refreshed_at: String(Date.now()) },
        };
  const { error } = await admin.from("integrations").upsert({
    company_id: companyId, provider: "railway", status: "connected", account_label: env.RAILWAY_PROJECT_NAME ?? "Railway", connected_by: userId, connected_at: new Date().toISOString(), last_error: null,
    settings: asJson(access.method === "token" ? { method: "token", ...(how.fromSetup ? { by: "setup" } : {}) } : { method: "oauth", scope: SCOPE }),
  });
  if (error) throw new HttpError(500, msg("Couldn't save the Railway sign-in. Try again."));
  // A project token replaces a Login with Railway client; let Railway forget that one.
  if (access.method === "token") {
    const client = clientOf(secret);
    if (client) await deleteClient(client);
  }
  await saveSecret(env, admin, companyId, "railway", stored);
}

// ---------------------------------------------------------------------------------------------
// Connected while it deployed
// ---------------------------------------------------------------------------------------------

/**
 * crewtavo.com's guided setup is signed in to the owner's Railway while it deploys this Crewtavo.
 * Before it lets that sign-in go, it makes a project token (this project and environment, nothing
 * else) and hands it over (POST /api/setup/railway), so the owner isn't sent to Railway a second
 * time. There's no business to keep it for yet, so it waits in app_secrets, encrypted, until the
 * business is created (connectFromSetup). crewtavo.com keeps nothing.
 *
 * Anyone can call that endpoint, so a token is only kept once Railway says it's for this
 * instance's own project and environment (projectAccess): making one takes access to the project,
 * and whoever has that already runs this Crewtavo. Only one is kept, and only before there's a
 * business.
 */
const SETUP_TOKEN = "railway_setup";

/**
 * Where that hand-over stands, for GET /api/setup (never the token): `wanted` while this Crewtavo
 * would take one, `held` while one waits for the business, `used` once the business was connected
 * with it. Null anywhere else: off Railway, or set up without it.
 */
export type SetupToken = "wanted" | "held" | "used" | null;

export async function setupToken(env: Env, admin: Db): Promise<SetupToken> {
  if (env.CREWTAVO_SINGLE_COMPANY !== "1" || platformOf(env) !== "railway" || !railwayIds(env)) return null;
  const companies = await admin.from("companies").select("id").limit(1);
  if (companies.error) return null;
  if (companies.data.length) {
    const { data: row } = await admin.from("integrations").select("status, settings").match({ company_id: companies.data[0]!.id, provider: "railway" }).maybeSingle();
    return row?.status === "connected" && (row.settings as { by?: string } | null)?.by === "setup" ? "used" : null;
  }
  const waiting = await admin.from("app_secrets").select("name").eq("name", SETUP_TOKEN).maybeSingle();
  if (waiting.error) return null;
  return waiting.data ? "held" : "wanted";
}

/** The token that's waiting, or null. */
async function waitingToken(env: Env, admin: Db): Promise<string | null> {
  const { data, error } = await admin.from("app_secrets").select("ciphertext").eq("name", SETUP_TOKEN).maybeSingle();
  if (error || !data) return null;
  return (await decryptJson<{ token: string }>(env, data.ciphertext)).token;
}

const NOT_WAITING = msg("This Crewtavo isn't waiting for a Railway token.");

/**
 * Keeps the token the guided setup made, once Railway confirms it's for this instance's project.
 * The same token a second time is fine (the first answer can get lost on its way back, and the
 * guided setup removes a token it believes wasn't taken); any other is turned away.
 */
export async function keepSetupToken(env: Env, admin: Db, token: string): Promise<void> {
  const state = await setupToken(env, admin);
  if (state === "held" && safeEqual((await waitingToken(env, admin).catch(() => null)) ?? "", token)) return;
  if (state !== "wanted") throw new HttpError(409, NOT_WAITING);
  await projectAccess(env, { method: "token", token });
  // The first one in stays: a second at the same moment changes nothing, and is told it wasn't kept.
  await mustWrite(admin.from("app_secrets").upsert({ name: SETUP_TOKEN, ciphertext: await encryptJson(env, { token }) }, { onConflict: "name", ignoreDuplicates: true }));
  if (!safeEqual((await waitingToken(env, admin)) ?? "", token)) throw new HttpError(409, NOT_WAITING);
}

/**
 * The business now exists: the token that was waiting becomes its Railway connection, and stops
 * waiting either way. True when it connected. Never throws: without it the owner is asked to
 * connect Railway, as on a Crewtavo deployed from Railway's own template page.
 */
export async function connectFromSetup(env: Env, admin: Db, companyId: string, userId: string): Promise<boolean> {
  if (env.CREWTAVO_SINGLE_COMPANY !== "1" || platformOf(env) !== "railway" || !railwayIds(env)) return false;
  try {
    const token = await waitingToken(env, admin);
    if (!token) return false;
    await saveRailwayAccess(env, admin, companyId, userId, { method: "token", token }, { fromSetup: true });
    return true;
  } catch (error) {
    console.error("Couldn't connect Railway with the token from setup", failure(error));
    return false;
  } finally {
    await noteFailedWrite(admin.from("app_secrets").delete().eq("name", SETUP_TOKEN), "clear the Railway token from setup", { company_id: companyId });
  }
}

/** Forgets Railway access and removes this instance's OAuth client there. */
export async function forgetRailway(env: Env, admin: Db, companyId: string): Promise<void> {
  const client = clientOf(await loadSecret(env, admin, companyId, "railway").catch(() => null));
  if (client) await deleteClient(client);
  await mustWrite(admin.from("integrations").delete().match({ company_id: companyId, provider: "railway" }));
}

/** The daily "railway" task: refreshes sign-ins that haven't rotated in a month, so they don't run out. */
export async function keepRailwayAlive(env: Env, admin: Db): Promise<{ refreshed: number; lapsed: number }> {
  const { data: rows, error } = await admin.from("integrations").select("company_id").match({ provider: "railway", status: "connected" });
  if (error) throw new Error(error.message);
  let refreshed = 0;
  let failed = 0;
  for (const { company_id } of rows ?? []) {
    const secret = await loadSecret(env, admin, company_id, "railway").catch(() => null);
    if (!secret?.refresh_token || secret.extra?.method === "token") continue;
    if (Date.now() - Number(secret.extra?.refreshed_at ?? 0) < KEEP_ALIVE_MS) continue;
    try {
      // As a read of the access, so a page asking at the same moment waits for this refresh rather than sending the same refresh token.
      await oneAtATime(company_id, () => refreshAndSave(env, admin, company_id, secret, { method: "oauth", token: secret.access_token ?? "", refresh_token: secret.refresh_token }));
      refreshed++;
    } catch {
      failed++;
    }
  }
  return { refreshed, lapsed: failed };
}

/**
 * Also the daily "railway" task: gives PostgREST (the `rest` service) two worker threads, as the
 * template does now (GHCRTS=-N2). Without it PostgREST starts one for every CPU the host has: about
 * 400 MB of memory on Railway's hosts rather than about 45. Instances made before December 2026
 * don't have it, so this sets it once with the instance's own Railway connection and restarts
 * `rest`, which takes a few seconds at the task's hour of the night. A GHCRTS already there (the
 * template's, or the owner's own) is left as it is.
 */
export async function twoRestThreads(env: Env, admin: Db): Promise<"set" | "already" | "no rest" | "not connected" | "not on Railway"> {
  if (!railwayIds(env)) return "not on Railway";
  const { data: rows, error } = await admin.from("integrations").select("company_id").match({ provider: "railway", status: "connected" });
  if (error) throw new Error(error.message);
  for (const { company_id } of rows ?? []) {
    // Every connection reaches this same project: the first that works will do.
    const access = await railwayAccess(env, admin, company_id).catch(() => null);
    if (!access) continue;
    const rest = await serviceIdByName(env, access, "rest");
    if (!rest) return "no rest";
    if ("GHCRTS" in (await serviceVariables(env, access, rest))) return "already";
    await setServiceVariable(env, access, rest, "GHCRTS", "-N2");
    await redeploy(env, access, rest);
    return "set";
  }
  return "not connected";
}

/**
 * The setup step after "Set up your business" (Connect Railway, then a web address): pending for a
 * business set up on Railway, until the owner finishes or skips it.
 */
export type RailwaySetup = "pending" | "done" | "skipped";

/** `ownDomain`: they'd like their own domain, later; Home lists it (own_domain_later) until it's set up. */
export async function setRailwaySetup(admin: Db, companyId: string, status: RailwaySetup, ownDomain?: boolean): Promise<void> {
  const { data } = await admin.from("companies").select("settings").eq("id", companyId).maybeSingle();
  const settings = (data?.settings ?? {}) as Record<string, unknown>;
  const { error } = await admin.from("companies").update({ settings: asJson({ ...settings, railway_setup: status, ...(ownDomain ? { own_domain_later: true } : {}) }) }).eq("id", companyId);
  if (error) throw new HttpError(500, msg("Couldn't save that. Try again."));
}
