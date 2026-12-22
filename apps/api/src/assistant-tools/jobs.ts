/**
 * Jobs and recurring services: made and changed the way the job screens make them
 * (apps/web/src/features/jobs/JobDialogs.tsx), with services from the price list as their lines,
 * and a recurring job's upcoming visits made right away (services/schedule.ts generateVisits).
 * Also importing a whole schedule from another system: repeating series, one-time jobs and tasks;
 * extra work on one visit of a repeating job (visit_extras: billed once with that visit, by the
 * database's rules); and changing prices across repeating jobs, previewed first and applied only as
 * previewed (price_change_preview, apply_price_change), the way the Jobs page does it.
 *
 * What a job charges is money, as the price list is: its lines, how it's priced and billed, extra
 * work and price changes need the Prices area ("Full access, no money" leaves them out), whatever
 * else the assistant may change about jobs. Lines and extra work feed invoices and autopay charges.
 */
import { assistantRefusal, mayChange } from "@crewtavo/core/assistants";
import {
  billingText, buildSimpleRule, describeRule, extraState, extraStateText, localDate, localTime, normalizeKey, occurrenceDates, OFFICE, parseRule, priceChangeGroups, priceChangeTotals, ruleDay,
  SALES, sameStreet, VISIT_HORIZON_DAYS, zonedTimeToUtc, type PriceChange, type PriceChangePreview,
} from "@crewtavo/core";
import { scheduleDueText, schedulePaymentName } from "@crewtavo/core/money";
import { z } from "zod";
import { noteFailedWrite } from "../lib/dbWrite";
import { customFieldsArg, customFieldsPatch } from "./customFields";
import { areaAllows, changed, companyArg, friendly, one, requireArea, requireRole, roleAllows, rows, scopeOf, tool, type ToolContext } from "./tool";

/**
 * The visits' service, loaded when a job's visits are made. It leads back here (the scheduled tasks
 * run Tavo, which loads every tool), and other tools' inputs are built from this file's as they load.
 */
export const visitService = () => import("../services/schedule");

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM.");
const WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;

const WEEKS = { first: 1, second: 2, third: 3, fourth: 4, last: -1 } as const;

export const repeatInput = z
  .object({
    every_days: z.number().int().min(1).max(52).optional().describe("Every N days instead."),
    every_weeks: z.number().int().min(1).max(52).optional().describe("Weekly every N weeks (2 = every other week)."),
    on_days: z.array(z.enum(WEEKDAYS)).max(7).optional().describe("For weekly: the days, default the first date's weekday."),
    every_months: z.number().int().min(1).max(12).optional().describe("Monthly every N months instead."),
    on_day_of_month: z.number().int().min(1).max(28).optional().describe("For monthly: the day, default the first date's (up to 28)."),
    on_weekday: z
      .object({ week: z.enum(["first", "second", "third", "fourth", "last"]), day: z.enum(WEEKDAYS) })
      .optional()
      .describe("For monthly: a weekday in the month instead of a date, e.g. {week: \"last\", day: \"FR\"} for the last Friday."),
    times: z.number().int().min(1).max(500).optional().describe("Ends after this many visits, counted from the first date (ones already done count too), instead of ends_on. Not with rule."),
    rule: z.string().max(300).optional().describe("Or an RRULE without DTSTART, e.g. FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;UNTIL=20261031."),
  })
  .describe("How often it repeats. Give every_days, every_weeks (with on_days), every_months (with on_day_of_month or on_weekday), or a rule.");

/** The job's RRULE from the repeat given and its first date. */
export function repeatRule(r: z.infer<typeof repeatInput>, firstDate: string): string {
  if (r.rule) return parseRule(r.rule);
  const count = r.times ?? null;
  if (r.every_days) return buildSimpleRule({ freq: "DAILY", interval: r.every_days, days: [], monthDay: 1, count });
  if (r.every_months) {
    const weekday = r.on_weekday ? { week: WEEKS[r.on_weekday.week], day: r.on_weekday.day } : null;
    return buildSimpleRule({ freq: "MONTHLY", interval: r.every_months, days: [], monthDay: r.on_day_of_month ?? Math.min(28, Number(firstDate.slice(8, 10))), weekday, count });
  }
  return buildSimpleRule({ freq: "WEEKLY", interval: r.every_weeks ?? 1, days: r.on_days?.length ? [...r.on_days] : [ruleDay(firstDate)], monthDay: 1, count });
}

const lineInput = z.object({
  service_id: z.uuid().optional().describe("A price list item (list_services): its name, unit, price and tax come with it."),
  name: z.string().trim().min(1).max(200).optional().describe("For a line that isn't on the price list."),
  description: z.string().trim().max(2000).nullable().optional(),
  quantity: z.number().min(0).max(1e6).default(1),
  unit_price: z.number().min(0).max(1e7).optional().describe("Overrides the price list's price."),
  unit: z.string().trim().min(1).max(20).optional(),
  taxable: z.boolean().optional(),
});

/** One line changed where it is: only what's given changes, so nothing here has a default. */
const lineChange = z.object({
  line_id: z.uuid().describe("The line's id, from get_job."),
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  quantity: z.number().min(0).max(1e6).optional(),
  unit_price: z.number().min(0).max(1e7).optional(),
  unit: z.string().trim().min(1).max(20).optional(),
  taxable: z.boolean().optional(),
});

/** A change of prices across repeating jobs, as the tools take it (core PriceChange is what the database is asked). */
const priceChangeInput = {
  kind: z.enum(["percent", "amount"]).describe("percent: by a percentage. amount: by an amount added to (or taken off) each line's price."),
  value: z.number().min(-100000).max(100000).refine((v) => v !== 0, "Give a change that isn't zero.").describe("Above 0 raises prices, below lowers them: 5 with percent is up 5%, -2 with amount is $2 off each line."),
  round: z.enum(["cent", "half", "dollar"]).default("cent").describe("Round each new price to the cent, to 50 cents or to the dollar."),
  line_service_id: z.uuid().optional().describe("Only this price list item's lines (list_services). Without it, every priced line."),
  with_service_id: z.uuid().optional().describe("Only jobs that have a line for this price list item."),
  client_tag: z.string().trim().min(1).max(100).optional().describe("Only jobs of clients with this tag."),
  crew_id: z.uuid().optional().describe("Only jobs whose usual crew is this one."),
  job_ids: z.array(z.uuid()).max(2000).optional().describe("Only these jobs."),
};
const priceChangeOfArgs = (a: { kind: "percent" | "amount"; value: number; round: "cent" | "half" | "dollar"; line_service_id?: string; with_service_id?: string; client_tag?: string; crew_id?: string; job_ids?: string[] }): PriceChange => ({
  kind: a.kind,
  value: a.value,
  round: a.round,
  ...(a.line_service_id && { line_service_id: a.line_service_id }),
  ...((a.with_service_id || a.client_tag || a.crew_id || a.job_ids) && {
    jobs: { ...(a.with_service_id && { service_id: a.with_service_id }), ...(a.client_tag && { client_tag: a.client_tag }), ...(a.crew_id && { crew_id: a.crew_id }), ...(a.job_ids && { job_ids: a.job_ids }) },
  }),
});

/** What a change would do, from the database (nothing is changed). */
async function previewPrices(ctx: ToolContext, change: PriceChange): Promise<PriceChangePreview> {
  const { data, error } = await ctx.db.rpc("price_change_preview", { p_company: ctx.companyId, p_change: change as never });
  if (error) throw new Error(friendly(error.message));
  return data as unknown as PriceChangePreview;
}

/**
 * Refuses a job's lines, how it's priced and billed, or what's held back from its invoices, to an
 * assistant that may not change prices. `replacing`: lines given replace the job's (update_job), so
 * even none is a change.
 */
function requirePrices(
  ctx: ToolContext,
  a: { lines?: readonly unknown[]; billing_mode?: unknown; pricing?: unknown; invoice_schedule?: unknown; invoice_day?: unknown; retainage_percent?: unknown },
  replacing = false,
) {
  const lines = replacing ? a.lines !== undefined : Boolean(a.lines?.length);
  if (lines || [a.billing_mode, a.pricing, a.invoice_schedule, a.invoice_day, a.retainage_percent].some((v) => v !== undefined)) requireArea(ctx, "prices");
}

/** Every row, a page at a time in the order the read sets (by id last, or a page could repeat a row and skip another). */
export async function all<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const found: T[] = [];
  for (let from = 0; ; from += 1000) {
    const some = await rows(page(from, from + 999));
    found.push(...some);
    if (some.length < 1000) return found;
  }
}

/** What `read` finds for each 100 of the ids, as one list: a request's address has room for that many. */
export async function byIds<T>(ids: readonly string[], read: (some: string[]) => PromiseLike<T[]>): Promise<T[]> {
  const found: T[] = [];
  for (let i = 0; i < ids.length; i += 100) found.push(...(await read(ids.slice(i, i + 100))));
  return found;
}

/** Rows by what they belong to. */
function grouped<T>(list: readonly T[], key: (row: T) => string | null): Map<string | null, T[]> {
  const groups = new Map<string | null, T[]>();
  for (const row of list) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}

/** People's names by id. */
export async function peopleNames(ctx: ToolContext, ids: ReadonlyArray<string | null>): Promise<Map<string, string>> {
  const people = await byIds([...new Set(ids.filter((id): id is string => Boolean(id)))], (some) => rows(ctx.db.from("profiles").select("user_id, full_name, email").in("user_id", some)));
  return new Map(people.map((p) => [p.user_id, p.full_name || p.email || "Someone on the team"]));
}

interface Findable {
  number: number;
  title: string;
  client: { display_name: string; company_name: string | null } | null;
  property: { line1: string; city: string | null } | null;
}

/**
 * Whether every word looked for is in the job's title, its client's name, or its street and town, or
 * is its number. Capitals, accents and how a street is written don't matter: "14 oak street" finds
 * 14 Oak St. A number is a whole one, so 14 isn't found in 1400.
 */
export function jobMatches(query: string, job: Findable): boolean {
  const plain = (text: string) => text.normalize("NFD").replace(/[\p{M}'’]/gu, "").toLowerCase();
  const text = plain([job.title, job.client?.display_name, job.client?.company_name, job.property?.line1, job.property?.city].filter(Boolean).join(" "));
  const parts = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return plain(query.replace(/['’]s\b/gi, ""))
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .every((word) => (/^\d+$/.test(word) ? String(job.number) === word || parts.some((p) => p.startsWith(word) && !/^\d/.test(p.slice(word.length))) : text.includes(word) || parts.some((p) => sameStreet(p, word))));
}

interface ReadyJob extends Findable {
  id: string;
  kind: string;
  billing_mode: string;
  pricing: string | null;
  client_id: string;
  default_crew_id: string | null;
  client: { display_name: string; company_name: string | null; email: string | null } | null;
  financials: { contract_total: number } | null;
  /** A monthly job's months due, each invoiced on its own: the month, and the days it bills. */
  months?: Array<{ month: string; from: string; to: string }>;
}
const READY_FIELDS =
  "id, number, title, kind, billing_mode, pricing, client_id, default_crew_id, client:clients(display_name, company_name, email), property:properties(line1, city), financials:job_financials(contract_total)";

/**
 * The jobs ready to invoice, as the Invoices page lists them (apps/web/src/features/invoices/totals.ts
 * readyJobs, whose rules these are: change them together): finished jobs, per-visit jobs with
 * finished visits not yet billed, and monthly jobs whose month is due. Not the ones autopay is about
 * to bill and charge, which are only counted: invoicing one by hand would call its charge off.
 */
async function readyJobs(ctx: ToolContext): Promise<{ jobs: ReadyJob[]; charged: number }> {
  const [finished, perVisit, charges, due] = await Promise.all([
    all((f, t) => ctx.db.from("jobs").select(READY_FIELDS).eq("company_id", ctx.companyId).eq("status", "requires_invoicing").order("id").range(f, t)),
    all((f, t) => ctx.db.rpc("jobs_with_visits_to_invoice", { p_company: ctx.companyId }).select(READY_FIELDS).order("id").range(f, t)),
    all((f, t) => ctx.db.from("autopay_charges").select("id, job_id").eq("company_id", ctx.companyId).in("status", ["waiting", "charging"]).is("invoice_id", null).not("job_id", "is", null).order("id").range(f, t)),
    all((f, t) => ctx.db.from("due_invoices").select("id, job_id, month, period_start, period_end").eq("company_id", ctx.companyId).order("month").order("id").range(f, t)),
  ]);
  const charged = new Set(charges.map((c) => c.job_id));
  const ready = new Map<string, ReadyJob>();
  for (const job of [...finished, ...perVisit] as unknown as ReadyJob[]) if (!charged.has(job.id)) ready.set(job.id, job);
  const months = new Map<string, NonNullable<ReadyJob["months"]>>();
  for (const d of due) if (!charged.has(d.job_id)) months.set(d.job_id!, [...(months.get(d.job_id!) ?? []), { month: d.month!, from: d.period_start!, to: d.period_end! }]);
  const monthly = await byIds([...months.keys()], (some) => rows(ctx.db.from("jobs").select(READY_FIELDS).in("id", some).eq("status", "active")));
  for (const job of monthly as unknown as ReadyJob[]) ready.set(job.id, { ...job, months: months.get(job.id) });
  return { jobs: [...ready.values()].sort((x, y) => x.number - y.number), charged: charged.size };
}

const cents = (n: number) => Math.round(n * 100) / 100;
/** Added up line by line, each rounded to the cent, as an invoice does. */
const comesTo = (lines: ReadonlyArray<{ quantity: number; unit_price: number }>) => lines.reduce((sum, l) => sum + cents(Number(l.quantity) * Number(l.unit_price)), 0);

/**
 * What each ready job would bill, before tax, by create_invoice_for_job's rules: a job priced by the
 * visit, its finished visits not yet billed (each at its own price, or the job's lines); any other,
 * its price (for each month due), less the deposits and progress payments already billed. Extra work
 * on those visits is added.
 */
async function readyToInvoice(ctx: ToolContext, jobs: readonly ReadyJob[]) {
  const byVisit = (j: ReadyJob) => j.pricing === "per_visit" || j.billing_mode === "per_visit";
  const ids = jobs.map((j) => j.id);
  const [visits, lines, extras, billed] = await Promise.all([
    byIds(ids, (some) => all((f, t) => ctx.db.from("visits").select("id, job_id, scheduled_on, completed_at").in("job_id", some).eq("kind", "job").eq("status", "completed").is("invoice_id", null).order("id").range(f, t))),
    byIds(jobs.filter(byVisit).map((j) => j.id), (some) => all((f, t) => ctx.db.from("job_line_items").select("id, job_id, quantity, unit_price, discount_billing").in("job_id", some).order("id").range(f, t))),
    byIds(jobs.filter((j) => j.kind === "recurring").map((j) => j.id), (some) => all((f, t) => ctx.db.from("visit_extras").select("id, visit_id, quantity, unit_price").in("job_id", some).is("invoice_id", null).order("id").range(f, t))),
    byIds(ids, (some) => all((f, t) => ctx.db.from("invoices").select("id, job_id, subtotal").in("job_id", some).in("kind", ["deposit", "progress"]).neq("status", "void").order("id").range(f, t))),
  ]);
  const visitsOf = grouped(visits, (v) => v.job_id);
  const linesOf = grouped(lines, (l) => l.job_id);
  const extrasOf = grouped(extras, (e) => e.visit_id);
  // A visit with a price of its own (a snow storm billed by its depth), which only this function reads.
  const priced = await byIds(jobs.filter(byVisit).flatMap((j) => (visitsOf.get(j.id) ?? []).map((v) => v.id)), (some) => rows(ctx.db.rpc("visit_prices", { p_visits: some })));
  const own = new Map(priced.map((p) => [p.id, p.price]));
  return jobs.map((j) => {
    const done = (visitsOf.get(j.id) ?? []).map((v) => ({ id: v.id, on: v.scheduled_on ?? (v.completed_at && localDate(new Date(v.completed_at), ctx.timezone)) }));
    // A month's invoice bills that month's visits; the ones since wait for theirs.
    const mine = j.months ? done.filter((v) => v.on && j.months!.some((m) => v.on! >= m.from && v.on! <= m.to)) : done;
    const each = comesTo((linesOf.get(j.id) ?? []).filter((l) => l.discount_billing !== "once"));
    const extra = mine.reduce((sum, v) => sum + comesTo(extrasOf.get(v.id) ?? []), 0);
    const amount = byVisit(j)
      ? mine.reduce((sum, v) => sum + Number(own.get(v.id) ?? each), 0)
      : Number(j.financials?.contract_total ?? 0) * (j.months?.length || 1) - (j.months ? 0 : billed.filter((i) => i.job_id === j.id).reduce((sum, i) => sum + Number(i.subtotal), 0));
    return {
      id: j.id,
      number: j.number,
      title: j.title,
      client: j.client?.display_name ?? null,
      client_has_email: Boolean(j.client?.email),
      why: j.months ? `Due for ${j.months.map((m) => m.month.slice(0, 7)).join(", ")}` : byVisit(j) ? "Finished visits not invoiced" : "The work is finished",
      visits: mine.length,
      oldest_work: mine.flatMap((v) => (v.on ? [v.on] : [])).sort()[0] ?? null,
      amount: Math.max(0, cents(amount + extra)),
      ...((linesOf.get(j.id) ?? []).some((l) => l.discount_billing === "once") && { note: "A one-time promo discount may also come off." }),
    };
  });
}

/** A job's extra work on single visits, each with its visit's day and where it stands (core extraState). */
async function extraWork(ctx: ToolContext, filter: { job_id?: string; visit_id?: string }) {
  let q = ctx.db
    .from("visit_extras")
    .select("id, job_id, visit_id, service_id, name, description, quantity, unit, unit_price, taxable, invoice_id, visit_was_on, added_in_field_at, visit:visits(id, status, scheduled_on, invoice_id), invoice:invoices(number, status)")
    .eq("company_id", ctx.companyId);
  if (filter.visit_id) q = q.eq("visit_id", filter.visit_id);
  if (filter.job_id) q = q.eq("job_id", filter.job_id);
  const { data, error } = await q.order("created_at").limit(500);
  if (error) return null;
  return (data ?? []).map(({ visit, invoice, ...e }) => ({
    ...e,
    visit_date: visit?.scheduled_on ?? e.visit_was_on,
    added_by_crew: Boolean(e.added_in_field_at),
    state: extraStateText(extraState(e, visit), invoice?.number),
  }));
}

/** A job's last 10 visits, newest first: when each was, who went, the crew's notes and how many photos it has, with how many there have been. */
async function lastVisits(ctx: ToolContext, jobId: string, today: string) {
  const { data, error, count } = await ctx.db
    .from("visits")
    .select("id, title, status, scheduled_on, completed_at, completed_by, notes, crew:crews(name), assignees:visit_assignees(user_id)", { count: "exact" })
    .eq("job_id", jobId)
    .or(`status.eq.completed,scheduled_on.lt.${today}`)
    .order("scheduled_on", { ascending: false, nullsFirst: false })
    .order("id")
    .limit(10);
  if (error) throw new Error(friendly(error.message));
  const visits = data ?? [];
  if (!visits.length) return { last_visits: [], past_visits: 0 };
  const [names, photos] = await Promise.all([
    peopleNames(ctx, visits.flatMap((v) => [v.completed_by, ...v.assignees.map((p) => p.user_id)])),
    all((f, t) => ctx.db.from("attachments").select("id, owner_id").eq("owner_type", "visit").in("owner_id", visits.map((v) => v.id)).like("content_type", "image/%").order("id").range(f, t)),
  ]);
  const name = (id: string) => names.get(id) ?? "Former team member";
  return {
    last_visits: visits.map(({ completed_at, completed_by, crew, assignees, ...v }) => ({
      ...v,
      finished: completed_at ? `${localDate(new Date(completed_at), ctx.timezone)} ${localTime(new Date(completed_at), ctx.timezone)}` : null,
      ...(completed_by && { finished_by: name(completed_by) }),
      crew: crew?.name ?? null,
      // Listed by name, or else the crew's own people: who's on it now may not be who was then, so only the crew is said.
      ...(assignees.length > 0 && { people: assignees.map((p) => name(p.user_id)) }),
      photos: photos.filter((p) => p.owner_id === v.id).length,
    })),
    past_visits: count ?? visits.length,
  };
}

/** A job's payment schedule, each payment with when it's due and where it is, as its page has them (JobPaymentSchedule.tsx installmentState). */
async function paymentSchedule(ctx: ToolContext, jobId: string) {
  const payments = await rows(ctx.db.from("job_installments").select("id, position, count, due, due_on, amount, problem, invoice:invoices(id, number, status)").eq("job_id", jobId).order("position"));
  if (!payments.length) return [];
  // Made while several payments had no invoice, the job's final one billed them together.
  const [final] = await rows(ctx.db.from("invoices").select("id, number").eq("job_id", jobId).eq("kind", "standard").neq("status", "void").order("number").limit(1));
  return payments.map((p) => ({
    payment: schedulePaymentName(p.position, p.count),
    due: scheduleDueText({ due: p.due as "date", on: p.due_on, after: null }, (iso) => iso),
    amount: p.amount,
    state:
      p.invoice && p.invoice.status !== "void"
        ? `On invoice #${p.invoice.number} (${p.invoice.status})`
        : p.invoice
          ? `Invoice #${p.invoice.number} was voided`
          : final
            ? `On the final invoice #${final.number}`
            : "Not invoiced yet",
    ...(p.problem && { problem: p.problem }),
  }));
}

/** Price lines for a job, from the price list where they name an item, numbered on from the line numbered `after`. */
async function jobLines(ctx: ToolContext, jobId: string, lines: ReadonlyArray<z.infer<typeof lineInput>>, after = 0) {
  const ids = [...new Set(lines.flatMap((l) => (l.service_id ? [l.service_id] : [])))];
  const services = ids.length ? await rows(ctx.db.from("services").select("id, name, description, unit, unit_price, unit_cost, taxable").in("id", ids).eq("company_id", ctx.companyId)) : [];
  const byId = new Map(services.map((s) => [s.id, s]));
  return lines.map((l, i) => {
    const s = l.service_id ? byId.get(l.service_id) : undefined;
    if (l.service_id && !s) throw new Error(`Line ${i + 1}: that price list item isn't in this company's price list.`);
    if (!s && (!l.name || l.unit_price === undefined)) throw new Error(`Line ${i + 1}: give a service_id from the price list, or a name and unit_price.`);
    return {
      company_id: ctx.companyId,
      job_id: jobId,
      service_id: s?.id ?? null,
      name: l.name ?? s!.name,
      description: l.description !== undefined ? l.description : (s?.description ?? null),
      quantity: l.quantity,
      unit: l.unit ?? s?.unit ?? "ea",
      unit_price: l.unit_price ?? Number(s!.unit_price),
      // What the item costs goes on with it, as when it's added on the job's page, or the job's profit would read too high.
      unit_cost: s?.unit_cost ?? null,
      taxable: l.taxable ?? s?.taxable ?? true,
      sort: after + i + 1,
    };
  });
}

type JobLine = Awaited<ReturnType<typeof jobLines>>[number];
interface LineArgs {
  lines?: ReadonlyArray<z.infer<typeof lineInput>>;
  add_lines?: ReadonlyArray<z.infer<typeof lineInput>>;
  change_lines?: ReadonlyArray<z.infer<typeof lineChange>>;
  remove_line_ids?: readonly string[];
}
type LineFields = Partial<Pick<JobLine, "name" | "description" | "quantity" | "unit" | "unit_price" | "taxable"> & { list_price: number | null; member_priced: boolean }>;
interface LinePlan {
  add: JobLine[];
  /** Each line changed: what it becomes, and what those fields were, to put back. */
  change: Array<{ id: string; to: LineFields; was: LineFields }>;
  /** The lines that come off: these, or every one that isn't new (a promo code's discount stays). */
  remove: string[] | "the rest";
}

/** What update_job is asked to do to a job's lines, worked out and checked against the price list and the lines it has. Nothing is written yet. */
async function planLines(ctx: ToolContext, jobId: string, a: LineArgs): Promise<LinePlan | null> {
  const edits = Boolean(a.add_lines?.length || a.change_lines?.length || a.remove_line_ids?.length);
  if (a.lines && edits) throw new Error("Give lines (the whole list, replacing what's there) or add_lines, change_lines and remove_line_ids (only those lines), not both.");
  if (a.lines) return { add: await jobLines(ctx, jobId, a.lines), change: [], remove: "the rest" };
  if (!edits) return null;
  const have = await rows(ctx.db.from("job_line_items").select("id, name, description, quantity, unit, unit_price, taxable, sort, list_price, member_priced, discount_key").eq("job_id", jobId).eq("company_id", ctx.companyId));
  const byId = new Map(have.map((l) => [l.id, l]));
  const named = [...(a.change_lines ?? []).map((l) => l.line_id), ...(a.remove_line_ids ?? [])];
  if (new Set(named).size < named.length) throw new Error("Name each line once: a line is changed or removed, not both, and all its changes go together.");
  const missing = named.filter((id) => !byId.has(id));
  if (missing.length) throw new Error(`${missing.join(", ")}: not a line on this job (or your role doesn't see prices). get_job gives its lines with their ids.`);
  const change = (a.change_lines ?? []).map(({ line_id, ...given }) => {
    const line = byId.get(line_id)!;
    // Its amount is the code's, and the database keeps it money off.
    if (line.discount_key) throw new Error(`"${line.name}" is a promo code's discount, so it can't be changed. To drop the discount, remove the line.`);
    const to: LineFields = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined));
    if (!Object.keys(to).length) throw new Error(`Say what to change on "${line.name}".`);
    // Back at its regular price or over it, a line sold for less (a member's price) isn't anymore, as on the job's page.
    if (to.unit_price !== undefined && line.list_price !== null && to.unit_price >= Number(line.list_price)) Object.assign(to, { list_price: null, member_priced: false });
    return { id: line_id, to, was: Object.fromEntries(Object.keys(to).map((key) => [key, line[key as keyof typeof line]])) as LineFields };
  });
  const last = have.reduce((top, l) => Math.max(top, Number(l.sort)), 0);
  return { add: await jobLines(ctx, jobId, a.add_lines ?? [], last), change, remove: [...(a.remove_line_ids ?? [])] };
}

/**
 * Writes what planLines worked out: the changes, then the new lines in one write, and what comes off
 * last, in one more. A step that fails puts back the ones before it, so a job is never left without
 * its lines, or billing some of them twice.
 */
async function saveLines(ctx: ToolContext, jobId: string, plan: LinePlan) {
  const table = () => ctx.db.from("job_line_items");
  const back: Array<() => PromiseLike<{ error: { message: string } | null }>> = [];
  try {
    for (const { id, to, was } of plan.change) {
      await changed(table().update(to).eq("id", id).eq("job_id", jobId).select("id"), "That line");
      back.push(() => table().update(was).eq("id", id).eq("job_id", jobId));
    }
    const added = plan.add.length ? (await changed(table().insert(plan.add).select("id"), "The new lines")).map((l) => l.id) : [];
    if (added.length) back.push(() => table().delete().eq("job_id", jobId).in("id", added));
    if (plan.remove === "the rest") {
      // A promo code's discount stays as it is: put back as a plain line, it would come off every visit again.
      const old = table().delete().eq("job_id", jobId).is("discount_key", null);
      await rows((added.length ? old.not("id", "in", `(${added.join(",")})`) : old).select("id"));
    } else if (plan.remove.length) await rows(table().delete().eq("job_id", jobId).in("id", plan.remove).select("id"));
  } catch (error) {
    let stuck = false;
    for (const undo of back) if ((await undo()).error) stuck = true;
    throw new Error(
      `${error instanceof Error ? error.message : "That didn't work."} ${stuck ? "Part of the change to the job's lines was saved and couldn't be taken back: check them with get_job and put them right before the job is invoiced." : "The job's lines are as they were."}`,
    );
  }
}

/** The client's property: the one given, or their only one. */
async function propertyFor(ctx: ToolContext, clientId: string, propertyId?: string | null): Promise<string | null> {
  if (propertyId) return propertyId;
  const props = await rows(ctx.db.from("properties").select("id").eq("client_id", clientId).eq("company_id", ctx.companyId).limit(2));
  return props.length === 1 ? props[0].id : null;
}

/** After a recurring job is saved: its upcoming visits, when this assistant may change the schedule and the person's role schedules the whole team. */
async function scheduleJob(ctx: ToolContext, jobId: string, upcoming = false): Promise<{ visits_created: number; visits_changed?: number; note?: string }> {
  if (!areaAllows(ctx, "schedule")) return { visits_created: 0, note: "Its visits weren't scheduled: this assistant can't change the schedule. Allow Schedule in Settings → AI assistants, then save the job again." };
  try {
    const { generateVisits } = await visitService();
    const result = await generateVisits(scopeOf(ctx), ctx.env, jobId, upcoming);
    return { visits_created: result.created, ...(upcoming && { visits_changed: result.updated }) };
  } catch (error) {
    return { visits_created: 0, note: `Its visits weren't scheduled: ${error instanceof Error ? error.message : "it didn't work"}` };
  }
}

/** What update_job and update_jobs (manyJobs.ts) both write, the same way: a job's usual crew and time, its season and its pause. */
export const workPatch = (a: { crew_id?: string | null; start_time?: string | null; season_months?: number[] | null; paused?: boolean; resume_on?: string | null }) => ({
  ...(a.season_months !== undefined && { active_months: a.season_months?.length ? a.season_months : null }),
  ...(a.start_time !== undefined && { visit_start_time: a.start_time }),
  ...(a.crew_id !== undefined && { default_crew_id: a.crew_id }),
  // When it was paused is the database's own time (20261105000500_job_pause.sql).
  ...(a.paused !== undefined && { paused_at: a.paused ? new Date().toISOString() : null }),
  ...(a.resume_on !== undefined && { resume_on: a.resume_on }),
});

const jobFields = {
  title: z.string().trim().min(1).max(200),
  instructions: z.string().trim().max(5000).nullable().optional().describe("Notes for the crew on every visit. Plain text shown with light formatting: start a line with \"- \" for a list item or \"# \" for a heading, and **bold** what matters. Short lines, not one long paragraph."),
  repeat: repeatInput.optional().describe("Makes it a recurring job: how often it repeats."),
  first_date: date.optional().describe("A recurring job's first visit date (default today)."),
  ends_on: date.nullable().optional().describe("Last date it repeats; leave out to keep going."),
  season_months: z.array(z.number().int().min(1).max(12)).max(12).nullable().optional().describe("Only these months, e.g. [4,5,6,7,8,9,10] for April to October."),
  start_time: time.nullable().optional().describe("Each visit's start time, in the company's time zone; leave out for anytime visits."),
  duration_min: z.number().int().min(1).max(1440).optional().describe("How long each visit takes (default 60)."),
  crew_id: z.uuid().nullable().optional().describe("The crew it's usually done by (list_crews)."),
  billing_mode: z.enum(["per_visit", "on_completion", "progress"]).optional().describe("A one-off job: on_completion (the default) or progress. A recurring job is per_visit unless pricing and invoice_schedule say otherwise."),
  pricing: z.enum(["per_visit", "fixed"]).optional().describe("A recurring job: how it's priced. per_visit, or fixed: its lines are the price of each invoice, however many visits."),
  invoice_schedule: z
    .enum(["after_visit", "monthly", "as_needed"])
    .optional()
    .describe("A recurring job: when it's invoiced. after_visit; monthly (on invoice_day the office is reminded to invoice the month, and a fixed-price plan on autopay is charged); as_needed (no reminders). A fixed price is monthly or as_needed."),
  invoice_day: z.number().int().min(1).max(28).nullable().optional().describe("For monthly: the day of the month it's invoiced, 1 to 28; null for the last day of the month (the default)."),
  lines: z.array(lineInput).max(50).optional().describe("What it includes, with prices: price list items or custom lines."),
  ...customFieldsArg,
};

/** A recurring job's visits are made this far ahead (the same year the nightly task keeps). */
const VISIT_DATES_AHEAD = VISIT_HORIZON_DAYS;

export const jobTools = {
  list_jobs: tool({
    description:
      "Jobs, newest first, with client, property, how they repeat, their usual crew and job_state (an active job's late, today, upcoming or unscheduled, from its visits, paused while a recurring job is paused, or requires_invoicing while a monthly job's month waits for its invoice; another job's status), and how it's billed. Filter by status (default active, which includes paused jobs) or one of those states, kind, client, crew and words. ready_to_invoice is the Invoices page's list: what's done and not billed, with what each would bill.",
    input: z.object({
      status: z.enum(["all", "active", "late", "today", "upcoming", "unscheduled", "paused", "requires_invoicing", "ready_to_invoice", "completed", "archived"]).default("active"),
      kind: z.enum(["all", "one_off", "recurring"]).default("all"),
      client_id: z.uuid().optional(),
      crew_id: z.uuid().optional(),
      query: z.string().trim().min(1).max(100).optional().describe("Its number, or words in its title, client or street."),
      limit: z.number().int().min(1).max(200).default(50),
      offset: z.number().int().min(0).default(0),
      ...companyArg,
    }),
    run: async (ctx, a) => {
      if (a.status === "ready_to_invoice") {
        requireRole(ctx, OFFICE, "invoices");
        const { jobs, charged } = await readyJobs(ctx);
        const found = jobs.filter((j) => (a.kind === "all" || j.kind === a.kind) && (!a.client_id || j.client_id === a.client_id) && (!a.crew_id || j.default_crew_id === a.crew_id) && (!a.query || jobMatches(a.query, j)));
        const ready = await readyToInvoice(ctx, found);
        const next = a.offset + a.limit;
        return {
          total: ready.length,
          amount_total: cents(ready.reduce((sum, j) => sum + j.amount, 0)),
          jobs: ready.slice(a.offset, next),
          next_offset: next < ready.length ? next : null,
          amounts: "Before tax, with deposits and progress payments already billed taken off. A job with a payment schedule may bill one payment at a time.",
          ...(charged > 0 && { left_out: `${charged} more ${charged === 1 ? "is" : "are"} billed and charged by autopay.` }),
        };
      }
      const narrowed = <Q extends { eq: (column: string, value: string) => Q }>(q: Q): Q => {
        // job_state is the status for any job that isn't active, so every filter but active can use it.
        if (a.status === "active") q = q.eq("status", "active");
        else if (a.status !== "all") q = q.eq("job_state", a.status);
        if (a.kind !== "all") q = q.eq("kind", a.kind);
        if (a.client_id) q = q.eq("client_id", a.client_id);
        if (a.crew_id) q = q.eq("default_crew_id", a.crew_id);
        return q;
      };
      // Words are looked for here, over every job the other filters leave, so an address is found however it's written and the total is the true one.
      let found: string[] | null = null;
      if (a.query) {
        const looked = await all((f, t) =>
          narrowed(ctx.db.from("jobs").select("id, number, title, client:clients(display_name, company_name), property:properties(line1, city)").eq("company_id", ctx.companyId)).order("created_at", { ascending: false }).order("id").range(f, t),
        );
        found = looked.filter((j) => jobMatches(a.query!, j as Findable)).map((j) => j.id);
        if (!found.length && a.status !== "all") return { total: 0, jobs: [], next_offset: null, note: `None with status ${a.status}. status "all" looks at finished and archived jobs too.` };
      }
      const q = narrowed(
        ctx.db
          .from("jobs")
          .select("id, number, title, kind, status, job_state, recurrence_rule, starts_on, ends_on, active_months, paused_at, resume_on, visit_start_time, visit_duration_min, billing_mode, pricing, invoice_schedule, invoice_day, client:clients(id, display_name), property:properties(id, line1, city), crew:crews(id, name)", { count: "exact" })
          .eq("company_id", ctx.companyId),
      );
      // The id settles ties (jobs imported together were made at one moment), so no page repeats a job or skips one.
      const { data, error, count } = await (found ? q.in("id", found.slice(a.offset, a.offset + a.limit)) : q)
        .order("created_at", { ascending: false })
        .order("id")
        .range(found ? 0 : a.offset, (found ? 0 : a.offset) + a.limit - 1);
      if (error) throw new Error(friendly(error.message));
      // A late job is late by its oldest visit still to do.
      const today = localDate(new Date(), ctx.timezone);
      const late = await byIds((data ?? []).filter((j) => j.job_state === "late").map((j) => j.id), (some) =>
        all((f, t) => ctx.db.from("visits").select("id, job_id, scheduled_on").in("job_id", some).not("status", "in", "(completed,cancelled)").lt("scheduled_on", today).order("scheduled_on").order("id").range(f, t)),
      );
      const lateSince = new Map<string, string>();
      for (const v of late) if (!lateSince.has(v.job_id!)) lateSince.set(v.job_id!, v.scheduled_on!);
      const jobs = (data ?? []).map((j) => ({ ...j, repeats: j.recurrence_rule ? describeRule(j.recurrence_rule) : null, billing: billingText(j), ...(lateSince.has(j.id) && { late_since: lateSince.get(j.id) }) }));
      const total = found ? found.length : (count ?? jobs.length);
      const next = a.offset + jobs.length;
      return { total, jobs, next_offset: (found || count !== null) && jobs.length > 0 && next < total ? next : null };
    },
  }),
  get_job: tool({
    description: "A job in full: client, property, how it repeats, job_state (as in list_jobs) and when a paused one resumes (resume_on), its custom_fields (by key, list_custom_fields), its lines with their ids and prices (if your role sees them), its next visits and its last 10 (notes, who went, how many photos), PO and permit numbers, warranty, retainage, change orders and payment schedule.",
    input: z.object({ job_id: z.uuid(), ...companyArg }),
    run: async (ctx, a) => {
      const job = await one(
        ctx.db
          .from("jobs")
          .select("id, number, title, kind, status, job_state, instructions, recurrence_rule, starts_on, ends_on, active_months, paused_at, resume_on, visit_start_time, visit_duration_min, billing_mode, pricing, invoice_schedule, invoice_day, default_crew_id, custom_fields, po_number, permit_number, warranty_until, retainage_pct, autopay, client:clients(id, display_name), property:properties(id, line1, city, region, postal_code)")
          .eq("id", a.job_id)
          .eq("company_id", ctx.companyId)
          .maybeSingle(),
        "That job",
      );
      const today = localDate(new Date(), ctx.timezone);
      // As the job's page shows each: prices to whoever sells, change orders to those with Quotes and sales, payments and autopay to those with Invoices.
      const sees = { prices: roleAllows(ctx, SALES), changeOrders: roleAllows(ctx, SALES, "sales"), invoices: roleAllows(ctx, OFFICE, "invoices") };
      const [lines, visits, last, due, changeOrders, payments] = await Promise.all([
        // Without prices, the work itself, as the page's scope of work has it for a crew.
        sees.prices
          ? rows<Record<string, unknown>>(ctx.db.from("job_line_items").select("id, service_id, name, description, quantity, unit, unit_price, taxable").eq("job_id", a.job_id).order("sort"))
          : rows(ctx.db.rpc("job_scope", { p_job: a.job_id }, { get: true })).then((work) => work.map(({ name, description, quantity, unit }) => ({ name, description, quantity, unit }))),
        rows(ctx.db.from("visits").select("id, title, status, scheduled_on, starts_at, ends_at, crew_id").eq("job_id", a.job_id).gte("scheduled_on", today).order("scheduled_on").limit(10)),
        lastVisits(ctx, a.job_id, today),
        // The months a monthly job still has to invoice (only for a role that sees invoices).
        ctx.db.from("due_invoices").select("month, period_start, period_end").eq("job_id", a.job_id).order("month"),
        sees.changeOrders ? rows(ctx.db.from("quotes").select("id, number, title, status, total").eq("change_order_for", a.job_id).order("created_at").order("id")) : [],
        sees.invoices ? paymentSchedule(ctx, a.job_id) : [],
      ]);
      const { autopay, ...facts } = job;
      const hidden = [!sees.prices && "prices and extra work", !sees.changeOrders && "change orders", !sees.invoices && "the payment schedule or autopay"].filter(Boolean);
      return {
        job: { ...facts, ...(sees.invoices && { autopay }), repeats: job.recurrence_rule ? describeRule(job.recurrence_rule) : null, billing: billingText(job), months_to_invoice: due.data ?? [] },
        lines,
        // Extra work on single visits of a repeating job: billed once with its visit, never part of the job's price.
        ...(job.kind === "recurring" && sees.prices && { extra_work: (await extraWork(ctx, { job_id: a.job_id })) ?? [] }),
        // An approved change order is made into the job's lines, and reads as approved on its page.
        ...(changeOrders.length > 0 && { change_orders: changeOrders.map((q) => ({ ...q, status: q.status === "converted" ? "approved" : q.status })) }),
        ...(payments.length > 0 && { payment_schedule: payments }),
        next_visits: visits,
        ...last,
        ...(hidden.length > 0 && { not_shown: `Your role doesn't see this about the job: ${hidden.join(", ")}.` }),
      };
    },
  }),
  list_extra_work: tool({
    description:
      "Extra work on single visits of a repeating job (mulch, an aeration, a storm cleanup): what, how many, its price, the visit's date, whether the crew added it on site, and where it stands (billed when the visit is done, ready to invoice, on an invoice, or not billed because its visit was cancelled or removed). It's billed once, on the invoice that bills its visit, and doesn't change the job's price. Give a job or one visit. Only for a role that sees prices.",
    input: z.object({ job_id: z.uuid().optional(), visit_id: z.uuid().optional(), ...companyArg }),
    run: async (ctx, a) => {
      if (!a.job_id && !a.visit_id) throw new Error("Give a job_id or a visit_id.");
      const extras = await extraWork(ctx, a);
      if (!extras) throw new Error("Your role doesn't see prices.");
      return { extra_work: extras };
    },
  }),
  add_extra_work: tool({
    description:
      "Put extra work on one visit of a repeating job: an item from the price list (service_id) or a typed line (name and unit_price), and how many. It's billed once, on the invoice that bills that visit, once the visit is done, and doesn't change the job's price or repeat on other visits. On an autopay job its invoice waits for the office's OK before the card is charged. Not on a one-off job (add a line with update_job), a cancelled visit, or a visit already on an invoice. To move one to another visit of the same job, give extra_id and the new visit_id. It's a price, so it needs the Prices area.",
    input: z.object({
      visit_id: z.uuid().describe("The visit it's done on (get_job's next_visits, or get_schedule)."),
      extra_id: z.uuid().optional().describe("An extra already there, to move it to this visit instead of adding one."),
      service_id: z.uuid().optional().describe("A price list item (list_services): its name, unit, price and tax come with it."),
      name: z.string().trim().min(1).max(200).optional().describe("For work that isn't on the price list."),
      description: z.string().trim().max(2000).nullable().optional(),
      quantity: z.number().gt(0).max(100000).default(1),
      unit_price: z.number().min(0).max(1e7).optional().describe("Overrides the price list's price."),
      unit: z.string().trim().min(1).max(20).optional(),
      taxable: z.boolean().optional(),
      ...companyArg,
    }),
    area: "prices",
    run: async (ctx, a) => {
      if (a.extra_id) {
        await changed(ctx.db.from("visit_extras").update({ visit_id: a.visit_id }).eq("id", a.extra_id).eq("company_id", ctx.companyId).select("id"), "That extra work");
        return { moved: true, extra_work: await extraWork(ctx, { visit_id: a.visit_id }) };
      }
      const visit = await one(ctx.db.from("visits").select("id, job_id").eq("id", a.visit_id).eq("company_id", ctx.companyId).maybeSingle(), "That visit");
      if (!visit.job_id) throw new Error("Extra work goes on a visit for a job.");
      const [line] = await jobLines(ctx, visit.job_id, [a]);
      const { sort: _sort, unit_cost: _cost, ...row } = line!;
      const added = await one(ctx.db.from("visit_extras").insert({ ...row, visit_id: a.visit_id }).select("id").single(), "That visit");
      return { added: true, id: added.id, extra_work: await extraWork(ctx, { visit_id: a.visit_id }) };
    },
  }),
  delete_extra_work: tool({
    description: "Remove extra work from a visit. Not once it's on an invoice: change the invoice instead (edit_invoice_lines), or void it.",
    input: z.object({ extra_id: z.uuid(), ...companyArg }),
    area: "prices",
    destructive: true,
    run: async (ctx, a) => {
      await changed(ctx.db.from("visit_extras").delete().eq("id", a.extra_id).eq("company_id", ctx.companyId).select("id"), "That extra work");
      return { deleted: true };
    },
  }),
  preview_price_change: tool({
    description:
      "What changing prices across repeating jobs would do, with nothing changed: each active repeating job it reaches, each line's old and new price, the job's old and new price for a visit (or a month, for a fixed price), totals, and for jobs on autopay whether the new price is over the company's autopay limit (those charges would wait for the office's OK; clients aren't asked to agree again). Lines at $0, discounts, one-off jobs and extra work on single visits are never changed. Always show the person this before change_prices. For owners, admins and the office with Quotes and sales.",
    input: z.object({ ...priceChangeInput, limit: z.number().int().min(1).max(500).default(100).describe("How many jobs to list; the totals count them all."), ...companyArg }),
    run: async (ctx, a) => {
      const preview = await previewPrices(ctx, priceChangeOfArgs(a));
      return { ...preview, jobs: preview.jobs.slice(0, a.limit), jobs_not_listed: Math.max(0, preview.jobs.length - a.limit) };
    },
  }),
  change_prices: tool({
    description:
      "Change prices across repeating jobs, exactly as preview_price_change showed. Give the same change, and expect: the jobs, lines and new_price from that preview's totals. If the preview would come out differently now, nothing is changed and you're told to preview again. It changes the jobs' lines from now on: invoices already made keep their prices, and nothing is sent to clients. Each job's activity records its old and new prices. It can be undone with undo_price_change until one of the jobs is invoiced. Only after the person has seen the preview and said yes.",
    input: z.object({
      ...priceChangeInput,
      expect: z.object({ jobs: z.number().int().min(1), lines: z.number().int().min(1), new_price: z.number() }).describe("The totals of the preview the person agreed to: jobs, lines and new_price."),
      ...companyArg,
    }),
    area: "prices",
    run: async (ctx, a) => {
      const change = priceChangeOfArgs(a);
      const preview = await previewPrices(ctx, change);
      const totals = priceChangeTotals(preview.jobs);
      if (totals.jobs !== a.expect.jobs || totals.lines !== a.expect.lines || Math.abs(totals.new_price - a.expect.new_price) > 0.005) {
        throw new Error(`That isn't what the change would do now (${totals.jobs} jobs, ${totals.lines} lines, new prices come to ${totals.new_price.toFixed(2)}). Preview it again and show the person before changing anything.`);
      }
      // A group of whole jobs a call, each one transaction, all under one id so the change is one to undo.
      const id = crypto.randomUUID();
      let jobs = 0;
      for (const group of priceChangeGroups(preview.jobs)) {
        const { error } = await ctx.db.rpc("apply_price_change", { p_company: ctx.companyId, p_id: id, p_change: change as never, p_lines: group.lines as never });
        if (error) throw new Error(jobs ? `Prices changed on ${jobs} of ${totals.jobs} jobs. The rest weren't changed: ${friendly(error.message)}` : friendly(error.message));
        jobs += group.jobs;
      }
      return { changed: true, price_change_id: id, summary: preview.summary, jobs, lines: totals.lines, old_price: totals.old_price, new_price: totals.new_price };
    },
  }),
  undo_price_change: tool({
    description:
      "Undo a whole price change (change_prices, or Change prices on the Jobs page): every line it changed goes back to its old price, except lines someone has changed since. Refused once an invoice has been made for one of its jobs since. Without price_change_id it lists the latest changes, with which can still be undone.",
    input: z.object({ price_change_id: z.uuid().optional(), ...companyArg }),
    area: "prices",
    run: async (ctx, a) => {
      if (!a.price_change_id) {
        const { data, error } = await ctx.db.rpc("price_change_history", { p_company: ctx.companyId });
        if (error) throw new Error(friendly(error.message));
        return { price_changes: data };
      }
      const { data, error } = await ctx.db.rpc("undo_price_change", { p_company: ctx.companyId, p_id: a.price_change_id });
      if (error) throw new Error(friendly(error.message));
      return { undone: true, ...(data as { restored: number; left: number }) };
    },
  }),
  create_job: tool({
    description:
      "Make a job for a client: one-off work, or a recurring service (give repeat). Its lines come from the price list or are custom. A recurring job's visits for the next year are scheduled right away (needs the Schedule area); a one-off job's visit can be scheduled with visit. Lines and billing are prices: they need the Prices area too. A lead becomes an active client.",
    input: z.object({
      client_id: z.uuid(),
      property_id: z.uuid().optional().describe("Default: the client's only property."),
      ...jobFields,
      visit: z
        .object({ date, start_time: time.optional(), duration_min: z.number().int().min(1).max(1440).optional(), crew_id: z.uuid().optional() })
        .optional()
        .describe("For a one-off job: schedule its visit."),
      ...companyArg,
    }),
    area: "jobs",
    run: (ctx, a) => createJob(ctx, a),
  }),
  update_job: tool({
    description:
      "Change a job: its title, instructions, crew, visit time and length, billing (a recurring job's pricing and invoice_schedule), how it repeats, first or last date, season, PO and permit numbers, warranty, retainage, custom fields, or its lines (add_lines, change_lines and remove_line_ids touch only those lines; lines replaces them all, apart from a promo code's discount, and loses a typed line's cost). Set ends_on (or repeat.times) to stop a recurring job, status archived to put it away: archiving or closing (completed) a recurring job takes the upcoming visits its schedule made off the schedule, unless work is logged on them, and setting it active again makes them again. A one-off job moves to requires_invoicing by itself when its last visit is finished. paused pauses a recurring job (a vacation, the off season) until resume_on, or until paused is set false: its upcoming visits that haven't started come off, and no new visits, monthly invoices or plan charges are made while it's paused; resuming makes its visits again from today. Work you mark done (requires_invoicing) on a job charged automatically (autopay) waits for the office to approve its charge. A recurring job's new visits follow the change; the ones already on the schedule change too (title, crew, time) only with upcoming_visits, so ask the person whether they want that. Lines, billing and retainage are prices: they need the Prices area too.",
    input: z.object({
      job_id: z.uuid(),
      ...jobFields,
      title: z.string().trim().min(1).max(200).optional(),
      add_to_instructions: z.string().trim().min(1).max(5000).optional().describe("Notes to add under the instructions already there, which stay. instructions replaces them all."),
      add_lines: z.array(lineInput).max(50).optional().describe("Lines to add after the ones it has."),
      change_lines: z.array(lineChange).max(50).optional().describe("Lines to change, by line_id: only what's given changes."),
      remove_line_ids: z.array(z.uuid()).max(50).optional().describe("Lines to take off."),
      status: z.enum(["active", "requires_invoicing", "completed", "archived"]).optional(),
      upcoming_visits: z.boolean().optional().describe("A recurring job: also give the visits already on the schedule the new title, crew and time. Done or started visits stay as they were."),
      paused: z.boolean().optional().describe("A recurring job: true pauses it, false resumes it."),
      resume_on: date.nullable().optional().describe("With paused true (or for a job already paused): the day it resumes by itself; null until it's resumed."),
      purchase_order: z.string().trim().max(60).nullable().optional().describe("The client's PO number."),
      permit_number: z.string().trim().max(60).nullable().optional(),
      warranty_until: date.nullable().optional().describe("The last day of its warranty."),
      retainage_percent: z.number().min(0).max(100).optional().describe("Held back from each of its invoices."),
      ...companyArg,
    }),
    area: "jobs",
    run: async (ctx, a) => {
      requirePrices(ctx, { ...a, lines: a.lines ?? [a.add_lines, a.change_lines, a.remove_line_ids].find((l) => l?.length) }, true);
      // From outside, only an assistant with full access takes lines off: the database refuses the rest
      // (hooks.before_request), which has to be known before the new lines go on.
      if ((a.lines || a.remove_line_ids?.length) && !ctx.chatFiles && ctx.access && !mayChange(ctx.access, "prices", true)) {
        throw new Error(`${assistantRefusal("prices", true, ctx.access)} That includes taking lines off a job, so nothing was saved. add_lines and change_lines still work.`);
      }
      if (a.instructions !== undefined && a.add_to_instructions) throw new Error("Give instructions (the whole text) or add_to_instructions (only what's added), not both.");
      const job = await one(ctx.db.from("jobs").select("id, kind, starts_on, recurrence_rule, instructions, updated_at").eq("id", a.job_id).eq("company_id", ctx.companyId).maybeSingle(), "That job");
      const recurring = a.repeat ? true : job.kind === "recurring";
      if ((a.paused || a.resume_on) && !recurring) throw new Error("Only a recurring job can be paused.");
      const first = a.first_date ?? job.starts_on ?? localDate(new Date(), ctx.timezone);
      const instructions = a.add_to_instructions ? [job.instructions?.trimEnd(), a.add_to_instructions].filter(Boolean).join("\n") : a.instructions;
      if (a.add_to_instructions && instructions!.length > 5000) throw new Error("With that added, the instructions would be over 5,000 characters. Shorten them: send the whole text as instructions.");
      // The lines are worked out and checked before anything is saved.
      const plan = await planLines(ctx, a.job_id, a);
      const patch = {
        ...(a.title !== undefined && { title: a.title }),
        ...(instructions !== undefined && { instructions: instructions || null }),
        ...(a.repeat && { kind: "recurring" as const, recurrence_rule: repeatRule(a.repeat, first), starts_on: first }),
        ...(a.first_date !== undefined && recurring && { starts_on: a.first_date }),
        ...(a.ends_on !== undefined && { ends_on: a.ends_on }),
        ...(a.duration_min !== undefined && { visit_duration_min: a.duration_min }),
        ...workPatch(a),
        ...(a.billing_mode !== undefined && { billing_mode: a.billing_mode }),
        // The database keeps billing_mode in step with these (20261104000800_recurring_billing.sql).
        ...(a.pricing !== undefined && { pricing: a.pricing }),
        ...(a.invoice_schedule !== undefined && { invoice_schedule: a.invoice_schedule }),
        ...(a.invoice_day !== undefined && { invoice_day: a.invoice_day }),
        ...(a.status !== undefined && { status: a.status }),
        ...(a.purchase_order !== undefined && { po_number: a.purchase_order || null }),
        ...(a.permit_number !== undefined && { permit_number: a.permit_number || null }),
        ...(a.warranty_until !== undefined && { warranty_until: a.warranty_until }),
        ...(a.retainage_percent !== undefined && { retainage_pct: a.retainage_percent }),
        ...(await customFieldsPatch(ctx, "job", { id: a.job_id }, a.custom_fields)),
      };
      if (Object.keys(patch).length) {
        const save = ctx.db.from("jobs").update(patch).eq("id", a.job_id).eq("company_id", ctx.companyId);
        // Added under what was read, so not over what someone wrote there since.
        const saved = await rows((a.add_to_instructions ? save.eq("updated_at", job.updated_at) : save).select("id"));
        if (!saved.length) throw new Error(a.add_to_instructions ? "Someone changed this job just now (or you can't change it), so nothing was saved. Try again." : "That job not found (or you can't change it).");
      }
      const reschedules = recurring && ["recurrence_rule", "starts_on", "ends_on", "active_months", "visit_start_time", "visit_duration_min", "default_crew_id", "status", "paused_at", "resume_on"].some((k) => k in patch);
      const scheduled = reschedules || (recurring && a.upcoming_visits) ? await scheduleJob(ctx, a.job_id, a.upcoming_visits) : {};
      if (plan) {
        try {
          await saveLines(ctx, a.job_id, plan);
        } catch (error) {
          throw new Error(`${(error as Error).message}${Object.keys(patch).length ? " The rest of what you changed on the job was saved." : ""}`);
        }
      }
      return {
        saved: true,
        ...scheduled,
        ...(plan && !a.lines && { lines: await rows(ctx.db.from("job_line_items").select("id, name, quantity, unit, unit_price, taxable").eq("job_id", a.job_id).order("sort")) }),
      };
    },
  }),
  delete_job: tool({
    description: "Delete a job with its visits and lines. A job that's been invoiced can't be: archive it with update_job instead.",
    input: z.object({ job_id: z.uuid(), ...companyArg }),
    area: "jobs",
    destructive: true,
    run: async (ctx, a) => {
      await changed(ctx.db.from("jobs").delete().eq("id", a.job_id).eq("company_id", ctx.companyId).select("id"), "That job");
      return { deleted: true };
    },
  }),
  import_schedule: tool({
    description:
      "Bring a schedule in from another system, up to 500 items: repeating series (recurring jobs), one-time jobs with their visit, and tasks or events with no client. Each is placed by client_id or property_id, or found by the address (a property's street) or the client's name. Run it with mode \"preview\" first: it says where each item goes and what it can't place, without changing anything. Then the same items with mode \"commit\". Items already here (same client, title and schedule) are skipped, so running it again adds nothing twice. Recurring jobs get their visits for the next year. Items with a price or service_id are prices: committing them needs the Prices area too.",
    input: z.object({
      mode: z.enum(["preview", "commit"]),
      items: z
        .array(
          z.object({
            ref: z.string().max(100).optional().describe("Your own label for the item, echoed back."),
            kind: z.enum(["recurring", "one_off", "task", "event"]).optional().describe("Default recurring when repeat is given, otherwise one_off."),
            title: z.string().trim().min(1).max(200),
            client_id: z.uuid().optional(),
            property_id: z.uuid().optional(),
            client_name: z.string().trim().max(200).optional(),
            address: z.object({ line1: z.string().trim().min(1).max(200), city: z.string().trim().max(100).optional() }).optional(),
            first_date: date.describe("The (first) visit's date."),
            start_time: time.optional(),
            duration_min: z.number().int().min(1).max(1440).optional(),
            repeat: repeatInput.optional(),
            ends_on: date.optional(),
            season_months: z.array(z.number().int().min(1).max(12)).max(12).optional(),
            crew_id: z.uuid().optional(),
            notes: z.string().trim().max(5000).optional(),
            price: z.number().min(0).max(1e7).optional().describe("The price per visit (recurring) or for the job (one-off), as a line named after the title."),
            service_id: z.uuid().optional().describe("Or a price list item for its line."),
          }),
        )
        .min(1)
        .max(500),
      ...companyArg,
    }),
    area: "jobs",
    run: async (ctx, a) => {
      // Every client and property, to place the items by address or name.
      const clients: Array<{ id: string; display_name: string; company_name: string | null }> = [];
      const properties: Array<{ id: string; client_id: string; line1: string; city: string | null }> = [];
      for (let from = 0; ; from += 1000) {
        const page = await rows(ctx.db.from("clients").select("id, display_name, company_name").eq("company_id", ctx.companyId).order("id").range(from, from + 999));
        clients.push(...page);
        if (page.length < 1000) break;
      }
      for (let from = 0; ; from += 1000) {
        const page = await rows(ctx.db.from("properties").select("id, client_id, line1, city").eq("company_id", ctx.companyId).order("id").range(from, from + 999));
        properties.push(...page);
        if (page.length < 1000) break;
      }
      const propertyById = new Map(properties.map((p) => [p.id, p]));
      const plan = a.items.map((item, index) => {
        const kind = item.kind ?? (item.repeat ? "recurring" : "one_off");
        let rule: string | null = null;
        let problem: string | null = null;
        if (kind === "recurring") {
          try {
            rule = repeatRule(item.repeat ?? {}, item.first_date);
          } catch (error) {
            problem = `Repeat: ${error instanceof Error ? error.message : "it isn't a schedule jobs can use"}`;
          }
        }
        let clientId = item.client_id ?? null;
        let propertyId = item.property_id ?? null;
        let foundBy: string | null = clientId || propertyId ? "id" : null;
        if (propertyId && !clientId) clientId = propertyById.get(propertyId)?.client_id ?? null;
        if (!clientId && item.address) {
          const hits = properties.filter((p) => sameStreet(p.line1, item.address!.line1) && (!item.address!.city || !p.city || normalizeKey(p.city) === normalizeKey(item.address!.city)));
          if (hits.length === 1) [clientId, propertyId, foundBy] = [hits[0].client_id, hits[0].id, "address"];
          else if (hits.length > 1) problem ??= `More than one property at ${item.address.line1}: give the client_id or property_id.`;
        }
        if (!clientId && item.client_name) {
          const hits = clients.filter((c) => normalizeKey(c.display_name) === normalizeKey(item.client_name!) || (c.company_name && normalizeKey(c.company_name) === normalizeKey(item.client_name!)));
          if (hits.length === 1) [clientId, foundBy] = [hits[0].id, "name"];
          else if (hits.length > 1) problem ??= `More than one client named ${item.client_name}: give the client_id.`;
        }
        if (clientId && !propertyId) {
          const theirs = properties.filter((p) => p.client_id === clientId);
          const atAddress = item.address ? theirs.filter((p) => sameStreet(p.line1, item.address!.line1)) : [];
          propertyId = atAddress[0]?.id ?? (theirs.length === 1 ? theirs[0].id : null);
        }
        if (!clientId && kind !== "task" && kind !== "event") problem ??= "No client found by that address or name. Add the client first (create_client or import_clients), or give the client_id.";
        return { index, item, kind, rule, clientId, propertyId, foundBy, problem };
      });

      // Already here: a job for the same client with the same title and schedule, or a task with the same title and time.
      const clientIds = [...new Set(plan.flatMap((p) => (p.clientId ? [p.clientId] : [])))];
      const existingJobs: Array<{ id: string; client_id: string; title: string; recurrence_rule: string | null; starts_on: string | null }> = [];
      for (let i = 0; i < clientIds.length; i += 200) {
        existingJobs.push(...(await rows(ctx.db.from("jobs").select("id, client_id, title, recurrence_rule, starts_on").in("client_id", clientIds.slice(i, i + 200)))));
      }
      const firstDates = [...new Set(a.items.map((i) => i.first_date))];
      const existingVisits = firstDates.length
        ? await rows(ctx.db.from("visits").select("id, title, scheduled_on, kind").eq("company_id", ctx.companyId).in("scheduled_on", firstDates))
        : [];
      const decided = plan.map((p) => {
        const sameTitle = (t: string) => normalizeKey(t) === normalizeKey(p.item.title);
        const duplicate =
          p.kind === "recurring"
            ? existingJobs.find((j) => j.client_id === p.clientId && sameTitle(j.title) && j.recurrence_rule === p.rule && j.starts_on === p.item.first_date)
            : existingVisits.find((v) => sameTitle(v.title) && v.scheduled_on === p.item.first_date);
        return { ...p, duplicate: duplicate?.id ?? null };
      });
      const describe = (p: (typeof decided)[number]) => ({
        ...(p.item.ref && { ref: p.item.ref }),
        title: p.item.title,
        kind: p.kind,
        ...(p.rule && { repeats: describeRule(p.rule), next_dates: occurrenceDates({ starts_on: p.item.first_date, ends_on: p.item.ends_on ?? null, recurrence_rule: p.rule, active_months: p.item.season_months ?? null }, p.item.first_date, `${Number(p.item.first_date.slice(0, 4)) + 1}${p.item.first_date.slice(4)}`).slice(0, 3) }),
        client_id: p.clientId,
        property_id: p.propertyId,
        found_by: p.foundBy,
        ...(p.problem ? { problem: p.problem } : p.duplicate ? { already_here: p.duplicate } : {}),
      });
      const totals = {
        items: decided.length,
        ready: decided.filter((p) => !p.problem && !p.duplicate).length,
        already_here: decided.filter((p) => !p.problem && p.duplicate).length,
        problems: decided.filter((p) => p.problem).length,
      };
      if (a.mode === "preview") return { mode: "preview", totals, items: decided.map(describe) };

      requireArea(ctx, "schedule");
      // A job's price, or its price list item, is a line: what the client pays. Tasks and events have none.
      const priced = (p: (typeof decided)[number]) => p.kind !== "task" && p.kind !== "event" && (p.item.price !== undefined || Boolean(p.item.service_id));
      if (decided.some((p) => !p.problem && !p.duplicate && priced(p))) requireArea(ctx, "prices");
      const results: Array<ReturnType<typeof describe> & { job_id?: string; visit_ids?: string[]; visits_created?: number; note?: string; error?: string }> = [];
      for (const p of decided) {
        if (p.problem || p.duplicate) {
          results.push(describe(p));
          continue;
        }
        try {
          const i = p.item;
          const lines = i.service_id ? [{ service_id: i.service_id, quantity: 1, ...(i.price !== undefined && { unit_price: i.price }) }] : i.price !== undefined ? [{ name: i.title, quantity: 1, unit_price: i.price }] : [];
          if (p.kind === "task" || p.kind === "event") {
            const start = i.start_time ? zonedTimeToUtc(i.first_date, i.start_time, ctx.timezone) : null;
            const made = await (await visitService()).createVisits(scopeOf(ctx), {
              title: i.title, kind: p.kind, property_id: p.propertyId, crew_id: i.crew_id ?? null, notes: i.notes ?? null, status: "scheduled",
              scheduled_on: i.first_date, starts_at: start?.toISOString() ?? null, ends_at: start ? new Date(start.getTime() + (i.duration_min ?? 60) * 60_000).toISOString() : null,
              days: 1, skip_weekends: true, assignee_ids: [], equipment_ids: [],
            });
            results.push({ ...describe(p), visit_ids: made.ids });
            continue;
          }
          const made = await createJob(ctx, {
            client_id: p.clientId!, property_id: p.propertyId ?? undefined, title: i.title, instructions: i.notes ?? null,
            ...(p.kind === "recurring" ? { repeat: { rule: p.rule! }, first_date: i.first_date, ends_on: i.ends_on ?? null, season_months: i.season_months ?? null } : {}),
            start_time: i.start_time ?? null, duration_min: i.duration_min, crew_id: i.crew_id ?? null, lines,
            ...(p.kind === "one_off" ? { visit: { date: i.first_date, start_time: i.start_time, duration_min: i.duration_min, crew_id: i.crew_id } } : {}),
          });
          results.push({ ...describe(p), job_id: made.job_id, visits_created: made.visits_created, ...(made.note && { note: made.note }) });
        } catch (error) {
          results.push({ ...describe(p), error: error instanceof Error ? error.message : "It didn't work." });
        }
      }
      return { mode: "commit", totals: { ...totals, done: results.filter((r) => r.job_id || r.visit_ids).length, failed: results.filter((r) => r.error).length }, items: results };
    },
  }),
};

type JobInput = { client_id: string; property_id?: string } & Partial<{ [K in keyof typeof jobFields]: z.infer<(typeof jobFields)[K]> }> & {
  title: string;
  visit?: { date: string; start_time?: string; duration_min?: number; crew_id?: string };
};

/** A new job as the New job screen makes it, then its visits, then a lead becomes an active client. */
async function createJob(ctx: ToolContext, a: JobInput) {
  const recurring = Boolean(a.repeat);
  const first = a.first_date ?? localDate(new Date(), ctx.timezone);
  const rule = recurring ? repeatRule(a.repeat!, first) : null;
  if (a.visit) requireArea(ctx, "schedule");
  requirePrices(ctx, a);
  const propertyId = await propertyFor(ctx, a.client_id, a.property_id);
  const job = await one(
    ctx.db
      .from("jobs")
      .insert({
        company_id: ctx.companyId,
        client_id: a.client_id,
        property_id: propertyId,
        title: a.title,
        kind: recurring ? "recurring" : "one_off",
        instructions: a.instructions ?? null,
        default_crew_id: a.crew_id ?? null,
        visit_start_time: a.start_time ?? null,
        ...(a.duration_min && { visit_duration_min: a.duration_min }),
        billing_mode: a.billing_mode ?? (recurring ? "per_visit" : "on_completion"),
        // Given, these win and the database sets billing_mode from them.
        ...(recurring && a.pricing && { pricing: a.pricing }),
        ...(recurring && a.invoice_schedule && { invoice_schedule: a.invoice_schedule }),
        ...(recurring && a.invoice_day !== undefined && { invoice_day: a.invoice_day }),
        ...(recurring && { recurrence_rule: rule, starts_on: first, ends_on: a.ends_on ?? null, active_months: a.season_months?.length ? a.season_months : null }),
        ...(await customFieldsPatch(ctx, "job", { values: {} }, a.custom_fields)),
      })
      .select("id, number")
      .single(),
    "The job",
  );
  if (a.lines?.length) {
    const { error } = await ctx.db.from("job_line_items").insert(await jobLines(ctx, job.id, a.lines));
    if (error) throw new Error(`The job was made (number ${job.number}), but its lines weren't: ${friendly(error.message)}`);
  }
  let scheduled: { visits_created: number; note?: string } = { visits_created: 0 };
  if (recurring) scheduled = await scheduleJob(ctx, job.id);
  else if (a.visit) {
    const start = a.visit.start_time ? zonedTimeToUtc(a.visit.date, a.visit.start_time, ctx.timezone) : null;
    const made = await (await visitService()).createVisits(scopeOf(ctx), {
      title: a.title, kind: "job", job_id: job.id, property_id: propertyId, crew_id: a.visit.crew_id ?? a.crew_id ?? null, status: "scheduled", notes: null,
      scheduled_on: a.visit.date, starts_at: start?.toISOString() ?? null, ends_at: start ? new Date(start.getTime() + (a.visit.duration_min ?? a.duration_min ?? 60) * 60_000).toISOString() : null,
      days: 1, skip_weekends: true, assignee_ids: [], equipment_ids: [],
    });
    scheduled = { visits_created: made.ids.length };
  }
  await noteFailedWrite(ctx.db.from("clients").update({ status: "active" }).eq("id", a.client_id).eq("status", "lead"), "make a lead with a job active", { company_id: ctx.companyId, client_id: a.client_id });
  return {
    job_id: job.id,
    number: job.number,
    property_id: propertyId,
    ...(rule && { repeats: describeRule(rule), next_dates: occurrenceDates({ starts_on: first, ends_on: a.ends_on ?? null, recurrence_rule: rule, active_months: a.season_months ?? null }, first, addYear(first)).slice(0, 4) }),
    ...scheduled,
    ...(!propertyId && { note: "No property: the client has none or several. Set it in Crewtavo, or give property_id." }),
    visits_ahead_days: recurring ? VISIT_DATES_AHEAD : undefined,
  };
}

const addYear = (d: string) => `${Number(d.slice(0, 4)) + 1}${d.slice(4)}`;
