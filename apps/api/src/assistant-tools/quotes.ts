/**
 * Quotes: made, changed, sent and turned into jobs the way the quote screens do it
 * (apps/web/src/features/quotes), with the totals worked out by the database (quote_totals) and
 * sending through services/sales.ts. Quotes are money: "Full access, no money" doesn't change them.
 * A quote can offer two or three options made from packages (quote_options): assistants read them,
 * and say which one the client chose, but the options themselves are made and edited in Crewtavo.
 * Nothing the client wrote is in a look-up's answer: only when they asked for changes.
 * A quote an assistant marks approved keeps the contract it was sent with, as the office's "Mark
 * approved" does (services/contracts.ts manualApproval). Quote templates (quotes.is_template) are
 * listed apart, and new quotes start from them as "New from template" does (duplicate_quote).
 */
import { addDays, localDate, optionTotals, regularPrice, SALES, scheduleText, seesInvoices, taxRateFromPercent, zonedTimeToUtc } from "@crewtavo/core";
import { scheduleAmounts, scheduleDueText, scheduleRows } from "@crewtavo/core/money";
import { translator } from "@crewtavo/core/i18n";
import { z } from "zod";
import { noteFailedWrite } from "../lib/dbWrite";
import { asJson } from "../lib/http";
import { isPriced, manualApproval, OPTION_FIELDS, type ManualApproval, type OptionRow } from "../services/contracts";
import { assistantSendSchema, convertQuote, keepDepositInCap, lastContacted, optionPrices, quoteFromRequest, sendQuote } from "../services/sales";
import { customFieldsArg, customFieldsPatch } from "./customFields";
import { repeatInput, repeatRule } from "./jobs";
import { leftOff, leftOffInput } from "./leftOff";
import { changed, companyArg, friendly, one, requireRole, roleAllows, rows, tool, type ToolContext } from "./tool";
import { settingsAs } from "../lib/companySettings";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");

const quoteLine = z.object({
  service_id: z.uuid().optional().describe("A price list item (list_services): its name, unit, price and tax come with it."),
  name: z.string().trim().min(1).max(200).optional().describe("For a line that isn't on the price list."),
  description: z.string().trim().max(2000).nullable().optional(),
  quantity: z.number().min(0).max(1e6).default(1),
  unit_price: z.number().min(-1e7).max(1e7).optional().describe("What each one is sold for. Overrides the price list's price."),
  list_price: z
    .number()
    .min(0)
    .max(1e7)
    .nullable()
    .optional()
    .describe("Its regular price, for a line sold for less: the client sees it crossed out beside unit_price. So $15 off a $100 item is unit_price 85, list_price 100. Leave it out for a line with no discount of its own."),
  unit: z.string().trim().min(1).max(20).optional(),
  taxable: z.boolean().optional(),
  optional: z.boolean().default(false).describe("An add-on the client can choose."),
  option_group: z
    .string()
    .trim()
    .max(40)
    .nullable()
    .optional()
    .describe("Lines that share a group are one choice: the client picks one of them, and the first starts picked. For Good, Better and Best versions of the whole job, offer options from packages in Crewtavo instead."),
});

async function quoteLines(ctx: ToolContext, quoteId: string, lines: ReadonlyArray<z.infer<typeof quoteLine>>) {
  const ids = [...new Set(lines.flatMap((l) => (l.service_id ? [l.service_id] : [])))];
  const services = ids.length ? await rows(ctx.db.from("services").select("id, name, description, unit, unit_price, unit_cost, taxable, formula").in("id", ids).eq("company_id", ctx.companyId)) : [];
  const byId = new Map(services.map((s) => [s.id, s]));
  return lines.map((l, i) => {
    const s = l.service_id ? byId.get(l.service_id) : undefined;
    if (l.service_id && !s) throw new Error(`Line ${i + 1}: that price list item isn't in this company's price list.`);
    if (!s && (!l.name || l.unit_price === undefined)) throw new Error(`Line ${i + 1}: give a service_id from the price list, or a name and unit_price.`);
    const unit_price = l.unit_price ?? Number(s!.unit_price);
    return {
      company_id: ctx.companyId,
      quote_id: quoteId,
      service_id: s?.id ?? null,
      name: l.name ?? s!.name,
      description: l.description !== undefined ? l.description : (s?.description ?? null),
      quantity: l.quantity,
      unit: l.unit ?? s?.unit ?? "ea",
      unit_price,
      // Kept only when it's more than the line is sold for (core regularPrice).
      list_price: regularPrice({ list_price: l.list_price, unit_price }),
      unit_cost: s?.unit_cost ?? null,
      taxable: l.taxable ?? s?.taxable ?? true,
      // As the quote screen does, so a drawing can price it (fill_quote_from_measurement).
      formula: s?.formula ?? null,
      // A group's lines are add-ons the client picks one of (the Client Hub's choice), with the first
      // picked; an add-on of its own starts out not chosen.
      optional: l.optional || Boolean(l.option_group),
      selected: l.option_group ? lines.findIndex((x) => x.option_group === l.option_group) === i : !l.optional,
      option_group: l.option_group ?? null,
      sort: i + 1,
    };
  });
}

/** Lines (quoteLines) are replaced whole; a quote that offers options keeps its lines on them, so it's edited in Crewtavo. */
async function replaceLines(ctx: ToolContext, quoteId: string, made: Awaited<ReturnType<typeof quoteLines>>) {
  const { error } = await ctx.db.from("quote_line_items").delete().eq("quote_id", quoteId);
  if (error) throw new Error(friendly(error.message));
  if (made.length) {
    const { error: insertError } = await ctx.db.from("quote_line_items").insert(made);
    if (insertError) throw new Error(friendly(insertError.message));
  }
}

/** The sending the quote and invoice screens do, as an assistant: only to addresses on file (services/sales.ts). */
const salesScope = (ctx: ToolContext) => ({ db: ctx.db, env: ctx.env, companyId: ctx.companyId, baseUrl: (ctx.env.APP_URL ?? ctx.origin).replace(/\/$/, ""), noMoney: !seesInvoices(ctx.role, ctx.permissions), assistant: true });

const OFFERS_OPTIONS = "This quote offers options; edit its lines in Crewtavo.";
/** Approving a quote that's signed (or a job) already: its approval stays the client's. */
const ALREADY_ANSWERED = "The client has already answered this quote";

/** The quotes still open: the only ones the quote page lets the office change, mark approved or mark lost (its EDITABLE). */
const OPEN = ["draft", "sent", "changes_requested"];

/** A quote that was read a moment ago and isn't as it was: the client answered it meanwhile, or the person may look at it but not change it. */
const MOVED_ON = "Nothing was changed: this quote changed meanwhile (the client may have just answered it), or you can't change it. Read it again with get_quote.";

/** Why a quote that isn't open can't be changed, and what to do instead. */
const notOpen = (status: string) =>
  status === "approved" || status === "converted"
    ? "This quote is approved, so its price, lines and words stay as the client agreed to them; only its custom fields can change. For different work or another price, copy it as a new draft on its page in Crewtavo, or make a change order for its job (create_quote with change_order_for)."
    : `This quote is ${status === "lost" ? "marked lost" : "archived"}, so it isn't open to change. Mark it back to draft first (mark_quote with status draft).`;

/** Whether the client signed it themselves, online or in person; the office's or an assistant's "Mark approved" is manual. */
function clientSigned(approval: unknown) {
  const a = (approval && typeof approval === "object" ? approval : {}) as { method?: unknown; name?: unknown; signature?: unknown };
  return a.method !== "manual" && Boolean(a.signature || a.name);
}

/** The quote, when it can be marked this way as its page offers it (apps/web/src/features/quotes/QuotePage.tsx); otherwise why not, and what to do instead. */
async function markable(ctx: ToolContext, quoteId: string, to: "lost" | "archived" | "draft") {
  const quote = await one(ctx.db.from("quotes").select("id, status, approved_at, approval").eq("id", quoteId).eq("company_id", ctx.companyId).maybeSingle(), "That quote");
  if (quote.status === "converted") throw new Error("This quote is a job already, so it stays as it is. If the work isn't going ahead, change the job instead.");
  if (quote.status === to) throw new Error(`This quote is ${to === "lost" ? "marked lost" : to === "archived" ? "archived" : "a draft"} already.`);
  if (to === "lost" && !OPEN.includes(quote.status)) {
    throw new Error(quote.status === "approved" ? "This quote is approved, so it can't be marked lost. If the work isn't going ahead, archive it (mark_quote with status archived)." : "This quote is archived already. To mark it lost, mark it back to draft first (mark_quote with status draft).");
  }
  if (to === "draft") {
    if (OPEN.includes(quote.status)) throw new Error("This quote is still open, so it can be changed as it is (update_quote) and sent again (send_quote).");
    // What they signed is the record of what was agreed.
    if (clientSigned(quote.approval)) throw new Error("The client signed this quote, so it stays as they signed it. Copy it as a new draft on its page in Crewtavo, or make a new one (create_quote), to send and have signed again.");
    if (quote.status === "approved") throw new Error("This quote is approved. If that's not right anymore, archive it first (mark_quote with status archived), then mark it back to draft.");
  }
  return quote;
}

/** The day it was approved, when marking it draft or archived puts that aside; the page asks about it first. */
const setsAside = (ctx: ToolContext, quote: { status: string; approved_at: string | null }, to: string) =>
  quote.approved_at && (to === "draft" || quote.status === "approved") ? localDate(new Date(quote.approved_at), ctx.timezone) : null;

/** The quote's options, in order (none for a quote without them), with the lines and amounts that price them. */
async function optionsOf(ctx: ToolContext, quoteId: string) {
  const quote = await one(
    ctx.db
      .from("quotes")
      .select(`id, status, option_id, tax_rate, discount_amount, promo:promo_codes(kind, value), lines:quote_line_items(option_id, quantity, unit_price, taxable, optional, selected), options:quote_options!quote_options_quote_fkey(${OPTION_FIELDS})`)
      .eq("id", quoteId)
      .eq("company_id", ctx.companyId)
      .maybeSingle(),
    "That quote",
  );
  return { ...quote, options: ([...quote.options] as OptionRow[]).sort((a, b) => a.sort - b.sort) };
}

/** The most clients one search goes through: their ids go in the address, which only takes so many. */
const SEARCH_CLIENTS = 100;

/**
 * What a search of quotes or invoices looks for, as their lists' own search box does (apps/web
 * lib/listing.ts titleOrClientFilter, InvoicesPage.tsx typedFilter): a number is the record's own;
 * anything else is in its title or subject (`column`), or in its client's name. A name that too many
 * clients have is said, never cut short.
 */
export async function recordSearch(ctx: ToolContext, text: string, column: "title" | "subject"): Promise<{ number: number } | { or: string }> {
  const term = text.replace(/[%,()*\\:."'#]/g, " ").replace(/\s+/g, " ").trim();
  if (!term) throw new Error("Search for a number, or a word from the title or the client's name.");
  if (/^\d{1,15}$/.test(term)) return { number: Number(term) };
  const clients = await rows(ctx.db.from("clients").select("id").eq("company_id", ctx.companyId).or(`display_name.ilike.%${term}%,company_name.ilike.%${term}%`).order("id").limit(SEARCH_CLIENTS + 1));
  if (clients.length > SEARCH_CLIENTS) throw new Error(`More than ${SEARCH_CLIENTS} clients have "${term}" in their name. Search for more of the name, or give client_id.`);
  return { or: [`${column}.ilike.%${term}%`, ...(clients.length ? [`client_id.in.(${clients.map((c) => c.id).join(",")})`] : [])].join(",") };
}

/** A list with more than this isn't added up: that many reads would hold up the answer. */
const MOST_ADDED_UP = 5000;

/**
 * What everything a list's filters match comes to, not only this page's rows: the page itself when
 * it's all of them, else each read 1,000 at a time in the order `read` sets. Only on the first page,
 * and past MOST_ADDED_UP it says so, since a sum of part of them would look as right as a whole one.
 */
export async function addedUp<T>(page: T[], count: number, offset: number, read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, sums: (all: T[]) => Record<string, number>) {
  if (offset > 0) return {};
  if (page.length >= count) return { amounts: sums(page) };
  if (count > MOST_ADDED_UP) return { amounts: `Not added up: more than ${MOST_ADDED_UP} match. Narrow it down for that.` };
  const all: T[] = [];
  for (let from = 0; ; from += 1000) {
    const batch = await rows(read(from, from + 999));
    all.push(...batch);
    if (batch.length < 1000) return { amounts: sums(all) };
  }
}
export const sumOf = <T>(all: readonly T[], amount: (row: T) => unknown) => Math.round(all.reduce((sum, row) => sum + Number(amount(row) ?? 0) * 100, 0)) / 100;

const LISTED = "id, number, title, status, total, sent_at, valid_until, client:clients(id, display_name), opened:hub_opens(last_at), options:quote_options!quote_options_quote_fkey(id)";

/**
 * "From" for the listed quotes that offer options and aren't signed yet: the cheapest option before
 * add-ons, as the quotes list shows them (apps/web/src/features/quotes/options.ts listPrice), by id.
 */
async function fromPrices(ctx: ToolContext, quotes: ReadonlyArray<{ id: string; status: string; options?: readonly unknown[] | null }>): Promise<Map<string, number>> {
  const ids = quotes.filter((q) => q.options?.length && !["approved", "converted"].includes(q.status)).map((q) => q.id);
  const from = new Map<string, number>();
  for (let i = 0; i < ids.length; i += 100) {
    const priced = await rows(
      ctx.db
        .from("quotes")
        .select("id, tax_rate, discount_amount, promo:promo_codes(kind, value), lines:quote_line_items(option_id, quantity, unit_price, taxable, optional, selected), options:quote_options!quote_options_quote_fkey(id)")
        .in("id", ids.slice(i, i + 100)),
    );
    for (const q of priced) {
      const prices = optionPrices(q);
      if (prices.length) from.set(q.id, Math.min(...prices));
    }
  }
  return from;
}

/** How often a quote's work is done, its season and its first and last day: the four the quote page's How often saves together. */
interface QuoteRepeat {
  recurrence_rule: string | null;
  active_months: number[] | null;
  starts_on: string | null;
  ends_on: string | null;
}
const ONE_TIME: QuoteRepeat = { recurrence_rule: null, active_months: null, starts_on: null, ends_on: null };
const REPEAT_FIELDS = "recurrence_rule, active_months, starts_on, ends_on";

const repeatFields = {
  season_months: z.array(z.number().int().min(1).max(12)).max(12).nullable().optional().describe("Repeating work: only these months, e.g. [4,5,6,7,8,9,10] for April to October; null for all year."),
  first_date: date.optional().describe("Repeating work: its first day (default today)."),
  ends_on: date.nullable().optional().describe("Repeating work: its last day; leave out to keep going."),
};

/**
 * What a quote's How often becomes, as the quote page saves it (QuotePage.tsx HowOftenDialog):
 * nothing when none of it was given, and all four empty for one-time work. `now` is what the quote
 * (or its template) has. Checked here, before anything is saved.
 */
function repeatPatch(ctx: ToolContext, a: { repeat?: z.infer<typeof repeatInput> | null; season_months?: number[] | null; first_date?: string; ends_on?: string | null }, now: QuoteRepeat = ONE_TIME): Partial<QuoteRepeat> {
  const dated = a.season_months !== undefined || a.first_date !== undefined || a.ends_on !== undefined;
  if (a.repeat === null) {
    if (dated) throw new Error("One-time work has no season, first or last day: leave those out, or say how often it repeats.");
    return ONE_TIME;
  }
  if (a.repeat === undefined && !dated) return {};
  if (!a.repeat && !now.recurrence_rule) throw new Error("This quote is for one-time work. Say how often it repeats (repeat) along with its season or dates.");
  const starts_on = a.first_date ?? now.starts_on ?? localDate(new Date(), ctx.timezone);
  const ends_on = a.ends_on === undefined ? now.ends_on : a.ends_on;
  if (ends_on && ends_on < starts_on) throw new Error(`Its last day (${ends_on}) is before its first day (${starts_on}).`);
  const months = a.season_months === undefined ? now.active_months : [...new Set(a.season_months ?? [])].sort((x, y) => x - y);
  return { recurrence_rule: a.repeat ? repeatRule(a.repeat, starts_on) : now.recurrence_rule, active_months: months?.length ? months : null, starts_on, ends_on };
}

/** Why a quote with payments on a schedule can't repeat; the database refuses the two together. */
const HAS_SCHEDULE = "has a payment schedule, which is for one-time work. Take the schedule off on its page in Crewtavo first.";

/** How a quote's repeating reads in an answer: "Every week on Tuesday, April to October", with its days. */
export const repeatsAs = (q: Partial<QuoteRepeat>) =>
  q.recurrence_rule ? { repeats: scheduleText(q.recurrence_rule, q.active_months), first_date: q.starts_on, ...(q.ends_on && { ends_on: q.ends_on }), priced: "per visit" } : {};

/**
 * What a quote makes, as its page's Profit estimate works it out (QuotePage.tsx, LineItems.tsx
 * lineSums): its price before tax and after its discount, less what its lines cost. The lines that
 * count are the ones the database's own subtotal counts (selected). Costs are read only for those
 * who see them on the lines (LineItems.tsx seesCosts).
 */
async function marginOf(ctx: ToolContext, quote: { id: string; total: number; tax_amount: number }) {
  if (!roleAllows(ctx, SALES, "job_costs")) return "Left out: your role doesn't see costs.";
  const lines = await rows(ctx.db.from("quote_line_items").select("quantity, unit_cost").eq("quote_id", quote.id).eq("selected", true));
  const cost = sumOf(lines, (l) => Number(l.quantity) * Number(l.unit_cost ?? 0));
  if (!cost) return "Not known: none of its lines has a cost.";
  const price = sumOf([quote], (q) => Number(q.total) - Number(q.tax_amount));
  const profit = sumOf([price, -cost], (n) => n);
  const without = lines.filter((l) => l.unit_cost === null).length;
  return { price_before_tax: price, cost, profit, ...(price > 0 && { percent: Math.round((profit / price) * 100) }), ...(without && { lines_without_a_cost: without }) };
}

/**
 * Extra work for a job as a quote of its own, as the job page's New change order starts it
 * (apps/web/src/features/jobs/ChangeOrders.tsx): the job's client and property, and offered while the
 * job is going (JobPage.tsx). The database adds it to the job once it's approved.
 */
async function changeOrderFor(ctx: ToolContext, jobId: string, a: { client_id?: string; property_id?: string }) {
  const job = await one(ctx.db.from("jobs").select("id, number, title, status, client_id, property_id").eq("id", jobId).eq("company_id", ctx.companyId).maybeSingle(), "That job");
  if (!["active", "requires_invoicing"].includes(job.status)) throw new Error(`Job #${job.number} is ${job.status === "archived" ? "archived" : "finished and closed"}, so it takes no change orders. Make a new quote for the client instead.`);
  if (!job.client_id) throw new Error(`Job #${job.number} has no client to approve a change order.`);
  if ((a.client_id && a.client_id !== job.client_id) || (a.property_id && a.property_id !== job.property_id)) throw new Error("A change order is for its job's own client and property: leave out client_id and property_id.");
  return job;
}

export const quoteTools = {
  list_quotes: tool({
    description:
      "Quotes, newest first, with client, total and status. Filter by status, which adds them up too (draft, sent, changes_requested, approved, converted, lost, archived, or open: sent and changes requested) and client. With templates, the business's quote templates instead: saved quotes without a client that new ones start from (create_quote with template_id), never sent.",
    input: z.object({
      status: z.enum(["all", "open", "draft", "sent", "changes_requested", "approved", "converted", "lost", "archived"]).default("all"),
      templates: z.boolean().default(false).describe("List quote templates instead of quotes."),
      client_id: z.uuid().optional(),
      search: z.string().trim().min(1).max(100).optional().describe("Number, title or client's name."),
      opened: z.boolean().optional().describe("Sent, and opened by the client or not."),
      expires_by: date.optional().describe("Runs out from today to this day; a past day: ran out by then."),
      sent_before: date.optional(),
      sort: z.enum(["newest", "oldest", "largest"]).default("newest"),
      limit: z.number().int().min(1).max(200).default(50),
      offset: z.number().int().min(0).default(0),
      ...companyArg,
    }),
    run: async (ctx, a) => {
      const search = a.search ? await recordSearch(ctx, a.search, "title") : null;
      const today = localDate(new Date(), ctx.timezone);
      const matching = (columns: typeof LISTED) => {
        let q = ctx.db.from("quotes").select(columns, { count: "exact" }).eq("company_id", ctx.companyId).eq("is_template", a.templates);
        if (a.status === "open") q = q.in("status", ["sent", "changes_requested"]);
        else if (a.status !== "all") q = q.eq("status", a.status);
        // Running out only matters while nobody has answered.
        else if (a.expires_by) q = q.in("status", OPEN);
        if (a.client_id) q = q.eq("client_id", a.client_id);
        if (search) q = "number" in search ? q.eq("number", search.number) : q.or(search.or);
        // Whether there's a hub_opens row (only the server writes those, when the client opens it).
        if (a.opened) q = q.not("opened", "is", null);
        if (a.opened === false) q = q.is("opened", null).not("sent_at", "is", null);
        if (a.expires_by) q = q.lte("valid_until", a.expires_by);
        if (a.expires_by && a.expires_by >= today) q = q.gte("valid_until", today);
        if (a.sent_before) q = q.lt("sent_at", zonedTimeToUtc(a.sent_before, "00:00", ctx.timezone).toISOString());
        return q;
      };
      let list = matching(LISTED);
      if (a.sort === "largest") list = list.order("total", { ascending: false });
      if (a.sort === "oldest") list = list.order("sent_at", { ascending: true, nullsFirst: false });
      const { data, error, count } = await list.order("created_at", { ascending: a.sort === "oldest" }).order("id").range(a.offset, a.offset + a.limit - 1);
      if (error) throw new Error(friendly(error.message));
      const found = data ?? [];
      const total = count ?? found.length;
      const [contacted, from, amounts] = await Promise.all([
        lastContacted(ctx.db, ctx.companyId, found.filter((q) => q.sent_at).map((q) => q.id), undefined, "quote"),
        fromPrices(ctx, found),
        // Not with every status at once: open, lost and archived ones together come to nothing worth saying.
        a.templates || (a.status === "all" && !a.expires_by) ? {} : addedUp(found, total, a.offset, (f, t) => matching("id, total, opened:hub_opens(last_at)" as string as typeof LISTED).order("id").range(f, t), (all) => ({ total: sumOf(all, (q) => q.total) })),
      ]);
      const quotes = found.map(({ opened, options, ...q }) => ({
        ...q,
        ...(q.sent_at && { opened_at: opened?.last_at ?? null, last_contacted: contacted.get(q.id) ?? null }),
        ...(options?.length && { options: options.length, ...(from.has(q.id) && { from_price: from.get(q.id) }) }),
      }));
      const next = a.offset + found.length;
      return { total, ...amounts, quotes, next_offset: next < total ? next : null };
    },
  }),
  get_quote: tool({
    description:
      "A quote in full: client, property, its lines and add-ons, totals, tax, discount and deposit (deposit_percent when it's a percent of the total, which deposit_amount follows), and status. A quote can offer two or three options (Good, Better, Best), each with its own lines and total: option_id is the one shown (once approved, the one the client chose), its totals are the quote's, and a line with an option_id is only on that option (lines without one are on every option). With a recurrence_rule it's recurring work, and its totals are per visit. Its custom_fields are by key (list_custom_fields). opened is when the client first and last opened it, changes_requested_at when they asked for changes (their words are in their messages), and margin what it makes before tax, for those who see costs. A quote template (is_template) has no client or number.",
    input: z.object({ quote_id: z.uuid(), ...companyArg }),
    run: async (ctx, a) => {
      const { promo, opened, payment_schedule, change_order_for, change_order, ...quote } = await one(
        ctx.db
          .from("quotes")
          .select(
            "id, number, title, message, status, is_template, subtotal, discount_amount, tax_rate, tax_amount, total, deposit_amount, deposit_percent, valid_until, sent_at, approved_at, lost_reason, option_id, recurrence_rule, active_months, starts_on, ends_on, custom_fields, payment_schedule, change_order_for, change_order:jobs!quotes_change_order_fkey(id, number, title), opened:hub_opens(first_at, last_at), client:clients(id, display_name, email), property:properties(id, line1, city), promo:promo_codes(kind, value), lines:quote_line_items(id, option_id, service_id, name, description, quantity, unit, unit_price, list_price, taxable, optional, selected, option_group, sort), options:quote_options!quote_options_quote_fkey(id, name, tier, highlights, warranty, sort)",
          )
          .eq("id", a.quote_id)
          .eq("company_id", ctx.companyId)
          .maybeSingle(),
        "That quote",
      );
      const opts = { taxRate: quote.tax_rate, discountAmount: quote.discount_amount, promo };
      const options = [...quote.options]
        .sort((x, y) => x.sort - y.sort)
        .map(({ sort: _, ...o }) => ({ ...o, shown: o.id === quote.option_id, total: optionTotals(quote.lines, o.id, quote.option_id, opts).total }));
      const [margin, asked] = await Promise.all([
        marginOf(ctx, quote),
        // When they asked, never what they wrote: that's outside content, and read with their messages.
        quote.status === "changes_requested"
          ? rows(ctx.db.from("messages").select("created_at").eq("company_id", ctx.companyId).eq("related_type", "quote").eq("related_id", quote.id).eq("direction", "in").eq("subject", "Changes requested").order("created_at", { ascending: false }).limit(1))
          : [],
      ]);
      const payments = scheduleAmounts(scheduleRows(payment_schedule), Number(quote.total)).rows;
      return {
        ...quote,
        options,
        lines: [...quote.lines].sort((x, y) => x.sort - y.sort),
        ...(!quote.is_template && { opened: opened ?? null }),
        ...(asked.length && { changes_requested_at: asked[0]!.created_at }),
        ...(change_order_for && { change_order_for: change_order ?? { id: change_order_for } }),
        ...(payments.length && { payment_schedule: payments.map((p) => ({ due: scheduleDueText(p, (iso) => iso), amount: p.amount })) }),
        margin,
      };
    },
  }),
  create_quote: tool({
    description:
      "Start a quote: from a request (request_id: its client, property and measurement come along, and the request becomes quoted), for a client (client_id, title), or from a quote template for a client (template_id and client_id, from list_quotes with templates: its lines, options, contract sections, message, deposit and custom field values come along, and its name is the title unless one is given). It's a draft with the company's sales tax and valid-for days until sent. Add lines from the price list or custom ones, with options the client chooses. For work that repeats, like mowing, say how often (repeat): it's priced per visit, and becomes a recurring job. For extra work on a job, change_order_for (with lines, no client): approving it adds its lines to that job instead of making a new one.",
    input: z.object({
      request_id: z.uuid().optional(),
      template_id: z.uuid().optional().describe("A quote template to start from (list_quotes with templates)."),
      client_id: z.uuid().optional(),
      property_id: z.uuid().optional(),
      title: z.string().trim().min(1).max(200).optional(),
      message: z.string().trim().max(4000).optional().describe("A note to the client on the quote."),
      lines: z.array(quoteLine).max(100).default([]),
      repeat: repeatInput.optional(),
      ...repeatFields,
      change_order_for: z.uuid().optional().describe("The job (active or waiting for its invoice) this is extra work for."),
      ...customFieldsArg,
      ...companyArg,
    }),
    area: "quotes",
    // A job that takes no change orders is said before there's a card to OK.
    pin: async (ctx, a) => {
      if (a.change_order_for) await changeOrderFor(ctx, a.change_order_for, a);
      return {};
    },
    run: async (ctx, a) => {
      let quote: { id: string; number: number | null };
      let repeats: Partial<QuoteRepeat> = {};
      const lines = a.lines.length ? await quoteLines(ctx, "", a.lines) : [];
      if (a.change_order_for) {
        if (a.request_id || a.template_id) throw new Error("A change order starts from its job: leave out request_id and template_id.");
        if (Object.keys(repeatPatch(ctx, a)).length) throw new Error("A change order is added to its job once, so it can't repeat. To change what a recurring job does each visit, change the job.");
        const job = await changeOrderFor(ctx, a.change_order_for, a);
        quote = await one(
          ctx.db
            .from("quotes")
            .insert({
              company_id: ctx.companyId,
              client_id: job.client_id!,
              property_id: job.property_id,
              title: a.title ?? `Change order: ${job.title}`.slice(0, 200),
              change_order_for: job.id,
              ...(a.message && { message: a.message }),
              ...(await customFieldsPatch(ctx, "quote", { values: {} }, a.custom_fields)),
            })
            .select("id, number")
            .single(),
          "The change order",
        );
      } else if (a.template_id) {
        if (!a.client_id || a.request_id) throw new Error("A quote from a template is for a client: give template_id and client_id, without request_id.");
        if (a.lines.length) throw new Error("A template brings its lines. Make the quote first, then change its lines with update_quote.");
        const template = await one(ctx.db.from("quotes").select(`id, is_template, payment_schedule, ${REPEAT_FIELDS}`).eq("id", a.template_id).eq("company_id", ctx.companyId).maybeSingle(), "That quote template");
        if (!template.is_template) throw new Error("That's a quote, not a quote template. list_quotes with templates lists them.");
        repeats = repeatPatch(ctx, a, template);
        if (repeats.recurrence_rule && template.payment_schedule) throw new Error(`That template ${HAS_SCHEDULE}`);
        const fields = await customFieldsPatch(ctx, "quote", { id: template.id }, a.custom_fields);
        const { data: id, error } = await ctx.db.rpc("duplicate_quote", {
          p_quote: template.id,
          p_client: a.client_id,
          ...(a.property_id ? { p_property: a.property_id } : {}),
          ...(a.title ? { p_title: a.title } : {}),
          ...(fields.custom_fields ? { p_custom_fields: fields.custom_fields } : {}),
        });
        if (error) throw new Error(friendly(error.message));
        quote = await one(ctx.db.from("quotes").select("id, number").eq("id", id).maybeSingle(), "The quote");
        if (a.message || Object.keys(repeats).length) {
          const { error: unsaved } = await ctx.db.from("quotes").update({ ...(a.message && { message: a.message }), ...repeats }).eq("id", quote.id);
          if (unsaved) throw new Error(`The quote was made (number ${quote.number}), but its message and how often it repeats weren't saved: ${friendly(unsaved.message)}`);
        }
      } else if (a.request_id) {
        repeats = repeatPatch(ctx, a);
        quote = await quoteFromRequest(salesScope(ctx), a.request_id);
        const fields = await customFieldsPatch(ctx, "quote", { id: quote.id }, a.custom_fields);
        if (a.title || a.message || fields.custom_fields || Object.keys(repeats).length) {
          const { error } = await ctx.db.from("quotes").update({ ...(a.title && { title: a.title }), ...(a.message && { message: a.message }), ...fields, ...repeats }).eq("id", quote.id);
          if (error) throw new Error(`The quote was made (number ${quote.number}), but its title, message, custom fields and how often it repeats weren't saved: ${friendly(error.message)}`);
        }
      } else {
        if (!a.client_id || !a.title) throw new Error("Give a request_id, or a client_id and a title.");
        repeats = repeatPatch(ctx, a);
        const settings = (await settingsAs(ctx.db, ctx.companyId)) as { default_tax_rate?: number; quote_valid_days?: number };
        quote = await one(
          ctx.db
            .from("quotes")
            .insert({
              company_id: ctx.companyId,
              client_id: a.client_id,
              property_id: a.property_id ?? null,
              title: a.title,
              message: a.message ?? null,
              tax_rate: Number(settings.default_tax_rate ?? 0),
              valid_until: addDays(localDate(new Date(), ctx.timezone), Number(settings.quote_valid_days ?? 30)),
              ...repeats,
              ...(await customFieldsPatch(ctx, "quote", { values: {} }, a.custom_fields)),
            })
            .select("id, number")
            .single(),
          "The quote",
        );
      }
      if (lines.length) await replaceLines(ctx, quote.id, lines.map((l) => ({ ...l, quote_id: quote.id })));
      const totals = await one(ctx.db.from("quotes").select("subtotal, tax_amount, total").eq("id", quote.id).maybeSingle(), "The quote");
      return {
        quote_id: quote.id,
        number: quote.number,
        ...totals,
        ...repeatsAs(repeats),
        ...(a.change_order_for && { note: "A draft change order: approving it adds its lines to the job. No sales tax is on it, as when it's started from the job's page; set sales_tax_percent with update_quote if this work is taxed." }),
      };
    },
  }),
  update_quote: tool({
    description:
      "Change a quote or a quote template: title, message, how long it's valid, sales tax, discount, the deposit asked for (an amount, or a percent of the total that follows it as the total changes, and as the client picks an option and add-ons), custom fields, how often the work repeats (repeat; null makes it one-time work), its season and its first and last day, or its lines (lines replaces them all; not on a quote that offers options, whose lines are edited in Crewtavo). Send only what changes. Once a quote is approved, only its custom fields change; a lost or archived one is marked back to draft first (mark_quote). An amount for the deposit is never more than the quote's total (with options, its cheapest option's price): a larger one is lowered to it, and the answer says so.",
    input: z.object({
      quote_id: z.uuid(),
      title: z.string().trim().min(1).max(200).optional(),
      message: z.string().trim().max(4000).nullable().optional(),
      valid_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      sales_tax_percent: z.number().min(0).lt(100).optional(),
      discount_amount: z.number().min(0).max(1e7).optional(),
      deposit_amount: z.number().min(0).max(1e7).optional().describe("The deposit as an amount (it stops being a percent)."),
      deposit_percent: z.number().min(0).max(100).optional().describe("The deposit as a percent of the total, like 25."),
      lines: z.array(quoteLine).max(100).optional(),
      repeat: repeatInput.nullable().optional(),
      ...repeatFields,
      ...customFieldsArg,
      ...companyArg,
    }),
    area: "quotes",
    run: async (ctx, a) => {
      if (a.deposit_amount !== undefined && a.deposit_percent !== undefined) throw new Error("Give the deposit as an amount or as a percent, not both.");
      const fields = await customFieldsPatch(ctx, "quote", { id: a.quote_id }, a.custom_fields);
      let repeats: Partial<QuoteRepeat> = {};
      if ([a.repeat, a.season_months, a.first_date, a.ends_on].some((v) => v !== undefined)) {
        const now = await one(ctx.db.from("quotes").select(`id, payment_schedule, change_order_for, ${REPEAT_FIELDS}`).eq("id", a.quote_id).eq("company_id", ctx.companyId).maybeSingle(), "That quote");
        repeats = repeatPatch(ctx, a, now);
        if (repeats.recurrence_rule && now.change_order_for) throw new Error("This quote is a change order, added to its job once, so it can't repeat.");
        if (repeats.recurrence_rule && now.payment_schedule) throw new Error(`This quote ${HAS_SCHEDULE}`);
      }
      const patch = {
        ...(a.title !== undefined && { title: a.title }),
        ...(a.message !== undefined && { message: a.message }),
        ...(a.valid_until !== undefined && { valid_until: a.valid_until }),
        ...(a.sales_tax_percent !== undefined && { tax_rate: taxRateFromPercent(a.sales_tax_percent) }),
        ...(a.discount_amount !== undefined && { discount_amount: a.discount_amount }),
        ...(a.deposit_amount !== undefined && { deposit_amount: a.deposit_amount, deposit_percent: null }),
        ...(a.deposit_percent !== undefined && { deposit_percent: a.deposit_percent }),
        ...repeats,
      };
      // Everything's checked before anything is saved, so a refusal never leaves half of it: what the
      // client agreed to stays, and custom fields alone change at any time, as on the quote's page.
      const editing = Object.keys(patch).length > 0 || a.lines !== undefined;
      if (editing) {
        const quote = await optionsOf(ctx, a.quote_id);
        if (!OPEN.includes(quote.status)) throw new Error(notOpen(quote.status));
        if (a.lines && quote.options.length) throw new Error(OFFERS_OPTIONS);
      }
      const lines = a.lines && (await quoteLines(ctx, a.quote_id, a.lines));
      if (Object.keys(patch).length || fields.custom_fields) {
        const update = ctx.db.from("quotes").update({ ...patch, ...fields }).eq("id", a.quote_id).eq("company_id", ctx.companyId);
        // Only while it's still open, so an approval that came in meanwhile keeps the price it was for.
        if (!(await rows((editing ? update.in("status", OPEN) : update).select("id"))).length) throw new Error(MOVED_ON);
      }
      if (lines) await replaceLines(ctx, a.quote_id, lines);
      // The deposit, the discount, the tax or the lines can leave the deposit more than the price.
      const lowered = editing ? await keepDepositInCap(ctx.db, ctx.companyId, a.quote_id) : null;
      const quote = await one(ctx.db.from("quotes").select("id, number, status, subtotal, discount_amount, tax_amount, total, deposit_amount, deposit_percent").eq("id", a.quote_id).maybeSingle(), "That quote");
      const saved = { ...quote, ...repeatsAs(repeats), ...(a.repeat === null && { repeats: "One time" }) };
      return lowered === null ? saved : { ...saved, deposit_amount: lowered, note: `The deposit was lowered to ${lowered}: it can't be more than the quote's total (with options, its cheapest option's price).` };
    },
  }),
  send_quote: tool({
    description:
      "Send a quote to the client by email (default) or text, in Crewtavo's usual words, with their link to review, choose options and approve it. It goes to the client and their contacts ticked for emails or texts, or to the ones recipients names from the client's own email or phone and their contacts' (get_client, 10 at most). An assistant never sends one to any other address, or to one an assistant put on file (the person sends those from Crewtavo), never with words of its own, and doesn't get the link. It's then marked sent.",
    input: z.object({ quote_id: z.uuid(), ...assistantSendSchema.shape, ...leftOffInput, ...companyArg }).strict(),
    area: "quotes",
    // A roof estimate's card says what its packages left off, as the send dialog does: OKing it is the choice.
    pin: async (ctx, a) => (await leftOff(ctx, a.quote_id, a.not_included))?.card(translator(ctx.locale)) ?? {},
    // It goes out with the server's own email and texting, so the role is checked here, as POST /quotes/:id/send does.
    run: async (ctx, { quote_id, company_id: _, not_included, left_off: _lines, warnings: _low, as_shown, asked, ...body }) => {
      requireRole(ctx, SALES, "sales");
      const roof = await leftOff(ctx, quote_id, not_included);
      const card = as_shown?.[0]?.version;
      if (card && card !== roof?.version) throw new Error("What this estimate leaves off has changed since the card was made, so it wasn't sent. Send it again, so they see it as it is now.");
      if (roof?.toAsk && !card && asked !== roof.version) throw new Error(roof.toAsk);
      await roof?.save();
      // The link opens Crewtavo without anyone signing in, so it isn't handed back (lib/noAssistants.ts).
      const { link: _link, ...sent } = await sendQuote(salesScope(ctx), quote_id, body);
      return { ...sent, ...roof?.said };
    },
  }),
  convert_quote_to_job: tool({
    description:
      "Turn an approved (or sent) quote into a job with its chosen lines and any discount; the client becomes active. A sent quote is approved by the assistant as it becomes a job, keeping the contract it was sent with. A quote that offers options is marked approved with the option the client chose first (mark_quote). A quote that says how often (its recurrence_rule) becomes a recurring job billed per visit, with its next visits made. Otherwise, to make it a recurring service or schedule it, follow with update_job or create_visit.",
    input: z.object({ quote_id: z.uuid(), ...companyArg }),
    area: "quotes",
    run: async (ctx, a) => {
      const quote = await optionsOf(ctx, a.quote_id);
      if (quote.options.length && quote.status !== "approved") throw new Error("This quote offers options. Mark it approved with the option the client chose first (mark_quote with option_id).");
      return { job_id: await convertQuote(ctx, a.quote_id, "Assistant") };
    },
  }),
  mark_quote: tool({
    description:
      "Mark a quote approved (the client said yes another way), lost (one still open, with the reason), archived, or back to draft (a lost or archived one, to change and send again; not one the client signed). Archiving one that's approved, or reopening one that was (approved_at in get_quote), puts that approval aside: tell the person first. Approving a quote that offers options needs the option the client chose (option_id, from get_quote).",
    input: z.object({
      quote_id: z.uuid(),
      status: z.enum(["approved", "lost", "archived", "draft"]),
      lost_reason: z.string().trim().max(200).optional(),
      option_id: z.uuid().optional().describe("For approving a quote that offers options: the one the client chose."),
      ...companyArg,
    }),
    area: "quotes",
    // Worked out before the card: one that can't be marked this way says why instead of asking for an OK, and the card has the day it was approved.
    pin: async (ctx, a) => {
      if (a.status === "approved") return {};
      const approved = setsAside(ctx, await markable(ctx, a.quote_id, a.status), a.status);
      return approved ? { approved_on: approved } : {};
    },
    run: async (ctx, a) => {
      if (a.status !== "approved") {
        const quote = await markable(ctx, a.quote_id, a.status);
        const saved = await rows(
          ctx.db
            .from("quotes")
            // The reason goes when it's open again.
            .update({ status: a.status, ...(a.status !== "archived" && { lost_reason: a.status === "lost" ? (a.lost_reason ?? null) : null }) })
            .eq("id", a.quote_id)
            .eq("company_id", ctx.companyId)
            // Only from where it was read, so an answer from the client that came in meanwhile isn't undone.
            .eq("status", quote.status)
            .select("id"),
        );
        if (!saved.length) throw new Error(MOVED_ON);
        const approved = setsAside(ctx, quote, a.status);
        return { saved: true, ...(approved && { note: `It was approved on ${approved}. ${a.status === "draft" ? "As a draft it isn't approved anymore: it has to be sent and approved again." : "Archived, it's no longer waiting to become a job."} Tell the person.` }) };
      }
      // The approval keeps what the client said yes to as the office's "Mark approved" does: the
      // template, the contract they were sent filled in, and with options the option chosen as it was
      // offered, so the signed copy shows them as they were even when they change later. Nobody
      // signed: no initials. A quote signed already keeps its own (the database won't replace it).
      const quote = await optionsOf(ctx, a.quote_id);
      if (quote.status === "approved" || quote.status === "converted") throw new Error(`${ALREADY_ANSWERED}: it's ${quote.status === "converted" ? "a job" : "approved"} already.`);
      // As the quote's page does: a lost or archived quote is opened again before it's approved.
      if (quote.status === "lost" || quote.status === "archived") throw new Error(`This quote is ${quote.status === "lost" ? "marked lost" : "archived"}, so it isn't open to approve. Mark it back to draft first (mark_quote with status draft), then approve it.`);
      let approval: ManualApproval;
      let before: string | null = null;
      if (quote.options.length) {
        if (!a.option_id) throw new Error(`This quote offers options (${quote.options.map((o) => o.name).join(", ")}). Say which one the client chose with option_id, from get_quote.`);
        const chosen = quote.options.find((o) => o.id === a.option_id);
        if (!chosen) throw new Error("That option isn't on this quote. get_quote lists its options.");
        if (!isPriced(chosen, quote.lines)) throw new Error("That option isn't priced yet: it has no lines of its own. Add them in Crewtavo, or pick another one.");
        approval = await manualApproval(ctx.db, ctx.companyId, a.quote_id, { name: "Assistant", optionId: chosen.id });
        // The option first, on its own, so the approval sees that option's lines.
        if (quote.option_id !== chosen.id) {
          await changed(ctx.db.from("quotes").update({ option_id: chosen.id }).eq("id", a.quote_id).eq("company_id", ctx.companyId).select("id"), "That quote");
          before = quote.option_id;
        }
      } else if (a.option_id) {
        throw new Error("This quote doesn't offer options, so leave out option_id.");
      } else {
        approval = await manualApproval(ctx.db, ctx.companyId, a.quote_id, { name: "Assistant", optionId: null });
      }
      try {
        // The approval goes on only while the quote is unsigned, so a signature that came in meanwhile keeps its own.
        const saved = await rows(
          ctx.db
            .from("quotes")
            .update({ status: "approved", approved_at: new Date().toISOString(), approval: asJson(approval) })
            .eq("id", a.quote_id)
            .eq("company_id", ctx.companyId)
            .not("status", "in", "(approved,converted)")
            .select("id"),
        );
        if (!saved.length) throw new Error(`${ALREADY_ANSWERED}: they signed it meanwhile, so it keeps their signature.`);
      } catch (error) {
        // Not approved after all: the option shown goes back to the one before.
        if (before) await noteFailedWrite(ctx.db.from("quotes").update({ option_id: before }).eq("id", a.quote_id).eq("company_id", ctx.companyId), "put back the option a quote showed", { company_id: ctx.companyId, quote_id: a.quote_id });
        throw error;
      }
      return { saved: true };
    },
  }),
};
