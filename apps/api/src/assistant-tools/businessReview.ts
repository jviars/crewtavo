/**
 * Tavo looking over the business: what's slipping, what changed against the period before, and where
 * booked time and real time differ. Each part is only for the people whose screens show it, and
 * works its figures out as that screen does (named at each), so the two never disagree. The rest is
 * named as left out rather than read: the database would hand back empty lists, and an empty list
 * reads as "nothing's wrong".
 */
import { addDays, hoursBetween, localDate, previousRange, profitAlertPercent, salesFigures, visitHours, type ReportRange } from "@crewtavo/core";
import { z } from "zod";
import { keptSettings } from "../lib/keptSettings";
import { adminClient } from "../lib/supabase";
import { settingsAs } from "../lib/companySettings";
import { optionPrices } from "../services/sales";
import { scorecardAccess, scorecardReport } from "../services/scorecards";
import { all, byJobs, cents, grouped, OFFICE, rangeInput, rangeOf, repeatingProfit } from "./reports";
import { companyArg, friendly, requireRole, roleAllows, rows, tool, type AnyTool, type ToolContext } from "./tool";

const DAY = 86_400_000;
/** Who works the sales board and requests (the menu's Quotes, apps/web/src/components/shell/nav.ts). */
const SALES = ["owner", "admin", "office", "estimator"] as const;
/** A quote nobody has moved in a week is amber on the sales board (apps/web PipelinePage ageTone). */
const QUIET_DAYS = 7;
/** Home puts a new request in "needs attention" after two days (public.dashboard). */
const UNANSWERED_DAYS = 2;
/** Under 90% on time is amber on the scorecards (apps/web metrics/Scorecards.tsx lowOnTime), from this many timed arrivals: one late morning isn't a habit. */
const ON_TIME = 0.9;
const ARRIVALS = 3;
/**
 * How many of each problem are named: the few that matter in the one look (fewer once many kinds of
 * thing are slipping, so it stays about 6,000 characters), more when one part is asked for.
 */
const NAMED = 3;
const NAMED_OF_MANY = 2;
const MANY = 6;
const NAMED_IN_PART = 15;

/** Something slipping: how many there are, what they come to, the worst of them by name, and the tool with the rest. */
interface Finding {
  what: string;
  count: number;
  value?: number;
  worst?: Array<Record<string, unknown>>;
  more?: string;
}
interface Part {
  findings?: Finding[];
  figures?: Record<string, unknown>;
}

const SECTIONS = ["all", "money", "sales", "clients", "work", "team", "subs"] as const;
type Section = (typeof SECTIONS)[number];

interface Look {
  ctx: ToolContext;
  range: ReportRange;
  before: ReturnType<typeof previousRange>;
  today: string;
  most: number;
  dashboard: () => Promise<Dashboard>;
}
/** The parts of Home's figures (public.dashboard) used here. */
interface Dashboard {
  workflow: {
    requests: { new: number; overdue: number };
    jobs: { to_invoice: number; to_invoice_value: number };
    invoices: { awaiting_value: number; past_due: number; past_due_value: number };
  };
}

const daysSince = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / DAY));
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
/** A name short enough for a list of several. */
const clip = (text: string | null | undefined) => (!text ? undefined : text.length > 30 ? `${text.slice(0, 29).trimEnd()}…` : text);
const total = <T>(list: readonly T[], of: (row: T) => number | string | null | undefined) => cents(list.reduce((s, r) => s + Number(of(r) ?? 0), 0));

async function counted(query: PromiseLike<{ count: number | null; error: { message: string } | null }>): Promise<number> {
  const { count, error } = await query;
  if (error) throw new Error(friendly(error.message));
  return count ?? 0;
}

/** What's owed and past due, and finished work nobody has invoiced: Home's own counts, for those who see invoices. */
async function moneyOwed({ ctx, today, most, dashboard }: Look): Promise<Part> {
  const [home, late, charging] = await Promise.all([
    dashboard(),
    rows(ctx.db.from("invoices").select("id, number, balance_due, due_on, client:clients(display_name)").eq("company_id", ctx.companyId).eq("status", "overdue").order("balance_due", { ascending: false }).order("id").limit(most)),
    // Jobs autopay is about to bill aren't the office's to invoice, and aren't in Home's count.
    all((f, t) => ctx.db.from("autopay_charges").select("job_id").eq("company_id", ctx.companyId).in("status", ["waiting", "charging"]).is("invoice_id", null).not("job_id", "is", null).order("id").range(f, t)),
  ]);
  const autopay = new Set(charging.map((c) => c.job_id));
  const waiting = await rows(
    ctx.db
      .from("jobs")
      .select("id, number, client:clients(display_name), financials:job_financials(contract_total)")
      .eq("company_id", ctx.companyId)
      .eq("job_state", "requires_invoicing")
      .order("updated_at")
      .order("id")
      .limit(Math.min(1000, most + autopay.size)),
  );
  // Jobs billed after each visit stay active, so job_state doesn't have them.
  const byVisit = await rows(
    // A function's rows can only be ordered by a column that is asked for.
    ctx.db.rpc("jobs_with_visits_to_invoice", { p_company: ctx.companyId }).select("id, number, updated_at, client:clients(display_name)").order("updated_at").order("id").limit(Math.min(1000, most + autopay.size)),
  );
  const toInvoice = [
    ...waiting.map((j) => ({ job_id: j.id, number: j.number, client: clip(j.client?.display_name), price: Number(j.financials?.contract_total ?? 0) })),
    ...byVisit.map((j) => ({ job_id: j.id, number: j.number, client: clip(j.client?.display_name), after_each_visit: true })),
  ].filter((j) => !autopay.has(j.job_id));
  const { invoices, jobs } = home.workflow;
  return {
    findings: [
      {
        what: "Overdue invoices",
        count: invoices.past_due,
        value: Number(invoices.past_due_value),
        worst: late.map((i) => ({ invoice_id: i.id, number: i.number, client: clip(i.client?.display_name), owes: Number(i.balance_due), days_late: i.due_on ? daysBetween(i.due_on, today) : undefined })),
        more: "list_invoices status overdue",
      },
      { what: "Finished work not invoiced", count: jobs.to_invoice, value: Number(jobs.to_invoice_value), worst: toInvoice.slice(0, most), more: "list_jobs status ready_to_invoice" },
    ],
  };
}

/** Money in, week by week and against the year's goal, as Home and Finance add it up. */
async function moneyFlow({ ctx, range, before, today, dashboard }: Look, weekly: boolean): Promise<Part> {
  const monday = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
  const weeks = Array.from({ length: 8 }, (_, i) => addDays(monday, -7 * (7 - i)));
  const year = `${today.slice(0, 4)}-01-01`;
  const first = [before.from, weeks[0]!, year].sort()[0]!;
  const last = range.to > today ? range.to : today;
  // The function takes under 1,000 days at a time.
  const spans: Array<[string, string]> = [];
  for (let from = first; from <= last; from = addDays(from, 900)) spans.push([from, addDays(from, 899) < last ? addDays(from, 899) : last]);
  const invoiced = (from: string, to: string) => all((f, t) => ctx.db.from("invoices").select("total").eq("company_id", ctx.companyId).not("status", "in", "(draft,void)").gte("issued_on", from).lte("issued_on", to).order("id").range(f, t));
  const [home, days, now, then, kept] = await Promise.all([
    dashboard(),
    Promise.all(spans.map(([p_from, p_to]) => rows(ctx.db.rpc("collected_by_day", { p_company: ctx.companyId, p_from, p_to })))).then((d) => d.flat()),
    invoiced(range.from, range.to),
    invoiced(before.from, before.to),
    keptSettings(ctx.db, ctx.companyId),
  ]);
  const collected = (from: string, to: string) => total(days.filter((d) => d.day >= from && d.day <= to), (d) => d.collected);
  const goal = Number(kept.revenue_goal ?? 0);
  // Finance's goal bar: an even pace is the same share of the goal as of the year (apps/web finance/goals.tsx).
  const yearEnd = `${today.slice(0, 4)}-12-31`;
  return {
    figures: {
      money: {
        collected: { now: collected(range.from, range.to), before: collected(before.from, before.to) },
        invoiced: { now: total(now, (i) => i.total), before: total(then, (i) => i.total) },
        owed_now: Number(home.workflow.invoices.awaiting_value),
        // By the Monday each starts on; the last one is this week so far.
        ...(weekly && { collected_by_week: Object.fromEntries(weeks.map((w) => [w, collected(w, addDays(w, 6))])) }),
        ...(goal > 0 && { year_goal: { goal, collected: collected(year, today), even_pace: Math.round((goal * (daysBetween(year, today) + 1)) / (daysBetween(year, yearEnd) + 1)) } }),
      },
    },
  };
}

/** One-off jobs under the company's margin: the Jobs page's Below your margin, as the hourly check last found them. */
async function thinJobs({ ctx, most }: Look): Promise<Part> {
  const line = profitAlertPercent(await settingsAs(ctx.db, ctx.companyId));
  if (line === null) return { figures: { margins: "No margin is set to hold one-off jobs to (Settings → Company → Job costing), so they weren't checked: job_profit has each one's." } };
  const { data, count, error } = await ctx.db
    .from("job_profit_alerts")
    .select("job_id, margin, job:jobs!inner(number, status, client:clients(display_name))", { count: "exact" })
    .eq("company_id", ctx.companyId)
    .eq("below", true)
    .neq("job.status", "archived")
    .order("margin")
    .order("job_id")
    .limit(most);
  if (error) throw new Error(friendly(error.message));
  return {
    findings: [
      {
        what: `One-off jobs under your ${line}% margin`,
        count: count ?? data.length,
        worst: data.map((r) => ({ job_id: r.job_id, number: r.job?.number, client: clip(r.job?.client?.display_name), margin_percent: Number(r.margin) })),
        more: "job_profit with job_id, or show open",
      },
    ],
  };
}

/** Repeating jobs that make less than the company's margin, or lose money when it has none set, by the period's work. */
async function thinRepeating({ ctx, range, most }: Look): Promise<Part> {
  const [{ jobs }, settings, kept] = await Promise.all([repeatingProfit(ctx, range), settingsAs(ctx.db, ctx.companyId), keptSettings(ctx.db, ctx.companyId)]);
  const line = profitAlertPercent(settings) ?? (Number(kept.margin_target ?? 0) || 0);
  const thin = jobs
    .filter((j) => j.revenue > 0 && (j.profit / j.revenue) * 100 < line)
    .sort((a, b) => a.profit / a.revenue - b.profit / b.revenue || (a.id < b.id ? -1 : 1));
  return {
    findings: [
      {
        what: line ? `Repeating jobs under a ${line}% margin` : "Repeating jobs losing money",
        count: thin.length,
        worst: thin.slice(0, most).map((j) => ({ job_id: j.id, number: j.number, client: clip(j.client), margin_percent: Math.round((j.profit / j.revenue) * 100), profit: j.profit, revenue_per_hour: j.hours > 0 ? cents(j.revenue / j.hours) : undefined })),
        more: "job_profit show repeating",
      },
    ],
  };
}

/**
 * The sales board (apps/web pipeline/PipelinePage.tsx): each stage with its count, value and how long
 * since its oldest card moved, and what's gone quiet on it. A quote that offers options is worth its
 * cheapest one until it's signed, as listPrice has it (apps/web quotes/options.ts).
 */
async function board({ ctx, most, dashboard }: Look): Promise<Part> {
  const closedSince = new Date(Date.now() - 30 * DAY).toISOString();
  const quotes = (statuses: string[], since?: string) =>
    all((f, t) => {
      const q = ctx.db
        .from("quotes")
        .select("id, number, status, total, tax_rate, discount_amount, updated_at, promo:promo_codes(kind, value), client:clients(display_name), options:quote_options!quote_options_quote_fkey(id)")
        .eq("company_id", ctx.companyId)
        .eq("is_template", false)
        .in("status", statuses as never);
      return (since ? q.gte("updated_at", since) : q).order("id").range(f, t);
    });
  const [home, open, closed, requests, unanswered] = await Promise.all([
    dashboard(),
    quotes(["draft", "sent", "changes_requested", "approved"]),
    quotes(["converted", "lost"], closedSince),
    all((f, t) => ctx.db.from("requests").select("id, status, updated_at").eq("company_id", ctx.companyId).in("status", ["new", "assessment_scheduled", "assessment_complete"]).order("id").range(f, t)),
    rows(
      ctx.db
        .from("requests")
        .select("id, number, created_at, assigned_to, client:clients(display_name)")
        .eq("company_id", ctx.companyId)
        .eq("status", "new")
        .lt("created_at", new Date(Date.now() - UNANSWERED_DAYS * DAY).toISOString())
        .order("created_at")
        .order("id")
        .limit(most),
    ),
  ]);
  const withOptions = [...open, ...closed].filter((q) => q.options.length && !["approved", "converted"].includes(q.status)).map((q) => q.id);
  const lines = new Map((await byJobs(withOptions, (ids) => rows(ctx.db.from("quotes").select("id, lines:quote_line_items(option_id, quantity, unit_price, taxable, optional, selected)").in("id", ids)))).map((q) => [q.id, q.lines]));
  const priced = (list: typeof open) =>
    list.map((q) => {
      const own = lines.get(q.id);
      const prices = own ? optionPrices({ tax_rate: Number(q.tax_rate ?? 0), discount_amount: Number(q.discount_amount ?? 0), promo: q.promo as never, lines: own as never, options: q.options }) : [];
      return { id: q.id, number: q.number, status: q.status, client: clip(q.client?.display_name), value: prices.length ? Math.min(...prices) : Number(q.total ?? 0), days: daysSince(q.updated_at) };
    });
  const cards = priced(open);
  const done = priced(closed);
  const sum = (list: typeof cards) => ({ count: list.length, value: total(list, (q) => q.value) });
  const stage = (statuses: string[]) => {
    const own = cards.filter((q) => statuses.includes(q.status));
    return { ...sum(own), ...(own.length > 0 && { oldest_days: Math.max(...own.map((q) => q.days)) }) };
  };
  const asked = (statuses: string[]) => {
    const own = requests.filter((r) => statuses.includes(r.status));
    return { count: own.length, ...(own.length > 0 && { oldest_days: Math.max(...own.map((r) => daysSince(r.updated_at))) }) };
  };
  const finding = (what: string, own: typeof cards, status: string): Finding => ({
    what,
    ...sum(own),
    worst: own.sort((a, b) => b.value - a.value || (a.id < b.id ? -1 : 1)).slice(0, most).map((q) => ({ quote_id: q.id, number: q.number, client: q.client, value: q.value, days: q.days })),
    more: `list_quotes status ${status}`,
  });
  return {
    findings: [
      {
        what: `Requests nobody answered in ${UNANSWERED_DAYS} days`,
        count: home.workflow.requests.overdue,
        worst: unanswered.map((r) => ({ request_id: r.id, number: r.number, client: clip(r.client?.display_name), days: daysSince(r.created_at), ...(!r.assigned_to && { nobody_has_it: true }) })),
        more: "list_requests status new",
      },
      finding("Quotes the client wants changed", cards.filter((q) => q.status === "changes_requested"), "changes_requested"),
      finding(`Sent quotes quiet for ${QUIET_DAYS} days or more`, cards.filter((q) => q.status === "sent" && q.days >= QUIET_DAYS), "sent"),
      finding("Approved quotes not made into jobs", cards.filter((q) => q.status === "approved"), "approved"),
    ],
    figures: {
      sales_board: {
        new_requests: asked(["new"]),
        to_assess: asked(["assessment_scheduled", "assessment_complete"]),
        drafts: stage(["draft"]),
        with_client: stage(["sent", "changes_requested"]),
        approved: stage(["approved"]),
        last_30_days: { won: sum(done.filter((q) => q.status === "converted")), lost: sum(done.filter((q) => q.status === "lost")) },
      },
    },
  };
}

/** Quotes sent and won against the period before, as sales_report counts them (core salesFigures). */
async function quotesSent({ ctx, range, before }: Look): Promise<Part> {
  const sent = async (r: { start: string; end: string }) => {
    const quotes = await all((f, t) => ctx.db.from("quotes").select("status, total, sent_at, approved_at").eq("company_id", ctx.companyId).gte("sent_at", r.start).lt("sent_at", r.end).order("id").range(f, t));
    const s = salesFigures({ quotes: quotes as never, clients: [] }, () => "");
    return { sent: s.sent, sent_value: s.sent_value, won: s.won, won_value: s.won_value, won_percent: s.conversion_percent };
  };
  const [now, then] = await Promise.all([sent(range), sent(before)]);
  return { figures: { quotes_sent: { now, before: then } } };
}

/** Repeating jobs still open with no visit ahead of them (list_jobs' unscheduled; a paused one isn't). */
async function notBooked({ ctx, today, most }: Look): Promise<Part> {
  const { data, count, error } = await ctx.db
    .from("jobs")
    .select("id, number, ends_on, client:clients(display_name)", { count: "exact" })
    .eq("company_id", ctx.companyId)
    .eq("kind", "recurring")
    .eq("job_state", "unscheduled")
    .order("updated_at")
    .order("id")
    .limit(most);
  if (error) throw new Error(friendly(error.message));
  return {
    findings: [
      {
        what: "Repeating jobs with nothing booked",
        count: count ?? data.length,
        worst: data.map((j) => ({ job_id: j.id, number: j.number, client: clip(j.client?.display_name), ...(j.ends_on && j.ends_on < today && { ended_on: j.ends_on }) })),
        more: "list_jobs status unscheduled, kind recurring",
      },
    ],
  };
}

/** New clients against the period before and where they came from, as Metrics → Clients counts them. */
async function newClients({ ctx, range, before, most }: Look): Promise<Part> {
  const [created, then] = await Promise.all([
    all((f, t) => ctx.db.from("clients").select("id, lead_source").eq("company_id", ctx.companyId).gte("created_at", range.start).lt("created_at", range.end).order("id").range(f, t)),
    counted(ctx.db.from("clients").select("id", { count: "exact", head: true }).eq("company_id", ctx.companyId).gte("created_at", before.start).lt("created_at", before.end)),
  ]);
  const sources = [...grouped(created, (c) => clip(c.lead_source?.trim()) ?? "Not recorded")].map(([source, own]) => ({ source, count: own.length })).sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));
  const listed = sources.slice(0, Math.max(most, 5));
  const rest = total(sources.slice(listed.length), (s) => s.count);
  return { figures: { new_clients: { now: created.length, before: then, from: Object.fromEntries(listed.map((s) => [s.source, s.count])), ...(rest > 0 && { from_elsewhere: rest }) } } };
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** Visits, requests and jobs finished against the period before, and the busiest day, as Metrics → Work has them (apps/web metrics/Work.tsx). */
async function workDone({ ctx, range, before, today }: Look): Promise<Part> {
  const finished = (r: { start: string; end: string }) =>
    counted(ctx.db.from("jobs").select("id", { count: "exact", head: true }).eq("company_id", ctx.companyId).in("status", ["requires_invoicing", "completed"]).gte("updated_at", r.start).lt("updated_at", r.end));
  const asked = (r: { start: string; end: string }) => counted(ctx.db.from("requests").select("id", { count: "exact", head: true }).eq("company_id", ctx.companyId).gte("created_at", r.start).lt("created_at", r.end));
  const [visits, visitsBefore, requests, requestsBefore, jobs, jobsBefore] = await Promise.all([
    all((f, t) => ctx.db.from("visits").select("id, completed_at").eq("company_id", ctx.companyId).eq("status", "completed").in("kind", ["job", "assessment"]).gte("completed_at", range.start).lt("completed_at", range.end).order("id").range(f, t)),
    counted(ctx.db.from("visits").select("id", { count: "exact", head: true }).eq("company_id", ctx.companyId).eq("status", "completed").in("kind", ["job", "assessment"]).gte("completed_at", before.start).lt("completed_at", before.end)),
    asked(range),
    asked(before),
    finished(range),
    finished(before),
  ]);
  // Each weekday's visits over how many of it there have been in the range (apps/web metricsData.ts weekdayAverages).
  const perDay = new Map<string, number>();
  for (const v of visits) {
    const day = localDate(new Date(v.completed_at!), ctx.timezone);
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
  }
  const week = WEEKDAYS.map((day) => ({ day, days: 0, done: 0 }));
  for (let d = range.from; d <= (range.to < today ? range.to : today); d = addDays(d, 1)) {
    const own = week[(new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7]!;
    own.days++;
    own.done += perDay.get(d) ?? 0;
  }
  const each = (list: typeof week) => {
    const days = list.reduce((s, w) => s + w.days, 0);
    return days ? Math.round((list.reduce((s, w) => s + w.done, 0) / days) * 10) / 10 : 0;
  };
  const busiest = [...week].sort((a, b) => each([b]) - each([a]))[0]!;
  return {
    figures: {
      work: {
        visits_done: { now: visits.length, before: visitsBefore },
        visits_a_weekday: each(week.slice(0, 5)),
        ...(visits.length > 0 && { busiest_day: `${busiest.day}, ${each([busiest])} visits` }),
        requests: { now: requests, before: requestsBefore },
        jobs_finished: { now: jobs, before: jobsBefore },
      },
    },
  };
}

/**
 * The team's scorecards (services/scorecards.ts, which holds them to who sees them on screen: owners
 * and admins everyone, office staff one person at a time, money for those who see invoices). Reviews
 * stay out: what they say is clients' own words. `each`: every person's card, not only what's slipping.
 */
async function teamCards({ ctx, range, most }: Look, each: boolean, person?: string): Promise<Part> {
  const report = await scorecardReport({ admin: adminClient(ctx.env), companyId: ctx.companyId, role: ctx.role, permissions: ctx.permissions }, { from: range.from, to: range.to, user_id: person });
  const share = (n: number | null) => (n === null ? null : Math.round(n * 100));
  const visit = (id: string) => {
    const v = report.visits[id];
    return { visit_id: id, client: clip(v?.client), date: v?.date, ...(v?.job_id && { job_id: v.job_id }) };
  };
  const people = [...report.people].sort((a, b) => b.visits - a.visits || (a.user_id < b.user_id ? -1 : 1));
  const late = people
    .filter((p) => p.on_time_rate !== null && p.on_time_rate < ON_TIME && p.timed_arrivals >= ARRIVALS)
    .sort((a, b) => a.on_time_rate! - b.on_time_rate! || (a.user_id < b.user_id ? -1 : 1));
  // A crew's callback is on each of their cards: once here, with who was on it.
  const backs = [...grouped(people.flatMap((p) => p.callbacks.map((c) => ({ ...c, name: p.name }))), (c) => c.visit_id).values()].sort((a, b) => a[0]!.days - b[0]!.days || (a[0]!.visit_id < b[0]!.visit_id ? -1 : 1));
  const arrivals = people.flatMap((p) => p.late.map((l) => ({ ...l, name: p.name }))).sort((a, b) => b.minutes_late - a.minutes_late || (a.visit_id < b.visit_id ? -1 : 1));
  const team = report.team;
  const shown = people.slice(0, 30);
  return {
    findings: [
      {
        what: "People on time under 90%",
        count: late.length,
        worst: late.slice(0, most).map((p) => ({ user_id: p.user_id, name: p.name, on_time_percent: share(p.on_time_rate), late: p.late.length, of: p.timed_arrivals })),
        ...(!each && { more: "business_review section team" }),
      },
      {
        what: `Finished visits gone back to within ${report.callback_days} days`,
        count: backs.length,
        worst: backs.slice(0, most).map((c) => ({ ...visit(c[0]!.visit_id), back_after_days: c[0]!.days, who: c.map((x) => x.name).slice(0, 4).join(", ") })),
        ...(!each && { more: "business_review section team" }),
      },
    ],
    figures: {
      ...(team && {
        team: {
          people: people.length,
          visits: team.visits,
          hours: cents(team.hours),
          ...(report.money && { revenue_per_hour: team.revenue_per_hour }),
          on_time_percent: share(team.on_time_rate),
        },
      }),
      ...(each && {
        each_person: shown.map((p) => ({
          user_id: p.user_id,
          name: p.name,
          visits: p.visits,
          hours: cents(p.hours),
          ...(report.money && { revenue: cents(p.revenue), revenue_per_hour: p.revenue_per_hour, average_visit: p.avg_ticket }),
          on_time_percent: share(p.on_time_rate),
          late: p.late.length,
          callbacks: p.callbacks.length,
          quotes_sent: p.quotes_sent,
          quotes_won: p.quotes_won,
        })),
        ...(people.length > shown.length && { people_left_out: people.length - shown.length }),
        latest_arrivals: arrivals.slice(0, most).map((l) => ({ name: l.name, minutes_late: l.minutes_late, ...visit(l.visit_id) })),
        ...(arrivals.length > most && { late_arrivals_left_out: arrivals.length - most }),
      }),
    },
  };
}

/** What subs are owed for work that's done, what they've been paid this year, and offers out, as Subcontractors adds them up (apps/web subs/payData.ts). */
async function subsPay({ ctx, today, most }: Look, each: boolean): Promise<Part> {
  const year = rangeOf(ctx, { range: "year" });
  const pay = () => ctx.db.from("job_pay").select("subcontractor_id, total, earned_on, paid_amount, respond_by, sub:subcontractors(name)").eq("company_id", ctx.companyId).not("subcontractor_id", "is", null);
  const [owed, paid, offers] = await Promise.all([
    all((f, t) => pay().eq("status", "done").order("id").range(f, t)),
    all((f, t) => pay().eq("status", "paid").gte("paid_at", year.start).lt("paid_at", year.end).order("id").range(f, t)),
    all((f, t) => pay().eq("status", "offered").order("id").range(f, t)),
  ]);
  const subs = [...grouped(owed, (p) => p.subcontractor_id)]
    .map(([subcontractor_id, own]) => {
      const oldest = own.map((p) => p.earned_on).filter((d) => d !== null).sort()[0];
      return { subcontractor_id, name: clip(own[0]!.sub?.name), owed: total(own, (p) => p.total), jobs: own.length, ...(oldest && { oldest_days: daysBetween(oldest, today) }) };
    })
    .sort((a, b) => b.owed - a.owed || (a.subcontractor_id! < b.subcontractor_id! ? -1 : 1));
  return {
    figures: {
      subs: {
        owed_now: total(owed, (p) => p.total),
        subs_owed: subs.length,
        ...(each && { owed_most: subs.slice(0, most) }),
        paid_this_year: total(paid, (p) => p.paid_amount),
        offers_waiting: { count: offers.length, value: total(offers, (p) => p.total) },
      },
    },
  };
}

/** How long someone was at a visit, in minutes: its people's time there, with the parts they overlap counted once. */
function minutesThere(spells: ReadonlyArray<{ started_at: string; ended_at: string | null }>): number {
  let [there, until] = [0, 0];
  for (const { started_at, ended_at } of [...spells].sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at))) {
    const [from, to] = [Math.max(Date.parse(started_at), until), Date.parse(ended_at!)];
    if (to > from) there += to - from;
    until = Math.max(until, to);
  }
  return there / 60_000;
}

/** The middle one, so one forgotten clock-out doesn't move it. */
function median(list: readonly number[]): number {
  const sorted = [...list].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Lengths are booked to five minutes; a gap under that isn't one. */
const STEP = 5;

export const reviewTools = {
  business_review: tool({
    description:
      "One look over the business, against the same length of time before. Start here for how things are going, what's slipping, or what to fix. slipping has the problems found, money first, each with its count, value, the worst few by name and id, and the tool with the rest; checked_and_fine is what had none. figures has visits done and the busiest day, money in and the year's goal, the sales board with ages, new clients and their sources, the team and sub pay. A person gets only what their role shows them: say what left_out lists. section gives one part in more detail: money adds each of the last 8 weeks, team each person's revenue an hour, on-time arrivals and callbacks, subs who is owed what. It doesn't look at how days are laid out (schedule_overview) or visit lengths (booked_vs_worked).",
    input: z.object({
      ...rangeInput,
      range: rangeInput.range.removeDefault().default("30d").describe("Default 30d. custom with from and to."),
      section: z.enum(SECTIONS).default("all").describe("One part, with longer lists."),
      person_id: z.uuid().optional().describe("One team member's scorecard (user_id); office staff see one person at a time."),
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      const range = rangeOf(ctx, a);
      const section: Section = a.person_id ? "team" : a.section;
      let home: Promise<Dashboard> | undefined;
      const look: Look = {
        ctx,
        range,
        before: previousRange(range),
        today: localDate(new Date(), ctx.timezone),
        most: section === "all" ? NAMED : NAMED_IN_PART,
        dashboard: () => (home ??= Promise.resolve(ctx.db.rpc("dashboard", { p_company: ctx.companyId }, { get: true })).then(({ data, error }) => {
          if (error) throw new Error(friendly(error.message));
          return data as unknown as Dashboard;
        })),
      };
      const [reports, invoices, costs] = [roleAllows(ctx, OFFICE, "reports"), roleAllows(ctx, OFFICE, "invoices"), roleAllows(ctx, OFFICE, "job_costs")];
      const team = scorecardAccess(ctx.role, ctx.permissions);
      // Who sees each part is what its own screen asks (named at each part). In Home's order: money first.
      const parts: Array<{ in: Section; name: string; sees: boolean; read: () => Promise<Part> }> = [
        { in: "money", name: "what's owed and work to invoice", sees: invoices, read: () => moneyOwed(look) },
        { in: "money", name: "one-off jobs' margins", sees: costs, read: () => thinJobs(look) },
        { in: "money", name: "repeating jobs' margins", sees: costs && reports, read: () => thinRepeating(look) },
        { in: "sales", name: "the sales board and requests", sees: roleAllows(ctx, SALES), read: () => board(look) },
        { in: "clients", name: "repeating jobs with nothing booked", sees: roleAllows(ctx, SALES), read: () => notBooked(look) },
        { in: "team", name: a.person_id || !team ? "the team's scorecards" : "the whole team's scorecards (yours are one person at a time, with person_id)", sees: Boolean(team && (team.team || a.person_id)), read: () => teamCards(look, section === "team", a.person_id) },
        { in: "work", name: "work done against the period before", sees: reports, read: () => workDone(look) },
        { in: "money", name: "money in against the period before", sees: reports && invoices, read: () => moneyFlow(look, section === "money") },
        { in: "sales", name: "quotes sent and won against the period before", sees: reports, read: () => quotesSent(look) },
        { in: "clients", name: "new clients", sees: reports, read: () => newClients(look) },
        { in: "subs", name: "what subs are owed", sees: roleAllows(ctx, OFFICE, "subs"), read: () => subsPay(look, section === "subs") },
      ];
      const asked = parts.filter((p) => section === "all" || p.in === section);
      const seen = asked.filter((p) => p.sees);
      const left = asked.filter((p) => !p.sees).map((p) => p.name);
      if (!seen.length) throw new Error(section === "team" && team ? "You see one person's scorecard at a time: say whose." : "Your role in Crewtavo doesn't show you that. An owner or admin can change your role.");
      const found = await Promise.all(seen.map((p) => p.read()));
      const findings = found.flatMap((p) => p.findings ?? []);
      const fine = findings.filter((f) => !f.count).map((f) => f.what);
      const wrong = findings.filter((f) => f.count > 0);
      const named = section === "all" && wrong.length > MANY ? NAMED_OF_MANY : look.most;
      return {
        period: { from: range.from, to: range.to },
        before: { from: look.before.from, to: look.before.to },
        slipping: wrong.map((f) => ({ ...f, worst: f.worst?.slice(0, named) })),
        ...(fine.length > 0 && { checked_and_fine: fine }),
        figures: Object.assign({}, ...found.map((p) => p.figures ?? {})) as Record<string, unknown>,
        ...(left.length > 0 && { left_out: left }),
      };
    },
  }),
  booked_vs_worked: tool({
    description:
      "How long repeating jobs' visits really take against how long they're booked for, over a period (default the last 90 days), biggest gap first, with the length each should be. Worked is how long someone was there, from time logged on the visit (a crew of two there for 30 minutes is 30), and the middle visit is used, so one forgotten clock-out doesn't count. Jobs with fewer than min_visits timed visits are only counted (too_few_visits), and visits with no time logged are counted apart. It changes nothing: update_job's duration_min sets a job's length. For what the hours cost, use job_profit show repeating.",
    input: z.object({
      ...rangeInput,
      range: rangeInput.range.removeDefault().default("90d").describe("Default 90d. custom with from and to."),
      by: z.enum(["job", "property"]).default("job"),
      client_id: z.uuid().optional().describe("Only this client's."),
      min_visits: z.number().int().min(1).max(50).default(3).describe("How many timed visits it takes to say."),
      limit: z.number().int().min(1).max(100).default(20),
      offset: z.number().int().min(0).default(0),
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "reports");
      const range = rangeOf(ctx, a);
      const visits = await all((f, t) =>
        ctx.db.from("visits").select("id, job_id, starts_at, ends_at, property:properties(id, line1)").eq("company_id", ctx.companyId).eq("kind", "job").eq("status", "completed").gte("completed_at", range.start).lt("completed_at", range.end).order("id").range(f, t),
      );
      const [found, time] = await Promise.all([
        byJobs([...new Set(visits.flatMap((v) => (v.job_id ? [v.job_id] : [])))], (ids) => {
          const q = ctx.db.from("jobs").select("id, number, title, visit_duration_min, client:clients(id, display_name), property:properties(id, line1)").eq("company_id", ctx.companyId).eq("kind", "recurring").in("id", ids);
          return rows(a.client_id ? q.eq("client_id", a.client_id) : q);
        }),
        // From the day before: a visit finished on the first day can have been started late the night before.
        all((f, t) => ctx.db.from("time_entries").select("id, visit_id, user_id, started_at, ended_at").eq("company_id", ctx.companyId).eq("category", "visit").not("visit_id", "is", null).gte("started_at", new Date(Date.parse(range.start) - DAY).toISOString()).lt("started_at", range.end).order("id").range(f, t)),
      ]);
      const jobs = new Map(found.map((j) => [j.id, j]));
      const spells = grouped(time, (e) => e.visit_id);
      const compared = visits.flatMap((v) => {
        const job = v.job_id ? jobs.get(v.job_id) : undefined;
        if (!job) return [];
        const own = spells.get(v.id) ?? [];
        // A clock still running on it says nothing yet.
        const timed = own.length > 0 && own.every((e) => e.ended_at);
        return [{ job, property: v.property ?? job.property, booked: visitHours({ ...v, job }) * 60, worked: timed ? minutesThere(own) : null, people: new Set(own.map((e) => e.user_id)).size, unset: !(v.starts_at && v.ends_at) && !job.visit_duration_min }];
      });
      const groups = [...grouped(compared, (v) => (a.by === "job" ? v.job.id : (v.property?.id ?? "none")))].map(([id, own]) => {
        const timed = own.filter((v) => v.worked !== null);
        const [first] = own;
        const booked = Math.round(median(own.map((v) => v.booked)));
        const worked = timed.length ? Math.round(median(timed.map((v) => v.worked!))) : null;
        const gap = worked === null ? 0 : worked - booked;
        return {
          id,
          own,
          timed: timed.length,
          gap,
          row: {
            ...(a.by === "job" ? { job_id: id, number: first!.job.number, title: first!.job.title } : { property_id: id === "none" ? null : id, address: first!.property?.line1 ?? null, job_ids: [...new Set(own.map((v) => v.job.id))].slice(0, 5) }),
            client: first!.job.client?.display_name ?? "",
            booked_minutes: booked,
            worked_minutes: worked,
            gap_minutes: gap,
            suggested_minutes: worked === null || Math.abs(gap) < STEP ? booked : Math.max(STEP, Math.round(worked / STEP) * STEP),
            gap_hours_in_period: cents(timed.reduce((s, v) => s + v.worked! - v.booked, 0) / 60),
            people: timed.length ? Math.round((timed.reduce((s, v) => s + v.people, 0) / timed.length) * 10) / 10 : 0,
            visits_timed: timed.length,
            ...(own.length > timed.length && { visits_without_time: own.length - timed.length }),
            // Nobody set a length: the schedule takes it as an hour.
            ...(own.some((v) => v.unset) && { length_not_set: true }),
          },
        };
      });
      const enough = groups.filter((g) => g.timed >= a.min_visits).sort((x, y) => Math.abs(y.gap) - Math.abs(x.gap) || (x.id < y.id ? -1 : 1));
      const page = enough.slice(a.offset, a.offset + a.limit);
      const next = a.offset + page.length;
      const timed = compared.filter((v) => v.worked !== null);
      return {
        period: { from: range.from, to: range.to },
        total: enough.length,
        next_offset: page.length && next < enough.length ? next : null,
        [a.by === "job" ? "jobs" : "properties"]: page.map((g) => g.row),
        running_over: enough.filter((g) => g.gap >= STEP).length,
        running_under: enough.filter((g) => g.gap <= -STEP).length,
        about_right: enough.filter((g) => Math.abs(g.gap) < STEP).length,
        too_few_visits: groups.length - enough.length,
        visits_timed: timed.length,
        visits_without_time: compared.length - timed.length,
        ...(!compared.length && { note: "No visits of repeating jobs were finished in these dates. Only repeating jobs are compared." }),
        ...(compared.length > 0 && !timed.length && { note: "Nobody logged time on these visits, so there's nothing to compare: crews clock in on the visit for that." }),
      };
    },
  }),
} satisfies Record<string, AnyTool>;
