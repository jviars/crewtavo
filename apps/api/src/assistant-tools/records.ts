/** Clients, requests, notes, the schedule, guides and equipment: looking things up, logging requests and notes. */
import { localDate, localTime, OFFICE, SALES, seesInvoices, STAFF, zonedTimeToUtc } from "@crewtavo/core";
import { fieldLabel } from "@crewtavo/core/websiteForms";
import { z } from "zod";
import { fieldValues } from "./customFields";
import { all, jobMatches, peopleNames } from "./jobs";
import { handedTo, plansOn, requireClientsProperty, requireSalesperson } from "./requests";
import { companyArg, friendly, one, roleAllows, rows, tool, type ToolContext } from "./tool";

const CLIENT_ROW = "id, display_name, company_name, email, phone, status, tags";
/** The records people name by number or title, besides clients. */
const RECORD_KINDS = ["request", "quote", "job", "invoice"] as const;
type RecordKind = (typeof RECORD_KINDS)[number];

interface Found {
  kind: RecordKind | "client" | "property";
  id: string;
  title: string;
  /** A record's client; a property's town and client. */
  subtitle: string;
  number: number | null;
  status: string | null;
  client_id: string | null;
}

/** The most of each kind the app's search gives (global_search). */
const MOST_FOUND = 20;

/** What the app's own search box finds, for the kinds asked for. It runs as the person, so it finds only what they can open. */
async function globalSearch(ctx: ToolContext, query: string, kinds: ReadonlyArray<Found["kind"]>): Promise<Found[]> {
  // Asked with GET, as search_sops is, so an assistant that only reads gets it too.
  const found = await rows(ctx.db.rpc("global_search", { p_company_id: ctx.companyId, p_query: query, p_limit: MOST_FOUND }, { get: true }));
  return (found as unknown as Found[]).filter((r) => kinds.includes(r.kind));
}

/**
 * The search box matches the whole of what's typed in one place, so "Henderson patio" (the client's
 * name and the quote's title) finds nothing there. Then each word is looked for, and what has every
 * one of them is kept.
 */
async function searchFor(ctx: ToolContext, query: string, kinds: ReadonlyArray<Found["kind"]>): Promise<Found[]> {
  const whole = await globalSearch(ctx, query, kinds);
  const words = query.split(/\s+/).filter((w) => w.length > 1);
  if (whole.length || words.length < 2) return whole;
  const each = (await Promise.all(words.slice(0, 4).map((word) => globalSearch(ctx, word.replace(/['’]s$/i, ""), kinds)))).flat();
  return [...new Map(each.map((r) => [r.id, r])).values()].filter((r) => jobMatches(query, { number: r.number ?? -1, title: r.title, client: { display_name: r.subtitle, company_name: null }, property: null }));
}

/** The number typed, for "1042" or "#1042"; null for anything else. */
const numberIn = (query: string) => (/^#?\d{1,12}$/.test(query.trim()) ? Number(query.trim().replace("#", "")) : null);

const recordRow = (r: Found) => ({ kind: r.kind, id: r.id, number: r.number, title: r.title, status: r.status, client_id: r.client_id, client: r.subtitle });

/** One kind of record at these properties, newest first. An invoice is where its job was. */
async function recordsAt(ctx: ToolContext, kind: RecordKind, properties: string[], limit: number): Promise<Found[]> {
  const found =
    kind === "invoice"
      ? (await rows(ctx.db.from("invoices").select("id, number, title:subject, status, client:clients(id, display_name), job:jobs!inner(property_id)").eq("company_id", ctx.companyId).in("job.property_id", properties).order("created_at", { ascending: false }).order("id").limit(limit))).map((r) => ({ ...r, title: r.title || `Invoice #${r.number}` }))
      : // The three have these columns alike; the request's shape stands in for them all.
        await rows(ctx.db.from(`${kind}s` as "requests").select("id, number, title, status, client:clients(id, display_name)").eq("company_id", ctx.companyId).in("property_id", properties).order("created_at", { ascending: false }).order("id").limit(limit));
  return found.map((r) => ({ kind, id: r.id, number: r.number, title: r.title, subtitle: r.client?.display_name ?? "", status: r.status, client_id: r.client?.id ?? null }));
}

/** Requests, quotes, jobs or invoices by number, title, client or street, an exact number first. */
async function findRecords(ctx: ToolContext, kind: RecordKind, query: string, limit: number) {
  if ((kind === "quote" && !roleAllows(ctx, SALES)) || (kind === "invoice" && !roleAllows(ctx, OFFICE))) return { found: [], note: `Your role in Crewtavo doesn't see ${kind}s.` };
  const hits = await searchFor(ctx, query, [kind, "property"]);
  const named = hits.filter((r) => r.kind === kind);
  const places = hits.flatMap((r) => (r.kind === "property" ? [r.id] : []));
  const there = places.length ? await recordsAt(ctx, kind, places, 100) : [];
  const number = numberIn(query);
  const found = [...new Map([...named, ...there].map((r) => [r.id, r])).values()].sort((x, y) => Number(y.number === number) - Number(x.number === number));
  // The search gives its first twenty and no count, so past that nobody can say how many.
  const more = named.length >= MOST_FOUND || places.length >= MOST_FOUND || there.length >= 100;
  const left = found.length - Math.min(limit, found.length);
  return {
    found: found.slice(0, limit).map(recordRow),
    ...((more || left > 0) && { note: `${more ? "There may be more than these" : `${left} more match`}: say more of its name, or list the client's with list_${kind}s.` }),
  };
}

const OPEN_VISITS = ["scheduled", "en_route", "in_progress"];
const VISIT_FIELDS = "id, title, kind, status, scheduled_on, starts_at, completed_at, crew:crews(name), assignees:visit_assignees(user_id)";
interface VisitRow {
  id: string;
  title: string;
  kind: string;
  status: string;
  scheduled_on: string | null;
  starts_at: string | null;
  completed_at: string | null;
  crew: { name: string } | null;
  assignees: Array<{ user_id: string }>;
}

/**
 * A client's visits: the next three, the last five finished, and how many of their jobs' visits were
 * finished in each month for a year back. A visit is a client's through its job, or their request for an estimate
 * visit, and one that's next is open and not in the past, as their page has it
 * (apps/web/src/lib/clientVisits.tsx).
 */
async function clientVisits(ctx: ToolContext, clientId: string) {
  const today = localDate(new Date(), ctx.timezone);
  const since = `${Number(today.slice(0, 4)) - 1}-${today.slice(5, 7)}-01`;
  const jobs = () => ctx.db.from("visits").select(`${VISIT_FIELDS}, job:jobs!inner(client_id)`).eq("company_id", ctx.companyId).eq("job.client_id", clientId);
  const requests = () => ctx.db.from("visits").select(`${VISIT_FIELDS}, request:requests!inner(client_id)`).eq("company_id", ctx.companyId).eq("request.client_id", clientId);
  const [jobNext, requestNext, jobDone, requestDone, waiting, year] = await Promise.all([
    rows(jobs().in("status", OPEN_VISITS).gte("scheduled_on", today).order("scheduled_on").order("starts_at", { nullsFirst: false }).order("id").limit(3)),
    rows(requests().in("status", OPEN_VISITS).gte("scheduled_on", today).order("scheduled_on").order("starts_at", { nullsFirst: false }).order("id").limit(3)),
    rows(jobs().eq("status", "completed").order("completed_at", { ascending: false, nullsFirst: false }).order("id").limit(5)),
    rows(requests().eq("status", "completed").order("completed_at", { ascending: false, nullsFirst: false }).order("id").limit(5)),
    ctx.db.from("visits").select("id, job:jobs!inner(client_id)", { count: "exact" }).eq("company_id", ctx.companyId).eq("job.client_id", clientId).eq("status", "unscheduled").limit(1),
    all((f, t) => ctx.db.from("visits").select("id, completed_at, job:jobs!inner(client_id)").eq("company_id", ctx.companyId).eq("job.client_id", clientId).eq("kind", "job").eq("status", "completed").gte("completed_at", zonedTimeToUtc(since, "00:00", ctx.timezone).toISOString()).order("completed_at", { ascending: false }).order("id").range(f, t)),
  ]);
  const both = (x: unknown[], y: unknown[]) => [...new Map(([...x, ...y] as VisitRow[]).map((v) => [v.id, v])).values()];
  const day = (v: VisitRow) => `${v.scheduled_on} ${v.starts_at ?? "~"}`;
  const next = both(jobNext, requestNext).sort((x, y) => (day(x) < day(y) ? -1 : 1)).slice(0, 3);
  const done = both(jobDone, requestDone).sort((x, y) => ((x.completed_at ?? "") > (y.completed_at ?? "") ? -1 : 1)).slice(0, 5);
  const names = await peopleNames(ctx, [...next, ...done].flatMap((v) => v.assignees.map((p) => p.user_id)));
  const at = (iso: string) => `${localDate(new Date(iso), ctx.timezone)} ${localTime(new Date(iso), ctx.timezone)}`;
  const shown = (v: VisitRow, when: string | null) => ({
    id: v.id, title: v.title, kind: v.kind, when, ...(v.status !== "completed" && { status: v.status }),
    crew: v.crew?.name ?? null,
    // Listed by name, or else the crew's own people: who's on it now may not be who was then, so only the crew is said.
    ...(v.assignees.length > 0 && { people: v.assignees.map((p) => names.get(p.user_id) ?? "Former team member") }),
  });
  const by_month: Record<string, number> = {};
  for (const v of year) {
    const month = localDate(new Date(v.completed_at!), ctx.timezone).slice(0, 7);
    by_month[month] = (by_month[month] ?? 0) + 1;
  }
  return {
    next: next.map((v) => shown(v, v.starts_at ? at(v.starts_at) : v.scheduled_on)),
    last: done.map((v) => shown(v, v.completed_at ? at(v.completed_at) : v.scheduled_on)),
    ...((waiting.count ?? 0) > 0 && { waiting_for_a_day: waiting.count }),
    finished: { since, total: year.length, by_month },
  };
}

/** What a client owes, added up as their page adds it up (ClientPage.tsx), with the invoices it's on. */
async function clientMoney(ctx: ToolContext, clientId: string) {
  const [invoices, listed] = await Promise.all([
    all((f, t) => ctx.db.from("invoices").select("id, number, status, due_on, balance_due").eq("client_id", clientId).in("status", ["sent", "partially_paid", "overdue", "written_off"]).order("due_on", { nullsFirst: false }).order("id").range(f, t)),
    ctx.db.from("invoices").select("id", { count: "exact" }).eq("client_id", clientId).limit(1),
  ]);
  const sum = (some: typeof invoices) => Math.round(some.reduce((total, i) => total + Number(i.balance_due), 0) * 100) / 100;
  const unpaid = invoices.filter((i) => i.status !== "written_off");
  const lost = sum(invoices.filter((i) => i.status === "written_off"));
  return {
    invoices: listed.count ?? 0,
    money: {
      owes: sum(unpaid),
      past_due: sum(unpaid.filter((i) => i.status === "overdue")),
      unpaid_invoices: unpaid.slice(0, 10),
      ...(unpaid.length > 10 && { unpaid_not_listed: unpaid.length - 10 }),
      ...(lost > 0 && { written_off: lost }),
    },
  };
}

const NOTE_CHARS = 600;
/**
 * What the team wrote on a client's timeline, newest first. Only the team's own: a client's words
 * (from their Client Hub, or a text) come in as notes too, and are outside content, for read_messages.
 */
async function teamNotes(ctx: ToolContext, clientId: string) {
  const { data, error, count } = await ctx.db
    .from("messages")
    .select("id, body, sent_by, created_at", { count: "exact" })
    .eq("client_id", clientId)
    .eq("channel", "note")
    .eq("direction", "internal")
    .not("sent_by", "is", null)
    .order("created_at", { ascending: false })
    .order("id")
    .limit(5);
  if (error) throw new Error(friendly(error.message));
  const notes = data ?? [];
  const names = await peopleNames(ctx, notes.map((n) => n.sent_by));
  return {
    total: count ?? notes.length,
    notes: notes.map((n) => {
      const text = n.body ?? "";
      return { on: localDate(new Date(n.created_at), ctx.timezone), by: names.get(n.sent_by!) ?? "Former team member", text: text.length > NOTE_CHARS ? `${text.slice(0, NOTE_CHARS)}... (${text.length - NOTE_CHARS} more characters)` : text };
    }),
  };
}

export const recordTools = {
  search_clients: tool({
    description: "Find clients by name, company, email, phone, contact, tag or street. With kind, find a request, quote, job or invoice instead, by number, title, client or street. For a whole list, use list_clients.",
    input: z.object({ query: z.string().min(1).max(100), kind: z.enum(RECORD_KINDS).optional(), limit: z.number().int().min(1).max(25).default(10), ...companyArg }),
    run: async (ctx, a) => {
      if (a.kind) return findRecords(ctx, a.kind, a.query, a.limit);
      const term = a.query.replace(/[%,()*]/g, " ").trim();
      const [named, searched] = await Promise.all([
        rows(
          ctx.db
            .from("clients")
            .select(CLIENT_ROW)
            .eq("company_id", ctx.companyId)
            .or(["display_name", "company_name", "email", "phone"].map((col) => `${col}.ilike.%${term}%`).join(","))
            .limit(a.limit),
        ),
        searchFor(ctx, a.query, ["client", "property", ...RECORD_KINDS]).catch((error: unknown) => ({ error })),
      ]);
      // The names alone still answer when the wider search can't be made. With none, an empty list would say there's nobody.
      if ("error" in searched && !named.length) throw searched.error;
      const hits = "error" in searched ? [] : searched;
      // Then those the app's search finds besides: by a phone typed another way, a contact, a tag, or a street.
      const have = new Set(named.map((c) => c.id));
      const at = new Map(hits.flatMap((r) => (r.kind === "property" && r.client_id ? [[r.client_id, r.title] as const] : [])));
      const others = [...new Set(hits.flatMap((r) => (r.kind === "client" ? [r.id] : r.kind === "property" && r.client_id ? [r.client_id] : [])))].filter((id) => !have.has(id)).slice(0, a.limit - named.length);
      const found = others.length ? await rows(ctx.db.from("clients").select(CLIENT_ROW).in("id", others)) : [];
      const clients = [...named, ...others.flatMap((id) => found.filter((c) => c.id === id)).map((c) => (at.has(c.id) ? { ...c, property: at.get(c.id) } : c))];
      // A number can be a record's as well as part of a phone; and words that name no client may name their work.
      const number = numberIn(a.query);
      const records = hits.filter((r) => r.kind !== "client" && r.kind !== "property" && (!clients.length || (number !== null && r.number === number)));
      return [...clients, ...records.slice(0, a.limit).map(recordRow)];
    },
  }),
  get_client: tool({
    description: "A client's details (tax_exempt, and payment_terms_days in place of the company's when set), contacts, properties (with access codes if your role sees them), and recent requests, quotes and jobs, with totals of each. Also their visits (next, last, how many), what they owe, their plan and the team's notes. The client's and each property's custom_fields are by key (list_custom_fields).",
    input: z.object({ client_id: z.uuid(), ...companyArg }),
    run: async (ctx, a) => {
      const newest = async <T>(query: PromiseLike<{ data: T[] | null; error: { message: string } | null; count: number | null }>) => {
        const { data, error, count } = await query;
        if (error) throw new Error(friendly(error.message));
        return { rows: data ?? [], total: count ?? data?.length ?? 0 };
      };
      const sells = roleAllows(ctx, SALES, "sales");
      const [client, contacts, properties, requests, quotes, jobs, visits, money, notes, plans] = await Promise.all([
        rows(ctx.db.from("clients").select("id, display_name, company_name, email, phone, status, tags, notes, lead_source, billing_address, marketing_opt_out, review_opt_out, social_photos_opt_out, sms_opt_out_at, tax_exempt, tax_exempt_note, payment_terms_days, custom_fields").eq("id", a.client_id).eq("company_id", ctx.companyId)),
        rows(ctx.db.from("client_contacts").select("id, name, email, phone, role, is_primary, notify_email, notify_sms").eq("client_id", a.client_id)),
        rows(ctx.db.from("properties").select("id, label, line1, line2, city, region, postal_code, lat, lng, lot_size_sqft, notes, tags, custom_fields, access:property_access(gate_code, lockbox_code, alarm_code, instructions)").eq("client_id", a.client_id)),
        newest(ctx.db.from("requests").select("id, number, title, status, created_at", { count: "exact" }).eq("client_id", a.client_id).order("created_at", { ascending: false }).limit(5)),
        newest(ctx.db.from("quotes").select("id, number, title, status, total, sent_at", { count: "exact" }).eq("client_id", a.client_id).order("created_at", { ascending: false }).limit(5)),
        newest(ctx.db.from("jobs").select("id, number, title, status, kind", { count: "exact" }).eq("client_id", a.client_id).order("created_at", { ascending: false }).limit(5)),
        clientVisits(ctx, a.client_id),
        seesInvoices(ctx.role, ctx.permissions) ? clientMoney(ctx, a.client_id) : null,
        teamNotes(ctx, a.client_id),
        sells ? plansOn(ctx, { status: "active", client_id: a.client_id }) : [],
      ]);
      if (!client.length) throw new Error("Client not found");
      const { custom_fields, ...details } = client[0];
      return {
        client: { ...details, source_id: ((custom_fields ?? {}) as { source_id?: string }).source_id ?? null, custom_fields: fieldValues(custom_fields) },
        contacts,
        properties,
        // Every one they have, beside the five newest. A kind the person's role doesn't see isn't counted: a 0 would read as none.
        totals: { requests: requests.total, ...(roleAllows(ctx, SALES) && { quotes: quotes.total }), jobs: jobs.total, ...(money && { invoices: money.invoices }), team_notes: notes.total },
        requests: requests.rows,
        quotes: quotes.rows,
        jobs: jobs.rows,
        visits,
        ...(money && { money: money.money }),
        ...(plans.length > 0 && { plans: plans.map(({ client: _, ...plan }) => plan) }),
        team_notes: notes.notes,
        ...(ctx.role === "field_crew" && { note: "Only the visits, jobs and requests this person is on are here or counted." }),
      };
    },
  }),
  list_requests: tool({
    description: "Incoming work requests, newest first, with the client, the street each is for, who has it, days_waiting while it's new, and the time they asked for. Read one in full (what the client wrote, their answers, the whole address) with get_request.",
    input: z.object({
      status: z.enum(["open", "new", "assessment_scheduled", "assessment_complete", "quoted", "converted", "archived"]).optional().describe("open: not quoted, converted or archived yet."),
      client_id: z.uuid().optional(),
      assignee_id: z.uuid().optional(),
      unassigned: z.boolean().optional().describe("true: nobody has it."),
      asked_time: z.boolean().optional().describe("true: they picked a time that hasn't been booked."),
      oldest_first: z.boolean().optional(),
      limit: z.number().int().min(1).max(50).default(20),
      offset: z.number().int().min(0).optional(),
      ...companyArg,
    }),
    run: async (ctx, a) => {
      let q = ctx.db.from("requests").select("id, number, title, status, source, created_at, assigned_to, asked_starts_at, asked_ends_at, client:clients(id, display_name), property:properties(id, line1, city)", { count: "exact" }).eq("company_id", ctx.companyId);
      if (a.status === "open") q = q.in("status", ["new", "assessment_scheduled", "assessment_complete"]);
      else if (a.status) q = q.eq("status", a.status);
      if (a.client_id) q = q.eq("client_id", a.client_id);
      if (a.assignee_id) q = q.eq("assigned_to", a.assignee_id);
      if (a.unassigned) q = q.is("assigned_to", null);
      // Answered once it has a visit, as its page has it (AskedTime.tsx askedFor).
      if (a.asked_time) q = q.eq("status", "new").not("asked_starts_at", "is", null);
      const start = a.offset ?? 0;
      const { data, error, count } = await q.order("created_at", { ascending: a.oldest_first ?? false }).order("id").range(start, start + a.limit - 1);
      if (error) throw new Error(friendly(error.message));
      const names = await peopleNames(ctx, (data ?? []).map((r) => r.assigned_to));
      const requests = (data ?? []).map(({ assigned_to, asked_starts_at, asked_ends_at, ...r }) => ({
        ...r,
        assigned_to: assigned_to ? (names.get(assigned_to) ?? "Former team member") : null,
        ...(r.status === "new" && { days_waiting: Math.max(0, Math.floor((Date.now() - Date.parse(r.created_at)) / 86_400_000)) }),
        ...(r.status === "new" && asked_starts_at && { asked_for: `${localDate(new Date(asked_starts_at), ctx.timezone)} ${localTime(new Date(asked_starts_at), ctx.timezone)}${asked_ends_at ? ` to ${localTime(new Date(asked_ends_at), ctx.timezone)}` : ""}` }),
      }));
      const total = count ?? requests.length;
      const next = start + requests.length;
      // Asked the way it always was, with nothing left out, it answers with the plain list it always
      // did. A list that was cut says so now.
      const asBefore = ![a.client_id, a.assignee_id, a.unassigned, a.asked_time, a.oldest_first, a.offset].some((v) => v !== undefined) && a.status !== "open";
      if (asBefore && next >= total) return requests;
      return { total, requests, next_offset: next < total ? next : null };
    },
  }),
  get_request: tool({
    description:
      "One request, as its page shows it: what the client asked for in their own words (details, and a form's answers by question), who they are and how to reach them, the property it's for with its address, the time they asked for on a booking form, and its visits and quotes. Book its estimate visit with create_visit (kind assessment, request_id), which puts it at this property.",
    input: z.object({ request_id: z.uuid(), ...companyArg }),
    run: async (ctx, a) => {
      const { answers, form, website_form_id, ...request } = await one(
        ctx.db
          .from("requests")
          .select(
            "id, number, title, details, status, source, website_form_id, answers, promo_code, created_at, asked_starts_at, asked_ends_at, assigned_to, client:clients(id, display_name, email, phone), property:properties(id, label, line1, line2, city, region, postal_code), form:intake_forms(name, questions), visits(id, title, kind, status, scheduled_on, starts_at, ends_at), quotes(id, number, title, status)",
          )
          .eq("id", a.request_id)
          .eq("company_id", ctx.companyId)
          .maybeSingle(),
        "That request",
      );
      // Under the booking form's own questions, or a website form's field names, as the request's page labels them.
      const questions = new Map(((form?.questions ?? []) as Array<{ key: string; label: string }>).map((q) => [q.key, q.label]));
      const given = Object.entries((answers ?? {}) as Record<string, unknown>).filter(([, v]) => v !== "" && v != null && !(Array.isArray(v) && !v.length));
      return {
        ...request,
        form: form?.name ?? (website_form_id ? "Website form" : null),
        answers: given.map(([key, answer]) => ({ question: questions.get(key) ?? (website_form_id ? fieldLabel(key) : key), answer })),
      };
    },
  }),
  create_request: tool({
    description: "Log a new work request for an existing client (find them with search_clients first): for which of their properties, who takes it, and how it came in. Nobody is told but the person it's given to, unless the business has a rule on new requests that messages the client.",
    input: z.object({
      client_id: z.uuid(),
      title: z.string().min(3).max(200),
      details: z.string().max(4000).optional(),
      property_id: z.uuid().optional().describe("One of the client's own (get_client)."),
      assignee_id: z.uuid().optional().describe("Who takes it (user_id from list_team). Left out, the property's sales area decides, if it has one."),
      came_in_by: z.enum(["phone", "email", "in person"]).optional(),
      ...companyArg,
    }),
    area: "records",
    run: async (ctx, a) => {
      if (a.property_id) await requireClientsProperty(ctx, a.client_id, a.property_id);
      if (a.assignee_id) await requireSalesperson(ctx, a.assignee_id);
      const { data, error } = await ctx.db
        .from("requests")
        .insert({
          company_id: ctx.companyId, client_id: a.client_id, title: a.title, details: a.details,
          // As New request saves them ("manual" is what it calls in person); with no word of how, it's the assistant's.
          source: a.came_in_by === "in person" ? "manual" : (a.came_in_by ?? "assistant"),
          ...(a.property_id && { property_id: a.property_id }),
          ...(a.assignee_id && { assigned_to: a.assignee_id }),
        })
        .select("id, number, title, status, assigned_to")
        .single();
      if (error) throw new Error(friendly(error.message));
      const { assigned_to, ...request } = data;
      return { ...request, ...(assigned_to && (await handedTo(ctx, assigned_to))) };
    },
  }),
  add_note: tool({
    description: "Add an internal note to a client's record.",
    input: z.object({ client_id: z.uuid(), text: z.string().min(1).max(4000), ...companyArg }),
    area: "records",
    offeredTo: STAFF,
    run: async (ctx, a) => {
      const { data, error } = await ctx.db
        .from("messages")
        .insert({ company_id: ctx.companyId, client_id: a.client_id, channel: "note", direction: "internal", body: a.text })
        .select("id, created_at")
        .single();
      if (error) throw new Error(friendly(error.message));
      return data;
    },
  }),
  search_sops: tool({
    description: "Search the company's guides (standard operating procedures, SOPs). Returns titles and matching excerpts; read one in full with get_guide.",
    input: z.object({ query: z.string().min(2).max(200), ...companyArg }),
    run: async (ctx, a) => {
      // Asked with GET like the other lookups: an instance's gateway takes only reads from an
      // assistant that can't change things (lib/assistants.ts).
      const { data, error } = await ctx.db.rpc("search_sops", { p_company: ctx.companyId, p_query: a.query, p_limit: 5 }, { get: true });
      if (error) throw new Error(friendly(error.message));
      return (data ?? []).map((s: { id: string; title: string; category: string; snippet: string }) => ({ id: s.id, title: s.title, category: s.category, excerpt: s.snippet }));
    },
  }),
  equipment_maintenance: tool({
    description: "Maintenance on the company's equipment (trucks, mowers, machines): what's overdue or coming due, with hours or miles left. Set include_ok for every schedule. Tags and inspection stickers are equipment_paperwork.",
    input: z.object({ include_ok: z.boolean().default(false), ...companyArg }),
    run: async (ctx, a) => {
      let q = ctx.db
        .from("equipment_due")
        .select("equipment_id, equipment_name, name, state, next_due_on, days_left, next_due_meter, meter_left, meter, meter_reading, last_done_on")
        .eq("company_id", ctx.companyId)
        .eq("equipment_status", "active");
      if (!a.include_ok) q = q.neq("state", "ok");
      const found = await rows(q.order("next_due_on", { nullsFirst: false }).limit(200));
      const order: Record<string, number> = { overdue: 0, due_soon: 1, ok: 2 };
      return found.sort((x, y) => order[String(x.state)] - order[String(y.state)]);
    },
  }),
  equipment_paperwork: tool({
    description:
      "Tags (registration), inspection stickers, emissions, insurance and other paperwork on the company's trucks, trailers and equipment: what has run out (state overdue) or runs out within 30 days (due_soon), with the date it's good through. Set include_ok for all of it.",
    input: z.object({ include_ok: z.boolean().default(false), ...companyArg }),
    run: async (ctx, a) => {
      let q = ctx.db.from("equipment_paperwork").select("equipment_id, equipment_name, kind, name, expires_on, days_left, state").eq("company_id", ctx.companyId);
      if (!a.include_ok) q = q.neq("state", "ok");
      return rows(q.order("expires_on", { nullsFirst: false }).limit(200));
    },
  }),
};
