/**
 * The business's figures, as the Finance page and the home dashboard show them: the same rows and
 * the same sums (packages/core/src/reports.ts), for the same people. The database hides money from
 * roles without it; who sees reports at all (owners, admins and office staff with "Finance and
 * metrics") and job costs is checked here, as the Finance page checks it.
 */
import { billingAnswers, breakPay, costedExtras, costJobRows, hoursBetween, invoicePeriod, jobProfit, localDate, localTime, moneyFigures, previousRange, profitAlertPercent, REPORT_PRESETS, resolveRange, salesFigures, serviceFigures, teamHours, visitValue, type ReportPreset, type ReportRange } from "@crewtavo/core";
import { visitPrice } from "@crewtavo/core/promos";
import { z } from "zod";
import { keptSettings } from "../lib/keptSettings";
import { adminClient } from "../lib/supabase";
import { timeRates } from "../services/payRates";
import { every } from "../services/scorecards";
import { companyArg, friendly, one, requireRole, roleAllows, rows, tool, type ToolContext } from "./tool";
import { settingsAs } from "../lib/companySettings";

export const OFFICE = ["owner", "admin", "office"] as const;
export const rangeInput = {
  range: z.enum(REPORT_PRESETS.map((p) => p.key) as [ReportPreset, ...ReportPreset[]]).default("month").describe("month, last_month, 30d, 90d, quarter, last_quarter, year, last_year, or custom with from and to."),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
};

export function rangeOf(ctx: ToolContext, a: { range: ReportPreset; from?: string; to?: string }) {
  const custom = a.from || a.to ? "custom" : a.range;
  return resolveRange(custom, localDate(new Date(), ctx.timezone), ctx.timezone, { from: a.from, to: a.to }, ctx.country);
}

/**
 * Every row, a page at a time in the order the read sets (by id, or a page could repeat a row and
 * skip another), as the Finance page reads them. A range with too much to add up is refused, never
 * added up in part.
 */
export const all = <T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> =>
  every<T>((from, to) => page(from, to).then(({ data, error }) => ({ data, error: error && { message: friendly(error.message) } })));

/** What `read` finds for each 200 of the jobs, as one list: 200 ids a request keeps the address short enough. */
export const byJobs = async <T>(ids: readonly string[], read: (jobs: string[]) => PromiseLike<T[]>): Promise<T[]> =>
  (await Promise.all(Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) => read(ids.slice(i * 200, i * 200 + 200))))).flat();

/** The rate each time entry on these jobs is costed at. Read with the server's key: job costs are checked before it's called. */
const jobRates = (ctx: ToolContext, ids: readonly string[]): Promise<Record<string, number>> =>
  byJobs(ids, (jobs) => timeRates(adminClient(ctx.env), ctx.companyId, { job_ids: jobs }).then((r) => [r])).then((r) => Object.assign({}, ...r));

async function teamNames(ctx: ToolContext) {
  const members = await rows(ctx.db.from("memberships").select("user_id").eq("company_id", ctx.companyId));
  const profiles = members.length ? await rows(ctx.db.from("profiles").select("user_id, full_name").in("user_id", members.map((m) => m.user_id))) : [];
  const names = new Map(profiles.map((p) => [p.user_id, p.full_name]));
  return (id: string | null) => (id ? (names.get(id) ?? "Former team member") : "Unassigned");
}

const SERVICE_LINES = "service_id, name, quantity, unit_price, invoice:invoices!inner(id, job_id, kind, status, issued_on, discount_amount, credit_amount)";

/** Revenue by price list item, and with job costs each one's costs and profit, as Finance → Services works them out. */
async function serviceReport(ctx: ToolContext, range: ReportRange) {
  // serviceFigures leaves out drafts, voids and part billings too; this just reads fewer rows.
  const lines = () => ctx.db.from("invoice_line_items").select(SERVICE_LINES).eq("company_id", ctx.companyId).not("invoice.status", "in", "(draft,void)").not("invoice.kind", "in", "(deposit,progress,retainage)");
  const [sold, items] = await Promise.all([
    all((f, t) => lines().gte("invoice.issued_on", range.from).lte("invoice.issued_on", range.to).order("id").range(f, t)),
    all((f, t) => ctx.db.from("services").select("id, name, category, unit_cost, labor_cost").eq("company_id", ctx.companyId).order("id").range(f, t)),
  ]);
  if (!roleAllows(ctx, OFFICE, "job_costs")) {
    const figures = serviceFigures(sold, items);
    return { revenue: figures.revenue, services: figures.services.map(({ service_id, name, category, count, quantity, revenue }) => ({ service_id, name, category, count, quantity, revenue })) };
  }
  const ids = [...new Set(sold.flatMap((l) => (l.invoice?.job_id ? [l.invoice.job_id] : [])))];
  const [jobLines, time, expenses, rates, crewPay, costLines, materials] = await Promise.all([
    // Everything the jobs have been invoiced, whenever: their labor is split across all of it.
    byJobs(ids, (jobs) => all((f, t) => lines().in("invoice.job_id", jobs).order("id").range(f, t))),
    byJobs(ids, (jobs) => all((f, t) => ctx.db.from("time_entries").select("id, job_id, started_at, ended_at").in("job_id", jobs).order("id").range(f, t))),
    // As Finance → Services reads them: an expense already in the line items' costs isn't counted again.
    byJobs(ids, (jobs) => all((f, t) => ctx.db.from("expenses").select("job_id, amount, in_line_costs").in("job_id", jobs).order("id").range(f, t))),
    jobRates(ctx, ids),
    byJobs(ids, (jobs) => rows(ctx.db.rpc("job_pay_costs", { p_jobs: jobs }))),
    // The jobs' own lines and what was logged on them: logged materials over or under the estimate count as they do in Finance.
    byJobs(ids, (jobs) => all((f, t) => ctx.db.from("job_line_items").select("job_id, quantity, unit_cost, unit_labor_cost, service_id, unit, parts").in("job_id", jobs).order("id").range(f, t))),
    byJobs(ids, (jobs) => all((f, t) => ctx.db.from("job_materials").select("job_id, service_id, name, unit, quantity").in("job_id", jobs).order("id").range(f, t))),
  ]);
  const { lines: _, ...figures } = serviceFigures(sold, items, { jobLines, time, expenses, rateOf: (e) => rates[e.id] ?? 0, crewPay, costLines, materials });
  return { ...figures, costs: "Each item's price list cost (without the labor in it once the job has labor of its own), plus a share of the job's labor (time at its rates, sub and crew pay) and expenses, split by the line's share of everything the job has been invoiced." };
}

export const cents = (n: number) => Math.round(n * 100) / 100;
const percentOf = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
/** Rows gathered by what `key` says of each, in the order they came. */
export function grouped<T, K>(list: readonly T[], key: (row: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const row of list) {
    const own = out.get(key(row));
    if (own) own.push(row);
    else out.set(key(row), [row]);
  }
  return out;
}
const byJobId = <T extends { job_id: string | null }>(list: readonly T[]) => grouped(list, (r) => r.job_id);

/** What some jobs are costed from: their time, expenses, and materials logged. All there is, or with a range only what was logged in it. */
async function jobRows(ctx: ToolContext, ids: readonly string[], range?: ReportRange) {
  const [time, expenses, materials] = await Promise.all([
    byJobs(ids, (lot) =>
      all((f, t) => {
        const q = ctx.db.from("time_entries").select("id, job_id, visit_id, user_id, started_at, ended_at, approved_at").in("job_id", lot);
        return (range ? q.gte("started_at", range.start).lt("started_at", range.end) : q).order("id").range(f, t);
      }),
    ),
    byJobs(ids, (lot) =>
      all((f, t) => {
        const q = ctx.db.from("expenses").select("job_id, amount, in_line_costs").in("job_id", lot);
        return (range ? q.gte("incurred_on", range.from).lte("incurred_on", range.to) : q).order("id").range(f, t);
      }),
    ),
    // To count in place of the lines' estimate for them.
    byJobs(ids, (lot) =>
      all((f, t) => {
        const q = ctx.db.from("job_materials").select("job_id, service_id, name, unit, quantity").in("job_id", lot);
        return (range ? q.gte("logged_at", range.start).lt("logged_at", range.end) : q).order("id").range(f, t);
      }),
    ),
  ]);
  return { time, expenses, materials };
}

/**
 * Jobs over their whole life, costed as the job page and Finance → Profit cost them. `spent` is the
 * ones with something really spent on them yet (core jobCost has_actual_costs). Job costs are
 * checked before it's called: the rates are read with the server's key.
 */
async function costedJobs(ctx: ToolContext, jobs: Array<{ id: string }>) {
  const ids = jobs.map((j) => j.id);
  const [{ time, expenses, materials }, rates, kept, crewPay] = await Promise.all([
    jobRows(ctx, ids),
    jobRates(ctx, ids),
    keptSettings(ctx.db, ctx.companyId),
    // Sub and crew pay (job pay agreed, done or paid), for the office with job costs.
    byJobs(ids, (lot) => rows(ctx.db.rpc("job_pay_costs", { p_jobs: lot }))),
  ]);
  const result = jobProfit(jobs as never, time, expenses, (e) => rates[e.id] ?? 0, Number(kept.margin_target ?? 0) || null, crewPay, materials);
  const spent = new Set([...expenses, ...materials, ...crewPay].map((r) => r.job_id));
  for (const j of result.jobs) if (j.labor > 0) spent.add(j.id);
  return { result, spent, time };
}

/** The page asked for, worst margin first (the id settles ties, so no page repeats a job or skips one), of all of them or only those under a margin. */
function worstFirst<T extends { margin_percent: number | null; revenue: number; profit: number }>(list: readonly T[], a: { limit: number; offset: number; below_margin?: number }, idOf: (row: T) => string) {
  const line = a.below_margin;
  const matched = line === undefined ? [...list] : list.filter((j) => j.margin_percent !== null && j.margin_percent < line);
  matched.sort((x, y) => (x.margin_percent ?? 0) - (y.margin_percent ?? 0) || (idOf(x) < idOf(y) ? -1 : 1));
  const page = matched.slice(a.offset, a.offset + a.limit);
  const next = a.offset + page.length;
  const more = Math.max(0, matched.length - next);
  return {
    page,
    more,
    paging: {
      total: matched.length,
      next_offset: more > 0 && page.length ? next : null,
      ...(line !== undefined && { under_margin: { percent: line, revenue: cents(matched.reduce((s, j) => s + j.revenue, 0)), profit: cents(matched.reduce((s, j) => s + j.profit, 0)) } }),
    },
  };
}

/** What the listed page leaves out, in words; nothing when it's all there. */
const moreNote = (listed: number, more: number, offset: number, what: string) =>
  more > 0 ? [offset ? `${more} more ${what} come after these (next_offset), and the totals count them all.` : `The ${listed} ${what} with the lowest margins are listed; ${more} more aren't, and the totals count them all.`] : [];

export interface RepeatingJob {
  id: string;
  number: number | null;
  title: string;
  client_id: string | null;
  client: string;
  visits: number;
  /** Finished visits nobody logged time on: their labor is missing from `labor`. */
  visits_without_time: number;
  hours: number;
  revenue: number;
  labor: number;
  materials: number;
  expenses: number;
  profit: number;
  /** It has sub or crew pay, which has no dates to go by, so it isn't in these figures. */
  pay_not_counted: boolean;
}

/** Repeating jobs' figures added up, with what they come to an hour worked and a visit. */
function repeatingSums(list: readonly RepeatingJob[]) {
  const sum = (key: "visits" | "visits_without_time" | "hours" | "revenue" | "labor" | "materials" | "expenses" | "profit") => cents(list.reduce((s, j) => s + j[key], 0));
  const [visits, hours, revenue, profit] = [sum("visits"), sum("hours"), sum("revenue"), sum("profit")];
  const timed = visits - sum("visits_without_time");
  return {
    visits,
    visits_without_time: sum("visits_without_time"),
    hours,
    revenue,
    labor: sum("labor"),
    materials: sum("materials"),
    expenses: sum("expenses"),
    profit,
    margin_percent: percentOf(profit, revenue),
    revenue_per_hour: hours > 0 ? cents(revenue / hours) : null,
    profit_per_hour: hours > 0 ? cents(profit / hours) : null,
    work_minutes_per_visit: timed > 0 && hours > 0 ? Math.round((hours * 60) / timed) : null,
  };
}

/**
 * Repeating jobs by the work done in a period. A repeating job's price is for a visit or a month, so
 * its whole life can't be set against it the way a one-off job's can (core belowProfitLine): here
 * each finished visit is worth its price (core visitValue), or its share of the month for a job at a
 * fixed price a month, and the job's lines cost it the same share. The rest is what was logged in
 * the period, added up as the job page adds it (core costJobRows). Job costs are checked before it's
 * called: the rates are read with the server's key.
 */
export async function repeatingProfit(ctx: ToolContext, range: ReportRange, jobId?: string) {
  const done = await all((f, t) => {
    const q = ctx.db.from("visits").select("id, job_id, scheduled_on, completed_at, invoice_id").eq("company_id", ctx.companyId).eq("kind", "job").eq("status", "completed").gte("completed_at", range.start).lt("completed_at", range.end);
    return (jobId ? q.eq("job_id", jobId) : q).order("id").range(f, t);
  });
  const visitsOf = byJobId(done);
  const found = await byJobs([...visitsOf.keys()].filter((id) => id !== null), (lot) =>
    rows(
      ctx.db
        .from("jobs")
        .select("id, number, title, kind, pricing, billing_mode, invoice_schedule, invoice_day, client:clients(id, display_name), financials:job_financials(contract_total), lines:job_line_items(quantity, unit_price, discount_billing, unit_cost, unit_labor_cost, service_id, unit, parts)")
        .eq("company_id", ctx.companyId)
        .eq("kind", "recurring")
        .in("id", lot),
    ),
  );
  // A fixed price invoiced whenever the office likes says nothing of what a visit, or a month, is worth.
  const priced = found.filter((j) => billingAnswers(j)?.pricing !== "fixed" || billingAnswers(j)?.schedule !== "as_needed");
  const byMonth = (j: (typeof found)[number]) => billingAnswers(j)?.pricing === "fixed" && billingAnswers(j)?.schedule === "monthly";
  const dayOf = (v: { scheduled_on: string | null; completed_at?: string | null }) => v.scheduled_on ?? localDate(new Date(v.completed_at!), ctx.timezone);
  // A monthly price is shared across every visit its month has, done or still to come.
  const monthly = priced.filter(byMonth);
  const months = monthly.flatMap((j) => (visitsOf.get(j.id) ?? []).map((v) => invoicePeriod(j.invoice_day, dayOf(v))));
  const invoiceDay = new Map(monthly.map((j) => [j.id, j.invoice_day]));
  const inMonth = new Map<string, number>();
  const [first, last] = [months.map((m) => m.start).sort()[0], months.map((m) => m.end).sort().at(-1)];
  if (first && last) {
    const planned = await byJobs([...invoiceDay.keys()], (lot) =>
      all((f, t) => ctx.db.from("visits").select("id, job_id, scheduled_on").eq("kind", "job").neq("status", "cancelled").in("job_id", lot).gte("scheduled_on", first).lte("scheduled_on", last).order("id").range(f, t)),
    );
    for (const v of planned) {
      const key = `${v.job_id}|${invoicePeriod(invoiceDay.get(v.job_id!), dayOf(v)).month}`;
      inMonth.set(key, (inMonth.get(key) ?? 0) + 1);
    }
  }
  const ids = priced.map((j) => j.id);
  const [{ time, expenses, materials }, rates, extras, pay, ownPrices] = await Promise.all([
    jobRows(ctx, ids, range),
    ids.length ? timeRates(adminClient(ctx.env), ctx.companyId, { from: range.start, to: range.end }) : Promise.resolve({} as Record<string, number>),
    byJobs(ids, (lot) => all((f, t) => ctx.db.from("visit_extras").select("id, job_id, visit_id, name, quantity, unit, unit_price, unit_cost, unit_labor_cost, invoice_id").in("job_id", lot).order("id").range(f, t))),
    byJobs(ids, (lot) => rows(ctx.db.rpc("job_pay_costs", { p_jobs: lot }))),
    // A visit with a price of its own (a snow storm billed by its depth), which only this function reads.
    byJobs(priced.filter((j) => !byMonth(j)).flatMap((j) => (visitsOf.get(j.id) ?? []).map((v) => v.id)), (lot) => rows(ctx.db.rpc("visit_prices", { p_visits: lot }))),
  ]);
  const priceOf = new Map(ownPrices.map((p) => [p.id, p.price]));
  const [timeOf, spentOn, loggedOn, extrasOf] = [byJobId(time), byJobId(expenses), byJobId(materials), byJobId(extras)];
  const paid = new Set(pay.filter((p) => Number(p.amount) > 0).map((p) => p.job_id));
  const jobs = priced.map((j): RepeatingJob => {
    const visits = visitsOf.get(j.id) ?? [];
    const share = (v: (typeof visits)[number]) => (byMonth(j) ? 1 / Math.max(1, inMonth.get(`${j.id}|${invoicePeriod(j.invoice_day, dayOf(v)).month}`) ?? 1) : 1);
    const shares = visits.reduce((s, v) => s + share(v), 0);
    const contract = j.financials?.contract_total ?? 0;
    const value = byMonth(j)
      ? visitPrice(contract, j.lines) * shares
      : visits.reduce((s, v) => s + visitValue({ price: priceOf.get(v.id) ?? null, job: { kind: "recurring", title: j.title, property_id: null, contract_total: contract, lines: j.lines, visit_count: 1 } }), 0);
    const mine = (timeOf.get(j.id) ?? []).filter((e) => e.ended_at);
    const onVisits = new Set(mine.map((e) => e.visit_id));
    const own = new Set(visits.map((v) => v.id));
    const cost = costJobRows({
      price: value,
      lines: j.lines.map((l) => ({ ...l, quantity: Number(l.quantity) * shares })),
      time: mine,
      rates,
      expenses: spentOn.get(j.id) ?? [],
      logged: loggedOn.get(j.id) ?? [],
      pay: [],
      extras: costedExtras((extrasOf.get(j.id) ?? []).filter((e) => e.visit_id && own.has(e.visit_id)), visits.map((v) => ({ id: v.id, status: "completed", invoice_id: v.invoice_id }))),
    });
    return {
      id: j.id,
      number: j.number,
      title: j.title,
      client_id: j.client?.id ?? null,
      client: j.client?.display_name ?? "",
      visits: visits.length,
      visits_without_time: visits.filter((v) => !onVisits.has(v.id)).length,
      hours: cents(mine.reduce((s, e) => s + hoursBetween(e.started_at, e.ended_at), 0)),
      revenue: cents(cost.price),
      labor: cents(cost.labor),
      materials: cents(cost.materials),
      expenses: cents(cost.expenses),
      profit: cents(cost.profit),
      pay_not_counted: paid.has(j.id),
    };
  });
  const free = time.filter((e) => e.ended_at && !rates[e.id]);
  return {
    jobs,
    /** What the figures leave out or can't know, for whoever reads them. */
    notes: [
      ...(jobs.some((j) => j.visits_without_time) ? [`${jobs.reduce((s, j) => s + j.visits_without_time, 0)} finished visits have no time logged, so labor on those jobs is understated and their margin looks better than it is (visits_without_time).`] : []),
      ...(!roleAllows(ctx, OFFICE, "invoices") && jobs.length ? ["A visit billed at a price of its own counts at the job's usual price here: only people who see invoices see those prices."] : []),
      ...(free.length ? [`${cents(free.reduce((s, e) => s + hoursBetween(e.started_at, e.ended_at), 0))} hours are by people with no pay rate, so they cost nothing here (Settings → Team sets rates).`] : []),
      ...(paid.size ? [`${paid.size} of these jobs also have sub or crew pay, which isn't kept by date, so it isn't in their costs (pay_not_counted).`] : []),
      ...(found.length > priced.length ? [`${found.length - priced.length} jobs at a fixed price invoiced as needed aren't here: nothing says what a visit of theirs is worth.`] : []),
    ],
  };
}

/** A repeating job as a tool answers it: the flags that say nothing left out. */
const repeatingRow = (j: RepeatingJob) => {
  const { id, number, title, client_id, client, pay_not_counted } = j;
  return { id, number, title, client_id, client, ...repeatingSums([j]), ...(pay_not_counted && { pay_not_counted }) };
};

/** One job's profit at any stage: a one-off over its whole life, as its page has it, and a repeating one by the work done in the period. */
async function oneJobProfit(ctx: ToolContext, jobId: string, range: ReportRange) {
  const job = await one(
    ctx.db
      .from("jobs")
      .select("id, number, title, kind, status, financials:job_financials(contract_total), client:clients(display_name), lines:job_line_items(quantity, unit_cost, unit_labor_cost, service_id, unit, parts)")
      .eq("id", jobId)
      .eq("company_id", ctx.companyId)
      .maybeSingle(),
    "That job",
  );
  const line = profitAlertPercent(await settingsAs(ctx.db, ctx.companyId));
  if (job.kind === "recurring") {
    const { jobs, notes } = await repeatingProfit(ctx, range, job.id);
    const [figures] = jobs;
    const about = "A repeating job, by the visits finished in these dates.";
    return figures
      ? { period: range, job: { ...repeatingRow(figures), status: job.status }, note: [about, ...notes].join(" ") }
      : { period: range, job: { id: job.id, number: job.number, title: job.title, client: job.client?.display_name ?? "", status: job.status }, note: [about, ...(notes.length ? notes : ["None were: try a longer range."])].join(" ") };
  }
  const { result, spent, time } = await costedJobs(ctx, [job]);
  const figures = result.jobs[0]!;
  const hours = cents(time.reduce((s, e) => s + hoursBetween(e.started_at, e.ended_at), 0));
  const note = [
    ...(job.status === "active" ? ["So far: the job isn't finished, so time and costs still to come aren't in it."] : []),
    ...(spent.has(job.id) ? [] : ["Nothing has been spent on it yet, so its cost is only what its lines estimate."]),
    ...(hours > 0 && figures.labor === 0 ? ["Its hours are by people with no pay rate, so they cost nothing here (Settings → Team sets rates)."] : []),
  ].join(" ");
  return { job: { ...figures, status: job.status, hours }, margin_target: result.margin_target, ...(line !== null && { alert_below_percent: line }), ...(note && { note }) };
}

const SO_FAR = "One-off jobs still going, by what's been spent so far: time and costs still to come aren't in them, so a margin here can only be trusted when it's already bad.";

/** The one-off jobs still going that something has been spent on, worst margin first. */
async function openJobsProfit(ctx: ToolContext, a: { limit: number; offset: number; below_margin?: number }) {
  const [open, settings] = await Promise.all([
    all((f, t) =>
      ctx.db
        .from("jobs")
        .select("id, number, title, status, financials:job_financials(contract_total), client:clients(display_name), lines:job_line_items(quantity, unit_cost, unit_labor_cost, service_id, unit, parts)")
        .eq("company_id", ctx.companyId)
        .eq("status", "active")
        .eq("kind", "one_off")
        .order("id")
        .range(f, t),
    ),
    settingsAs(ctx.db, ctx.companyId),
  ]);
  const { result, spent } = await costedJobs(ctx, open);
  const started = result.jobs.filter((j) => spent.has(j.id));
  const { page, more, paging } = worstFirst(started, a, (j) => j.id);
  const revenue = started.reduce((s, j) => s + j.revenue, 0);
  const profit = started.reduce((s, j) => s + j.profit, 0);
  const line = profitAlertPercent(settings);
  return {
    ...paging,
    jobs: page,
    revenue: cents(revenue),
    profit_so_far: cents(profit),
    margin_percent: percentOf(profit, revenue),
    margin_target: result.margin_target,
    ...(line !== null && { alert_below_percent: line }),
    open_jobs: open.length,
    nothing_spent_yet: open.length - started.length,
    note: [SO_FAR, ...moreNote(page.length, more, a.offset, "jobs")].join(" "),
  };
}

/** Repeating jobs, or their clients, by the work done in the period, worst margin first. */
async function repeatingReport(ctx: ToolContext, range: ReportRange, a: { limit: number; offset: number; below_margin?: number; by: "job" | "client" }) {
  const [{ jobs, notes }, kept] = await Promise.all([repeatingProfit(ctx, range), keptSettings(ctx.db, ctx.companyId)]);
  const margin_target = Number(kept.margin_target ?? 0) || null;
  if (a.by === "client") {
    const clients = [...grouped(jobs, (j) => j.client_id ?? "none")].map(([client_id, own]) => ({ client_id, client: own[0]!.client, jobs: own.length, ...repeatingSums(own), ...(own.some((j) => j.pay_not_counted) && { pay_not_counted: true }) }));
    const { page, more, paging } = worstFirst(clients, a, (c) => c.client_id);
    return { period: range, ...paging, clients: page, all: repeatingSums(jobs), margin_target, note: [...notes, ...moreNote(page.length, more, a.offset, "clients")].join(" ") || undefined };
  }
  const { page, more, paging } = worstFirst(jobs.map(repeatingRow), a, (j) => j.id);
  return { period: range, ...paging, jobs: page, all: repeatingSums(jobs), margin_target, note: [...notes, ...moreNote(page.length, more, a.offset, "jobs")].join(" ") || undefined };
}

/** Who takes longest to pay: at least this many invoices paid in the period, or one late check makes a habit. */
const HABIT = 2;

interface PaidWith { amount: number | string; received_at: string; invoice?: { id: string; status: string; issued_on: string | null; due_on: string | null; client: { id: string; display_name: string } | null } | null }

/**
 * How long invoices took to be paid in full, from the day they were issued to the day of the payment
 * that finished them, and each client's own habit. An invoice says it's paid but not when, so its
 * last payment is the day. `paidLater`: invoices paid again after the period, so not finished in it.
 */
function payingHabits(payments: readonly PaidWith[], paidLater: ReadonlySet<string>, timezone: string) {
  const last = new Map<string, { days: number; late: boolean; at: string; client: { id: string; display_name: string } | null }>();
  for (const { invoice, received_at, amount } of payments) {
    if (!invoice?.issued_on || invoice.status !== "paid" || Number(amount) <= 0 || paidLater.has(invoice.id)) continue;
    if ((last.get(invoice.id)?.at ?? "") >= received_at) continue;
    const day = localDate(new Date(received_at), timezone);
    last.set(invoice.id, { at: received_at, days: Math.max(0, Math.round((Date.parse(day) - Date.parse(invoice.issued_on)) / 86_400_000)), late: Boolean(invoice.due_on && day > invoice.due_on), client: invoice.client });
  }
  const paid = [...last.values()];
  const average = (list: typeof paid) => (list.length ? Math.round((list.reduce((s, p) => s + p.days, 0) / list.length) * 10) / 10 : null);
  const sorted = paid.map((p) => p.days).sort((x, y) => x - y);
  const middle = sorted.length >> 1;
  return {
    days_to_pay: {
      invoices_paid: paid.length,
      usual: sorted.length ? (sorted.length % 2 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2)) : null,
      average: average(paid),
      paid_late: paid.filter((p) => p.late).length,
    },
    clients: [...grouped(paid.filter((p) => p.client), (p) => p.client!.id)]
      .filter(([, own]) => own.length >= HABIT)
      .map(([client_id, own]) => ({ client_id, client: own[0]!.client!.display_name, invoices_paid: own.length, average_days: average(own)!, longest_days: Math.max(...own.map((p) => p.days)), paid_late: own.filter((p) => p.late).length }))
      .sort((x, y) => y.average_days - x.average_days || (x.client_id < y.client_id ? -1 : 1)),
  };
}

const SLOW_LISTED = 15;

export const reportTools = {
  business_summary: tool({
    description: "Today at a glance, as the home screen shows it: requests, quotes and jobs waiting, today's visits, what's owed (and by whom), this month's collected, invoiced and quotes won, and what needs attention (the first ten, money first; attention_total is how many in all). Money only if your role sees it. Not in it, though Home lists them: equipment due (equipment_maintenance, equipment_paperwork) and clients asking to move a visit (list_change_requests).",
    input: z.object({ ...companyArg }),
    run: async (ctx) => {
      const { data, error } = await ctx.db.rpc("dashboard", { p_company: ctx.companyId }, { get: true });
      if (error) throw new Error(friendly(error.message));
      // The visits' times as the business reads them, as get_schedule gives them.
      const summary = data as { today?: { visits?: Array<Record<string, unknown> & { starts_at: string | null; ends_at: string | null }> } } | null;
      if (!summary?.today?.visits) return data;
      const local = (iso: string | null) => (iso ? localTime(new Date(iso), ctx.timezone) : null);
      return { timezone: ctx.timezone, ...summary, today: { ...summary.today, visits: summary.today.visits.map((v) => ({ ...v, start_time: local(v.starts_at), end_time: local(v.ends_at) })) } };
    },
  }),
  money_report: tool({
    description:
      "Money for a period (default this month): invoiced, collected (and vs the period before), tips, card fees, sales tax billed, what's owed and past due now, unpaid invoices by age, payments by method (after refunds; refunded is what was given back), what's kept after card fees, invoices written off, how many days clients took to pay (from issue to paid in full), and the 50 clients who owe the most. With slow_payers, also who takes longest. With by_service, also revenue by price list item: invoices issued in the period, paid or not (not drafts or voided), before tax and after discounts and credits; deposits and progress billing count when the final invoice lists the work; lines not from the price list are Other. With job costs, each item's costs, profit and margin too.",
    input: z.object({
      ...rangeInput,
      by_service: z.boolean().default(false).describe("Also revenue (and, if your role sees job costs, profit) by service."),
      slow_payers: z.boolean().default(false).describe("Also the clients who take longest to pay, by the invoices they finished paying in the period (two or more). Use a long range, like year."),
      ...companyArg,
    }),
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "reports");
      requireRole(ctx, undefined, "invoices");
      const range = rangeOf(ctx, a);
      const before = previousRange(range);
      const today = localDate(new Date(), ctx.timezone);
      const [invoices, payments, open, paidBefore, invoicedBefore, writtenOff] = await Promise.all([
        all((f, t) => ctx.db.from("invoices").select("total, tax_amount, issued_on").eq("company_id", ctx.companyId).not("status", "in", "(draft,void)").gte("issued_on", range.from).lte("issued_on", range.to).order("id").range(f, t)),
        all((f, t) => ctx.db.from("payments").select("amount, tip_amount, fee_amount, method, received_at, invoice:invoices(id, status, issued_on, due_on, client:clients(id, display_name))").eq("company_id", ctx.companyId).gte("received_at", range.start).lt("received_at", range.end).order("id").range(f, t)),
        all((f, t) => ctx.db.from("invoices").select("balance_due, due_on, client:clients(id, display_name)").eq("company_id", ctx.companyId).in("status", ["sent", "partially_paid", "overdue"]).order("id").range(f, t)),
        all((f, t) => ctx.db.from("payments").select("amount").eq("company_id", ctx.companyId).gte("received_at", before.start).lt("received_at", before.end).order("id").range(f, t)),
        all((f, t) => ctx.db.from("invoices").select("total").eq("company_id", ctx.companyId).not("status", "in", "(draft,void)").gte("issued_on", before.from).lte("issued_on", before.to).order("id").range(f, t)),
        // What was left on invoices written off in the period, as Finance → Payments counts it.
        all((f, t) => ctx.db.from("invoices").select("balance_due").eq("company_id", ctx.companyId).eq("status", "written_off").gte("written_off_at", range.start).lt("written_off_at", range.end).order("id").range(f, t)),
      ]);
      const figures = moneyFigures({ invoices, payments, open: open as never }, today);
      const total = (r: Array<{ amount?: unknown; total?: unknown }>) => Math.round(r.reduce((s, x) => s + Number(x.amount ?? x.total ?? 0), 0) * 100) / 100;
      const owing = figures.client_balances.length;
      // A period that's over: an invoice paid again since wasn't finished in it.
      const settled = Date.parse(range.end) > Date.now() ? [] : [...new Set(payments.flatMap((p) => (p.invoice?.status === "paid" ? [p.invoice.id] : [])))];
      const since = await byJobs(settled, (ids) => all((f, t) => ctx.db.from("payments").select("invoice_id").in("invoice_id", ids).gt("amount", 0).gte("received_at", range.end).order("id").range(f, t)));
      const habits = payingHabits(payments, new Set(since.flatMap((p) => (p.invoice_id ? [p.invoice_id] : []))), ctx.timezone);
      const balances = new Map(figures.client_balances.map((c) => [c.client_id, c.balance]));
      return {
        period: range,
        ...figures,
        // A refund is a payment below zero, as Finance → Payments shows them.
        refunded: -total(payments.filter((p) => Number(p.amount) < 0)) || 0,
        kept_after_fees: cents(figures.collected - figures.card_fees),
        written_off: cents(writtenOff.reduce((s, i) => s + Number(i.balance_due), 0)),
        days_to_pay: habits.days_to_pay,
        collected_previous_period: total(paidBefore),
        invoiced_previous_period: total(invoicedBefore),
        clients_owing: owing,
        client_balances: figures.client_balances.slice(0, 50),
        ...(owing > 50 && { note: `client_balances lists the 50 who owe the most; ${owing - 50} more clients owe something, and the totals count them all.` }),
        ...(a.slow_payers && { slow_payers: habits.clients.slice(0, SLOW_LISTED).map((c) => ({ ...c, owes_now: balances.get(c.client_id) ?? 0 })), slow_payers_left_out: Math.max(0, habits.clients.length - SLOW_LISTED) }),
        ...(a.by_service ? { by_service: await serviceReport(ctx, range) } : {}),
      };
    },
  }),
  sales_report: tool({
    description: "Quotes sent in a period (default this month): won, lost and still waiting, conversion, average quote, days to approval, by salesperson and lead source, and why quotes were lost.",
    input: z.object({ ...rangeInput, ...companyArg }),
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "reports");
      const range = rangeOf(ctx, a);
      const [quotes, clients, nameOf] = await Promise.all([
        all((f, t) => ctx.db.from("quotes").select("id, status, total, sent_at, approved_at, salesperson_id, created_by, lost_reason, client:clients(lead_source)").eq("company_id", ctx.companyId).gte("sent_at", range.start).lt("sent_at", range.end).order("id").range(f, t)),
        all((f, t) => ctx.db.from("clients").select("id, lead_source").eq("company_id", ctx.companyId).gte("created_at", range.start).lt("created_at", range.end).order("id").range(f, t)),
        teamNames(ctx),
      ]);
      return { period: range, ...salesFigures({ quotes: quotes as never, clients }, nameOf) };
    },
  }),
  job_profit: tool({
    description: "Profit on jobs finished in a period (default this month), worst margin first, with the period's totals: a job counts on the day its last visit was completed, and an active job isn't finished, so it isn't here. For one job at any stage give job_id; for jobs still going, show open; for repeating jobs by the work done in the period, with what they make an hour worked, show repeating. Each job's revenue, labor (approved time at its rate, the rest at the person's current rate), sub and crew pay (agreed, done or paid), expenses and materials at cost (without the labor estimate in a line's cost once the job has labor of its own), profit and margin, and which are below the company's target margin. As on the job page, a material logged against one of the job's lines counts at the amount logged in place of the line's estimate (logged_materials_adjustment is the difference), and an expense marked as already in the line items' costs isn't counted again (expenses_in_line_costs).",
    input: z.object({
      ...rangeInput,
      job_id: z.uuid().optional().describe("One job, finished or not: a one-off over its whole life, a repeating one by the visits done in the period. The choices below don't matter with it."),
      show: z.enum(["finished", "open", "repeating"]).default("finished").describe("open: one-off jobs still going, by what's spent so far (the period doesn't matter)."),
      by: z.enum(["job", "client"]).default("job").describe("For repeating: a row for each job, or for each client."),
      below_margin: z.number().min(-1000).max(100).optional().describe("Only the ones under this profit percent (0: only those losing money). The company's own line is margin_target in the answer."),
      limit: z.number().int().min(1).max(300).default(100).describe("How many jobs to list; the totals count them all."),
      offset: z.number().int().min(0).default(0).describe("next_offset from the last answer, for the next ones."),
      ...companyArg,
    }),
    run: async (ctx, a) => {
      // One job is what its own page shows the same people; lists of them are Finance's.
      requireRole(ctx, OFFICE, "job_costs");
      const range = rangeOf(ctx, a);
      if (a.job_id) return oneJobProfit(ctx, a.job_id, range);
      requireRole(ctx, undefined, "reports");
      if (a.show === "open") return openJobsProfit(ctx, a);
      if (a.show === "repeating") return repeatingReport(ctx, range, a);
      const FINISHED = ["requires_invoicing", "completed"];
      // Finished when its last visit was completed. A job's updated_at isn't that: invoicing one, or
      // fixing a typo on it, moves it. Only a job with no completed visit goes by it.
      const [visits, touched] = await Promise.all([
        all((f, t) =>
          ctx.db
            .from("visits")
            .select("job_id, job:jobs!inner(status)")
            .eq("company_id", ctx.companyId)
            .eq("kind", "job")
            .eq("status", "completed")
            .gte("completed_at", range.start)
            .lt("completed_at", range.end)
            .in("job.status", FINISHED)
            .order("id")
            .range(f, t),
        ),
        all((f, t) => ctx.db.from("jobs").select("id").eq("company_id", ctx.companyId).in("status", FINISHED).gte("updated_at", range.start).lt("updated_at", range.end).order("id").range(f, t)),
      ]);
      const inPeriod = new Set(touched.map((j) => j.id));
      const found = await byJobs([...new Set([...visits.flatMap((v) => (v.job_id ? [v.job_id] : [])), ...inPeriod])], (jobs) =>
        rows(
          ctx.db
            .from("jobs")
            .select("id, number, title, status, kind, financials:job_financials(contract_total), client:clients(display_name), lines:job_line_items(quantity, unit_cost, unit_labor_cost, service_id, unit, parts), visits(completed_at)")
            .in("id", jobs)
            .in("status", FINISHED)
            .eq("visits.kind", "job")
            .eq("visits.status", "completed")
            .order("completed_at", { referencedTable: "visits", ascending: false, nullsFirst: false })
            .limit(1, { referencedTable: "visits" }),
        ),
      );
      const jobs = found.flatMap(({ visits: [last] = [], ...job }) => {
        const done = last?.completed_at ? Date.parse(last.completed_at) : null;
        return (done === null ? inPeriod.has(job.id) : done >= Date.parse(range.start) && done < Date.parse(range.end)) ? [job] : [];
      });
      // Every job is costed before the list is cut, so the totals are the period's and the worst come first.
      const { result } = await costedJobs(ctx, jobs);
      const { page, more, paging } = worstFirst(result.jobs, a, (j) => j.id);
      const repeating = new Set(jobs.filter((j) => j.kind === "recurring").map((j) => j.id));
      const note = [
        ...moreNote(page.length, more, a.offset, "jobs"),
        ...(page.some((j) => repeating.has(j.id)) ? ["A job marked repeating has the price of one visit or month against everything it ever cost, so its margin means little: show repeating has those by period."] : []),
      ].join(" ");
      return {
        period: range,
        finished_by: "The day its last visit was completed; a job with no completed visit, the day it was last changed. Finance → Profit goes by the day a job was last changed, so its list can differ.",
        ...result,
        ...paging,
        total_jobs: jobs.length,
        jobs_below_target: result.below_target.length,
        below_target: result.below_target.filter((id) => page.some((j) => j.id === id)),
        jobs: page.map((j) => (repeating.has(j.id) ? { ...j, repeating: true } : j)),
        ...(more > 0 && { jobs_left_out: more }),
        ...(note && { note }),
      };
    },
  }),
  team_hours_report: tool({
    description: "Time tracked in a period (default this month): paid hours by person and category (breaks count as the company pays them; unpaid break time is listed apart), share on visits, hours waiting for approval, and labor cost (if your role sees job costs).",
    input: z.object({ ...rangeInput, ...companyArg }),
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "reports");
      const range = rangeOf(ctx, a);
      const costs = roleAllows(ctx, OFFICE, "job_costs");
      const [entries, nameOf, rates, company] = await Promise.all([
        all((f, t) => ctx.db.from("time_entries").select("id, user_id, job_id, started_at, ended_at, category, approved_at").eq("company_id", ctx.companyId).gte("started_at", range.start).lt("started_at", range.end).order("id").range(f, t)),
        teamNames(ctx),
        costs ? timeRates(adminClient(ctx.env), ctx.companyId, { from: range.start, to: range.end }) : Promise.resolve({} as Record<string, number>),
        settingsAs(ctx.db, ctx.companyId),
      ]);
      const now = new Date().toISOString();
      const result = teamHours(
        entries.map((e) => ({ ...e, running: !e.ended_at, ended_at: e.ended_at ?? now })),
        (id) => nameOf(id),
        (e) => rates[e.id] ?? 0,
        breakPay(company),
      );
      return costs ? { period: range, ...result } : { period: range, ...result, labor_cost: undefined, by_person: result.by_person.map(({ cost: _, ...p }) => p) };
    },
  }),
};
