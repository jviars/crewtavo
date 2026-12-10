/**
 * /api/v1: Crewtavo's API for a business's own tools (Zapier, Make, n8n, a script), with a key an
 * owner or admin made in Settings → API and webhooks (lib/apiKeys.ts). A documented, versioned subset,
 * not the app's own routes: list, get and add clients, requests, quotes, jobs, visits, invoices and
 * payments (docs/api.md). Lists come a page at a time and can be narrowed to what changed since a time.
 *
 * A key reads everything here and adds only where it may (packages/core/src/api.ts). Adding is done
 * by the database's api_create_* functions with the server's key, which keep to the key's company
 * and make the app's own checks (20261211120000_api_keys_and_webhooks.sql). Nothing here makes a link
 * that opens Crewtavo without signing in (Client Hub, quote or invoice pages): a key never gets one,
 * as an AI assistant never does (lib/noAssistants.ts).
 *
 * Errors are {"error": {"code", "message"}}, with the HTTP status a client library expects.
 */
import { apiKeyMayCreate, apiKeyRefusal, describeApiKeyAccess, isApiResource, type ApiResource } from "@crewtavo/core";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireApiKey } from "../lib/apiKeys";
import { kickWebhooks } from "../lib/background";
import { reportError } from "../lib/monitoring";
import { adminClient } from "../lib/supabase";
import { getObject, listObjects, RESOURCES } from "../services/apiObjects";

export const API_VERSION = "v1";

export const apiV1 = new Hono<AppEnv>();

const CODES: Record<number, string> = {
  400: "invalid_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  413: "too_large",
  429: "rate_limited",
  503: "unavailable",
};

/** An answer for an error: its code, and words a developer can act on. */
export const apiError = (c: Context, status: number, message: string) =>
  c.json({ error: { code: CODES[status] ?? (status >= 500 ? "server_error" : "error"), message } }, status as never);

apiV1.onError((error, c) => {
  if (error instanceof HTTPException) return apiError(c, error.status, error.message);
  console.error(error);
  reportError(error, { route: c.req.routePath, method: c.req.method, api: API_VERSION });
  return apiError(c, 500, "Something went wrong on Crewtavo's side. Try again.");
});
apiV1.notFound((c) => apiError(c, 404, "There's nothing at that address in Crewtavo's API. See the API reference for what there is."));

// Every route here takes a key, and only a key.
apiV1.use("/v1/*", requireApiKey);

class ApiProblem extends HTTPException {
  constructor(status: 400 | 403 | 404 | 409, message: string) {
    super(status, { message });
  }
}

/** A validation problem, with where it is: "line_items.0.unit_price: Expected a number". */
function problemIn(issues: z.core.$ZodIssue[]): string {
  const issue = issues[0]!;
  const where = issue.path.length ? `${issue.path.join(".")}: ` : "";
  return `${where}${issue.message}`;
}

async function body<S extends z.ZodType>(c: Context<AppEnv>, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiProblem(400, "Send a JSON object as the body, with Content-Type: application/json.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new ApiProblem(400, problemIn(parsed.error.issues));
  return parsed.data;
}

const resourceOf = (c: Context<AppEnv>): ApiResource => {
  const name = c.req.param("resource");
  if (!isApiResource(name)) throw new ApiProblem(404, `There are no "${name}" in the API. It has clients, requests, quotes, jobs, visits, invoices and payments.`);
  return name;
};

const idOf = (c: Context<AppEnv>, resource: ApiResource) => {
  const id = c.req.param("id");
  if (!z.uuid().safeParse(id).success) throw new ApiProblem(404, `No ${RESOURCES[resource].object} with that id.`);
  return id!;
};

// ---------------------------------------------------------------------------------------------
// The key itself
// ---------------------------------------------------------------------------------------------

/** Who the key is for, and what it may do: what Zapier and others call to check a connection. */
apiV1.get("/v1/me", async (c) => {
  const key = c.var.apiKey;
  const { data: company } = await adminClient(c.env).from("companies").select("id, name, currency, timezone, country").eq("id", key.companyId).maybeSingle();
  return c.json({
    object: "api_key",
    name: key.name,
    access: { ...key.access, description: describeApiKeyAccess(key.access) },
    company: company ? { id: company.id, name: company.name, currency: company.currency, timezone: company.timezone, country: company.country } : { id: key.companyId },
    api_version: API_VERSION,
  });
});

// ---------------------------------------------------------------------------------------------
// Lists and records
// ---------------------------------------------------------------------------------------------

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  order: z.enum(["asc", "desc"]).default("desc"),
  cursor: z.string().max(400).optional(),
  updated_since: z
    .string()
    .refine((s) => !Number.isNaN(Date.parse(s)), "updated_since: Use an ISO 8601 time, like 2026-12-01T00:00:00Z.")
    .transform((s) => new Date(s).toISOString())
    .optional(),
  status: z.string().max(40).optional(),
  client_id: z.uuid().optional(),
  request_id: z.uuid().optional(),
  quote_id: z.uuid().optional(),
  job_id: z.uuid().optional(),
  invoice_id: z.uuid().optional(),
  method: z.string().max(20).optional(),
  email: z.string().max(254).transform((s) => s.trim().toLowerCase()).optional(),
  scheduled_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.").optional(),
});

apiV1.get("/v1/:resource", async (c) => {
  const resource = resourceOf(c);
  const parsed = listQuery.safeParse(c.req.query());
  if (!parsed.success) throw new ApiProblem(400, problemIn(parsed.error.issues));
  const { limit, order, cursor, updated_since, ...rest } = parsed.data;
  const allowed = RESOURCES[resource].filters;
  const where: Record<string, string> = {};
  for (const [param, value] of Object.entries(rest)) {
    if (value === undefined) continue;
    if (!(param in allowed)) throw new ApiProblem(400, `${resource} can't be filtered by ${param}. They can be by ${Object.keys(allowed).join(", ")} and updated_since.`);
    where[param] = value;
  }
  const page = await listObjects(adminClient(c.env), c.var.apiKey.companyId, resource, { limit, order, cursor, updatedSince: updated_since, where });
  return c.json({ object: "list", ...page });
});

apiV1.get("/v1/:resource/:id", async (c) => {
  const resource = resourceOf(c);
  const found = await getObject(adminClient(c.env), c.var.apiKey.companyId, resource, idOf(c, resource));
  if (!found) throw new ApiProblem(404, `No ${RESOURCES[resource].object} with that id.`);
  return c.json(found);
});

// ---------------------------------------------------------------------------------------------
// Adding records
// ---------------------------------------------------------------------------------------------

const text = (max: number) => z.string().trim().max(max);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.").refine((s) => !Number.isNaN(Date.parse(s)), "That isn't a real date.");
/** Your own UUID for the record: sending the same one again returns the first, so a retry can't add it twice. */
const ownId = z.uuid().optional();

const property = z.object({
  line1: text(200).min(1),
  line2: text(200).optional(),
  city: text(100).optional(),
  region: text(100).optional(),
  postal_code: text(20).optional(),
});

const clientBody = z.object({
  name: text(200).min(1),
  company_name: text(200).optional(),
  email: z.email().max(254).optional(),
  phone: text(40).optional(),
  notes: text(5000).optional(),
  lead_source: text(100).optional(),
  tags: z.array(text(50)).max(20).optional(),
  status: z.enum(["lead", "active"]).optional(),
  property: property.optional(),
});

const line = z.object({
  name: text(200).min(1),
  description: text(2000).optional(),
  quantity: z.number().min(0).max(1e6).default(1),
  unit: text(20).optional(),
  unit_price: z.number().min(-1e8).max(1e8),
  taxable: z.boolean().optional(),
});

const SCHEMAS: Record<ApiResource, z.ZodType> = {
  clients: clientBody.extend({ id: ownId }),
  requests: z
    .object({
      id: ownId,
      client_id: z.uuid().optional(),
      client: clientBody.optional(),
      property_id: z.uuid().optional(),
      title: text(200).min(3),
      details: text(4000).optional(),
    })
    .refine((b) => Boolean(b.client_id) !== Boolean(b.client), "Give either client_id, for a client already in Crewtavo, or client, to add one.")
    .refine((b) => !(b.client && b.property_id), "property_id is for a client already in Crewtavo. A new client brings its property in client.property."),
  quotes: z.object({
    id: ownId,
    client_id: z.uuid(),
    property_id: z.uuid().optional(),
    request_id: z.uuid().optional(),
    title: text(200).min(1),
    message: text(4000).optional(),
    valid_until: date.optional(),
    line_items: z.array(line.extend({ optional: z.boolean().optional() })).max(100).default([]),
  }),
  jobs: z.object({
    id: ownId,
    client_id: z.uuid(),
    property_id: z.uuid().optional(),
    title: text(200).min(1),
    instructions: text(5000).optional(),
    starts_on: date.optional(),
    po_number: text(50).optional(),
    line_items: z.array(line).max(100).default([]),
  }),
  visits: z.object({
    id: ownId,
    job_id: z.uuid(),
    title: text(200).optional(),
    date: date.optional(),
    start_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM, 24-hour.").optional(),
    duration_min: z.number().int().min(1).max(1440).optional(),
    crew_id: z.uuid().optional(),
    notes: text(5000).optional(),
  }),
  invoices: z.object({
    id: ownId,
    client_id: z.uuid(),
    job_id: z.uuid().optional(),
    subject: text(200).optional(),
    notes: text(5000).optional(),
    due_on: date.optional(),
    line_items: z.array(line).min(1).max(100),
  }),
  payments: z.object({
    id: ownId,
    invoice_id: z.uuid(),
    amount: z.number().positive().max(1e8),
    tip_amount: z.number().min(0).max(1e6).optional(),
    method: z.enum(["cash", "check", "ach", "other"]),
    received_at: z.iso.datetime({ offset: true }).optional(),
    notes: text(500).optional(),
  }),
};

const CREATE_FUNCTIONS: Record<ApiResource, string> = {
  clients: "api_create_client",
  requests: "api_create_request",
  quotes: "api_create_quote",
  jobs: "api_create_job",
  visits: "api_create_visit",
  invoices: "api_create_invoice",
  payments: "api_create_payment",
};

apiV1.post("/v1/:resource", async (c) => {
  const resource = resourceOf(c);
  const key = c.var.apiKey;
  if (!apiKeyMayCreate(key.access, resource)) throw new ApiProblem(403, apiKeyRefusal(resource));
  const input = await body(c, SCHEMAS[resource]);
  const admin = adminClient(c.env);
  const { data, error } = await admin.rpc(CREATE_FUNCTIONS[resource] as never, { p_company: key.companyId, p_body: input } as never);
  if (error) {
    // The database's own words for what's wrong (22023), what wasn't found (P0002) or an id that's taken (23505).
    if (error.code === "22023") throw new ApiProblem(400, error.message);
    if (error.code === "P0002") throw new ApiProblem(404, error.message);
    if (error.code === "23505") throw new ApiProblem(409, error.message.startsWith("That id") ? error.message : "That already exists.");
    if (error.code === "23514" || error.code === "22P02" || error.code === "22007" || error.code === "22008") throw new ApiProblem(400, "One of the values isn't allowed. Check the API reference for this field.");
    throw new Error(`api ${resource} create: ${error.code ?? ""} ${error.message}`);
  }
  const made = data as unknown as { id: string; created: boolean };
  // What it added may be an event a webhook wants: sent now rather than at the next minute.
  if (made.created) kickWebhooks(c, key.companyId);
  const found = await getObject(admin, key.companyId, resource, made.id);
  return c.json(found, made.created ? 201 : 200);
});
