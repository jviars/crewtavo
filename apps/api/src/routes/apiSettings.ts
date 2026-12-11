/**
 * Settings → API and webhooks, for owners and admins who connect apps: the business's API keys
 * (made, listed, revoked) and its webhook endpoints (added, changed, turned on and off, tested, their
 * secrets made anew, their delivery log and Resend).
 *
 * A key's whole value and an endpoint's secret are shown once, in the answer that made them; after
 * that only a key's start and an endpoint's sealed secret are kept (lib/apiKeys.ts, services/webhooks.ts).
 * Making a key or pointing events at an address asks for the person's password: either one lets
 * records leave Crewtavo for as long as it lasts, so a leftover session or an unlocked phone shouldn't
 * do it quietly. No AI assistant gets here (noAssistants): keys and connected apps are people's to make.
 */
import { ADMINS, API_AREAS, API_KEYS_MAX, WEBHOOK_ENDPOINTS_MAX, WEBHOOK_EVENT_TYPES, toApiKeyAccess } from "@crewtavo/core";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { apiKeyPrefix, hashApiKey, newApiKey } from "../lib/apiKeys";
import { confirmPassword, requireCompany, requireUser } from "../lib/auth";
import { noteFailedWrite } from "../lib/dbWrite";
import { dbError, HttpError, param, readJson, readQuery } from "../lib/http";
import { noAssistants } from "../lib/noAssistants";
import { adminClient } from "../lib/supabase";
import { DELIVERY_COLUMNS, deliveryOut, newWebhookSecret, sealSecret, sendNow, testEvent, webhookUrlProblem } from "../services/webhooks";

export const apiSettings = new Hono<AppEnv>();

const manage = [requireUser, noAssistants, requireCompany(ADMINS, "apps")] as const;
const password = z.string().min(1, "Enter your password.").max(200);

/** Names of the people who made or revoked something, by user id. */
async function namesOf(c: Context<AppEnv>, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (!wanted.length) return new Map();
  const { data } = await adminClient(c.env).from("profiles").select("user_id, full_name, email").in("user_id", wanted);
  return new Map((data ?? []).map((p) => [p.user_id, p.full_name?.trim() || p.email || "Someone"]));
}

// ---------------------------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------------------------

const keyOut = (k: Record<string, any>, names: Map<string, string>) => ({
  id: k.id,
  name: k.name,
  prefix: k.prefix,
  access: toApiKeyAccess(k),
  created_at: k.created_at,
  created_by: k.created_by ? (names.get(k.created_by) ?? "Someone") : null,
  last_used_at: k.last_used_at,
});

apiSettings.get("/api-keys", ...manage, async (c) => {
  const { data, error } = await adminClient(c.env)
    .from("api_keys")
    .select("id, name, prefix, level, areas, created_by, created_at, last_used_at")
    .eq("company_id", c.var.companyId)
    .is("revoked_at", null)
    .order("created_at", { ascending: false });
  if (error) throw dbError(error);
  const names = await namesOf(c, (data ?? []).map((k) => k.created_by));
  return c.json({ keys: (data ?? []).map((k) => keyOut(k, names)) });
});

const newKey = z.object({
  name: z.string().trim().min(1, "Give the key a name, like the app it's for.").max(80),
  level: z.enum(["read", "areas", "full"]),
  areas: z.array(z.enum(API_AREAS)).max(API_AREAS.length).default([]),
  current_password: password,
});

apiSettings.post("/api-keys", ...manage, async (c) => {
  const body = await readJson(c, newKey);
  if (body.level === "areas" && !body.areas.length) throw new HttpError(400, "Tick at least one kind of record the key may add, or make it read only.");
  await confirmPassword(c, body.current_password, "api-key");
  const admin = adminClient(c.env);
  const { count, error: countError } = await admin.from("api_keys").select("id", { count: "exact", head: true }).eq("company_id", c.var.companyId).is("revoked_at", null);
  if (countError) throw dbError(countError);
  if ((count ?? 0) >= API_KEYS_MAX) throw new HttpError(400, `A business can have ${API_KEYS_MAX} keys at once. Revoke one you no longer use first.`);
  const key = newApiKey();
  const { data, error } = await admin
    .from("api_keys")
    .insert({
      company_id: c.var.companyId,
      name: body.name,
      prefix: apiKeyPrefix(key),
      key_hash: await hashApiKey(key),
      level: body.level,
      areas: body.level === "areas" ? [...new Set(body.areas)] : [],
      created_by: c.var.userId,
    })
    .select("id, name, prefix, level, areas, created_by, created_at, last_used_at")
    .single();
  if (error) throw dbError(error);
  // The whole key, this once: only its hash is kept.
  return c.json({ key, api_key: keyOut(data, await namesOf(c, [c.var.userId])) }, 201);
});

apiSettings.delete("/api-keys/:id", ...manage, async (c) => {
  const id = param(c, "id");
  const { data, error } = await adminClient(c.env)
    .from("api_keys")
    .update({ revoked_at: new Date().toISOString(), revoked_by: c.var.userId })
    .eq("id", id)
    .eq("company_id", c.var.companyId)
    .is("revoked_at", null)
    .select("id");
  if (error) throw dbError(error);
  if (!data?.length) throw new HttpError(404, "That key isn't here. It may have been revoked already.");
  return c.json({ revoked: true });
});

// ---------------------------------------------------------------------------------------------
// Webhook endpoints
// ---------------------------------------------------------------------------------------------

const ENDPOINT_COLUMNS = "id, url, description, events, enabled, disabled_at, disabled_reason, failing_since, consecutive_failures, last_success_at, created_by, created_at, updated_at";

const endpointOut = (e: Record<string, any>, last?: Record<string, any> | null) => ({
  id: e.id,
  url: e.url,
  description: e.description ?? null,
  events: e.events,
  enabled: e.enabled,
  disabled_at: e.disabled_at,
  disabled_reason: e.disabled_reason,
  failing_since: e.failing_since,
  consecutive_failures: e.consecutive_failures,
  last_success_at: e.last_success_at,
  created_at: e.created_at,
  last_delivery: last ? { status: last.status, response_status: last.response_status, at: last.last_attempt_at ?? last.created_at, error: last.error } : null,
});

apiSettings.get("/webhooks", ...manage, async (c) => {
  const admin = adminClient(c.env);
  const { data, error } = await admin.from("webhook_endpoints").select(ENDPOINT_COLUMNS).eq("company_id", c.var.companyId).order("created_at");
  if (error) throw dbError(error);
  const endpoints = data ?? [];
  // Each one's latest delivery, for its line in the list.
  const lasts = await Promise.all(
    endpoints.map((e) =>
      admin.from("webhook_deliveries").select("status, response_status, last_attempt_at, created_at, error").eq("endpoint_id", e.id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    ),
  );
  return c.json({ endpoints: endpoints.map((e, i) => endpointOut(e, lasts[i]?.data)) });
});

const url = z.string().trim().min(1, "Paste the address your tool gave you.").max(2000);
const events = z.array(z.enum(WEBHOOK_EVENT_TYPES as [string, ...string[]])).min(1, "Choose at least one event.").max(WEBHOOK_EVENT_TYPES.length);
const description = z.string().trim().max(200);

function checkUrl(c: Context<AppEnv>, address: string) {
  const problem = webhookUrlProblem(c.env, address);
  if (problem) throw new HttpError(400, problem);
  return new URL(address).toString();
}

apiSettings.post("/webhooks", ...manage, async (c) => {
  const body = await readJson(c, z.object({ url, events, description: description.optional(), current_password: password }));
  const address = checkUrl(c, body.url);
  await confirmPassword(c, body.current_password, "webhook");
  const admin = adminClient(c.env);
  const { count, error: countError } = await admin.from("webhook_endpoints").select("id", { count: "exact", head: true }).eq("company_id", c.var.companyId);
  if (countError) throw dbError(countError);
  if ((count ?? 0) >= WEBHOOK_ENDPOINTS_MAX) throw new HttpError(400, `A business can have ${WEBHOOK_ENDPOINTS_MAX} webhook endpoints. Delete one you no longer use first.`);
  const secret = newWebhookSecret();
  const { data, error } = await admin
    .from("webhook_endpoints")
    .insert({
      company_id: c.var.companyId,
      url: address,
      description: body.description || null,
      events: [...new Set(body.events)],
      secret: await sealSecret(c.env, secret),
      created_by: c.var.userId,
    })
    .select(ENDPOINT_COLUMNS)
    .single();
  if (error) throw dbError(error);
  // Its signing secret, this once: Settings can make a new one, never show this one again.
  return c.json({ secret, endpoint: endpointOut(data) }, 201);
});

/** The company's endpoint, or 404. */
async function endpointOf(c: Context<AppEnv>) {
  const id = param(c, "id");
  const { data, error } = await adminClient(c.env).from("webhook_endpoints").select(`${ENDPOINT_COLUMNS}, company_id`).eq("id", id).eq("company_id", c.var.companyId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new HttpError(404, "That webhook isn't here. It may have been deleted.");
  return data;
}

apiSettings.patch("/webhooks/:id", ...manage, async (c) => {
  const endpoint = await endpointOf(c);
  const body = await readJson(
    c,
    z.object({ url: url.optional(), events: events.optional(), description: description.nullable().optional(), enabled: z.boolean().optional(), current_password: password.optional() }),
  );
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (body.url !== undefined) {
    const address = checkUrl(c, body.url);
    if (address !== endpoint.url) {
      // Events going somewhere new: the same as adding an endpoint.
      if (!body.current_password) throw new HttpError(400, "Enter your password to send events to a new address.");
      await confirmPassword(c, body.current_password, "webhook");
      patch.url = address;
    }
  }
  if (body.events !== undefined) patch.events = [...new Set(body.events)];
  if (body.description !== undefined) patch.description = body.description || null;
  if (body.enabled === true && !endpoint.enabled) {
    // Back on: its failures start again from nothing.
    Object.assign(patch, { enabled: true, disabled_at: null, disabled_reason: null, failing_since: null, consecutive_failures: 0 });
  } else if (body.enabled === false && endpoint.enabled) {
    Object.assign(patch, { enabled: false, disabled_at: new Date().toISOString(), disabled_reason: null });
  }
  const admin = adminClient(c.env);
  const { data, error } = await admin.from("webhook_endpoints").update(patch as never).eq("id", endpoint.id).eq("company_id", c.var.companyId).select(ENDPOINT_COLUMNS).single();
  if (error) throw dbError(error);
  // Turned off by a person: what was waiting for it isn't sent.
  if (patch.enabled === false) {
    // Nothing goes to an endpoint that's off meanwhile (claim_webhook_deliveries), so this isn't thrown.
    await noteFailedWrite(admin.from("webhook_deliveries").update({ status: "failed", error: "Not sent: the endpoint was turned off." }).eq("endpoint_id", endpoint.id).eq("status", "pending").eq("manual", false), "drop deliveries waiting for an endpoint turned off", { company_id: c.var.companyId });
  }
  return c.json({ endpoint: endpointOut(data) });
});

apiSettings.delete("/webhooks/:id", ...manage, async (c) => {
  const endpoint = await endpointOf(c);
  const { error } = await adminClient(c.env).from("webhook_endpoints").delete().eq("id", endpoint.id).eq("company_id", c.var.companyId);
  if (error) throw dbError(error);
  return c.json({ deleted: true });
});

/** A new signing secret, shown this once; the old one stops at once. */
apiSettings.post("/webhooks/:id/secret", ...manage, async (c) => {
  const endpoint = await endpointOf(c);
  const secret = newWebhookSecret();
  const { error } = await adminClient(c.env).from("webhook_endpoints").update({ secret: await sealSecret(c.env, secret), updated_at: new Date().toISOString() }).eq("id", endpoint.id).eq("company_id", c.var.companyId);
  if (error) throw dbError(error);
  return c.json({ secret });
});

/** Sends a test event now and says what came back. Works while the endpoint is off, to check it before turning it on. */
apiSettings.post("/webhooks/:id/test", ...manage, async (c) => {
  const endpoint = await endpointOf(c);
  const admin = adminClient(c.env);
  const { data: company } = await admin.from("companies").select("name").eq("id", c.var.companyId).maybeSingle();
  const eventId = await testEvent(admin, c.var.companyId, company?.name ?? "your business");
  return c.json({ delivery: await sendNow(c.env, admin, endpoint, eventId) });
});

apiSettings.get("/webhooks/:id/deliveries", ...manage, async (c) => {
  const endpoint = await endpointOf(c);
  const { limit } = readQuery(c, z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }));
  const { data, error } = await adminClient(c.env).from("webhook_deliveries").select(DELIVERY_COLUMNS).eq("endpoint_id", endpoint.id).order("created_at", { ascending: false }).limit(limit);
  if (error) throw dbError(error);
  return c.json({ deliveries: (data ?? []).map((d) => deliveryOut(d as Record<string, unknown>)) });
});

/** The same event again, to the same endpoint, now. */
apiSettings.post("/webhook-deliveries/:id/resend", ...manage, async (c) => {
  const id = param(c, "id");
  const admin = adminClient(c.env);
  const { data: delivery, error } = await admin.from("webhook_deliveries").select("id, endpoint_id, event_id, company_id").eq("id", id).eq("company_id", c.var.companyId).maybeSingle();
  if (error) throw dbError(error);
  if (!delivery) throw new HttpError(404, "That delivery isn't in the log any more.");
  const { data: endpoint } = await admin.from("webhook_endpoints").select("id, company_id").eq("id", delivery.endpoint_id).eq("company_id", c.var.companyId).maybeSingle();
  if (!endpoint) throw new HttpError(404, "That webhook isn't here. It may have been deleted.");
  return c.json({ delivery: await sendNow(c.env, admin, endpoint, delivery.event_id) });
});
