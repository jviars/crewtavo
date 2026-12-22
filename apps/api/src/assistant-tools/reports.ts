/**
 * The business's figures, as the Finance page and the home dashboard show them: the same rows and
 * the same sums (packages/core/src/reports.ts), for the same people. The database hides money from
 * roles without it; who sees reports at all (owners, admins and office staff with "Finance and
 * metrics") and job costs is checked here, as the Finance page checks it.
 */
import { breakPay, jobProfit, localDate, localTime, moneyFigures, previousRange, REPORT_PRESETS, resolveRange, salesFigures, serviceFigures, teamHours, type ReportPreset, type ReportRange } from "@crewtavo/core";
import { z } from "zod";
import { keptSettings } from "../lib/keptSettings";
import { adminClient } from "../lib/supabase";
import { timeRates } from "../services/payRates";
import { every } from "../services/scorecards";
import { companyArg, friendly, requireRole, roleAllows, rows, tool, type ToolContext } from "./tool";
import { settingsAs } from "../lib/companySettings";

const OFFICE = ["owner", "admin", "office"] as const;
const rangeInput = {
  range: z.enum(REPORT_PRESETS.map((p) => p.key) as [ReportPreset, ...ReportPreset[]]).default("month").describe("month, last_month, 30d, 90d, quarter, last_quarter, year, last_year, or custom with from and to."),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
};

function rangeOf(ctx: ToolContext, a: { range: ReportPreset; from?: string; to?: string }) {
  const custom = a.from || a.to ? "custom" : a.range;
  return resolveRange(custom, localDate(new Date(), ctx.timezone), ctx.timezone, { from: a.from, to: a.to }, ctx.country);
}

/**
 * Every row, a page at a time in the order the read sets (by id, or a page could repeat a row and
 * skip another), as the Finance page reads them. A range with too much to add up is refused, never
 * added up in part.
 */
const all = <T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> =>
  every<T>((from, to) => page(from, to).then(({ data, error }) => ({ data, error: error && { message: friendly(error.message) } })));

/** What `read` finds for each 200 of the jobs, as one list: 200 ids a request keeps the address short enough. */
const byJobs = async <T>(ids: readonly string[], read: (jobs: string[]) => PromiseLike<T[]>): Promise<T[]> =>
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
      "Money for a period (default this month): invoiced, collected (and vs the period before), tips, card fees, sales tax billed, what's owed and past due now, unpaid invoices by age, payments by method (after refunds; refunded is what was given back), and the 50 clients who owe the most. With by_service, also revenue by price list item: invoices issued in the period, paid or not (not drafts or voided), before tax and after discounts and credits; deposits and progress billing count when the final invoice lists the work; lines not from the price list are Other. With job costs, each item's costs, profit and margin too.",
    input: z.object({ ...rangeInput, by_service: z.boolean().default(false).describe("Also revenue (and, if your role sees job costs, profit) by service."), ...companyArg }),
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "reports");
      requireRole(ctx, undefined, "invoices");
      const range = rangeOf(ctx, a);
      const before = previousRange(range);
      const today = localDate(new Date(), ctx.timezone);
      const [invoices, payments, open, paidBefore, invoicedBefore] = await Promise.all([
        all((f, t) => ctx.db.from("invoices").select("total, tax_amount, issued_on").eq("company_id", ctx.companyId).not("status", "in", "(draft,void)").gte("issued_on", range.from).lte("issued_on", range.to).order("id").range(f, t)),
        all((f, t) => ctx.db.from("payments").select("amount, tip_amount, fee_amount, method, received_at").eq("company_id", ctx.companyId).gte("received_at", range.start).lt("received_at", range.end).order("id").range(f, t)),
        all((f, t) => ctx.db.from("invoices").select("balance_due, due_on, client:clients(id, display_name)").eq("company_id", ctx.companyId).in("status", ["sent", "partially_paid", "overdue"]).order("id").range(f, t)),
        all((f, t) => ctx.db.from("payments").select("amount").eq("company_id", ctx.companyId).gte("received_at", before.start).lt("received_at", before.end).order("id").range(f, t)),
        all((f, t) => ctx.db.from("invoices").select("total").eq("company_id", ctx.companyId).not("status", "in", "(draft,void)").gte("issued_on", before.from).lte("issued_on", before.to).order("id").range(f, t)),
      ]);
      const figures = moneyFigures({ invoices, payments, open: open as never }, today);
      const total = (r: Array<{ amount?: unknown; total?: unknown }>) => Math.round(r.reduce((s, x) => s + Number(x.amount ?? x.total ?? 0), 0) * 100) / 100;
      const owing = figures.client_balances.length;
      return {
        period: range,
        ...figures,
        // A refund is a payment below zero, as Finance → Payments shows them.
        refunded: -total(payments.filter((p) => Number(p.amount) < 0)) || 0,
        collected_previous_period: total(paidBefore),
        invoiced_previous_period: total(invoicedBefore),
        clients_owing: owing,
        client_balances: figures.client_balances.slice(0, 50),
        ...(owing > 50 && { note: `client_balances lists the 50 who owe the most; ${owing - 50} more clients owe something, and the totals count them all.` }),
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
    description: "Profit on jobs finished in a period (default this month), worst margin first, with the period's totals: a job counts on the day its last visit was completed, and an active job (a repeating one still going) isn't finished, so it isn't here. Each job's revenue, labor (approved time at its rate, the rest at the person's current rate), sub and crew pay (agreed, done or paid), expenses and materials at cost (without the labor estimate in a line's cost once the job has labor of its own), profit and margin, and which are below the company's target margin. As on the job page, a material logged against one of the job's lines counts at the amount logged in place of the line's estimate (logged_materials_adjustment is the difference), and an expense marked as already in the line items' costs isn't counted again (expenses_in_line_costs).",
    input: z.object({ ...rangeInput, limit: z.number().int().min(1).max(300).default(100).describe("How many jobs to list; the totals count them all."), ...companyArg }),
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "reports");
      requireRole(ctx, undefined, "job_costs");
      const range = rangeOf(ctx, a);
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
            .select("id, number, title, status, financials:job_financials(contract_total), client:clients(display_name), lines:job_line_items(quantity, unit_cost, unit_labor_cost, service_id, unit, parts), visits(completed_at)")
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
      const ids = jobs.map((j) => j.id);
      const [time, expenses, rates, kept, crewPay, materials] = await Promise.all([
        byJobs(ids, (lot) => all((f, t) => ctx.db.from("time_entries").select("id, job_id, user_id, started_at, ended_at, approved_at").in("job_id", lot).order("id").range(f, t))),
        byJobs(ids, (lot) => all((f, t) => ctx.db.from("expenses").select("job_id, amount, in_line_costs").in("job_id", lot).order("id").range(f, t))),
        jobRates(ctx, ids),
        keptSettings(ctx.db, ctx.companyId),
        // Sub and crew pay (job pay agreed, done or paid), for the office with job costs.
        byJobs(ids, (lot) => rows(ctx.db.rpc("job_pay_costs", { p_jobs: lot }))),
        // Materials logged on the jobs, to count in place of the lines' estimate for them.
        byJobs(ids, (lot) => all((f, t) => ctx.db.from("job_materials").select("job_id, service_id, name, unit, quantity").in("job_id", lot).order("id").range(f, t))),
      ]);
      const target = Number(kept.margin_target ?? 0) || null;
      // Every job is costed before the list is cut, so the totals are the period's and the worst come first.
      const result = jobProfit(jobs as never, time, expenses, (e) => rates[e.id] ?? 0, target, crewPay, materials);
      const listed = result.jobs.sort((x, y) => (x.margin_percent ?? 0) - (y.margin_percent ?? 0)).slice(0, a.limit);
      const left = jobs.length - listed.length;
      return {
        period: range,
        finished_by: "The day its last visit was completed; a job with no completed visit, the day it was last changed. Finance → Profit goes by the day a job was last changed, so its list can differ.",
        ...result,
        total_jobs: jobs.length,
        jobs_below_target: result.below_target.length,
        below_target: result.below_target.filter((id) => listed.some((j) => j.id === id)),
        jobs: listed,
        ...(left > 0 && { jobs_left_out: left, note: `The ${listed.length} jobs with the lowest margins are listed; ${left} more aren't, and the totals count them all.` }),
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
