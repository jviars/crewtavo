/**
 * Crewtavo's API for a business's own tools (Zapier, Make, n8n, a script): the keys an owner or admin
 * makes in Settings → API and webhooks, what each may do, the records /api/v1 offers, and the events a
 * webhook can be told about. The web app, the API (apps/api/src/routes/apiV1.ts) and the database
 * (20261211120000_api_keys_and_webhooks.sql) use the same lists.
 *
 * A key acts for the business, not a person: it reads every record the API offers, and adds records
 * only where it was allowed, using the AI assistant areas (assistants.ts) the API has. It never gets
 * a link that opens Crewtavo without signing in (a client's Hub, a quote's or invoice's page), as an
 * AI assistant never does (apps/api/src/lib/noAssistants.ts): those stay with people signed in.
 */
import { assistantAreaLabel, type AssistantArea } from "./assistants";
import { msg, t } from "./i18n";

/** What every key starts with, so a leaked one is easy to spot (and to search code for). */
export const API_KEY_PREFIX = "ctk_";
/** How many characters of a key are shown to tell keys apart: the prefix and six more. */
export const API_KEY_SHOWN = API_KEY_PREFIX.length + 6;
/** Requests one key may make a minute. */
export const API_KEY_PER_MINUTE = 120;
/** Keys a business may have at once (not counting revoked ones). */
export const API_KEYS_MAX = 25;

/** The areas a key may add records in: the AI assistant areas the API covers. */
export const API_AREAS = ["clients", "records", "quotes", "jobs", "schedule", "invoices"] as const satisfies readonly AssistantArea[];
export type ApiArea = (typeof API_AREAS)[number];

export type ApiKeyLevel = "read" | "areas" | "full";
export interface ApiKeyAccess {
  level: ApiKeyLevel;
  /** Where it may add records when the level is "areas". */
  areas: ApiArea[];
}

export const isApiArea = (value: unknown): value is ApiArea => (API_AREAS as readonly unknown[]).includes(value);

export function toApiKeyAccess(row: { level?: string | null; areas?: readonly string[] | null } | null | undefined): ApiKeyAccess {
  if (row?.level === "full") return { level: "full", areas: [] };
  if (row?.level === "areas") {
    const areas = (row.areas ?? []).filter(isApiArea);
    return areas.length ? { level: "areas", areas } : { level: "read", areas: [] };
  }
  return { level: "read", areas: [] };
}

/** The records /api/v1 offers, each in the area a key needs to add one. */
export const API_RESOURCES = [
  { key: "clients", object: "client", area: "clients", label: msg("Clients") },
  { key: "requests", object: "request", area: "records", label: msg("Requests") },
  { key: "quotes", object: "quote", area: "quotes", label: msg("Quotes") },
  { key: "jobs", object: "job", area: "jobs", label: msg("Jobs") },
  { key: "visits", object: "visit", area: "schedule", label: msg("Visits") },
  { key: "invoices", object: "invoice", area: "invoices", label: msg("Invoices") },
  { key: "payments", object: "payment", area: "invoices", label: msg("Payments") },
] as const satisfies ReadonlyArray<{ key: string; object: string; area: ApiArea; label: string }>;
export type ApiResource = (typeof API_RESOURCES)[number]["key"];
export const isApiResource = (value: unknown): value is ApiResource => API_RESOURCES.some((r) => r.key === value);
export const apiResource = (key: ApiResource) => API_RESOURCES.find((r) => r.key === key)!;

/** Whether a key may add this kind of record. Reading needs nothing more than a key. */
export function apiKeyMayCreate(access: ApiKeyAccess, resource: ApiResource): boolean {
  if (access.level === "full") return true;
  return access.level === "areas" && access.areas.includes(apiResource(resource).area);
}

/** What a key may do, in a few words ("Read only", "Reads everything; adds clients, requests"). */
export function describeApiKeyAccess(access: ApiKeyAccess): string {
  if (access.level === "full") return t("Reads and adds everything");
  if (access.level === "areas" && access.areas.length) return t("Reads everything, adds {areas}", { areas: access.areas.map((a) => apiAreaLabel(a).toLowerCase()).join(", ") });
  return t("Read only");
}

/** An area's name for a key: what the API adds there. */
export function apiAreaLabel(area: ApiArea): string {
  if (area === "records") return t("Requests");
  if (area === "schedule") return t("Visits");
  if (area === "jobs") return t("Jobs");
  if (area === "clients") return t("Clients and properties");
  return t(assistantAreaLabel(area));
}

/** Why a key was refused adding something, in the API's answer. */
export const apiKeyRefusal = (resource: ApiResource) =>
  `This API key can't add ${apiResource(resource).label.toLowerCase()}. An owner or admin can make a key that may, in Crewtavo under Settings → API and webhooks.`;

/** Events a webhook endpoint can choose. The database keeps the same list (webhook_endpoints.events). */
export const WEBHOOK_EVENTS = [
  { type: "client.created", label: msg("Client added"), group: msg("Clients and requests") },
  { type: "request.created", label: msg("Request came in"), group: msg("Clients and requests") },
  { type: "quote.sent", label: msg("Quote sent"), group: msg("Quotes and jobs") },
  { type: "quote.approved", label: msg("Quote approved"), group: msg("Quotes and jobs") },
  { type: "job.created", label: msg("Job added"), group: msg("Quotes and jobs") },
  { type: "visit.completed", label: msg("Visit finished"), group: msg("Quotes and jobs") },
  { type: "invoice.sent", label: msg("Invoice sent"), group: msg("Money") },
  { type: "invoice.paid", label: msg("Invoice paid in full"), group: msg("Money") },
  { type: "payment.received", label: msg("Payment received"), group: msg("Money") },
  { type: "payment.refunded", label: msg("Payment refunded"), group: msg("Money") },
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number]["type"];
export const WEBHOOK_EVENT_TYPES: WebhookEventType[] = WEBHOOK_EVENTS.map((e) => e.type);
export const isWebhookEvent = (value: unknown): value is WebhookEventType => (WEBHOOK_EVENT_TYPES as unknown[]).includes(value);
/** The event "Send test event" sends: no endpoint chooses it. */
export const WEBHOOK_TEST_EVENT = "webhook.test";
export const webhookEventLabel = (type: string) => {
  const label = WEBHOOK_EVENTS.find((e) => e.type === type)?.label;
  if (label) return t(label);
  return type === WEBHOOK_TEST_EVENT ? t("Test event") : type;
};

/** Endpoints a business may have. */
export const WEBHOOK_ENDPOINTS_MAX = 20;
/** Tries for one event before it has failed (the database's webhook_delivery_result says the same). */
export const WEBHOOK_MAX_ATTEMPTS = 8;
/** The header with each delivery's signature: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
export const WEBHOOK_SIGNATURE_HEADER = "Crewtavo-Signature";
/** How old a delivery's timestamp may be before a receiver should refuse it, in seconds (what the docs suggest). */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

/** The two parts of a signature header, or null when it isn't one. */
export function parseWebhookSignature(header: string | null | undefined): { timestamp: number; signatures: string[] } | null {
  if (!header) return null;
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [key, value] = part.trim().split("=", 2);
    if (key === "t" && value && /^\d+$/.test(value)) timestamp = Number(value);
    else if (key === "v1" && value && /^[0-9a-f]{64}$/.test(value)) signatures.push(value);
  }
  return timestamp !== null && signatures.length ? { timestamp, signatures } : null;
}
