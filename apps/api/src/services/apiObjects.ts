/**
 * The records /api/v1 offers and how each looks to a business's own tools: the same for the API's
 * answers and for webhook events (services/webhooks.ts), so what a Zap reads from one matches the
 * other. Each is a fixed list of columns: costs, margins, pay, sign-in details and the tokens behind
 * client links are never among them.
 *
 * Read with the server's key, so every query names the key's company. Lists are newest change first
 * by default, a page at a time with an opaque cursor, and can be narrowed to what changed since a time.
 */
import type { ApiResource } from "@crewtavo/core";
import { HttpError } from "../lib/http";
import type { Db } from "../lib/supabase";

type Row = Record<string, any>;

interface ResourceSpec {
  table: string;
  /** The object's name in the answers ("client"). */
  object: string;
  select: string;
  /** The column changes are ordered and filtered by: updated_at, or created_at for what never changes. */
  changed: "updated_at" | "created_at";
  /** Filters a list may take, as query parameter -> column. */
  filters: Record<string, string>;
  /** Rows that aren't the business's records of this kind (a quote template). */
  only?: (q: any) => any;
  shape: (row: Row) => Row;
}

const lines = (rows: Row[] | null | undefined, keep: (r: Row) => Row) =>
  [...(rows ?? [])].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0)).map(keep);

const lineOf = (r: Row) => ({
  id: r.id,
  name: r.name,
  description: r.description ?? null,
  quantity: Number(r.quantity),
  unit: r.unit,
  unit_price: Number(r.unit_price),
  taxable: r.taxable,
});

const money = (value: unknown) => (value === null || value === undefined ? null : Number(value));

export const RESOURCES: Record<ApiResource, ResourceSpec> = {
  clients: {
    table: "clients",
    object: "client",
    select:
      "id, display_name, company_name, email, phone, status, tags, lead_source, notes, billing_address, custom_fields, created_at, updated_at, properties(id, label, line1, line2, city, region, postal_code, country, lat, lng)",
    changed: "updated_at",
    filters: { status: "status", email: "email" },
    shape: (r) => ({
      object: "client",
      id: r.id,
      name: r.display_name,
      company_name: r.company_name ?? null,
      email: r.email ?? null,
      phone: r.phone ?? null,
      status: r.status,
      tags: r.tags ?? [],
      lead_source: r.lead_source ?? null,
      notes: r.notes ?? null,
      billing_address: r.billing_address ?? {},
      custom_fields: r.custom_fields ?? {},
      properties: (r.properties ?? []).map((p: Row) => ({
        id: p.id,
        label: p.label ?? null,
        line1: p.line1,
        line2: p.line2 ?? null,
        city: p.city ?? null,
        region: p.region ?? null,
        postal_code: p.postal_code ?? null,
        country: p.country ?? null,
        lat: p.lat ?? null,
        lng: p.lng ?? null,
      })),
      created_at: r.created_at,
      updated_at: r.updated_at,
    }),
  },
  requests: {
    table: "requests",
    object: "request",
    select: "id, number, client_id, property_id, title, details, status, source, answers, preferred_times, created_at, updated_at",
    changed: "updated_at",
    filters: { status: "status", client_id: "client_id" },
    shape: (r) => ({
      object: "request",
      id: r.id,
      number: r.number ?? null,
      client_id: r.client_id,
      property_id: r.property_id ?? null,
      title: r.title,
      details: r.details ?? null,
      status: r.status,
      source: r.source,
      answers: r.answers ?? {},
      preferred_times: r.preferred_times ?? [],
      created_at: r.created_at,
      updated_at: r.updated_at,
    }),
  },
  quotes: {
    table: "quotes",
    object: "quote",
    select:
      "id, number, client_id, property_id, request_id, title, status, message, subtotal, discount_amount, tax_rate, tax_amount, total, deposit_amount, valid_until, sent_at, approved_at, converted_at, custom_fields, created_at, updated_at, quote_line_items(id, name, description, quantity, unit, unit_price, list_price, taxable, optional, selected, sort)",
    changed: "updated_at",
    filters: { status: "status", client_id: "client_id", request_id: "request_id" },
    only: (q) => q.eq("is_template", false),
    shape: (r) => ({
      object: "quote",
      id: r.id,
      number: r.number ?? null,
      client_id: r.client_id,
      property_id: r.property_id ?? null,
      request_id: r.request_id ?? null,
      title: r.title,
      status: r.status,
      message: r.message ?? null,
      subtotal: money(r.subtotal),
      discount_amount: money(r.discount_amount),
      tax_rate: money(r.tax_rate),
      tax_amount: money(r.tax_amount),
      total: money(r.total),
      deposit_amount: money(r.deposit_amount),
      valid_until: r.valid_until ?? null,
      sent_at: r.sent_at ?? null,
      approved_at: r.approved_at ?? null,
      converted_at: r.converted_at ?? null,
      custom_fields: r.custom_fields ?? {},
      line_items: lines(r.quote_line_items, (l) => ({ ...lineOf(l), regular_price: money(l.list_price), optional: l.optional, selected: l.selected })),
      created_at: r.created_at,
      updated_at: r.updated_at,
    }),
  },
  jobs: {
    table: "jobs",
    object: "job",
    select:
      "id, number, client_id, property_id, quote_id, title, status, kind, starts_on, ends_on, recurrence_rule, instructions, po_number, billing_mode, custom_fields, created_at, updated_at, job_line_items(id, name, description, quantity, unit, unit_price, taxable, sort)",
    changed: "updated_at",
    filters: { status: "status", client_id: "client_id", quote_id: "quote_id" },
    shape: (r) => ({
      object: "job",
      id: r.id,
      number: r.number ?? null,
      client_id: r.client_id,
      property_id: r.property_id ?? null,
      quote_id: r.quote_id ?? null,
      title: r.title,
      status: r.status,
      kind: r.kind,
      starts_on: r.starts_on ?? null,
      ends_on: r.ends_on ?? null,
      recurrence_rule: r.recurrence_rule ?? null,
      instructions: r.instructions ?? null,
      po_number: r.po_number ?? null,
      billing_mode: r.billing_mode,
      custom_fields: r.custom_fields ?? {},
      line_items: lines(r.job_line_items, lineOf),
      created_at: r.created_at,
      updated_at: r.updated_at,
    }),
  },
  visits: {
    table: "visits",
    object: "visit",
    select: "id, job_id, request_id, property_id, kind, title, status, scheduled_on, starts_at, ends_at, crew_id, address, notes, completed_at, invoice_id, created_at, updated_at",
    changed: "updated_at",
    filters: { status: "status", job_id: "job_id", scheduled_on: "scheduled_on" },
    shape: (r) => ({
      object: "visit",
      id: r.id,
      job_id: r.job_id ?? null,
      request_id: r.request_id ?? null,
      property_id: r.property_id ?? null,
      kind: r.kind,
      title: r.title,
      status: r.status,
      scheduled_on: r.scheduled_on ?? null,
      starts_at: r.starts_at ?? null,
      ends_at: r.ends_at ?? null,
      crew_id: r.crew_id ?? null,
      address: r.address ?? null,
      notes: r.notes ?? null,
      completed_at: r.completed_at ?? null,
      invoice_id: r.invoice_id ?? null,
      created_at: r.created_at,
      updated_at: r.updated_at,
    }),
  },
  invoices: {
    table: "invoices",
    object: "invoice",
    select:
      "id, number, client_id, job_id, kind, subject, status, issued_on, due_on, sent_at, subtotal, discount_amount, credit_amount, tax_rate, tax_amount, total, amount_paid, balance_due, notes, custom_fields, created_at, updated_at, invoice_line_items(id, name, description, quantity, unit, unit_price, taxable, sort)",
    changed: "updated_at",
    filters: { status: "status", client_id: "client_id", job_id: "job_id" },
    shape: (r) => ({
      object: "invoice",
      id: r.id,
      number: r.number ?? null,
      client_id: r.client_id,
      job_id: r.job_id ?? null,
      kind: r.kind,
      subject: r.subject ?? null,
      status: r.status,
      issued_on: r.issued_on,
      due_on: r.due_on ?? null,
      sent_at: r.sent_at ?? null,
      subtotal: money(r.subtotal),
      discount_amount: money(r.discount_amount),
      credit_amount: money(r.credit_amount),
      tax_rate: money(r.tax_rate),
      tax_amount: money(r.tax_amount),
      total: money(r.total),
      amount_paid: money(r.amount_paid),
      balance_due: money(r.balance_due),
      notes: r.notes ?? null,
      custom_fields: r.custom_fields ?? {},
      line_items: lines(r.invoice_line_items, lineOf),
      created_at: r.created_at,
      updated_at: r.updated_at,
    }),
  },
  payments: {
    table: "payments",
    object: "payment",
    select: "id, client_id, invoice_id, amount, tip_amount, fee_amount, method, processor, processor_ref, received_at, notes, created_at",
    // A payment isn't changed once it's recorded (a refund is a payment of its own).
    changed: "created_at",
    filters: { client_id: "client_id", invoice_id: "invoice_id", method: "method" },
    shape: (r) => ({
      object: "payment",
      id: r.id,
      client_id: r.client_id,
      invoice_id: r.invoice_id ?? null,
      amount: money(r.amount),
      tip_amount: money(r.tip_amount),
      fee_amount: money(r.fee_amount),
      method: r.method,
      processor: r.processor ?? null,
      processor_ref: r.processor_ref ?? null,
      received_at: r.received_at,
      notes: r.notes ?? null,
      created_at: r.created_at,
      updated_at: r.created_at,
    }),
  },
};

/** The resource whose objects are called this ("quote" -> quotes), for webhook events. */
export const resourceOfObject = (object: string): ApiResource | null =>
  (Object.entries(RESOURCES).find(([, spec]) => spec.object === object)?.[0] as ApiResource | undefined) ?? null;

/** One record of the company's, as the API shows it, or null. */
export async function getObject(admin: Db, companyId: string, resource: ApiResource, id: string): Promise<Row | null> {
  const spec = RESOURCES[resource];
  let q = (admin.from(spec.table as never) as any).select(spec.select).eq("company_id", companyId).eq("id", id);
  if (spec.only) q = spec.only(q);
  const { data, error } = await q.maybeSingle();
  if (error) throw new HttpError(500, "Couldn't read that just now. Try again.");
  return data ? spec.shape(data) : null;
}

export interface ListOptions {
  limit: number;
  /** Newest change first (desc, the default) or oldest first (asc, for catching up on changes). */
  order: "asc" | "desc";
  /** Only what changed at or after this time. */
  updatedSince?: string;
  cursor?: string;
  /** Filters by query parameter name (status, client_id ...). */
  where: Record<string, string>;
}

/** Where a page left off: the last row's change time and id, and the order it was read in. */
interface Cursor {
  t: string;
  id: string;
  o: "asc" | "desc";
}

export const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");

export function decodeCursor(text: string): Cursor {
  try {
    const c = JSON.parse(Buffer.from(text, "base64url").toString("utf8")) as Partial<Cursor>;
    if (typeof c.t === "string" && !Number.isNaN(Date.parse(c.t)) && typeof c.id === "string" && /^[0-9a-f-]{36}$/i.test(c.id) && (c.o === "asc" || c.o === "desc")) {
      return { t: c.t, id: c.id, o: c.o };
    }
  } catch {
    // Not one of ours.
  }
  throw new HttpError(400, "That cursor isn't one Crewtavo gave. Use next_cursor from the page before, as it was.");
}

/** A page of the company's records, and the cursor for the next one (null at the end). */
export async function listObjects(admin: Db, companyId: string, resource: ApiResource, options: ListOptions): Promise<{ data: Row[]; next_cursor: string | null; has_more: boolean }> {
  const spec = RESOURCES[resource];
  const cursor = options.cursor ? decodeCursor(options.cursor) : null;
  if (cursor && cursor.o !== options.order) throw new HttpError(400, "That cursor is for the other order. Keep the same order for every page.");
  const ascending = options.order === "asc";
  let q = (admin.from(spec.table as never) as any).select(spec.select).eq("company_id", companyId);
  if (spec.only) q = spec.only(q);
  for (const [param, value] of Object.entries(options.where)) {
    const column = spec.filters[param];
    if (!column) continue;
    // An email matches whatever its capitals: as it is, with ilike's wildcards taken as themselves.
    q = param === "email" ? q.ilike(column, value.replace(/[\\%_]/g, (m) => `\\${m}`)) : q.eq(column, value);
  }
  if (options.updatedSince) q = q.gte(spec.changed, options.updatedSince);
  if (cursor) {
    const op = ascending ? "gt" : "lt";
    q = q.or(`${spec.changed}.${op}."${cursor.t}",and(${spec.changed}.eq."${cursor.t}",id.${op}.${cursor.id})`);
  }
  q = q.order(spec.changed, { ascending }).order("id", { ascending }).limit(options.limit + 1);
  const { data, error } = await q;
  if (error) throw new HttpError(500, "Couldn't read those just now. Try again.");
  const rows: Row[] = data ?? [];
  const page = rows.slice(0, options.limit);
  const last = page[page.length - 1];
  const has_more = rows.length > options.limit;
  return {
    data: page.map(spec.shape),
    has_more,
    next_cursor: has_more && last ? encodeCursor({ t: last[spec.changed], id: last.id, o: options.order }) : null,
  };
}
