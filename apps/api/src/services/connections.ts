/**
 * Connected businesses: this Crewtavo working with another business's own Crewtavo, server to
 * server, with nothing in between (supabase/migrations/20261219000000_connected_businesses.sql).
 * crewtavo.com holds nothing and relays nothing: each business's server talks to the other's.
 *
 * Connecting, in four steps:
 *  1. An owner or admin here makes an invite code: this Crewtavo's address, the invite's id and a
 *     secret (packages/core/src/connections.ts). Only a keyed hash of the secret is kept. It works
 *     once, for seven days.
 *  2. Someone at the other business pastes it into their own Crewtavo, which shows them who it's
 *     from (our name for ourselves, beside our address) before anything is kept.
 *  3. Their Crewtavo makes the secret the two servers will sign with and sends it to us with the
 *     invite's secret (POST /api/connect/v1/accept). Before taking it, we prove the address they gave
 *     is theirs: we send a fresh nonce there, signed with the new secret, and their server has to
 *     answer with an HMAC of it made with that secret (connection.confirm). Someone who has the code
 *     but not that server can't pass for it.
 *  4. Someone here approves it, seeing that business's address and its name for itself. Until then
 *     nothing but ending it goes either way.
 *
 * After that, every message is a POST to /api/connect/v1/message, its body signed with HMAC-SHA256
 * over the protocol, the time, the receiving connection's id, the path and the exact bytes sent
 * (signConnect), so it can't be changed, sent to another connection or endpoint, or replayed later
 * than five minutes; each message's id is kept (connection_received), so one replayed sooner is
 * answered as before and changes nothing. The receiver reads the connection from its own id in the
 * header, never a company from the body, and checks what that connection is allowed before anything
 * (routes/connect.ts). Every failure to prove who's asking gets the same 401.
 *
 * Calls out go only to https addresses on the internet, checked as they're connected to
 * (lib/publicHttp.ts), never following a redirect, ten seconds at most, reading at most 256 KB.
 * A development or test build (NODE_ENV) reaches anywhere, as webhooks do, so two companies on one
 * local Crewtavo can be connected to try it.
 *
 * What's sent waits in connection_outbox and is tried again when the other side can't be reached
 * (deliverConnectionOutbox, every minute and once at once), for about a day. Ending a connection
 * stops it at once here; the other side is told if it can be, and the secret is wiped after.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import {
  CONNECT_PROTOCOL,
  CONNECTION_LIMITS,
  connectionHost,
  connectionOrigin,
  INVITE_DAYS,
  isConnectionAllow,
  makeInviteCode,
  readInviteCode,
  type ConnectionAllow,
  type ConnectionStatus,
  type ConnectionSummary,
} from "@crewtavo/core/connections";
import type { Env } from "../env";
import { decryptJson, encryptJson, hmacSha256Hex, keyedHash, randomId, safeEqual } from "../lib/crypto";
import { noteFailedWrite } from "../lib/dbWrite";
import { HttpError } from "../lib/http";
import { reportError } from "../lib/monitoring";
import { NameNotFoundError, PrivateAddressError, privateHost, publicPost, readLimited, TooLargeError } from "../lib/publicHttp";
import { adminClient, type Db } from "../lib/supabase";
import { isDevelopment, plainPost } from "./webhooks";

export const CONNECT_ID_HEADER = "Crewtavo-Connection";
export const CONNECT_SIGNATURE_HEADER = "Crewtavo-Connect-Signature";
export const CONNECT_MESSAGE_PATH = "/api/connect/v1/message";
export const CONNECT_ACCEPT_PATH = "/api/connect/v1/accept";
export const CONNECT_HELLO_PATH = "/api/connect/v1/hello";
/** How far apart two servers' clocks, plus the time on the way, may be. */
export const CONNECT_SKEW_S = 300;
export const CONNECT_TIMEOUT_MS = 10_000;
/** The most of another Crewtavo's answer that's read. */
const ANSWER_MAX = 256 * 1024;
/** When a message that didn't get through is tried again, in minutes after each try: about a day in all. */
const RETRY_MINUTES = [1, 5, 15, 60, 180, 360, 720];

/** A connection row, with its sealed secret: the server's alone. */
export interface ConnectionRow {
  id: string;
  company_id: string;
  status: ConnectionStatus;
  invite_hash: string | null;
  invite_expires_at: string | null;
  invite_note: string | null;
  peer_url: string | null;
  peer_id: string | null;
  peer_company: string | null;
  peer_name: string | null;
  secret_sealed: string | null;
  allow: string[];
  peer_allows: string[];
  peer_protocol: number;
  last_contact_at: string | null;
  last_error: string | null;
  created_at: string;
  active_at: string | null;
  ended_at: string | null;
  ended_side: "us" | "them" | null;
}

export const CONNECTION_COLUMNS =
  "id, company_id, status, invite_hash, invite_expires_at, invite_note, peer_url, peer_id, peer_company, peer_name, secret_sealed, allow, peer_allows, peer_protocol, last_contact_at, last_error, created_at, active_at, ended_at, ended_side";

/** A refusal another Crewtavo is given: its HTTP status and a code it can act on (routes/connect.ts). */
export class ConnectRefusal extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 429, readonly code: string, message?: string) {
    super(message ?? code);
  }
}

/** Only these, as they're kept: anything else in a list from the other side is dropped. */
export const allowsFrom = (value: unknown): ConnectionAllow[] =>
  Array.isArray(value) ? [...new Set(value.filter(isConnectionAllow))] : [];

/** Someone's own words, cut to what's kept, with no line breaks or control characters (a name). */
export function oneLine(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? Array.from(text).slice(0, max).join("") : null;
}

/** Text as it's kept, keeping its lines but no other control characters or direction overrides. */
export function plainText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, "").trim();
  return text ? Array.from(text).slice(0, max).join("") : null;
}

// ---------------------------------------------------------------------------------------------
// Signing
// ---------------------------------------------------------------------------------------------

const signedText = (ts: number, to: string, path: string, body: string) => `crewtavo-connect/1\n${ts}\n${to}\n${path}\n${body}`;

/** The signature header for `body` sent at `ts` (unix seconds) to connection `to` at `path`. */
export async function signConnect(secret: string, ts: number, to: string, path: string, body: string): Promise<string> {
  return `t=${ts},v1=${await hmacSha256Hex(secret, signedText(ts, to, path, body))}`;
}

/** Whether a signature header is this secret's, for exactly this connection, path and body, made within five minutes of now. */
export async function connectSignatureOk(secret: string, header: string | undefined, to: string, path: string, body: string, nowS = Math.floor(Date.now() / 1000)): Promise<boolean> {
  const match = /^t=(\d{9,12}),v1=([0-9a-f]{64})$/.exec(header ?? "");
  if (!match) return false;
  const ts = Number(match[1]);
  if (!Number.isSafeInteger(ts) || Math.abs(nowS - ts) > CONNECT_SKEW_S) return false;
  return safeEqual(await hmacSha256Hex(secret, signedText(ts, to, path, body)), match[2]!);
}

/**
 * The answer to connection.confirm (step 3): the server answering holds the secret, and is answering
 * for the very invite it pasted, from that address (a proof for another inviter is worth nothing).
 */
export const confirmProof = (secret: string, nonce: string, accepterId: string, inviterId: string, inviterUrl: string) =>
  hmacSha256Hex(secret, `crewtavo-connect/1/confirm\n${nonce}\n${accepterId}\n${inviterId}\n${inviterUrl}`);

/**
 * Six digits both sides show before the connection's approved: the same only when both servers hold
 * the same secret for the same pair of connections. Read out over the phone, they show it's really
 * the business you think, whatever its name says (one Crewtavo can run many businesses).
 */
export async function connectionCheckCode(secret: string, a: string, b: string) {
  const hex = await hmacSha256Hex(secret, `crewtavo-connect/1/check\n${[a, b].sort().join("\n")}`);
  const n = Number.parseInt(hex.slice(0, 12), 16) % 1_000_000;
  return `${String(n).padStart(6, "0").slice(0, 3)} ${String(n).padStart(6, "0").slice(3)}`;
}

/** A new secret for two servers to sign with: 32 random bytes. */
export const newConnectionSecret = () => randomId(32);
const inviteHash = (env: Env, secret: string) => keyedHash(env, `connection-invite:${secret}`);
export const sealConnectionSecret = (env: Env, secret: string) => encryptJson(env, secret);
export const openConnectionSecret = (env: Env, sealed: string) => decryptJson<string>(env, sealed);

// ---------------------------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------------------------

/** What another Crewtavo answered. Never thrown: `reached` is false when no answer came at all. */
export interface PeerAnswer {
  ok: boolean;
  status: number | null;
  json: Record<string, unknown> | null;
  error: string | null;
  reached: boolean;
}

/**
 * This Crewtavo's own address for connections, as APP_URL says (never the address a request came to),
 * in the one form every code, proof and check uses: a trailing slash, a capital letter or :443 in
 * APP_URL doesn't make it a different address.
 */
export function ownConnectionAddress(env: Pick<Env, "APP_URL">): string | null {
  return env.APP_URL ? connectionOrigin(env.APP_URL) : null;
}

/** Why an address can't be connected to (https on the internet, unless this is a development build); null when it can. */
export function peerAddressProblem(env: Pick<Env, "NODE_ENV">, origin: string): string | null {
  const url = new URL(origin);
  if (isDevelopment(env)) return null;
  if (url.protocol !== "https:") return "Crewtavo connects only to https addresses.";
  if (privateHost(url)) return `${url.hostname} is on a private network, and Crewtavo connects only over the internet.`;
  return null;
}

/** POST `body` to another Crewtavo, as lib/publicHttp.ts allows, and read its JSON answer. */
export async function postToPeer(env: Pick<Env, "NODE_ENV" | "CREWTAVO_DEMO">, origin: string, path: string, body: string, headers: Record<string, string>): Promise<PeerAnswer> {
  const fail = (error: string, status: number | null = null, reached = false): PeerAnswer => ({ ok: false, status, json: null, error, reached });
  if (connectionsOff(env)) return fail("Connections are off on the demo.");
  const problem = peerAddressProblem(env, origin);
  if (problem) return fail(problem);
  const url = new URL(path, origin);
  const bytes = new TextEncoder().encode(body);
  let response: IncomingMessage;
  try {
    const signal = AbortSignal.timeout(CONNECT_TIMEOUT_MS);
    const sent = { "Content-Type": "application/json", Accept: "application/json", "User-Agent": `Crewtavo-Connect/${CONNECT_PROTOCOL}`, ...headers };
    response = isDevelopment(env) ? await plainPost(url, sent, bytes, signal) : await publicPost(url, sent, bytes, signal);
  } catch (err) {
    return fail(
      err instanceof PrivateAddressError ? `${url.hostname} leads to a private network.`
      : err instanceof NameNotFoundError ? `Couldn't find ${url.hostname}.`
      : err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError") ? `${url.host} didn't answer within ${CONNECT_TIMEOUT_MS / 1000} seconds.`
      : `Couldn't connect to ${url.host}.`,
    );
  }
  const status = response.statusCode ?? 0;
  if (status >= 300 && status < 400) {
    response.destroy();
    return fail(`${url.host} sent the request somewhere else. Crewtavo doesn't follow that.`, status, true);
  }
  let json: Record<string, unknown> | null = null;
  try {
    const text = await readLimited(response, ANSWER_MAX);
    const parsed: unknown = text ? JSON.parse(text) : null;
    json = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch (err) {
    if (err instanceof TooLargeError) return fail(`${url.host} answered with more than Crewtavo reads.`, status, true);
    // Not JSON: what it says doesn't matter, only its status.
  }
  const ok = status >= 200 && status < 300;
  return { ok, status, json, reached: true, error: ok ? null : oneLine(json?.error, 300) ?? `${url.host} answered ${status}.` };
}

/** A signed message to a connection's other side, now. The id is the message's: the outbox's row id, so a resend is known. */
export async function sendToPeer(env: Env, conn: Pick<ConnectionRow, "peer_url" | "peer_id" | "secret_sealed">, type: string, data: unknown, id: string = randomUUID()): Promise<PeerAnswer> {
  if (!conn.peer_url || !conn.peer_id || !conn.secret_sealed) return { ok: false, status: null, json: null, error: "Not connected.", reached: false };
  let secret: string;
  try {
    secret = await openConnectionSecret(env, conn.secret_sealed);
  } catch {
    return { ok: false, status: null, json: null, error: "This connection's secret can't be read since the server's key changed. Connect again.", reached: false };
  }
  const body = JSON.stringify({ v: CONNECT_PROTOCOL, id, type, sent_at: new Date().toISOString(), data });
  const signature = await signConnect(secret, Math.floor(Date.now() / 1000), conn.peer_id, CONNECT_MESSAGE_PATH, body);
  return postToPeer(env, conn.peer_url, CONNECT_MESSAGE_PATH, body, { [CONNECT_ID_HEADER]: conn.peer_id, [CONNECT_SIGNATURE_HEADER]: signature });
}

/** Which messages may go to the other side while a connection is in each state. */
export function sendable(status: ConnectionStatus, type: string): boolean {
  if (type === "connection.end") return status !== "invited" && status !== "pairing";
  if (type === "connection.approved" || type === "connection.update") return status === "active" || status === "approval";
  return status === "active";
}

/** Queue a message for the other side (and send it soon, from the caller's background work). */
export async function queueMessage(admin: Db, conn: Pick<ConnectionRow, "id" | "company_id">, type: string, data: unknown, createdBy: string | null = null): Promise<string> {
  const { data: row, error } = await admin
    .from("connection_outbox")
    .insert({ company_id: conn.company_id, connection_id: conn.id, type, data: data as never, created_by: createdBy })
    .select("id")
    .single();
  if (error) throw new Error(`Couldn't queue a message for a connected business: ${error.message}`);
  return row.id as string;
}

async function connectionById(admin: Db, id: string): Promise<ConnectionRow | null> {
  const { data, error } = await admin.from("connections").select(CONNECTION_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as ConnectionRow | null) ?? null;
}

/** The other side said this connection is over (410), or told us so: ended here too, with no more to send. */
export async function endedByThem(admin: Db, conn: Pick<ConnectionRow, "id" | "company_id" | "status" | "peer_name" | "peer_url">) {
  const { data, error } = await admin
    .from("connections")
    .update({ status: "ended", ended_at: new Date().toISOString(), ended_side: "them", secret_sealed: null, invite_hash: null })
    .eq("id", conn.id)
    .neq("status", "ended")
    .select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) return;
  await tidyEnded(admin, conn.id);
  await tell(admin, conn.company_id, "admins", `${conn.peer_name ?? "A connected business"} ended your connection`,
    `You're no longer connected to ${conn.peer_name ?? "them"} (${connectionHost(conn.peer_url)}). Nothing more comes from them or goes to them.`, `/connections/${conn.id}`);
}

/** What's left of an ended connection here: its calendar, its subs' links and what was still to send. */
async function tidyEnded(admin: Db, id: string) {
  await noteFailedWrite(admin.from("calendar_sources").delete().eq("connection_id", id), "remove an ended connection's calendar", { connection_id: id });
  await noteFailedWrite(admin.from("subcontractors").update({ connection_id: null }).eq("connection_id", id), "unlink subs from an ended connection", { connection_id: id });
  await noteFailedWrite(
    admin.from("connection_outbox").update({ status: "failed", last_error: "The connection ended." }).eq("connection_id", id).eq("status", "pending").neq("type", "connection.end"),
    "drop an ended connection's messages",
    { connection_id: id },
  );
}

/** Bell notices for a connection's news (tell_connection_people): the office with `area`, or 'admins' for owners and admins alone. */
export async function tell(admin: Db, companyId: string, area: "admins" | "sales" | "subs" | null, title: string, body: string, link: string) {
  await noteFailedWrite(
    admin.rpc("tell_connection_people", { p_company: companyId, p_area: area as never, p_title: title, p_body: body, p_link: link }),
    "tell people about a connected business",
    { company_id: companyId },
  );
}

/** How one waiting message went: sent, to be tried again, or given up on. */
async function deliverOne(env: Env, admin: Db, row: { id: string; connection_id: string; type: string; data: unknown; subject_id: string | null; attempts: number }) {
  const conn = await connectionById(admin, row.connection_id);
  const finish = async (status: "sent" | "failed", lastError: string | null) => {
    const { data, error } = await admin
      .from("connection_outbox")
      // What it carried (a client's details, a message) isn't kept once it's gone, or never will.
      .update({ status, data: null, sent_at: status === "sent" ? new Date().toISOString() : null, locked_until: null, last_error: lastError })
      .eq("id", row.id)
      .select("again")
      .maybeSingle();
    if (error) throw new Error(error.message);
    // Changed again while this was on its way: a new message (with a new id, so it isn't taken as a resend) carries the change.
    if (data?.again && conn && row.subject_id) {
      const { error: queued } = await admin.from("connection_outbox").insert({ company_id: conn.company_id, connection_id: conn.id, type: row.type, subject_id: row.subject_id });
      if (queued && queued.code !== "23505") reportError(new Error(`Couldn't queue an offer's update again: ${queued.message}`));
    }
    // The last word to an ended connection has gone (or never will): its secret isn't needed any more.
    if (row.type === "connection.end" && conn) {
      await noteFailedWrite(admin.from("connections").update({ secret_sealed: null }).eq("id", conn.id).eq("status", "ended"), "wipe an ended connection's secret", { connection_id: conn.id });
    }
  };
  if (!conn || !conn.secret_sealed || !sendable(conn.status, row.type)) return finish("failed", "The connection isn't open.");
  let data = row.data;
  if (row.type === "offer.update") {
    const { data: state, error } = await admin.rpc("connection_offer_state", { p_company: conn.company_id, p_connection: conn.id, p_pay: row.subject_id! });
    if (error) throw new Error(error.message);
    data = { state };
  }
  const answer = await sendToPeer(env, conn, row.type, data, row.id);
  const now = new Date().toISOString();
  if (answer.ok) {
    await noteFailedWrite(admin.from("connections").update({ last_contact_at: now, last_error: null }).eq("id", conn.id), "note a connected business answered", { connection_id: conn.id });
    return finish("sent", null);
  }
  if (answer.status === 410) {
    await finish("failed", "They've ended this connection.");
    return endedByThem(admin, conn);
  }
  // Refused for good: they don't allow it, it isn't understood, or it was too big. Trying again won't change that.
  if (answer.status !== null && [400, 403, 404, 409, 413].includes(answer.status)) {
    const why = oneLine(answer.json?.error, 300) ?? answer.error ?? "They didn't take it.";
    await noteFailedWrite(admin.from("connections").update({ last_error: why }).eq("id", conn.id), "note why a connected business refused a message", { connection_id: conn.id });
    return finish("failed", why);
  }
  const lastError = answer.status === 401 ? "They didn't recognize this connection. They may have ended it." : answer.error ?? "Couldn't reach them.";
  await noteFailedWrite(admin.from("connections").update({ last_error: lastError }).eq("id", conn.id), "note a connected business couldn't be reached", { connection_id: conn.id });
  const wait = RETRY_MINUTES[row.attempts - 1];
  if (wait === undefined) return finish("failed", lastError);
  const { error } = await admin
    .from("connection_outbox")
    .update({ locked_until: null, last_error: lastError, run_after: new Date(Date.now() + wait * 60_000).toISOString() })
    .eq("id", row.id);
  if (error) throw new Error(error.message);
}

type OutboxRow = { id: string; connection_id: string; type: string; data: unknown; subject_id: string | null; attempts: number; run_after: string; created_at: string };

/**
 * The "connections" task, and the kick after something's queued: send what's waiting, round after
 * round, for up to 20 seconds. Each business's messages go in order, and businesses side by side, so
 * a slow server only slows its own; what wasn't started by the deadline is let go for the next run.
 */
export async function deliverConnectionOutbox(env: Env, admin: Db = adminClient(env), deadline = Date.now() + 20_000) {
  let sent = 0;
  while (Date.now() < deadline) {
    const { data, error } = await admin.rpc("claim_connection_outbox", { p_limit: 20 });
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as OutboxRow[];
    if (!rows.length) break;
    const byConnection = new Map<string, OutboxRow[]>();
    for (const row of [...rows].sort((a, b) => a.run_after.localeCompare(b.run_after) || a.created_at.localeCompare(b.created_at))) {
      byConnection.set(row.connection_id, [...(byConnection.get(row.connection_id) ?? []), row]);
    }
    await Promise.all([...byConnection.values()].map(async (queue) => {
      for (const row of queue) {
        if (Date.now() >= deadline) {
          // Not tried: free for the next run, with its try given back.
          await noteFailedWrite(admin.from("connection_outbox").update({ locked_until: null, attempts: row.attempts - 1 }).eq("id", row.id).eq("status", "pending"), "let a connection message wait for the next run", { connection_id: row.connection_id });
          continue;
        }
        try {
          await deliverOne(env, admin, row);
          sent++;
        } catch (err) {
          // Left claimed: tried again once the claim runs out. Never the message's contents in the report.
          reportError(new Error(`Couldn't send a message to a connected business: ${err instanceof Error ? err.message : String(err)}`), { connection_id: row.connection_id, type: row.type });
        }
      }
    }));
  }
  // Received ids older than the signatures' five minutes can't come again: a day is plenty.
  await noteFailedWrite(admin.from("connection_received").delete().lt("received_at", new Date(Date.now() - 86_400_000).toISOString()), "tidy received connection messages", {});
  return { sent };
}

// ---------------------------------------------------------------------------------------------
// Connecting
// ---------------------------------------------------------------------------------------------

/** Off on the public demo: its businesses are made up, and it isn't to reach anyone's real Crewtavo. */
export const connectionsOff = (env: Pick<Env, "CREWTAVO_DEMO">) => Boolean(env.CREWTAVO_DEMO && env.CREWTAVO_DEMO !== "0");

async function companyName(admin: Db, companyId: string): Promise<string> {
  const { data, error } = await admin.from("companies").select("name").eq("id", companyId).single();
  if (error) throw new Error(error.message);
  return oneLine(data.name, CONNECTION_LIMITS.name) ?? "A Crewtavo business";
}

export const cleanAllows = (allow: readonly string[]) => [...new Set(allow.filter(isConnectionAllow))];

/** A new invite code (step 1). The code is shown once; only its secret's keyed hash is kept. */
export async function createInvite(env: Env, admin: Db, companyId: string, userId: string, ourUrl: string, body: { note?: string | null; allow: readonly string[] }) {
  const secret = randomId(32);
  const expires = new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString();
  const { data, error } = await admin
    .from("connections")
    .insert({
      company_id: companyId,
      status: "invited",
      invite_hash: await inviteHash(env, secret),
      invite_expires_at: expires,
      invite_note: oneLine(body.note, CONNECTION_LIMITS.note),
      allow: cleanAllows(body.allow),
      created_by: userId,
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return { id: data.id as string, code: makeInviteCode({ url: ourUrl, id: data.id as string, secret }), expires_at: expires };
}

/** A pasted code, read and checked for where it leads, or a 400 in words. */
function inviteFrom(env: Env, pasted: string) {
  const code = readInviteCode(pasted);
  if (!code) throw new HttpError(400, "That isn't an invite code. Copy the whole code the other business sent you, starting with CTC1-.");
  const problem = peerAddressProblem(env, code.url);
  if (problem) throw new HttpError(400, `This code leads to ${connectionHost(code.url)}. ${problem}`);
  return code;
}

/** The invite, if the secret is its own and it's still open. */
async function openInvite(env: Env, admin: Db, id: string, secret: string): Promise<ConnectionRow | null> {
  const row = await connectionById(admin, id);
  if (!row || row.status !== "invited" || !row.invite_hash || !row.invite_expires_at) return null;
  const ok = safeEqual(await inviteHash(env, secret), row.invite_hash);
  return ok && new Date(row.invite_expires_at).getTime() > Date.now() ? row : null;
}

const INVITE_GONE = "This code doesn't work any more: it was used, it ran out, or they made a new one. Ask them for a new code.";

/** Step 2 here: who a pasted code is from, asked of their Crewtavo, before anything is kept. */
export async function previewInvite(env: Env, pasted: string) {
  const code = inviteFrom(env, pasted);
  const answer = await postToPeer(env, code.url, CONNECT_HELLO_PATH, JSON.stringify({ invite_id: code.id, secret: code.secret }), {});
  if (!answer.ok) {
    if (answer.status === 404) throw new HttpError(400, INVITE_GONE);
    throw new HttpError(502, `Couldn't reach ${connectionHost(code.url)}: ${answer.error ?? "no answer"}`);
  }
  return {
    name: oneLine(answer.json?.name, CONNECTION_LIMITS.name) ?? connectionHost(code.url),
    host: connectionHost(code.url),
    allows: allowsFrom(answer.json?.allows),
  };
}

/** The other side's answer to POST /hello: our name and what we'd let them do, for a code that works. */
export async function answerHello(env: Env, admin: Db, body: { invite_id: string; secret: string }) {
  const invite = await openInvite(env, admin, body.invite_id, body.secret);
  if (!invite) throw new ConnectRefusal(404, "invite", INVITE_GONE);
  return { name: await companyName(admin, invite.company_id), allows: invite.allow, protocol: CONNECT_PROTOCOL };
}

/**
 * Steps 2 and 3 here: a pasted code used. Our side waits (pairing) while their Crewtavo checks our
 * address with the secret we made, then for someone there to approve it (waiting).
 */
export async function acceptInvite(env: Env, admin: Db, companyId: string, userId: string, ourUrl: string, body: { code: string; allow: readonly string[] }) {
  const code = inviteFrom(env, body.code);
  const own = await connectionById(admin, code.id);
  if (own && own.company_id === companyId && code.url === ourUrl) throw new HttpError(400, "That's your own invite code. Send it to the business you want to connect with, and have them paste it in their Crewtavo.");
  const secret = newConnectionSecret();
  const allow = cleanAllows(body.allow);
  const { data: row, error } = await admin
    .from("connections")
    // The invite's id is the connection it becomes on their side: only its confirm is answered (answerConfirm).
    .insert({ company_id: companyId, status: "pairing", peer_url: code.url, peer_id: code.id, secret_sealed: await sealConnectionSecret(env, secret), allow, created_by: userId })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  const id = row.id as string;
  const drop = () => noteFailedWrite(admin.from("connections").delete().eq("id", id).in("status", ["pairing", "waiting"]), "drop a connection that didn't go through", { connection_id: id });
  const answer = await postToPeer(env, code.url, CONNECT_ACCEPT_PATH, JSON.stringify({
    invite_id: code.id,
    secret: code.secret,
    url: ourUrl,
    connection_id: id,
    company: companyId,
    name: await companyName(admin, companyId),
    allows: allow,
    protocol: CONNECT_PROTOCOL,
    shared_secret: secret,
  }), {});
  const theirs = answer.json ?? {};
  // Their connection is the invite we pasted, and no other.
  const peerId = typeof theirs.connection_id === "string" && theirs.connection_id.toLowerCase() === code.id.toLowerCase() ? code.id : null;
  const peerCompany = typeof theirs.company === "string" && /^[0-9a-f-]{36}$/i.test(theirs.company) ? theirs.company : null;
  if (!answer.ok || !peerId || !peerCompany) {
    await drop();
    if (answer.status === 404) throw new HttpError(400, INVITE_GONE);
    if (answer.status === 409) throw new HttpError(409, oneLine(theirs.error, 300) ?? "You're already connected to that business.");
    if (answer.status === 400 && theirs.code === "address") throw new HttpError(502, `${connectionHost(code.url)} couldn't reach this Crewtavo at ${connectionHost(ourUrl)}. Connections need this Crewtavo's own web address to be reachable from the internet.`);
    throw new HttpError(502, `Couldn't connect to ${connectionHost(code.url)}: ${answer.error ?? oneLine(theirs.error, 300) ?? "no answer"}`);
  }
  const { data: saved, error: savedError } = await admin
    .from("connections")
    .update({
      status: "waiting",
      peer_id: peerId,
      peer_company: peerCompany,
      peer_name: oneLine(theirs.name, CONNECTION_LIMITS.name) ?? connectionHost(code.url),
      peer_allows: allowsFrom(theirs.allows),
      peer_protocol: typeof theirs.protocol === "number" && Number.isInteger(theirs.protocol) ? Math.min(Math.max(theirs.protocol, 1), 1000) : 1,
      last_contact_at: new Date().toISOString(),
    })
    .eq("id", id)
    .in("status", ["pairing", "waiting"])
    .select(CONNECTION_COLUMNS)
    .maybeSingle();
  if (savedError) {
    await drop();
    if (savedError.code === "23505") throw new HttpError(409, "You're already connected to that business.");
    throw new Error(savedError.message);
  }
  if (!saved) throw new HttpError(409, "That didn't finish. Try the code again.");
  return saved as ConnectionRow;
}

/** The accept request's body, as routes/connect.ts has checked it. */
export interface AcceptBody {
  invite_id: string;
  secret: string;
  url: string;
  connection_id: string;
  company: string;
  name: string;
  allows: string[];
  protocol: number;
  shared_secret: string;
}

/**
 * Step 3 on the inviting side (POST /api/connect/v1/accept): the invite's secret is checked, the
 * address the other side gave is proved (connection.confirm), and only then is the invite used up,
 * at once, so two tries with one code can't both get in. Someone here approves it next.
 */
export async function answerAccept(env: Env, admin: Db, ourUrl: string, body: AcceptBody) {
  const invite = await openInvite(env, admin, body.invite_id, body.secret);
  if (!invite) throw new ConnectRefusal(404, "invite", INVITE_GONE);
  const origin = connectionOrigin(body.url);
  if (!origin || origin !== body.url.replace(/\/$/, "")) throw new ConnectRefusal(400, "address", "That isn't a web address.");
  const problem = peerAddressProblem(env, origin);
  if (problem) throw new ConnectRefusal(400, "address", problem);

  // Their address, proved: only the server there, holding the secret, that pasted THIS invite (its id
  // and our address) can answer. Who they are comes from that answer, never from the request itself.
  const name = await companyName(admin, invite.company_id);
  const nonce = randomId(24);
  const sealed = await sealConnectionSecret(env, body.shared_secret);
  const confirm = await sendToPeer(env, { peer_url: origin, peer_id: body.connection_id, secret_sealed: sealed }, "connection.confirm", {
    nonce,
    url: ourUrl,
    connection_id: invite.id,
    company: invite.company_id,
    name,
    allows: invite.allow,
    protocol: CONNECT_PROTOCOL,
  });
  const proof = typeof confirm.json?.proof === "string" ? confirm.json.proof : "";
  if (!confirm.ok || !safeEqual(proof, await confirmProof(body.shared_secret, nonce, body.connection_id, invite.id, ourUrl))) {
    throw new ConnectRefusal(400, "address", "Couldn't confirm your Crewtavo's address.");
  }
  const them = confirm.json ?? {};
  const theirCompany = typeof them.company === "string" && /^[0-9a-f-]{36}$/i.test(them.company) ? them.company : null;
  if (!theirCompany) throw new ConnectRefusal(400, "address", "Couldn't confirm your Crewtavo's address.");
  const theirName = oneLine(them.name, CONNECTION_LIMITS.name) ?? connectionHost(origin);
  if (origin === ourUrl && theirCompany === invite.company_id) throw new ConnectRefusal(400, "own", "A business can't connect to itself.");
  const { data: already, error: alreadyError } = await admin
    .from("connections")
    .select("id")
    .eq("company_id", invite.company_id)
    .eq("peer_url", origin)
    .eq("peer_company", theirCompany)
    .neq("status", "ended")
    .limit(1);
  if (alreadyError) throw new Error(alreadyError.message);
  if (already?.length) throw new ConnectRefusal(409, "connected", "You're already connected to that business.");

  const { data: claimed, error } = await admin
    .from("connections")
    .update({
      status: "approval",
      invite_hash: null,
      peer_url: origin,
      peer_id: body.connection_id,
      peer_company: theirCompany,
      peer_name: theirName,
      peer_allows: allowsFrom(them.allows),
      peer_protocol: typeof them.protocol === "number" && Number.isInteger(them.protocol) ? Math.min(Math.max(them.protocol, 1), 1000) : 1,
      secret_sealed: sealed,
      last_contact_at: new Date().toISOString(),
    })
    .eq("id", invite.id)
    .eq("status", "invited")
    .eq("invite_hash", invite.invite_hash!)
    .select("id")
    .maybeSingle();
  if (error) {
    if (error.code === "23505") throw new ConnectRefusal(409, "connected", "You're already connected to that business.");
    throw new Error(error.message);
  }
  if (!claimed) throw new ConnectRefusal(404, "invite", INVITE_GONE);
  await tell(admin, invite.company_id, "admins", `${theirName} wants to connect`,
    `${theirName} (${connectionHost(origin)}) used your invite code${invite.invite_note ? ` for ${invite.invite_note}` : ""}. Approve it to connect, or turn it down.`, `/connections/${invite.id}`);
  return { connection_id: invite.id, company: invite.company_id, name, allows: invite.allow, protocol: CONNECT_PROTOCOL };
}

/**
 * connection.confirm, on the side that pasted the code: their Crewtavo proving the secret reached
 * the address in our code, and us proving we're at the address we gave (the proof). Who they are is
 * kept now, in case their answer to our accept goes missing.
 */
export async function answerConfirm(env: Env, admin: Db, conn: ConnectionRow, secret: string, data: Record<string, unknown>) {
  const nonce = typeof data.nonce === "string" && /^[A-Za-z0-9_-]{20,80}$/.test(data.nonce) ? data.nonce : null;
  const peerId = typeof data.connection_id === "string" && /^[0-9a-f-]{36}$/i.test(data.connection_id) ? data.connection_id.toLowerCase() : null;
  const peerCompany = typeof data.company === "string" && /^[0-9a-f-]{36}$/i.test(data.company) ? data.company : null;
  const peerUrl = typeof data.url === "string" ? connectionOrigin(data.url) : null;
  if (!nonce || !peerId || !peerCompany || !peerUrl) throw new ConnectRefusal(400, "bad_request");
  // Only the Crewtavo whose code was pasted here, for that very invite: anyone else who learned the
  // secret (the server at the code's address sees it) can't use our answer to vouch for itself elsewhere.
  if (peerUrl !== conn.peer_url || peerId !== conn.peer_id?.toLowerCase()) throw new ConnectRefusal(403, "not_allowed");
  const { error } = await admin
    .from("connections")
    .update({
      status: "waiting",
      peer_id: peerId,
      peer_company: peerCompany,
      peer_name: oneLine(data.name, CONNECTION_LIMITS.name) ?? connectionHost(conn.peer_url),
      peer_allows: allowsFrom(data.allows),
    })
    .eq("id", conn.id)
    .eq("status", "pairing");
  if (error) {
    if (error.code === "23505") throw new ConnectRefusal(409, "connected", "You're already connected to that business.");
    throw new Error(error.message);
  }
  return {
    proof: await confirmProof(secret, nonce, conn.id, peerId, conn.peer_url!),
    // Who we are, from the address they've just proved us at: what they keep, not what the accept said.
    company: conn.company_id,
    name: await companyName(admin, conn.company_id),
    allows: conn.allow,
    protocol: CONNECT_PROTOCOL,
  };
}

/** Step 4: someone here approves a business that used our code. They're told, and can send what we allow. */
export async function approveConnection(admin: Db, companyId: string, id: string, userId: string) {
  const { data, error } = await admin
    .from("connections")
    .update({ status: "active", active_at: new Date().toISOString(), approved_by: userId })
    .eq("id", id)
    .eq("company_id", companyId)
    .eq("status", "approval")
    .select(CONNECTION_COLUMNS)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new HttpError(409, "This isn't waiting for approval any more.");
  const conn = data as ConnectionRow;
  await queueMessage(admin, conn, "connection.approved", { name: await companyName(admin, companyId), allows: conn.allow }, userId);
  if (conn.peer_allows.includes("calendar")) await showOnSchedule(admin, conn, true, userId);
  return conn;
}

/** connection.approved, on the side that pasted the code: they said yes. */
export async function answerApproved(admin: Db, conn: ConnectionRow, data: Record<string, unknown>) {
  if (conn.status !== "waiting") return { ok: true };
  const { data: saved, error } = await admin
    .from("connections")
    .update({
      status: "active",
      active_at: new Date().toISOString(),
      peer_allows: allowsFrom(data.allows),
    })
    .eq("id", conn.id)
    .eq("status", "waiting")
    .select(CONNECTION_COLUMNS)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!saved) return { ok: true };
  const row = saved as ConnectionRow;
  if (row.peer_allows.includes("calendar")) await showOnSchedule(admin, row, true, null);
  await tell(admin, conn.company_id, "admins", `You're connected to ${row.peer_name}`, `${row.peer_name} (${connectionHost(row.peer_url)}) approved your connection.`, `/connections/${conn.id}`);
  return { ok: true };
}

/**
 * connection.update: what they let us do now. Never their name: the one shown when someone here chose
 * to connect stays, so a business can't take on another's name once it's in.
 */
export async function answerUpdate(admin: Db, conn: ConnectionRow, data: Record<string, unknown>) {
  const { error } = await admin
    .from("connections")
    .update({ peer_allows: allowsFrom(data.allows) })
    .eq("id", conn.id)
    .in("status", ["approval", "waiting", "active"]);
  if (error) throw new Error(error.message);
  return { ok: true };
}

/** What they may do here, changed by someone here; they're told. */
export async function changeAllows(admin: Db, companyId: string, id: string, allow: readonly string[], userId: string) {
  const { data, error } = await admin
    .from("connections")
    .update({ allow: cleanAllows(allow) })
    .eq("id", id)
    .eq("company_id", companyId)
    .in("status", ["invited", "approval", "waiting", "active"])
    .select(CONNECTION_COLUMNS)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new HttpError(404, "That connection isn't open.");
  const conn = data as ConnectionRow;
  if (conn.status === "active" || conn.status === "approval") {
    await queueMessage(admin, conn, "connection.update", { name: await companyName(admin, companyId), allows: conn.allow }, userId);
  }
  return conn;
}

/** Ended (or an invite taken back, or an approval turned down) by someone here: at once here, and they're told. */
export async function endConnection(admin: Db, companyId: string, id: string, userId: string) {
  const { data, error } = await admin
    .from("connections")
    .update({ status: "ended", ended_at: new Date().toISOString(), ended_by: userId, ended_side: "us", invite_hash: null })
    .eq("id", id)
    .eq("company_id", companyId)
    .neq("status", "ended")
    .select(CONNECTION_COLUMNS)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new HttpError(404, "That connection has already ended.");
  const conn = data as ConnectionRow;
  await tidyEnded(admin, conn.id);
  if (conn.peer_id && conn.secret_sealed) await queueMessage(admin, conn, "connection.end", {}, userId);
  else await noteFailedWrite(admin.from("connections").update({ secret_sealed: null }).eq("id", conn.id), "wipe an ended connection's secret", { connection_id: conn.id });
  return conn;
}

/** connection.end: they ended it. */
export async function answerEnd(admin: Db, conn: ConnectionRow) {
  await endedByThem(admin, conn);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// The schedule
// ---------------------------------------------------------------------------------------------

/** Their busy times (and our work for them) on our schedule, as a calendar of its own, or not. */
export async function showOnSchedule(admin: Db, conn: Pick<ConnectionRow, "id" | "company_id" | "peer_name" | "peer_url">, on: boolean, userId: string | null) {
  if (!on) {
    const { error } = await admin.from("calendar_sources").delete().eq("connection_id", conn.id).eq("company_id", conn.company_id);
    if (error) throw new Error(error.message);
    return;
  }
  const { error } = await admin.from("calendar_sources").insert({
    company_id: conn.company_id,
    kind: "connection",
    app: "crewtavo",
    connection_id: conn.id,
    name: Array.from(conn.peer_name ?? "Connected business").slice(0, 80).join(""),
    host: connectionHost(conn.peer_url),
    show_details: true,
    blocks_time: true,
    created_by: userId,
  });
  if (error && error.code !== "23505") throw new Error(error.message);
}

// ---------------------------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------------------------

/** The company's connections, as the app lists them; ended ones from the last 90 days. */
export async function listConnections(admin: Db, companyId: string, { admins }: { admins: boolean }): Promise<ConnectionSummary[]> {
  const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
  const { data, error } = await admin
    .from("connections")
    .select(CONNECTION_COLUMNS)
    .eq("company_id", companyId)
    .or(`status.neq.ended,ended_at.gt.${since}`)
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as ConnectionRow[]).filter((r) => r.status !== "pairing" && (admins || r.status === "active" || r.status === "ended"));
  const ids = rows.map((r) => r.id);
  const [referrals, offers, calendars] = ids.length
    ? await Promise.all([
        admin.from("connection_referrals").select("connection_id").in("connection_id", ids).eq("direction", "received").eq("status", "waiting"),
        admin.from("connection_offers").select("connection_id, state").in("connection_id", ids).eq("status", "offered").is("answer", null),
        admin.from("calendar_sources").select("connection_id").in("connection_id", ids),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }];
  const count = (list: Array<{ connection_id: string | null }> | null, id: string) => (list ?? []).filter((r) => r.connection_id === id).length;
  return rows.map((r) => summary(r, {
    referrals: count(referrals.data as never, r.id),
    offers: count(offers.data as never, r.id),
    onSchedule: (calendars.data ?? []).some((c: { connection_id: string | null }) => c.connection_id === r.id),
  }));
}

export function summary(r: ConnectionRow, extra: { referrals: number; offers: number; onSchedule: boolean }): ConnectionSummary {
  return {
    id: r.id,
    status: r.status,
    peer_name: r.peer_name,
    peer_host: connectionHost(r.peer_url),
    invite_note: r.invite_note,
    invite_expires_at: r.status === "invited" ? r.invite_expires_at : null,
    allow: allowsFrom(r.allow),
    peer_allows: allowsFrom(r.peer_allows),
    show_on_schedule: extra.onSchedule,
    last_contact_at: r.last_contact_at,
    last_error: r.last_error,
    created_at: r.created_at,
    active_at: r.active_at,
    ended_at: r.ended_at,
    ended_side: r.ended_side,
    waiting: { referrals: extra.referrals, offers: extra.offers },
  };
}

/** One of the company's connections, or a 404. */
export async function companyConnection(admin: Db, companyId: string, id: string): Promise<ConnectionRow> {
  const { data, error } = await admin.from("connections").select(CONNECTION_COLUMNS).eq("id", id).eq("company_id", companyId).neq("status", "pairing").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new HttpError(404, "That connection isn't here.");
  return data as ConnectionRow;
}
