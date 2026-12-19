/**
 * Where another business's Crewtavo talks to this one (services/connections.ts says how and why).
 * Nobody signs in here: each request proves itself its own way.
 *
 *   POST /api/connect/v1/hello    an invite code's secret: our name, so they see who it's from
 *   POST /api/connect/v1/accept   an invite code used: their address proved, then held for approval
 *   POST /api/connect/v1/message  a signed message on a connection
 *
 * A message is read as the exact bytes that came, its signature checked over them, and only then
 * read as JSON. The connection is the one its own id in the header names: never a company from the
 * body. Every failure to prove who's asking (no such connection, no signature, a wrong or old one)
 * is the same 401, so nothing is learned from which it was. An ended connection answers 410, so the
 * other side stops. A message id seen before is answered as before and changes nothing; a message
 * this connection isn't allowed, or doesn't understand, gets an answer the sender won't try again.
 * Handling a message never calls the other side back: what it queues is sent after the answer.
 */
import { CONNECT_PROTOCOL, type ConnectionStatus } from "@crewtavo/core/connections";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AppEnv } from "../env";
import { kickConnections } from "../lib/background";
import { noteFailedWrite } from "../lib/dbWrite";
import { uuid } from "../lib/http";
import { allow, allowStrict } from "../lib/limit";
import { reportError } from "../lib/monitoring";
import { adminClient } from "../lib/supabase";
import { clientIp } from "../lib/visitor";
import {
  answerAccept,
  answerApproved,
  answerConfirm,
  answerEnd,
  answerHello,
  answerUpdate,
  CONNECT_ID_HEADER,
  CONNECT_SIGNATURE_HEADER,
  CONNECTION_COLUMNS,
  ConnectRefusal,
  connectionsOff,
  connectSignatureOk,
  openConnectionSecret,
  ownConnectionAddress,
  type ConnectionRow,
} from "../services/connections";
import {
  answerBusy,
  receiveMessage,
  receiveOffer,
  receiveOfferAnswer,
  receiveOfferDone,
  receiveReferral,
  receiveReferralAnswer,
} from "../services/connectionWork";

export const connect = new Hono<AppEnv>();

const tooLarge = (c: Context<AppEnv>) => c.json({ error: "Too large.", code: "too_large" }, 413);
/** A message is small: a referral, a message, an offer's state. */
const small = bodyLimit({ maxSize: 128 * 1024, onError: tooLarge });

const off = createMiddleware<AppEnv>(async (c, next) => {
  if (connectionsOff(c.env)) return c.json({ error: "This Crewtavo doesn't connect to other businesses.", code: "off" }, 404);
  await next();
});

const refuse = (c: Context<AppEnv>, r: ConnectRefusal) => c.json({ error: r.message, code: r.code }, r.status);
const notRecognized = (c: Context<AppEnv>) => c.json({ error: "This connection isn't recognized.", code: "unauthorized" }, 401);
const busy = (c: Context<AppEnv>) => c.json({ error: "Too many requests. Try again in a while.", code: "too_many" }, 429);

/** The body as JSON, or null. */
async function json(c: Context<AppEnv>): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

/** Invites are guessed at nowhere: their ids and secrets are random. Still, each address and each invite is held to a few tries. */
async function inviteLimits(c: Context<AppEnv>, inviteId: string) {
  return (await allowStrict(c.env, `connect-invite:ip:${clientIp(c)}`, 30, 600)) && (await allowStrict(c.env, `connect-invite:${inviteId}`, 20, 600));
}

const helloBody = z.object({ invite_id: uuid, secret: z.string().min(40).max(64) });

connect.post("/connect/v1/hello", off, small, async (c) => {
  const body = helloBody.safeParse(await json(c));
  if (!body.success) return c.json({ error: "That isn't an invite.", code: "bad_request" }, 400);
  if (!(await inviteLimits(c, body.data.invite_id))) return busy(c);
  try {
    return c.json(await answerHello(c.env, adminClient(c.env), body.data));
  } catch (err) {
    if (err instanceof ConnectRefusal) return refuse(c, err);
    throw err;
  }
});

const acceptBody = z.object({
  invite_id: uuid,
  secret: z.string().min(40).max(64),
  url: z.string().max(300),
  connection_id: uuid,
  company: uuid,
  name: z.string().max(500),
  allows: z.array(z.string().max(20)).max(10),
  protocol: z.number().int().min(1).max(1000),
  shared_secret: z.string().regex(/^[A-Za-z0-9_-]{43,64}$/),
});

connect.post("/connect/v1/accept", off, small, async (c) => {
  const body = acceptBody.safeParse(await json(c));
  if (!body.success) return c.json({ error: "That isn't an invite.", code: "bad_request" }, 400);
  if (!(await inviteLimits(c, body.data.invite_id))) return busy(c);
  // Our own address as APP_URL says, never as the request does.
  const ours = ownConnectionAddress(c.env);
  if (!ours) return c.json({ error: "This Crewtavo doesn't know its own web address.", code: "unavailable" }, 503);
  try {
    return c.json(await answerAccept(c.env, adminClient(c.env), ours, body.data));
  } catch (err) {
    if (err instanceof ConnectRefusal) return refuse(c, err);
    throw err;
  }
});

const envelope = z.object({
  v: z.number().int().min(1),
  id: uuid,
  type: z.string().max(40).regex(/^[a-z_]+\.[a-z_]+$/),
  sent_at: z.string().max(40),
  data: z.unknown(),
});

/** Which messages a connection takes in each state: before approval, only what connecting needs. */
export function receivable(status: ConnectionStatus, type: string): boolean {
  switch (status) {
    case "pairing":
      return type === "connection.confirm";
    case "waiting":
      return type === "connection.approved" || type === "connection.update" || type === "connection.end";
    case "approval":
      return type === "connection.update" || type === "connection.end";
    case "active":
      return type !== "connection.confirm";
    default:
      return false;
  }
}

connect.post("/connect/v1/message", off, small, async (c) => {
  // Generous: many Crewtavos on one host share an address. Each connection has its own limit below.
  if (!(await allow(c.env, `connect-ip:${clientIp(c)}`, 3000, 600))) return busy(c);
  const raw = await c.req.text();
  const to = c.req.header(CONNECT_ID_HEADER) ?? "";
  if (!uuid.safeParse(to).success) return notRecognized(c);
  const admin = adminClient(c.env);
  const { data, error } = await admin.from("connections").select(CONNECTION_COLUMNS).eq("id", to).maybeSingle();
  if (error) throw new Error(error.message);
  const conn = data as ConnectionRow | null;
  if (!conn || conn.status === "invited") return notRecognized(c);
  if (conn.status === "ended") return c.json({ error: "This connection has ended.", code: "ended" }, 410);
  if (!conn.secret_sealed) return notRecognized(c);
  let secret: string;
  try {
    secret = await openConnectionSecret(c.env, conn.secret_sealed);
  } catch {
    return notRecognized(c);
  }
  if (!(await connectSignatureOk(secret, c.req.header(CONNECT_SIGNATURE_HEADER), conn.id, c.req.path, raw))) return notRecognized(c);
  if (!(await allow(c.env, `connect:${conn.id}`, 600, 60))) return busy(c);

  let parsed: z.infer<typeof envelope>;
  try {
    const result = envelope.safeParse(JSON.parse(raw));
    if (!result.success) throw new Error("bad");
    parsed = result.data;
  } catch {
    return c.json({ error: "That message isn't one Crewtavo understands.", code: "bad_request" }, 400);
  }
  if (parsed.v > CONNECT_PROTOCOL) return c.json({ error: "This Crewtavo needs updating to read that.", code: "unsupported_version", protocol: CONNECT_PROTOCOL }, 400);
  if (!receivable(conn.status, parsed.type)) return c.json({ error: "This connection doesn't take that now.", code: "not_now" }, 409);
  const message = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? (parsed.data as Record<string, unknown>) : {};

  // Taken once: the same message again is answered as before.
  const { error: seen } = await admin.from("connection_received").insert({ connection_id: conn.id, message_id: parsed.id });
  if (seen?.code === "23505") return c.json({ ok: true, duplicate: true });
  if (seen) throw new Error(seen.message);
  let result: Record<string, unknown>;
  try {
    result = await handle(c, conn, secret, parsed.type, message);
  } catch (err) {
    // Not taken: forget it, so a try once it can be (fewer at once, or once it's allowed) is read afresh.
    await noteFailedWrite(admin.from("connection_received").delete().eq("connection_id", conn.id).eq("message_id", parsed.id), "forget a connected business's message that wasn't handled", { connection_id: conn.id });
    if (err instanceof ConnectRefusal) return refuse(c, err);
    // Never the message itself in the report.
    reportError(new Error(`A connected business's message couldn't be handled: ${err instanceof Error ? err.message : String(err)}`), { connection_id: conn.id, type: parsed.type });
    return c.json({ error: "Something went wrong here. It will be tried again.", code: "error" }, 500);
  }
  await noteFailedWrite(admin.from("connections").update({ last_contact_at: new Date().toISOString() }).eq("id", conn.id), "note a connected business was in touch", { connection_id: conn.id });
  // What it queued (an offer they answered, now accepted here) goes after this answer, never during it.
  kickConnections(c);
  return c.json({ ok: true, ...result });
});

async function handle(c: Context<AppEnv>, conn: ConnectionRow, secret: string, type: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
  const admin = adminClient(c.env);
  switch (type) {
    case "connection.confirm":
      return answerConfirm(c.env, admin, conn, secret, data);
    case "connection.approved":
      return answerApproved(admin, conn, data);
    case "connection.update":
      return answerUpdate(admin, conn, data);
    case "connection.end":
      return answerEnd(admin, conn);
    case "calendar.read":
      return answerBusy(admin, conn, data);
    case "referral.new":
      return receiveReferral(admin, conn, data);
    case "referral.answer":
      return receiveReferralAnswer(admin, conn, data);
    case "message.new":
      return receiveMessage(admin, conn, data);
    case "offer.update":
      return receiveOffer(admin, conn, data);
    case "offer.answer":
      return receiveOfferAnswer(admin, conn, data);
    case "offer.done":
      return receiveOfferDone(admin, conn, data);
    case "connection.ping":
      return {};
    default:
      throw new ConnectRefusal(400, "unsupported", "This Crewtavo doesn't know that kind of message.");
  }
}
