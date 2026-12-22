/**
 * Clients, their properties and contacts, and importing them from another system. Saved the way
 * the Clients screens save them (apps/web/src/features/clients), and imported with the same rules
 * as Clients → Import (packages/core/src/clientImport.ts). A client's tax exemption and payment
 * terms decide what they pay and when, so they're money: they go with invoices, which "Full access,
 * no money" leaves out (the assistant_prices_are_money migration).
 */
import { addDays, assistantRefusal, CLIENT_STATUSES, customValues, DISPATCH, localDate, OFFICE, planImport, recordsToClients, STOP_HOWS, zonedTimeToUtc, type ExistingClient } from "@crewtavo/core";
import { phoneMatchKey } from "@crewtavo/core/recipients";
import { z } from "zod";
import { adminClient } from "../lib/supabase";
import { geocodeLater, geocodeProperty } from "../services/properties";
import { setTexts, TextsRefusal } from "../services/textsOff";
import { customFieldsArg, customFieldsPatch, fieldValues } from "./customFields";
import { all } from "./jobs";
import { realDay } from "./requests";
import { areaAllows, changed, companyArg, friendly, one, requireRole, rows, tool, type ToolContext } from "./tool";

const text = (max: number) => z.string().trim().max(max);
const optional = (max: number) => text(max).nullable().optional();
const address = z.object({ line1: text(200).min(1), city: optional(100), region: optional(100), postal_code: optional(20) });

const clientFields = {
  name: text(200).min(1).optional().describe("The client's name as it shows in Crewtavo: a person or a business."),
  company_name: optional(200),
  email: z.email().nullable().optional(),
  phone: optional(40),
  status: z.enum(CLIENT_STATUSES).optional().describe("lead, active, or archived (an inactive or former client)."),
  tags: z.array(text(40).min(1)).max(20).optional(),
  lead_source: optional(80),
  notes: optional(4000),
  billing_address: address.nullable().optional(),
  marketing_opt_out: z.boolean().optional().describe("True: no marketing emails or texts, and no review requests."),
  review_opt_out: z.boolean().optional().describe("True: don't ask them for reviews."),
  tax_exempt: z.boolean().optional().describe("True: no tax on their quotes and invoices; their PDFs say Tax exempt. Money: needs the Invoices and payments area."),
  tax_exempt_note: optional(200).describe("Their exemption certificate number or a note, printed with Tax exempt."),
  payment_terms_days: z.number().int().min(0).max(365).nullable().optional().describe("Days until their invoices are due, in place of the company's payment terms (0: due on receipt). Null: the company's. Money: needs the Invoices and payments area."),
  ...customFieldsArg,
};

const propertyFields = {
  label: optional(80).describe('"Main house", "Lot B"...'),
  line1: text(200).min(1).optional(),
  line2: optional(100),
  city: optional(100),
  region: optional(100).describe("State."),
  postal_code: optional(20),
  notes: optional(2000),
  lot_size_sqft: z.number().min(0).max(1e9).nullable().optional(),
  tags: z.array(text(40).min(1)).max(20).optional(),
  access: z
    .object({ gate_code: optional(80), lockbox_code: optional(80), alarm_code: optional(80), instructions: optional(1000) })
    .optional()
    .describe("Gate, lockbox and alarm codes and access instructions. Office and up only."),
  ...customFieldsArg,
};

/** Refuses a client's tax exemption or payment terms to an assistant that may not change invoices. */
function requireMoneyFields(ctx: ToolContext, a: { tax_exempt?: unknown; tax_exempt_note?: unknown; payment_terms_days?: unknown }) {
  if ([a.tax_exempt, a.tax_exempt_note, a.payment_terms_days].some((v) => v !== undefined) && !areaAllows(ctx, "invoices")) {
    throw new Error(`${assistantRefusal("invoices", false, ctx.access ?? undefined)} A client's tax exemption and payment terms go with invoices.`);
  }
}

/** A client's row from the fields given; undefined fields are left as they are. */
function clientRow(a: z.infer<z.ZodObject<typeof clientFields>>) {
  return {
    ...(a.name !== undefined && { display_name: a.name }),
    ...(a.company_name !== undefined && { company_name: a.company_name || null }),
    ...(a.email !== undefined && { email: a.email?.toLowerCase() || null }),
    ...(a.phone !== undefined && { phone: a.phone || null }),
    ...(a.status !== undefined && { status: a.status }),
    ...(a.tags !== undefined && { tags: a.tags }),
    ...(a.lead_source !== undefined && { lead_source: a.lead_source || null }),
    ...(a.notes !== undefined && { notes: a.notes || null }),
    ...(a.billing_address !== undefined && { billing_address: (a.billing_address ?? {}) as never }),
    ...(a.marketing_opt_out !== undefined && { marketing_opt_out: a.marketing_opt_out }),
    ...(a.review_opt_out !== undefined && { review_opt_out: a.review_opt_out }),
    ...(a.tax_exempt !== undefined && { tax_exempt: a.tax_exempt }),
    ...(a.tax_exempt_note !== undefined && { tax_exempt_note: a.tax_exempt_note || null }),
    ...(a.payment_terms_days !== undefined && { payment_terms_days: a.payment_terms_days }),
  };
}

/** Every client in the company, with their custom field values, for matching an import (in pages, like the import screen). */
async function existingClients(ctx: ToolContext): Promise<Array<ExistingClient & { values: Record<string, unknown> }>> {
  const all: Array<ExistingClient & { values: Record<string, unknown> }> = [];
  for (let from = 0; ; from += 1000) {
    const page = await rows(ctx.db.from("clients").select("id, email, display_name, status, custom_fields").eq("company_id", ctx.companyId).order("created_at").range(from, from + 999));
    all.push(...page.map((c) => ({ id: c.id, display_name: c.display_name, email: c.email, status: c.status, source_id: ((c.custom_fields ?? {}) as { source_id?: string }).source_id ?? null, values: customValues(c.custom_fields) })));
    if (page.length < 1000) return all;
  }
}

/** The client page's rule for deleting: a client with any quote, job or invoice is archived, since those would be deleted with them. */
async function requireNoWork(ctx: ToolContext, clientId: string) {
  const [quotes, jobs, invoices] = await Promise.all([
    rows(ctx.db.from("quotes").select("id").eq("company_id", ctx.companyId).eq("client_id", clientId).limit(1)),
    rows(ctx.db.from("jobs").select("id").eq("company_id", ctx.companyId).eq("client_id", clientId).limit(1)),
    rows(ctx.db.from("invoices").select("id").eq("company_id", ctx.companyId).eq("client_id", clientId).limit(1)),
  ]);
  const has = [quotes.length && "quotes", jobs.length && "jobs", invoices.length && "invoices"].filter(Boolean);
  if (has.length) throw new Error(`This client has ${has.join(" and ")}, and deleting them would erase that history. Archive them instead (set_client_status with archived), which hides them from lists and keeps the records.`);
}

async function streetsOf(ctx: ToolContext, ids: readonly string[]) {
  const streets = new Map<string, string[]>();
  for (let i = 0; i < ids.length; i += 200) {
    for (const p of await rows(ctx.db.from("properties").select("client_id, line1").in("client_id", ids.slice(i, i + 200)))) streets.set(p.client_id, [...(streets.get(p.client_id) ?? []), p.line1]);
  }
  return streets;
}

/** Visits that are a client's work: not a task or an event, as Crewtavo's "gone quiet" automation counts them (private.inactive_clients). */
const WORK = ["job", "assessment"];

const listInput = z.object({
  status: z.enum(["all", ...CLIENT_STATUSES]).default("all"),
  tag: text(40).optional(),
  text: text(100).optional(),
  updated_since: z.iso.datetime({ offset: true }).optional(),
  city: text(100).min(1).optional().describe("The town of a property, or of their billing address."),
  no_visit_since: realDay.optional().describe("Clients you've worked for, or seen for an estimate, but not on or after this day. Gives last_visit and next_visit."),
  nothing_booked: z.boolean().optional().describe("true: only those with nothing on the schedule from today on, nor waiting for a day."),
  added_from: realDay.optional().describe("With added_to, the days they were added between. by_lead_source then says where all of them came from."),
  added_to: realDay.optional(),
  lead_source: text(80).min(1).optional().describe('As by_lead_source names it ("Not recorded" for none).'),
  limit: z.number().int().min(1).max(200).default(100),
  offset: z.number().int().min(0).default(0),
  ...companyArg,
});
type ListClients = z.infer<typeof listInput>;

const LIST_FIELDS = "id, display_name, company_name, email, phone, status, tags, lead_source, custom_fields, updated_at, properties(id, label, line1, city, region, postal_code)";
const NOT_RECORDED = "Not recorded";

/**
 * The clients asked for, read as `fields`. A filter on their visits is put to the database as an
 * embed that has to be empty (or not), never worked out from visits read here: a year of them is
 * more than one read gives. `visited` false asks instead for those with no finished visit at all.
 */
function clientsLike<F extends string>(ctx: ToolContext, a: ListClients, fields: F, visited = true) {
  // A client's visits hang off their jobs, or their requests (an estimate visit). Each embed is only there to filter by.
  const through = (name: string) => `, ${name}_job:jobs(visits!inner(id)), ${name}_request:requests(visits!inner(id))`;
  const embeds = [a.city && ", place:properties(id)", a.no_visit_since && through("ever"), a.no_visit_since && visited && through("recent"), a.nothing_booked && through("booked")].filter(Boolean).join("");
  let q = ctx.db.from("clients").select(`${fields}${embeds}` as F, { count: "exact" }).eq("company_id", ctx.companyId);
  if (a.status !== "all") q = q.eq("status", a.status);
  if (a.tag) q = q.contains("tags", [a.tag]);
  if (a.updated_since) q = q.gte("updated_at", a.updated_since);
  if (a.text) {
    const term = a.text.replace(/[%,()*]/g, " ").trim();
    q = q.or(["display_name", "company_name", "email", "phone"].map((col) => `${col}.ilike.%${term}%`).join(","));
  }
  if (a.city) {
    // The whole name whatever its capitals, as a campaign's towns are matched (private.campaign_audience_match).
    const city = a.city.replace(/[%*_"\\]/g, " ").trim();
    q = q.ilike("place.city" as "phone", city).limit(1, { referencedTable: "place" }).or(`place.not.is.null,billing_address->>city.ilike."${city}"`);
  }
  if (a.added_from) q = q.gte("created_at", zonedTimeToUtc(a.added_from, "00:00", ctx.timezone).toISOString());
  if (a.added_to) q = q.lt("created_at", zonedTimeToUtc(addDays(a.added_to, 1), "00:00", ctx.timezone).toISOString());
  if (a.lead_source) q = a.lead_source.toLowerCase() === NOT_RECORDED.toLowerCase() ? q.or("lead_source.is.null,lead_source.eq.") : q.ilike("lead_source", a.lead_source.replace(/[\\%_]/g, "\\$&").replaceAll("*", "_"));
  // Which visits an embed holds, and one of each at most: the rest say nothing more.
  const holding = (name: string, narrow: (visits: string) => void) => {
    for (const from of [`${name}_job`, `${name}_request`]) {
      q = q.in(`${from}.visits.kind` as "phone", WORK).limit(1, { referencedTable: from }).limit(1, { referencedTable: `${from}.visits` });
      narrow(`${from}.visits`);
    }
  };
  const none = (name: string) => (q = q.is(`${name}_job` as "phone", null).is(`${name}_request` as "phone", null));
  if (a.no_visit_since) {
    holding("ever", (visits) => (q = q.eq(`${visits}.status` as "phone", "completed")));
    if (!visited) none("ever");
    else {
      q = q.or("ever_job.not.is.null,ever_request.not.is.null");
      holding("recent", (visits) => (q = q.eq(`${visits}.status` as "phone", "completed").gte(`${visits}.completed_at` as "created_at", zonedTimeToUtc(a.no_visit_since!, "00:00", ctx.timezone).toISOString())));
      none("recent");
    }
  }
  if (a.nothing_booked) {
    const today = localDate(new Date(), ctx.timezone);
    holding("booked", (visits) => (q = q.or(`status.eq.unscheduled,and(status.in.(scheduled,en_route,in_progress),scheduled_on.gte.${today})`, { referencedTable: visits })));
    none("booked");
  }
  return q;
}

/** The last finished visit and the next one booked of each of these clients, as days, through their jobs or their requests. */
async function lastAndNext(ctx: ToolContext, clients: string[]) {
  const today = localDate(new Date(), ctx.timezone);
  // One visit of each job is enough: its latest, or its soonest.
  const read = (table: "jobs" | "requests", next: boolean) =>
    all((f, t) => {
      const q = ctx.db.from(table as "jobs").select("id, client_id, visits!inner(scheduled_on, completed_at)").in("client_id", clients).in("visits.kind", WORK);
      return (next
        ? q.in("visits.status", ["scheduled", "en_route", "in_progress"]).gte("visits.scheduled_on", today).order("scheduled_on", { referencedTable: "visits" })
        : q.eq("visits.status", "completed").not("visits.completed_at", "is", null).order("completed_at", { referencedTable: "visits", ascending: false })
      )
        .limit(1, { referencedTable: "visits" })
        .order("id")
        .range(f, t);
    });
  const [done, asked, ahead, askedAhead] = await Promise.all([read("jobs", false), read("requests", false), read("jobs", true), read("requests", true)]);
  const last = new Map<string, string>();
  for (const { client_id, visits } of [...done, ...asked]) for (const v of visits) if (v.completed_at && v.completed_at > (last.get(client_id) ?? "")) last.set(client_id, v.completed_at);
  const next = new Map<string, string>();
  for (const { client_id, visits } of [...ahead, ...askedAhead]) for (const v of visits) if (v.scheduled_on && v.scheduled_on < (next.get(client_id) ?? "~")) next.set(client_id, v.scheduled_on);
  return (id: string) => ({ last_visit: last.has(id) ? localDate(new Date(last.get(id)!), ctx.timezone) : null, next_visit: next.get(id) ?? null });
}

/** Turning a client's texts off, checked before anything is saved: the number has to be there to stop. */
async function requirePhone(ctx: ToolContext, clientId: string, contactId: string | undefined, phone: string | null | undefined) {
  const who = contactId
    ? await one(ctx.db.from("client_contacts").select("name, phone").eq("id", contactId).eq("client_id", clientId).eq("company_id", ctx.companyId).maybeSingle(), "That contact")
    : await one(ctx.db.from("clients").select("display_name, phone").eq("id", clientId).eq("company_id", ctx.companyId).maybeSingle(), "That client").then((c) => ({ name: c.display_name, phone: c.phone }));
  if (!phoneMatchKey(!contactId && phone !== undefined ? phone : who.phone)) throw new Error(`${who.name} has no phone number, so there's nothing to stop texts to.`);
}

/** The office's Texts switch, off, as the client page flips it (routes/messages.ts, services/textsOff.ts): with the server's key, so the caller's role is checked first. */
async function stopTexts(ctx: ToolContext, clientId: string, asked: { how: (typeof STOP_HOWS)[number]; note?: string; contact_id?: string }) {
  const admin = adminClient(ctx.env);
  const { data: who } = await admin.from("profiles").select("full_name").eq("user_id", ctx.userId).maybeSingle();
  return setTexts(admin, { companyId: ctx.companyId, clientId, contactId: asked.contact_id ?? null, on: false, how: asked.how, note: asked.note ?? null, by: ctx.userId, byName: who?.full_name ?? null });
}

const importRecord = z.object({
  source_id: optional(100).describe("The client's ID in the old system. Matched first, so running the same import again adds nothing twice."),
  name: optional(200),
  first_name: optional(100),
  last_name: optional(100),
  company_name: optional(200),
  email: optional(200),
  phone: optional(40),
  status: optional(40).describe("active, inactive/former/archived, or lead. New clients without one come in active."),
  tags: z.array(text(40)).max(20).optional(),
  lead_source: optional(80),
  notes: optional(4000),
  billing_address: z.object({ line1: text(200), city: optional(100), region: optional(100), postal_code: optional(20) }).nullable().optional(),
  properties: z
    .array(z.object({ label: optional(80), line1: text(200).min(1), line2: optional(100), city: optional(100), region: optional(100), postal_code: optional(20), notes: optional(2000) }))
    .max(50)
    .optional(),
  custom_fields: customFieldsArg.custom_fields.describe(
    "Its custom fields (list_custom_fields), by key (a date as YYYY-MM-DD, yes/no as true or false). A client already here gets only the ones it has no value for. A value that doesn't fit skips the client, with why.",
  ),
});

export const clientTools = {
  list_clients: tool({
    description:
      "Every client, a page at a time (limit up to 200, then offset by next_offset until it's null), with status, tags, old-system ID and properties. Filter by status (default all, archived included), a tag, text in the name, company, email or phone, updated_since, town, when they were added and where they came from, or who has gone quiet (no_visit_since, nothing_booked: use status active for a list to call). Use it to reconcile a whole list; search_clients finds one person.",
    input: listInput,
    run: async (ctx, a) => {
      const byVisits = Boolean(a.no_visit_since || a.nothing_booked);
      // Crew see only the visits they're on, so every client would look quiet to them.
      if (byVisits) requireRole(ctx, DISPATCH);
      const added = Boolean(a.added_from || a.added_to);
      const [{ data, error, count }, sources, unseen] = await Promise.all([
        clientsLike(ctx, a, `${LIST_FIELDS}, created_at, marketing_opt_out`).order("display_name").order("id").range(a.offset, a.offset + a.limit - 1),
        added ? all((f, t) => clientsLike(ctx, a, "id, lead_source").order("id").range(f, t)) : null,
        a.no_visit_since ? clientsLike(ctx, a, "id", false).limit(1) : null,
      ]);
      if (error || unseen?.error) throw new Error(friendly((error ?? unseen!.error)!.message));
      const visits = byVisits && data?.length ? await lastAndNext(ctx, data.map((c) => c.id)) : null;
      const clients = (data ?? []).map((row) => {
        // Only what was asked about beside what's always given, and none of the embeds that only filtered.
        const { custom_fields, created_at, marketing_opt_out, id, display_name, company_name, email, phone, status, tags, lead_source, updated_at, properties } = row;
        return {
          id, display_name, company_name, email, phone, status, tags, lead_source, updated_at, properties,
          source_id: ((custom_fields ?? {}) as { source_id?: string }).source_id ?? null, custom_fields: fieldValues(custom_fields),
          ...(visits && { ...visits(id), marketing_opt_out }),
          ...(added && { added: localDate(new Date(created_at), ctx.timezone) }),
        };
      });
      const next = a.offset + clients.length;
      const by_lead_source: Record<string, number> = {};
      for (const { lead_source } of sources ?? []) {
        const source = lead_source?.trim() || NOT_RECORDED;
        by_lead_source[source] = (by_lead_source[source] ?? 0) + 1;
      }
      return {
        total: count ?? clients.length,
        ...(sources && { by_lead_source }),
        ...(unseen?.count ? { never_visited: unseen.count, note: "never_visited counts those who match otherwise but have no finished visit on record at all, so they aren't listed." } : {}),
        clients,
        next_offset: count !== null && next < count ? next : null,
      };
    },
  }),
  create_client: tool({
    description: "Add a client, with an optional first property. New clients are leads unless you give a status. Check search_clients first so they aren't added twice.",
    input: z.object({
      ...clientFields,
      name: text(200).min(1),
      source_id: optional(100).describe("Their ID in an old system, if any."),
      property: z.object({ ...propertyFields, line1: text(200).min(1) }).optional(),
      ...companyArg,
    }),
    area: "clients",
    run: async (ctx, a) => {
      requireMoneyFields(ctx, a);
      const client = await one(
        ctx.db
          .from("clients")
          .insert({
            company_id: ctx.companyId, ...clientRow(a), display_name: a.name,
            ...(a.source_id && { custom_fields: { source_id: a.source_id } }),
            ...(await customFieldsPatch(ctx, "client", { values: a.source_id ? { source_id: a.source_id } : {} }, a.custom_fields)),
          })
          .select("id, display_name, status")
          .single(),
        "The client",
      );
      const property = a.property ? await savePropertyRow(ctx, { ...a.property, client_id: client.id }) : null;
      return { client, property };
    },
  }),
  update_client: tool({
    description: "Change a client's details or status. Send only what changes. texts_off stops every text to them because they asked; only a person can turn texts back on, on the client's page.",
    input: z.object({
      client_id: z.uuid(),
      ...clientFields,
      social_photos_opt_out: z.boolean().optional().describe("True: photos of their property aren't posted, and pages already showing their jobs come down. Office and up only."),
      texts_off: z
        .object({ how: z.enum(STOP_HOWS), note: text(500).optional(), contact_id: z.uuid().optional().describe("When it's this contact's number that should stop, not the client's own.") })
        .optional()
        .describe("They asked not to be texted, and how they asked. Office and up only."),
      ...companyArg,
    }),
    area: "clients",
    run: async (ctx, { client_id, company_id: _, texts_off, social_photos_opt_out, ...a }) => {
      requireMoneyFields(ctx, a);
      // Who has these switches on the client's page (ClientPage.tsx isOffice).
      if (texts_off || social_photos_opt_out !== undefined) requireRole(ctx, OFFICE);
      const patch = { ...clientRow(a), ...(social_photos_opt_out !== undefined && { social_photos_opt_out }), ...(await customFieldsPatch(ctx, "client", { id: client_id }, a.custom_fields)) };
      if (!Object.keys(patch).length && !texts_off) throw new Error("Nothing to change: send at least one field.");
      if (texts_off) await requirePhone(ctx, client_id, texts_off.contact_id, a.phone);
      if (Object.keys(patch).length) await changed(ctx.db.from("clients").update(patch).eq("id", client_id).eq("company_id", ctx.companyId).select("id"), "That client");
      if (!texts_off) return { saved: true };
      const stopped = await stopTexts(ctx, client_id, texts_off).catch((error: unknown) => {
        const why = error instanceof TextsRefusal ? error.message : "Texts couldn't be turned off just now: try again, or use Texts on the client's page.";
        throw new Error(Object.keys(patch).length ? `The other changes were saved, but not this one. ${why}` : why);
      });
      return { saved: true, texts_off: `No more texts go to ${stopped.phone}, whoever it's on file for. It's noted on their timeline.` };
    },
  }),
  set_client_status: tool({
    description: "Make many clients active, archived (inactive) or leads at once, up to 500.",
    input: z.object({ client_ids: z.array(z.uuid()).min(1).max(500), status: z.enum(CLIENT_STATUSES), ...companyArg }),
    area: "clients",
    run: async (ctx, a) => {
      let done = 0;
      for (let i = 0; i < a.client_ids.length; i += 200) {
        done += (await rows(ctx.db.from("clients").update({ status: a.status }).in("id", a.client_ids.slice(i, i + 200)).eq("company_id", ctx.companyId).select("id"))).length;
      }
      return { changed: done, not_found: a.client_ids.length - done };
    },
  }),
  delete_client: tool({
    description: "Delete a client who has no quotes, jobs or invoices, for good, with their properties, contacts, requests and notes. One who has any can't be deleted: archive them with set_client_status instead.",
    input: z.object({ client_id: z.uuid(), ...companyArg }),
    area: "clients",
    destructive: true,
    // Looked up before the card too, so nobody's asked to OK a delete that would be refused.
    pin: async (ctx, a) => {
      await requireNoWork(ctx, a.client_id);
      return {};
    },
    run: async (ctx, a) => {
      await requireNoWork(ctx, a.client_id);
      await changed(ctx.db.from("clients").delete().eq("id", a.client_id).eq("company_id", ctx.companyId).select("id"), "That client");
      return { deleted: true };
    },
  }),
  save_property: tool({
    description: "Add a property to a client (client_id and line1), or change one (property_id). A new address is found on the map for routes and weather.",
    input: z.object({ property_id: z.uuid().optional(), client_id: z.uuid().optional(), ...propertyFields, ...companyArg }),
    area: "clients",
    run: (ctx, a) => savePropertyRow(ctx, a),
  }),
  delete_property: tool({
    description: "Delete a property. Jobs, visits, quotes and requests there keep going, without the address.",
    input: z.object({ property_id: z.uuid(), ...companyArg }),
    area: "clients",
    destructive: true,
    run: async (ctx, a) => {
      await changed(ctx.db.from("properties").delete().eq("id", a.property_id).eq("company_id", ctx.companyId).select("id"), "That property");
      return { deleted: true };
    },
  }),
  save_contact: tool({
    description: "Add another contact to a client (client_id and name), or change one (contact_id): a spouse, a property manager, accounts payable. Making one primary makes the others not.",
    input: z.object({
      contact_id: z.uuid().optional(),
      client_id: z.uuid().optional(),
      name: text(200).min(1).optional(),
      email: z.email().nullable().optional(),
      phone: optional(40),
      role: optional(80),
      is_primary: z.boolean().optional(),
      notify_email: z.boolean().optional().describe("Gets the client's emails (quotes, invoices, reminders)."),
      notify_sms: z.boolean().optional().describe("Gets the client's texts. Off for a new contact unless set: true only if they agreed to be texted."),
      ...companyArg,
    }),
    area: "clients",
    run: async (ctx, { contact_id, client_id, company_id: _, ...a }) => {
      const row = {
        ...(a.name !== undefined && { name: a.name }),
        ...(a.email !== undefined && { email: a.email?.toLowerCase() || null }),
        ...(a.phone !== undefined && { phone: a.phone || null }),
        ...(a.role !== undefined && { role: a.role || null }),
        ...(a.is_primary !== undefined && { is_primary: a.is_primary }),
        ...(a.notify_email !== undefined && { notify_email: a.notify_email }),
        ...(a.notify_sms !== undefined && { notify_sms: a.notify_sms }),
      };
      const owner = contact_id
        ? (await one(ctx.db.from("client_contacts").select("client_id").eq("id", contact_id).eq("company_id", ctx.companyId).maybeSingle(), "That contact")).client_id
        : client_id;
      if (!owner) throw new Error("Give the client_id for a new contact, or the contact_id to change one.");
      if (!contact_id && !a.name) throw new Error("A new contact needs a name.");
      if (a.is_primary) {
        const { error } = await ctx.db.from("client_contacts").update({ is_primary: false }).eq("client_id", owner).neq("id", contact_id ?? "00000000-0000-0000-0000-000000000000");
        if (error) throw new Error(friendly(error.message));
      }
      if (contact_id) {
        await changed(ctx.db.from("client_contacts").update(row).eq("id", contact_id).select("id"), "That contact");
        return { contact_id, saved: true };
      }
      const made = await one(ctx.db.from("client_contacts").insert({ company_id: ctx.companyId, client_id: owner, name: a.name!, ...row }).select("id").single(), "The contact");
      return { contact_id: made.id, saved: true };
    },
  }),
  delete_contact: tool({
    description: "Remove one of a client's contacts.",
    input: z.object({ contact_id: z.uuid(), ...companyArg }),
    area: "clients",
    destructive: true,
    run: async (ctx, a) => {
      await changed(ctx.db.from("client_contacts").delete().eq("id", a.contact_id).eq("company_id", ctx.companyId).select("id"), "That contact");
      return { deleted: true };
    },
  }),
  import_clients: tool({
    description:
      "Bring clients, their custom fields and their properties in from another system or a spreadsheet, up to 2,000 at once. Run it with mode \"preview\" first: it says which clients are new, which are already here (found by source_id, then email, then name), whose status changes, and which properties get added, without changing anything. Then run the same clients with mode \"commit\". Rows for the same client (same source_id or email) are combined. Running it again adds nothing twice.",
    input: z.object({ mode: z.enum(["preview", "commit"]), clients: z.array(importRecord).min(1).max(2000), ...companyArg }),
    area: "clients",
    run: async (ctx, a) => {
      // The business's client fields, which each client's values are checked against (as create_client checks them).
      const fields = a.clients.some((c) => c.custom_fields && Object.keys(c.custom_fields).length)
        ? await rows(ctx.db.from("custom_field_definitions").select("key, label, type, choices, archived_at").eq("company_id", ctx.companyId).eq("record_type", "client"))
        : [];
      const { clients, skipped } = recordsToClients(a.clients, fields);
      const existing = await existingClients(ctx);
      const found = [...new Set(planImport(clients, existing, new Map()).decisions.flatMap((d) => (d.client_id ? [d.client_id] : [])))];
      const plan = planImport(clients, existing, await streetsOf(ctx, found));
      const summary = (extra: (key: string) => object = () => ({})) =>
        plan.decisions.map((d) => ({
          name: d.display_name,
          action: d.action === "create" ? "new client" : `already here (by ${d.matched_by})`,
          client_id: d.client_id,
          ...(d.status_change ? { status: `${d.status_change.from} → ${d.status_change.to}` } : d.action === "create" ? { status: d.status } : {}),
          add_properties: d.add_properties.map((p) => [p.line1, p.city].filter(Boolean).join(", ")),
          ...(d.kept_properties ? { properties_already_here: d.kept_properties } : {}),
          ...extra(d.key),
        }));
      if (a.mode === "preview") return { mode: "preview", totals: plan.totals, skipped, clients: summary() };

      const byKey = new Map(clients.map((c) => [c.key, c]));
      const ids = new Map<string, string>();
      for (const d of plan.decisions) ids.set(d.key, d.client_id ?? crypto.randomUUID());
      const fresh = plan.decisions.filter((d) => d.action === "create");
      for (let i = 0; i < fresh.length; i += 200) {
        const { error } = await ctx.db.from("clients").insert(
          fresh.slice(i, i + 200).map((d) => {
            const c = byKey.get(d.key)!;
            return {
              id: ids.get(d.key)!, company_id: ctx.companyId, display_name: c.display_name, company_name: c.company_name, email: c.email, phone: c.phone,
              lead_source: c.lead_source, tags: c.tags, notes: c.notes, billing_address: (c.billing ?? {}) as never, status: d.status ?? "active",
              custom_fields: { ...c.custom_fields, ...(c.source_id ? { source_id: c.source_id } : {}) } as never,
            };
          }),
        );
        if (error) throw new Error(`${friendly(error.message)} Nothing after the first ${i} new clients was added; run the import again to finish it.`);
      }
      // Clients already here get the values only where they have none, as Clients → Import does.
      const valuesOf = new Map(existing.map((c) => [c.id, c.values]));
      for (const d of plan.decisions) {
        const before = d.client_id ? valuesOf.get(d.client_id) : undefined;
        const given = byKey.get(d.key)?.custom_fields ?? {};
        if (!before || !Object.keys(given).some((k) => !(k in before))) continue;
        const { error } = await ctx.db.from("clients").update({ custom_fields: { ...given, ...before } as never }).eq("id", d.client_id!).eq("company_id", ctx.companyId);
        if (error) throw new Error(friendly(error.message));
      }
      for (const status of CLIENT_STATUSES) {
        const changing = plan.decisions.filter((d) => d.status_change?.to === status).map((d) => d.client_id!);
        for (let i = 0; i < changing.length; i += 200) {
          const { error } = await ctx.db.from("clients").update({ status }).in("id", changing.slice(i, i + 200));
          if (error) throw new Error(friendly(error.message));
        }
      }
      const properties = plan.decisions.flatMap((d) =>
        d.add_properties.map((p) => ({ key: d.key, row: { company_id: ctx.companyId, client_id: ids.get(d.key)!, label: p.label, line1: p.line1, line2: p.line2, city: p.city, region: p.region, postal_code: p.postal_code, notes: p.notes ?? null } })),
      );
      const propertyIds = new Map<string, string[]>();
      for (let i = 0; i < properties.length; i += 200) {
        const chunk = properties.slice(i, i + 200);
        const made = await rows(ctx.db.from("properties").insert(chunk.map((p) => p.row)).select("id"));
        made.forEach((p, j) => propertyIds.set(chunk[j].key, [...(propertyIds.get(chunk[j].key) ?? []), p.id]));
      }
      void geocodeLater(ctx.db, ctx.env, ctx.companyId, [...propertyIds.values()].flat());
      return {
        mode: "commit",
        totals: plan.totals,
        skipped,
        clients: summary((key) => ({ client_id: ids.get(key), property_ids: propertyIds.get(key) ?? [] })),
        note: "New properties are being found on the map in the background.",
      };
    },
  }),
  list_duplicate_clients: tool({
    description:
      "Clients who may be on file twice: pairs who share an email, a phone, or a property street with the same postal code, newest first, each with why they matched. Pairs the office marked as not duplicates are left out. With keep_id and merge_id, instead: what merging those two would do, changing nothing (how many of each record moves, which blanks and custom fields it fills and tags it adds on keep_id, and autopay_off when both are on autopay and merge_id's ends). Owners, admins and the office with invoices only.",
    input: z.object({
      limit: z.number().int().min(1).max(200).default(50),
      keep_id: z.uuid().optional().describe("The client who would be kept."),
      merge_id: z.uuid().optional().describe("The client who would be merged into it."),
      ...companyArg,
    }),
    run: async (ctx, a) => {
      if (a.keep_id || a.merge_id) {
        if (!a.keep_id || !a.merge_id) throw new Error("To see what a merge would do, give both keep_id and merge_id.");
        // What the merge screen shows before its button. Asked with GET, as search_sops is, so an assistant that only reads gets it too.
        return one(ctx.db.rpc("client_merge_preview", { p_company: ctx.companyId, p_keep: a.keep_id, p_merge: a.merge_id }, { get: true }), "That client");
      }
      return { pairs: (await rows(ctx.db.rpc("client_duplicates", { p_company: ctx.companyId, p_limit: a.limit }))).map((p) => ({ clients: p.clients, reasons: p.reasons })) };
    },
  }),
  merge_clients: tool({
    description:
      "Merge two clients who are the same person. Everything on merge_id (properties, requests, quotes, jobs, invoices, payments, notes, files, cards, reviews, referrals and the rest) moves to keep_id; keep_id gets the email, phone, company and custom field values it lacks and both clients' tags; merge_id is then deleted. Invoice totals and payments don't change. It can't be undone: first tell the person which client is kept, which one goes, and what moves (list_duplicate_clients with both ids says), and only merge once they confirm.",
    input: z.object({ keep_id: z.uuid().describe("The client to keep."), merge_id: z.uuid().describe("The client merged into it, then deleted."), ...companyArg }),
    area: "invoices",
    destructive: true,
    run: async (ctx, a) => one(ctx.db.rpc("merge_clients", { p_company: ctx.companyId, p_keep: a.keep_id, p_merge: a.merge_id }), "That client"),
  }),
};

/** Adds or changes a property, its access codes (office only), and finds a new address on the map. */
async function savePropertyRow(ctx: ToolContext, a: { property_id?: string; client_id?: string } & z.infer<z.ZodObject<typeof propertyFields>>) {
  const fields = {
    ...(a.label !== undefined && { label: a.label || null }),
    ...(a.line1 !== undefined && { line1: a.line1 }),
    ...(a.line2 !== undefined && { line2: a.line2 || null }),
    ...(a.city !== undefined && { city: a.city || null }),
    ...(a.region !== undefined && { region: a.region || null }),
    ...(a.postal_code !== undefined && { postal_code: a.postal_code || null }),
    ...(a.notes !== undefined && { notes: a.notes || null }),
    ...(a.lot_size_sqft !== undefined && { lot_size_sqft: a.lot_size_sqft }),
    ...(a.tags !== undefined && { tags: a.tags }),
    ...(await customFieldsPatch(ctx, "property", a.property_id ? { id: a.property_id } : { values: {} }, a.custom_fields)),
  };
  const moved = ["line1", "line2", "city", "region", "postal_code"].some((k) => k in fields);
  let id = a.property_id;
  if (id) {
    // A new address needs a new map location.
    await changed(ctx.db.from("properties").update({ ...fields, ...(moved && { lat: null, lng: null }) }).eq("id", id).eq("company_id", ctx.companyId).select("id"), "That property");
  } else {
    if (!a.client_id || !a.line1) throw new Error("A new property needs the client_id and a street address (line1).");
    id = (await one(ctx.db.from("properties").insert({ company_id: ctx.companyId, client_id: a.client_id, ...fields, line1: a.line1 }).select("id").single(), "The property")).id;
  }
  if (a.access) {
    const codes = {
      ...(a.access.gate_code !== undefined && { gate_code: a.access.gate_code || null }),
      ...(a.access.lockbox_code !== undefined && { lockbox_code: a.access.lockbox_code || null }),
      ...(a.access.alarm_code !== undefined && { alarm_code: a.access.alarm_code || null }),
      ...(a.access.instructions !== undefined && { instructions: a.access.instructions || null }),
    };
    const { error } = await ctx.db.from("property_access").upsert({ company_id: ctx.companyId, property_id: id, ...codes });
    if (error) throw new Error(friendly(error.message));
  }
  const located = moved || !a.property_id ? await geocodeProperty(ctx.db, ctx.env, ctx.companyId, id).catch(() => null) : null;
  return { property_id: id, saved: true, ...(moved || !a.property_id ? { on_map: Boolean(located) } : {}) };
}
