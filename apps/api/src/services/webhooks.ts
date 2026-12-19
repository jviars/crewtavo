/**
 * Webhooks (Settings → API and webhooks): telling a business's own addresses (a Zapier or Make hook,
 * an n8n workflow, its own server) when something happens in Crewtavo.
 *
 * The database queues the events (private.webhook_on_change, 20261211120000_api_keys_and_webhooks.sql)
 * and the "webhooks" task sends them every minute (tasks.ts), as the outbox is drained: claimed a few
 * at a time for each endpoint, round after round while they're getting through (deliverWebhooks), each
 * sent as JSON with the record as the API shows it (services/apiObjects.ts), signed with the
 * endpoint's own secret. A 2xx is delivered; anything else is tried again later (1, 4, 16, 64 minutes,
 * then hours: webhook_delivery_result), eight tries in all, whether or not each try's result could be
 * kept (claim_webhook_deliveries). An endpoint that fails every try for a day, or answers 410 Gone, is
 * turned off and its owners and admins are told.
 *
 * The signature is HMAC-SHA256 over "<timestamp>.<body>" in the Crewtavo-Signature header, as
 * t=<unix seconds>,v1=<hex>, so a receiver can check both who sent it and that it's fresh (docs/webhooks.md).
 *
 * Crewtavo sends only to https addresses on the internet: never this server, its network or a cloud's
 * metadata service (lib/publicHttp.ts checks the address it connects to), unless whoever runs
 * Crewtavo names the host in CREWTAVO_WEBHOOK_PRIVATE_HOSTS (n8n beside it, say). Redirects aren't
 * followed. Only a development or test build (NODE_ENV says so, as `npm run dev:api` sets it) sends
 * anywhere, so a receiver on localhost can be tried: a server started any other way is held to the
 * internet, NODE_ENV set or not.
 */
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { WEBHOOK_SIGNATURE_HEADER, WEBHOOK_TEST_EVENT } from "@crewtavo/core";
import type { Env } from "../env";
import { decryptJson, encryptJson, hmacSha256Hex } from "../lib/crypto";
import { reportError } from "../lib/monitoring";
import { NameNotFoundError, PrivateAddressError, privateHost, publicPost } from "../lib/publicHttp";
import { hostKey } from "../lib/smtp";
import { adminClient, type Db } from "../lib/supabase";
import { getObject, resourceOfObject } from "./apiObjects";

type Row = Record<string, any>;

/** How long an endpoint has to answer. */
export const WEBHOOK_TIMEOUT_MS = 10_000;
/** How much of an answer is kept for the delivery log. */
export const WEBHOOK_KEPT_CHARS = 1000;
/** Endpoints sent to at once in a run; each one's deliveries go one after another. */
const AT_ONCE = 8;
/**
 * How long a run goes on claiming more (deliverWebhooks): with endpoints that answer promptly it's
 * over before the next minute's run, and inside the 25 seconds a server asked to stop waits for its
 * tasks (server.ts). Each round's claim is its own, good for two minutes, and a round is at most
 * five deliveries for an endpoint, 50 seconds at its slowest, so no claim runs out mid-round.
 */
export const WEBHOOK_RUN_MS = 20_000;

/** A new signing secret: whsec_ and 64 hex characters. */
export function newWebhookSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `whsec_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export const sealSecret = (env: Env, secret: string) => encryptJson(env, secret);
export const openSecret = (env: Env, sealed: string) => decryptJson<string>(env, sealed);

/** The Crewtavo-Signature header for a body sent at `timestamp` (unix seconds). */
export async function signWebhook(secret: string, timestamp: number, body: string): Promise<string> {
  return `t=${timestamp},v1=${await hmacSha256Hex(secret, `${timestamp}.${body}`)}`;
}

/**
 * A development or test build, the only kind that sends webhooks anywhere. It has to say so: with
 * NODE_ENV unset (a server started by hand, outside the Docker image) or anything else, webhooks are
 * held to the internet, so a setting left out never opens the server's own network.
 */
export const isDevelopment = (env: Pick<Env, "NODE_ENV">) => env.NODE_ENV === "development" || env.NODE_ENV === "test";

/** Private hosts whoever runs Crewtavo lets webhooks reach: exact names and addresses, as CREWTAVO_SMTP_PRIVATE_HOSTS. */
const allowedPrivate = (env: Pick<Env, "CREWTAVO_WEBHOOK_PRIVATE_HOSTS">, url: URL) =>
  (env.CREWTAVO_WEBHOOK_PRIVATE_HOSTS ?? "").split(/[\s,]+/).map(hostKey).filter(Boolean).includes(hostKey(url.hostname));

/** Whether a delivery to `url` may go anywhere (a development build, or a host that's allowed), not just the public internet. */
const reachesAnywhere = (env: Pick<Env, "NODE_ENV" | "CREWTAVO_WEBHOOK_PRIVATE_HOSTS">, url: URL) => isDevelopment(env) || allowedPrivate(env, url);

/** Why an address can't be an endpoint, in words for the person adding it; null when it can. */
export function webhookUrlProblem(env: Pick<Env, "NODE_ENV" | "CREWTAVO_WEBHOOK_PRIVATE_HOSTS">, raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return "That isn't a web address. Paste the whole address your tool gave you, starting with https://.";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "Use an https:// address.";
  if (url.username || url.password) return "Leave the name and password out of the address. Your tool can check each delivery's signature instead.";
  if (reachesAnywhere(env, url)) return null;
  if (privateHost(url)) {
    return `${url.hostname} is on a private network, and Crewtavo only sends webhooks to the internet. If it's your own server beside Crewtavo, whoever runs Crewtavo can allow it by setting CREWTAVO_WEBHOOK_PRIVATE_HOSTS to ${hostKey(url.hostname)}.`;
  }
  if (url.protocol !== "https:") return "Use an https:// address: Crewtavo sends events only over https, so they can't be read on the way.";
  return null;
}

/** What one try got back. */
export interface SendResult {
  ok: boolean;
  status: number | null;
  body: string | null;
  error: string | null;
  ms: number;
}

/** A POST anywhere (a development build, or a private host that's allowed): its own connection, as publicPost's. */
export function plainPost(url: URL, headers: Record<string, string>, body: Uint8Array, signal: AbortSignal): Promise<IncomingMessage> {
  const options = { method: "POST", headers: { ...headers, "Content-Length": String(body.byteLength) }, agent: false as const, signal };
  return new Promise((resolve, reject) => {
    const request = url.protocol === "https:" ? httpsRequest(url, options, resolve) : httpRequest(url, options, resolve);
    request.on("error", reject).end(body);
  });
}

/**
 * Text as the delivery log can keep it. Postgres takes no NUL character in text, and refuses JSON
 * with half of a character that's sent as a pair (an emoji cut in two by the log's length), so
 * the NULs are dropped and a lone half becomes the replacement character. Without this the result
 * couldn't be saved, and a delivery with no result is sent again.
 */
export function logText(text: string | null): string | null {
  if (text === null) return null;
  return text.replace(/\0/g, "").replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");
}

/** The start of an answer's body, as text: only what the log keeps is read. */
async function answerStart(response: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of response as AsyncIterable<Buffer>) {
      chunks.push(chunk);
      size += chunk.byteLength;
      if (size >= WEBHOOK_KEPT_CHARS * 4) break;
    }
  } catch {
    // Cut off or too slow: what came is enough for the log.
  } finally {
    response.destroy();
  }
  return logText(new TextDecoder().decode(Buffer.concat(chunks)).slice(0, WEBHOOK_KEPT_CHARS)) ?? "";
}

/** Sends one delivery's body with its headers, and says what came back. Never throws. */
export async function postWebhook(env: Pick<Env, "NODE_ENV" | "CREWTAVO_WEBHOOK_PRIVATE_HOSTS">, address: string, payload: string, headers: Record<string, string>): Promise<SendResult> {
  const started = Date.now();
  const done = (r: Omit<SendResult, "ms">): SendResult => ({ ...r, ms: Date.now() - started });
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return done({ ok: false, status: null, body: null, error: "The endpoint's address isn't a web address." });
  }
  const anywhere = reachesAnywhere(env, url);
  if (!anywhere && url.protocol !== "https:") return done({ ok: false, status: null, body: null, error: "Not sent: Crewtavo sends webhooks only to https addresses." });
  if (!anywhere && privateHost(url)) return done({ ok: false, status: null, body: null, error: `Not sent: ${url.hostname} is on a private network.` });
  const bytes = new TextEncoder().encode(payload);
  try {
    const signal = AbortSignal.timeout(WEBHOOK_TIMEOUT_MS);
    const response = anywhere ? await plainPost(url, headers, bytes, signal) : await publicPost(url, headers, bytes, signal);
    const status = response.statusCode ?? 0;
    const location = response.headers.location;
    const body = await answerStart(response);
    if (status >= 200 && status < 300) return done({ ok: true, status, body, error: null });
    const error =
      status >= 300 && status < 400
        ? `Redirected${location ? ` to ${String(location).slice(0, 200)}` : ""}. Crewtavo doesn't follow redirects: use the address it points to.`
        : `The endpoint answered ${status}.`;
    return done({ ok: false, status, body, error });
  } catch (err) {
    const error =
      err instanceof PrivateAddressError ? `Not sent: ${url.hostname} leads to a private network.`
      : err instanceof NameNotFoundError ? `Couldn't find ${url.hostname}. Check the address.`
      : err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError") ? `No answer within ${WEBHOOK_TIMEOUT_MS / 1000} seconds.`
      : `Couldn't connect: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
    return done({ ok: false, status: null, body: null, error });
  }
}

/** The JSON a delivery sends. */
export function webhookBody(event: { id: string; type: string; company_id: string; created_at: string; data: unknown }): string {
  return JSON.stringify({ id: event.id, type: event.type, created_at: event.created_at, api_version: "v1", company_id: event.company_id, data: event.data });
}

/** The record an event is about, as the API shows it now; kept on the event, so every try sends the same. */
async function eventData(admin: Db, event: Row): Promise<unknown> {
  if (event.data !== null && event.data !== undefined) return event.data;
  const resource = resourceOfObject(event.object_type);
  const found = resource && event.object_id ? await getObject(admin, event.company_id, resource, event.object_id) : null;
  // Deleted before it could be sent: what it was, and that it's gone.
  const data = found ?? { object: event.object_type, id: event.object_id, deleted: true };
  const { error } = await admin.from("webhook_events").update({ data: data as never }).eq("id", event.id).is("data", null);
  if (error) reportError(new Error(`Couldn't keep a webhook event's record: ${error.message}`));
  if (!error) {
    // Another run may have kept its own first: send what's kept.
    const { data: kept } = await admin.from("webhook_events").select("data").eq("id", event.id).maybeSingle();
    if (kept?.data) return kept.data;
  }
  return data;
}

/** One try of one delivery (claimed by the task, or made by a person): sent, signed, and its result recorded. */
export async function sendDelivery(env: Env, admin: Db, delivery: { id: string; endpoint_id: string; event_id: string }): Promise<{ status: string; turned_off: boolean; result: SendResult }> {
  const [{ data: endpoint, error: endpointError }, { data: event, error: eventError }] = await Promise.all([
    admin.from("webhook_endpoints").select("id, url, secret").eq("id", delivery.endpoint_id).maybeSingle(),
    admin.from("webhook_events").select("id, company_id, type, object_type, object_id, data, created_at").eq("id", delivery.event_id).maybeSingle(),
  ]);
  if (endpointError || eventError) throw new Error((endpointError ?? eventError)!.message);
  let result: SendResult;
  if (!endpoint || !event) {
    result = { ok: false, status: null, body: null, error: "The endpoint or the event is gone.", ms: 0 };
  } else {
    const body = webhookBody({ ...event, data: await eventData(admin, event) });
    let secret: string | null = null;
    try {
      secret = await openSecret(env, endpoint.secret);
    } catch {
      // Sealed with another server key (ENCRYPTION_KEY changed): it needs a new secret.
    }
    result = secret
      ? await postWebhook(env, endpoint.url, body, {
          "Content-Type": "application/json",
          "User-Agent": "Crewtavo-Webhooks/1 (+https://crewtavo.com/docs/connections/webhooks/)",
          "Crewtavo-Event": event.type,
          "Crewtavo-Event-Id": event.id,
          "Crewtavo-Delivery-Id": delivery.id,
          [WEBHOOK_SIGNATURE_HEADER]: await signWebhook(secret, Math.floor(Date.now() / 1000), body),
        })
      : { ok: false, status: null, body: null, error: "Not sent: the endpoint's secret can't be read since the server's key changed. Make a new secret for it.", ms: 0 };
  }
  const { data: outcome, error } = await admin.rpc("webhook_delivery_result", {
    p_delivery: delivery.id,
    p_ok: result.ok,
    p_status: result.status as number,
    p_body: logText(result.body ?? null) as string,
    p_error: logText(result.error ?? null) as string,
    p_ms: result.ms,
  });
  if (error) throw new Error(error.message);
  const said = (outcome ?? {}) as { status?: string; turned_off?: boolean };
  return { status: said.status ?? (result.ok ? "delivered" : "failed"), turned_off: Boolean(said.turned_off), result };
}

/**
 * Sends what's due: the "webhooks" task, every minute, and just after the API adds something for a
 * business (`companyId`). Endpoints are sent to side by side, each one's deliveries in turn.
 *
 * A round claims at most five deliveries for an endpoint, and a run goes round again while the
 * last round got something through and there's time (WEBHOOK_RUN_MS). So a few hundred events at
 * once (an import, a morning's invoices) reach an endpoint that's answering in a few minutes, not
 * at five a minute, while one that's failing or slow is still tried a few at a time: a round where
 * nothing got through ends the run.
 */
export async function deliverWebhooks(env: Env, options: { companyId?: string; limit?: number } = {}): Promise<{ claimed: number; delivered: number; failed: number; turned_off: number }> {
  const admin = adminClient(env);
  const started = Date.now();
  const totals = { claimed: 0, delivered: 0, failed: 0, turned_off: 0 };
  for (;;) {
    const round = await deliverRound(env, admin, options);
    for (const key of Object.keys(totals) as Array<keyof typeof totals>) totals[key] += round[key];
    if (!round.delivered || Date.now() - started >= WEBHOOK_RUN_MS) return totals;
  }
}

/** One round of a run: what's claimed now is sent, and its results recorded. */
async function deliverRound(env: Env, admin: Db, options: { companyId?: string; limit?: number }): Promise<{ claimed: number; delivered: number; failed: number; turned_off: number }> {
  const { data: claimed, error } = await admin.rpc("claim_webhook_deliveries", {
    p_limit: options.limit ?? 50,
    ...(options.companyId ? { p_company: options.companyId } : {}),
  });
  if (error) throw new Error(error.message);
  const rows = (claimed ?? []) as Row[];
  const byEndpoint = new Map<string, Row[]>();
  for (const row of rows) byEndpoint.set(row.endpoint_id, [...(byEndpoint.get(row.endpoint_id) ?? []), row]);
  const totals = { claimed: rows.length, delivered: 0, failed: 0, turned_off: 0 };
  const queues = [...byEndpoint.values()];
  const worker = async () => {
    for (let queue = queues.shift(); queue; queue = queues.shift()) {
      for (const row of queue) {
        try {
          const sent = await sendDelivery(env, admin, row as { id: string; endpoint_id: string; event_id: string });
          if (sent.result.ok) totals.delivered++;
          else totals.failed++;
          if (sent.turned_off) {
            totals.turned_off++;
            break; // The rest of this endpoint's were dropped with it.
          }
        } catch (err) {
          totals.failed++;
          reportError(err, { webhook_delivery: row.id });
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queues.length) }, worker));
  return totals;
}

/**
 * Sends an event to one endpoint now, once, for a person who asked (Send test event, Resend): the
 * result comes back to them, and it's never tried again or counted against the endpoint.
 */
export async function sendNow(env: Env, admin: Db, endpoint: { id: string; company_id: string }, eventId: string): Promise<Row> {
  const { data: delivery, error } = await admin
    .from("webhook_deliveries")
    .insert({ company_id: endpoint.company_id, endpoint_id: endpoint.id, event_id: eventId, manual: true, attempts: 1, last_attempt_at: new Date().toISOString() })
    .select("id, endpoint_id, event_id")
    .single();
  if (error) throw new Error(error.message);
  await sendDelivery(env, admin, delivery);
  const { data: after } = await admin.from("webhook_deliveries").select(DELIVERY_COLUMNS).eq("id", delivery.id).maybeSingle();
  return deliveryOut(after as Row);
}

/** A test event for an endpoint: what Send test event sends. */
export async function testEvent(admin: Db, companyId: string, company: string): Promise<string> {
  const { data, error } = await admin
    .from("webhook_events")
    .insert({
      company_id: companyId,
      type: WEBHOOK_TEST_EVENT,
      object_type: "test",
      data: { object: "test", message: `A test event from ${company}'s Crewtavo. If you can read this, the webhook works.` } as never,
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id;
}

export const DELIVERY_COLUMNS = "id, endpoint_id, event_id, manual, status, attempts, run_after, last_attempt_at, delivered_at, response_status, response_body, error, duration_ms, created_at, event:webhook_events(type, object_type, object_id)";

/** A delivery as Settings shows it. */
export function deliveryOut(r: Row): Row {
  const event = Array.isArray(r.event) ? r.event[0] : r.event;
  return {
    id: r.id,
    endpoint_id: r.endpoint_id,
    event_id: r.event_id,
    type: event?.type ?? null,
    object_type: event?.object_type ?? null,
    object_id: event?.object_id ?? null,
    manual: r.manual,
    status: r.status,
    attempts: r.attempts,
    next_try_at: r.status === "pending" ? r.run_after : null,
    last_attempt_at: r.last_attempt_at,
    delivered_at: r.delivered_at,
    response_status: r.response_status,
    response_body: r.response_body,
    error: r.error,
    duration_ms: r.duration_ms,
    created_at: r.created_at,
  };
}
