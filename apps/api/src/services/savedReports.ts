/**
 * Saved and emailed reports (Metrics → Saved; supabase/migrations/20261211141000_saved_reports.sql,
 * packages/core/src/savedReports.ts for the rules in words).
 *
 * A saved report is a Metrics view with its dates and filters. Scheduled, the database queues it in
 * the outbox when it's due (claim_saved_reports, the "reports" task), and the outbox sends it here
 * (sendSavedReport): to each person on its list who still may see it and hasn't stopped it, with the
 * figures worked out as the page works them out, for that person's own role and areas, as a PDF
 * and/or a CSV for each table. Reads use the server's key, so who sees what is checked here, by
 * the same rules the page and the database keep (mayReceiveReport; labor cost needs job costs, the
 * scorecards' money needs invoices, referrals need marketing).
 */
import {
  breakPay,
  callbackDays,
  fileSlug,
  isRole,
  localDate,
  mayReceiveReport,
  memberPermissions,
  reportCsv,
  reportPeriod,
  resolveRange,
  SAVED_REPORT_VIEWS,
  scheduleWords,
  scorecardColumns,
  scorecardRow,
  teamHours,
  addDays,
  TIME_KIND_LABELS,
  type Permission,
  type ReportPreset,
  type ReportRange,
  type ReportSchedule,
  type Role,
  type SavedReportFilters,
  type SavedReportView,
} from "@crewtavo/core";
import { marketingOn } from "@crewtavo/core/marketing";
import { formatter } from "@crewtavo/core/format";
import { isLocale, translator, type Locale, type Translate } from "@crewtavo/core/i18n";
import { translateLine } from "@crewtavo/core/i18n/patterns";
import type { Env } from "../env";
import { signToken, verifyToken } from "../lib/crypto";
import { renderEmail } from "../lib/email";
import { must } from "../lib/http";
import { sendEmail } from "../lib/notify";
import type { EmailAttachment } from "../lib/smtp";
import type { Db } from "../lib/supabase";
import type { ReportPdfView } from "../pdf/report";
import { reportPdf } from "./documentPdf";
import { timeRates } from "./payRates";
import { every, scorecardReport } from "./scorecards";

/* ------------------------------------------------------------------ What a report holds */

export type ColumnKind = "text" | "count" | "money" | "hours" | "percent" | "date";
export interface ReportColumn { key: string; label: string; kind?: ColumnKind }
export interface ReportTable { key: string; title: string; count?: string | null; empty: string; columns: ReportColumn[]; rows: Array<Record<string, string | number | null>> }
export interface ReportStat { label: string; value: string; note?: string | null }
export interface ReportDoc { view: SavedReportView; period: ReportRange; subject?: string | null; stats: ReportStat[]; tables: ReportTable[] }

export interface ReportCompany { name: string; timezone: string; country: string | null; currency: string | null; settings: Record<string, unknown> | null; email?: string | null }

/** Who the report is made for: their role and areas decide what's in it. */
export interface ReportScope {
  /** The server's key: reads aren't limited by the database, so who sees what is checked here. */
  admin: Db;
  companyId: string;
  role: Role;
  permissions: readonly Permission[];
  company: ReportCompany;
  /** Whose copy it is: their profile's language, English until people may choose one. */
  locale?: Locale | null;
}

export interface SavedReportRow {
  id: string;
  company_id: string;
  name: string;
  view: string;
  range_preset: string;
  range_from: string | null;
  range_to: string | null;
  filters: unknown;
  schedule: string;
  send_day: number;
  formats: string[];
  next_send_at: string | null;
  last_sent_at: string | null;
  created_by: string | null;
}

export const REPORT_FIELDS = "id, company_id, name, view, range_preset, range_from, range_to, filters, schedule, send_day, formats, next_send_at, last_sent_at, created_by";

/** A saved report's own filters, as kept: on scorecards, one person and the callback window. */
export function reportFilters(view: string, filters: unknown): SavedReportFilters {
  if (view !== "scorecards" || !filters || typeof filters !== "object") return {};
  const f = filters as Record<string, unknown>;
  return { person: typeof f.person === "string" ? f.person : null, callback_days: callbackDays(f.callback_days) };
}

/* ------------------------------------------------------------------ Reading */

async function inChunks<T>(ids: readonly string[], read: (ids: string[]) => PromiseLike<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 200) out.push(...(await read(ids.slice(i, i + 200))));
  return out;
}

const EN = translator("en");

/** Names by user id, for the people named; anyone gone is a former team member. */
async function names(admin: Db, ids: Iterable<string | null>, t: Translate = EN): Promise<(id: string | null) => string> {
  const wanted = [...new Set([...ids].filter((id): id is string => Boolean(id)))];
  const profiles = await inChunks(wanted, async (chunk) => must(await admin.from("profiles").select("user_id, full_name").in("user_id", chunk)));
  const byId = new Map(profiles.map((p) => [p.user_id, p.full_name?.trim() || t("Team member")]));
  return (id) => (id ? (byId.get(id) ?? t("Former team member")) : t("Unassigned"));
}

export interface TeamAccess { user_id: string; role: Role; permissions: Permission[]; name: string; email: string | null; locale: Locale | null }

/** The company's active team members, with their role, areas, name and email. The fallback name is in the reader's language. */
export async function teamAccess(admin: Db, companyId: string, t: Translate = EN): Promise<Map<string, TeamAccess>> {
  const members = must(await admin.from("memberships").select("user_id, role, role_id").eq("company_id", companyId).eq("active", true));
  const roleIds = [...new Set(members.flatMap((m) => (m.role_id ? [m.role_id] : [])))];
  const [roles, profiles] = await Promise.all([
    roleIds.length ? must(await admin.from("company_roles").select("id, permissions").eq("company_id", companyId).in("id", roleIds)) : [],
    inChunks(members.map((m) => m.user_id), async (chunk) => must(await admin.from("profiles").select("user_id, full_name, email, locale").in("user_id", chunk))),
  ]);
  const custom = new Map(roles.map((r) => [r.id, r.permissions ?? []]));
  const people = new Map(profiles.map((p) => [p.user_id, p]));
  const out = new Map<string, TeamAccess>();
  for (const m of members) {
    if (!isRole(m.role)) continue;
    const p = people.get(m.user_id);
    out.set(m.user_id, { user_id: m.user_id, role: m.role, permissions: memberPermissions(m.role, m.role_id ? (custom.get(m.role_id) ?? []) : null), name: p?.full_name?.trim() || p?.email || t("Team member"), email: p?.email ?? null, locale: isLocale(p?.locale) ? p.locale : null });
  }
  return out;
}

/* ------------------------------------------------------------------ Writing figures */

const DONE_QUOTES = new Set(["approved", "converted"]);

function writer(company: ReportCompany, t: Translate = EN) {
  const format = formatter(t.locale, { country: company.country, currency: company.currency });
  const money = (n: number) => format.money(n, { maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2, minimumFractionDigits: Math.abs(n) >= 1000 || Number.isInteger(n) ? 0 : 2 });
  const number = (n: number, digits = 0) => format.number(n, digits, 0);
  const hours = (n: number) => (n > 0 && n < 1 ? `${Math.max(1, Math.round(n * 60))} min` : `${number(n, n < 10 && n % 1 ? 1 : 0)} h`);
  const pct = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 100)}%` : "0%");
  const date = (d: string) => format.date(`${d.slice(0, 10)}T12:00:00Z`, { timeZone: "UTC" });
  const month = (d: string) => format.date(`${d.slice(0, 10)}T12:00:00Z`, { month: "long", day: undefined, timeZone: "UTC" });
  const made = (at: Date, timeZone: string | null | undefined) => format.dateTime(at, timeZone ?? undefined, { weekday: undefined, year: "numeric", hour: "numeric" });
  const people = (n: number) => t.plural(n, { one: "{count} person", other: "{count} people" }, { count: number(n) });
  const clients = (n: number) => t.plural(n, { one: "{count} client", other: "{count} clients" }, { count: number(n) });
  return { money, number, hours, pct, date, month, made, people, clients };
}
type Writer = ReturnType<typeof writer>;

/** A cell as the PDF shows it. */
function shown(w: Writer, kind: ColumnKind | undefined, value: string | number | null): string {
  if (value === null || value === "") return "–";
  if (typeof value === "string") return kind === "date" ? w.date(value) : value;
  if (kind === "money") return w.money(value);
  if (kind === "hours") return w.hours(value);
  if (kind === "percent") return `${Math.round(value)}%`;
  return w.number(value, Number.isInteger(value) ? 0 : 2);
}

/* ------------------------------------------------------------------ The views */

/** A client's lead source, website-form leads by where their visit came from (web: marketing/website.ts leadSource). */
function leadSource(source: string | null | undefined, requests?: Array<{ web_visit: unknown }> | null): string {
  const named = source?.trim() || "Not recorded";
  if (named !== "Website form") return named;
  const visit = requests?.map((r) => r.web_visit as { source?: string } | null).find((v) => v?.source);
  return visit ? `Website form · ${visit.source}` : named;
}

/** The fixed part of a generated lead source in the reader's language; one the business typed stays exactly as typed. */
function leadSourceText(name: string, t: Translate): string {
  if (name === "Not recorded") return t("Not recorded");
  if (name === "Website form") return t("Website form");
  if (name.startsWith("Website form · ")) return t("Website form · {source}", { source: name.slice("Website form · ".length) });
  return name;
}

async function salesView(s: ReportScope, range: ReportRange, w: Writer, t: Translate): Promise<ReportDoc> {
  const { admin, companyId: cid } = s;
  const [quotes, clients] = await Promise.all([
    every((f, t) =>
      admin
        .from("quotes")
        .select("id, status, total, sent_at, approved_at, salesperson_id, created_by, lost_reason, client:clients(lead_source, requests(web_visit))")
        .eq("company_id", cid)
        .gte("sent_at", range.start)
        .lt("sent_at", range.end)
        .order("id")
        .range(f, t),
    ),
    every((f, t) => admin.from("clients").select("id, lead_source, requests(web_visit)").eq("company_id", cid).gte("created_at", range.start).lt("created_at", range.end).order("id").range(f, t)),
  ]);
  const nameOf = await names(admin, quotes.map((q) => q.salesperson_id ?? q.created_by), t);
  const total = (rows: typeof quotes) => rows.reduce((n, q) => n + Number(q.total ?? 0), 0);
  const won = quotes.filter((q) => DONE_QUOTES.has(q.status));
  const lost = quotes.filter((q) => q.status === "lost");
  const open = quotes.filter((q) => q.status === "sent" || q.status === "changes_requested");
  const days = won.filter((q) => q.approved_at && q.sent_at).map((q) => (Date.parse(q.approved_at!) - Date.parse(q.sent_at!)) / 86_400_000);
  const avgDays = days.length ? days.reduce((a, b) => a + b, 0) / days.length : null;
  const people = new Map<string, { name: string; sent: number; won: number; conversion: number; won_value: number }>();
  for (const q of quotes) {
    const id = q.salesperson_id ?? q.created_by ?? "none";
    const row = people.get(id) ?? { name: nameOf(id === "none" ? null : id), sent: 0, won: 0, conversion: 0, won_value: 0 };
    row.sent++;
    if (DONE_QUOTES.has(q.status)) { row.won++; row.won_value += Number(q.total ?? 0); }
    people.set(id, row);
  }
  for (const r of people.values()) r.conversion = r.sent ? Math.round((r.won / r.sent) * 100) : 0;
  const sources = new Map<string, { source: string; new_clients: number; sent: number; won: number; won_value: number }>();
  const sourceRow = (key: string) => sources.get(key) ?? { source: key, new_clients: 0, sent: 0, won: 0, won_value: 0 };
  for (const c of clients) {
    const row = sourceRow(leadSource(c.lead_source, c.requests as never));
    row.new_clients++;
    sources.set(row.source, row);
  }
  for (const q of quotes) {
    const client = q.client as { lead_source: string | null; requests: Array<{ web_visit: unknown }> | null } | null;
    const row = sourceRow(leadSource(client?.lead_source, client?.requests));
    row.sent++;
    if (DONE_QUOTES.has(q.status)) { row.won++; row.won_value += Number(q.total ?? 0); }
    sources.set(row.source, row);
  }
  const reasons = new Map<string, number>();
  for (const q of lost) reasons.set(q.lost_reason?.trim() || "No reason given", (reasons.get(q.lost_reason?.trim() || "No reason given") ?? 0) + 1);
  return {
    view: "sales",
    period: range,
    stats: [
      { label: t("Quotes sent"), value: w.number(quotes.length), note: w.money(total(quotes)) },
      { label: t("Won"), value: w.number(won.length), note: w.money(total(won)) },
      { label: t("Conversion"), value: w.pct(won.length, quotes.length), note: t("{lost} lost · {waiting} waiting", { lost: w.number(lost.length), waiting: w.number(open.length) }) },
      { label: t("Average quote"), value: w.money(quotes.length ? total(quotes) / quotes.length : 0) },
      { label: t("Days to approval"), value: avgDays === null ? t("None yet") : w.number(avgDays, 1), note: avgDays === null ? t("No quotes approved") : t("average") },
      { label: t("Waiting"), value: w.number(open.length), note: w.money(total(open)) },
    ],
    tables: [
      {
        key: "by-salesperson",
        title: t("By salesperson"),
        empty: t("No quotes sent in this period"),
        columns: [{ key: "name", label: t("Salesperson") }, { key: "sent", label: t("Sent"), kind: "count" }, { key: "won", label: t("Won"), kind: "count" }, { key: "conversion", label: t("Conversion"), kind: "percent" }, { key: "won_value", label: t("Won value"), kind: "money" }],
        rows: [...people.values()].sort((a, b) => b.won_value - a.won_value),
      },
      {
        key: "lead-sources",
        title: t("Lead sources"),
        empty: t("No new clients or quotes in this period"),
        columns: [{ key: "source", label: t("Source") }, { key: "new_clients", label: t("New clients"), kind: "count" }, { key: "sent", label: t("Sent"), kind: "count" }, { key: "won", label: t("Won"), kind: "count" }, { key: "won_value", label: t("Won value"), kind: "money" }],
        rows: [...sources.values()].sort((a, b) => b.won_value - a.won_value).map((row) => ({ ...row, source: leadSourceText(row.source, t) })),
      },
      {
        key: "lost-reasons",
        title: t("Why quotes were lost"),
        empty: t("No lost quotes in this period"),
        columns: [{ key: "reason", label: t("Reason") }, { key: "quotes", label: t("Quotes"), kind: "count" }],
        rows: [...reasons].map(([reason, n]) => ({ reason: reason === "No reason given" ? t("No reason given") : reason, quotes: n })).sort((a, b) => b.quotes - a.quotes),
      },
    ],
  };
}

/** The range in days (31 or fewer), weeks from Monday (120 or fewer) or months, as the page's charts step. */
function buckets(range: ReportRange, w: Writer, t: Translate): Array<{ label: string; from: string; to: string }> {
  const out: Array<{ label: string; from: string; to: string }> = [];
  if (range.days <= 31) {
    for (let d = range.from; d <= range.to; d = addDays(d, 1)) out.push({ label: w.date(d), from: d, to: d });
  } else if (range.days <= 120) {
    const first = new Date(`${range.from}T12:00:00Z`);
    for (let d = addDays(range.from, -((first.getUTCDay() + 6) % 7)); d <= range.to; d = addDays(d, 7)) {
      const from = d < range.from ? range.from : d;
      const end = addDays(d, 6);
      out.push({ label: t("Week of {date}", { date: w.date(from) }), from, to: end > range.to ? range.to : end });
    }
  } else {
    let [y, m] = range.from.split("-").map(Number) as [number, number];
    for (;;) {
      const from = new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10);
      if (from > range.to) break;
      const to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      out.push({ label: w.month(from), from: from < range.from ? range.from : from, to: to > range.to ? range.to : to });
      m++;
      if (m > 12) { m = 1; y++; }
    }
  }
  return out;
}

async function workView(s: ReportScope, range: ReportRange, w: Writer, t: Translate): Promise<ReportDoc> {
  const { admin, companyId: cid } = s;
  const [visits, requests, jobs] = await Promise.all([
    every((f, t) => admin.from("visits").select("id, completed_at").eq("company_id", cid).eq("status", "completed").gte("completed_at", range.start).lt("completed_at", range.end).order("id").range(f, t)),
    every((f, t) => admin.from("requests").select("id, status, created_at").eq("company_id", cid).gte("created_at", range.start).lt("created_at", range.end).order("id").range(f, t)),
    admin.from("jobs").select("id", { count: "exact", head: true }).eq("company_id", cid).in("status", ["requires_invoicing", "completed"]).gte("updated_at", range.start).lt("updated_at", range.end),
  ]);
  if (jobs.error) throw new Error(jobs.error.message);
  const converted = requests.filter((r) => r.status === "quoted" || r.status === "converted").length;
  const perDay = visits.length / range.days;
  const tz = s.company.timezone;
  const dayOf = (ts: string | null) => (ts ? localDate(new Date(ts), tz) : "");
  return {
    view: "work",
    period: range,
    stats: [
      { label: t("Visits completed"), value: w.number(visits.length), note: perDay >= 1 ? t("{rate} per day", { rate: w.number(perDay, 1) }) : t("{rate} per week", { rate: w.number(perDay * 7, 1) }) },
      { label: t("Requests received"), value: w.number(requests.length), note: requests.length ? t("{percent} quoted or booked", { percent: w.pct(converted, requests.length) }) : t("None quoted or booked") },
      { label: t("Jobs completed"), value: w.number(jobs.count ?? 0) },
    ],
    tables: [
      {
        key: "over-time",
        title: range.days <= 31 ? t("By day") : range.days <= 120 ? t("By week") : t("By month"),
        empty: t("Nothing in this period"),
        columns: [{ key: "period", label: range.days <= 31 ? t("Day") : range.days <= 120 ? t("Week") : t("Month") }, { key: "visits", label: t("Visits completed"), kind: "count" }, { key: "requests", label: t("Requests received"), kind: "count" }],
        rows: buckets(range, w, t).map((b) => {
          const inside = (d: string) => d >= b.from && d <= b.to;
          return { period: b.label, visits: visits.filter((v) => inside(dayOf(v.completed_at))).length, requests: requests.filter((r) => inside(dayOf(r.created_at))).length };
        }),
      },
    ],
  };
}

async function teamView(s: ReportScope, range: ReportRange, w: Writer, t: Translate): Promise<ReportDoc> {
  const { admin, companyId: cid } = s;
  const costs = s.permissions.includes("job_costs");
  const [entries, rates] = await Promise.all([
    every((f, t) => admin.from("time_entries").select("id, user_id, job_id, started_at, ended_at, category, approved_at").eq("company_id", cid).gte("started_at", range.start).lt("started_at", range.end).order("id").range(f, t)),
    costs ? timeRates(admin, cid, { from: range.start, to: range.end }) : Promise.resolve({} as Record<string, number>),
  ]);
  const nameOf = await names(admin, entries.map((e) => e.user_id), t);
  // A running timer counts up to now.
  const now = new Date().toISOString();
  const figures = teamHours(
    entries.map((e) => ({ ...e, running: !e.ended_at, ended_at: e.ended_at ?? now })),
    (id) => nameOf(id),
    (e) => rates[e.id] ?? 0,
    breakPay(s.company.settings as never),
  );
  return {
    view: "team",
    period: range,
    stats: [
      { label: t("Paid hours"), value: w.hours(figures.hours), note: w.people(figures.by_person.length) },
      { label: t("On visits"), value: figures.hours ? w.pct(figures.on_visits_hours, figures.hours) : "0%", note: w.hours(figures.on_visits_hours) },
      ...(costs ? [{ label: t("Labor cost"), value: w.money(figures.labor_cost) }] : []),
      { label: t("Awaiting approval"), value: w.hours(figures.awaiting_approval_hours), note: figures.awaiting_approval_hours ? t("In Timesheets") : t("All caught up") },
    ],
    tables: [
      {
        key: "by-person",
        title: t("By team member"),
        count: figures.by_person.length ? w.people(figures.by_person.length) : null,
        empty: t("No time tracked in this period"),
        columns: [
          { key: "name", label: t("Name") },
          { key: "total", label: t("Total"), kind: "hours" },
          { key: "visit", label: t("On visits"), kind: "hours" },
          { key: "drive", label: t("Driving"), kind: "hours" },
          { key: "other", label: t("Other"), kind: "hours" },
          { key: "approved_percent", label: t("Approved"), kind: "percent" },
          ...(costs ? [{ key: "cost", label: t("Labor cost"), kind: "money" as const }] : []),
        ],
        rows: figures.by_person.map((p) => ({ name: p.name, total: p.total, visit: p.visit, drive: p.drive, other: p.other, approved_percent: p.total ? Math.round((p.approved / p.total) * 100) : 0, ...(costs ? { cost: p.cost } : {}) })),
      },
      {
        key: "time-kinds",
        title: t("Where the time went"),
        empty: t("No time tracked in this period"),
        columns: [{ key: "kind", label: t("Kind of time") }, { key: "hours", label: t("Hours"), kind: "hours" }],
        rows: figures.by_category.map((c) => ({ kind: TIME_KIND_LABELS[c.category] ? t(TIME_KIND_LABELS[c.category]!) : c.category, hours: c.hours })),
      },
    ],
  };
}

async function scorecardsView(s: ReportScope, range: ReportRange, w: Writer, filters: SavedReportFilters, t: Translate): Promise<ReportDoc> {
  const report = await scorecardReport({ admin: s.admin, companyId: s.companyId, role: s.role, permissions: s.permissions, locale: s.locale }, { from: range.from, to: range.to, callback_days: filters.callback_days, user_id: filters.person ?? null });
  const money = report.money;
  const ratio = (n: number | null) => (n === null ? "–" : `${Math.round(n * 100)}%`);
  // English keeps the report's long-standing invariant plurals ("1 days", "1 timed arrivals"); Spanish's forms are right.
  const dayCount = (n: number) => t.plural(n, { one: "{count} days", other: "{count} days" }, { count: w.number(n) });
  const timedArrivals = (onTime: number, count: number) => t.plural(count, { one: "{onTime} of {count} timed arrivals", other: "{onTime} of {count} timed arrivals" }, { onTime: w.number(onTime), count: w.number(count) });
  const starWords = (rating: number) => t.plural(rating, { one: "{count} stars on average", other: "{count} stars on average" }, { count: w.number(rating, 1) });
  const window = t.plural(report.callback_days, { one: "Callbacks within {count} days", other: "Callbacks within {count} days" }, { count: w.number(report.callback_days) });
  if (!filters.person) {
    const team = report.team!;
    const columns = scorecardColumns(money).map((c) => ({ key: c.key, label: t(c.label), kind: (c.money ? "money" : c.percent ? "percent" : c.key === "name" ? "text" : c.key === "hours" ? "hours" : "count") as ColumnKind }));
    return {
      view: "scorecards",
      period: range,
      stats: [
        { label: t("Visits done"), value: w.number(team.visits), note: w.people(report.people.length) },
        ...(money ? [{ label: t("Revenue"), value: w.money(team.revenue), note: team.avg_ticket === null ? null : t("{amount} a visit", { amount: w.money(team.avg_ticket) }) }, { label: t("Revenue per hour"), value: team.revenue_per_hour === null ? "–" : w.money(team.revenue_per_hour), note: t("{hours} worked", { hours: w.hours(team.hours) }) }] : []),
        { label: t("On time"), value: ratio(team.on_time_rate), note: timedArrivals(team.on_time, team.timed_arrivals) },
        { label: t("Callbacks"), value: w.number(team.callbacks), note: t("{share} of visits · {days}", { share: ratio(team.callback_rate), days: dayCount(report.callback_days) }) },
        { label: t("Review mentions"), value: w.number(team.review_mentions), note: team.review_rating === null ? null : starWords(team.review_rating) },
      ],
      tables: [{ key: "by-person", title: t("By person"), count: window, empty: t("Nobody did work visits in this period"), columns, rows: report.people.map((c) => scorecardRow(c, money)) }],
    };
  }
  const c = report.people[0];
  const note = (id: string) => report.visits[id];
  const visitTitle = (id: string) => translateLine(t.locale, note(id)?.title ?? "");
  return {
    view: "scorecards",
    period: range,
    subject: c?.name ?? null,
    stats: c
      ? [
          { label: t("Visits done"), value: w.number(c.visits) },
          ...(money ? [{ label: t("Revenue"), value: w.money(c.revenue), note: c.avg_ticket === null ? null : t("{amount} average ticket", { amount: w.money(c.avg_ticket) }) }, { label: t("Revenue per hour"), value: c.revenue_per_hour === null ? "–" : w.money(c.revenue_per_hour), note: t("{hours} worked", { hours: w.hours(c.hours) }) }] : [{ label: t("Hours worked"), value: w.hours(c.hours) }]),
          { label: t("On time"), value: ratio(c.on_time_rate), note: timedArrivals(c.on_time, c.timed_arrivals) },
          { label: t("Callbacks"), value: w.number(c.callbacks.length), note: t("{share} of visits · {days}", { share: ratio(c.callback_rate), days: dayCount(report.callback_days) }) },
          { label: t("Review mentions"), value: w.number(c.review_mentions.length), note: c.review_rating === null ? null : starWords(c.review_rating) },
          { label: t("Quotes won"), value: t("{won} of {sent}", { won: w.number(c.quotes_won), sent: w.number(c.quotes_sent) }), note: money && c.won_value ? w.money(c.won_value) : null },
        ]
      : [],
    tables: c
      ? [
          {
            key: "callbacks",
            title: t("Callbacks"),
            count: window,
            empty: t("No callbacks in this period"),
            columns: [{ key: "date", label: t("Visit"), kind: "date" }, { key: "visit", label: t("Work") }, { key: "client", label: t("Client") }, { key: "again", label: t("Booked again") }, { key: "days", label: t("Days later"), kind: "count" }],
            rows: c.callbacks.map((b) => ({ date: note(b.visit_id)?.date ?? null, visit: visitTitle(b.visit_id), client: note(b.visit_id)?.client ?? "", again: visitTitle(b.return_visit_id), days: b.days })),
          },
          {
            key: "late-arrivals",
            title: t("Late arrivals"),
            empty: t("No late arrivals in this period"),
            columns: [{ key: "date", label: t("Visit"), kind: "date" }, { key: "visit", label: t("Work") }, { key: "client", label: t("Client") }, { key: "minutes", label: t("Minutes late"), kind: "count" }],
            rows: c.late.map((l) => ({ date: note(l.visit_id)?.date ?? null, visit: visitTitle(l.visit_id), client: note(l.visit_id)?.client ?? "", minutes: l.minutes_late })),
          },
          {
            key: "reviews",
            title: t("Reviews that name them"),
            empty: t("No reviews name them in this period"),
            columns: [{ key: "date", label: t("Posted"), kind: "date" }, { key: "rating", label: t("Stars"), kind: "count" }, { key: "reviewer", label: t("Reviewer") }, { key: "comment", label: t("Review") }],
            rows: c.review_mentions.map((r) => ({ date: r.posted_at, rating: r.rating, reviewer: r.reviewer_name ?? "", comment: r.comment ?? "" })),
          },
        ]
      : [],
  };
}

async function clientsView(s: ReportScope, range: ReportRange, w: Writer, t: Translate): Promise<ReportDoc> {
  const { admin, companyId: cid } = s;
  // Referrals as Marketing → Referrals counts them: only with Marketing, and installed; their revenue only with invoices.
  const referrals = s.permissions.includes("marketing") && marketingOn(s.company.settings as never);
  const [created, active, leads, jobs, refs] = await Promise.all([
    every((f, t) => admin.from("clients").select("id, created_at, lead_source, requests(web_visit)").eq("company_id", cid).gte("created_at", range.start).lt("created_at", range.end).order("id").range(f, t)),
    admin.from("clients").select("id", { count: "exact", head: true }).eq("company_id", cid).eq("status", "active"),
    admin.from("clients").select("id", { count: "exact", head: true }).eq("company_id", cid).eq("status", "lead"),
    every((f, t) => admin.from("jobs").select("id, status, updated_at, client:clients(id, display_name, status, email, marketing_opt_out)").eq("company_id", cid).neq("status", "archived").order("id").range(f, t)),
    referrals
      ? every((f, t) => admin.from("referrals").select("id, status, no_reward_reason, referred_client_id").eq("company_id", cid).gte("created_at", range.start).lt("created_at", range.end).order("id").range(f, t))
      : Promise.resolve([]),
  ]);
  for (const r of [active, leads]) if (r.error) throw new Error(r.error.message);
  const leadRefs = refs.filter((r) => !["self", "already_client"].includes(r.no_reward_reason ?? ""));
  let referredRevenue: number | null = null;
  if (referrals && s.permissions.includes("invoices")) {
    const friends = [...new Set(leadRefs.flatMap((r) => (r.referred_client_id ? [r.referred_client_id] : [])))];
    const paid = await inChunks(friends, (chunk) => every((f, t) => admin.from("invoices").select("id, total, tax_amount").eq("company_id", cid).eq("status", "paid").in("client_id", chunk).order("id").range(f, t)));
    referredRevenue = paid.reduce((n, i) => n + Number(i.total ?? 0) - Number(i.tax_amount ?? 0), 0);
  }
  // Lapsed: past work, nothing active, nothing touched in a year.
  const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString();
  const byClient = new Map<string, { name: string; email: string; unsubscribed: string; last: string; active: boolean }>();
  for (const j of jobs) {
    const client = j.client as { id: string; display_name: string; status: string; email: string | null; marketing_opt_out: boolean | null } | null;
    if (!client || client.status === "archived") continue;
    const row = byClient.get(client.id) ?? { name: client.display_name, email: client.email ?? "", unsubscribed: client.marketing_opt_out ? t("Yes") : "", last: j.updated_at, active: false };
    if (j.updated_at > row.last) row.last = j.updated_at;
    if (j.status === "active") row.active = true;
    byClient.set(client.id, row);
  }
  const lapsed = [...byClient.values()].filter((c) => !c.active && c.last < yearAgo).sort((a, b) => b.last.localeCompare(a.last));
  const sources = new Map<string, number>();
  for (const c of created) {
    const key = leadSource(c.lead_source, c.requests as never);
    sources.set(key, (sources.get(key) ?? 0) + 1);
  }
  return {
    view: "clients",
    period: range,
    stats: [
      { label: t("New clients"), value: w.number(created.length), note: t("{rate} per month", { rate: w.number((created.length / range.days) * 30, 1) }) },
      { label: t("Active clients"), value: w.number(active.count ?? 0) },
      { label: t("Leads"), value: w.number(leads.count ?? 0) },
      { label: t("No work in 12+ months"), value: w.number(lapsed.length), note: t("Past clients to win back") },
      ...(referrals ? [{ label: t("Referrals"), value: w.number(leadRefs.length), note: [t.plural(leadRefs.filter((r) => r.status === "won").length, { one: "{count} won", other: "{count} won" }, { count: w.number(leadRefs.filter((r) => r.status === "won").length) }), referredRevenue === null ? null : w.money(referredRevenue)].filter(Boolean).join(" · ") }] : []),
    ],
    tables: [
      {
        key: "lead-sources",
        title: t("How they found you"),
        empty: t("No new clients in this period"),
        columns: [{ key: "source", label: t("Source") }, { key: "clients", label: t("New clients"), kind: "count" }],
        rows: [...sources].map(([source, clients]) => ({ source: leadSourceText(source, t), clients })).sort((a, b) => b.clients - a.clients),
      },
      {
        key: "win-back",
        title: t("No work in 12+ months"),
        count: lapsed.length ? w.clients(lapsed.length) : null,
        empty: t("No clients to win back"),
        columns: [{ key: "name", label: t("Client") }, { key: "email", label: t("Email") }, { key: "unsubscribed", label: t("Unsubscribed") }, { key: "last", label: t("Last activity"), kind: "date" }],
        rows: lapsed.map((c) => ({ name: c.name, email: c.email, unsubscribed: c.unsubscribed, last: c.last.slice(0, 10) })),
      },
    ],
  };
}

/** A saved report's figures for `range`, as the person in `s` sees them on the page. */
export async function buildReport(s: ReportScope, view: SavedReportView, range: ReportRange, filters: SavedReportFilters = {}): Promise<ReportDoc> {
  const t = translator(s.locale ?? "en");
  const w = writer(s.company, t);
  if (view === "sales") return salesView(s, range, w, t);
  if (view === "work") return workView(s, range, w, t);
  if (view === "team") return teamView(s, range, w, t);
  if (view === "scorecards") return scorecardsView(s, range, w, filters, t);
  return clientsView(s, range, w, t);
}

/* ------------------------------------------------------------------ Files */

/** The PDF's tables are cut at this many rows; the CSV has them all. */
const PDF_ROWS = 500;

const viewLabel = (view: SavedReportView) => SAVED_REPORT_VIEWS.find((v) => v.key === view)?.label ?? view;

/** What a report is sent as: a PDF of all of it and/or a CSV for each table. */
export async function reportFiles(company: ReportCompany, name: string, doc: ReportDoc, formats: readonly string[], locale?: Locale | null): Promise<EmailAttachment[]> {
  const t = translator(locale ?? "en");
  const w = writer(company, t);
  const base = `${fileSlug(name)}-${doc.period.from}-to-${doc.period.to}`;
  const files: EmailAttachment[] = [];
  if (formats.includes("pdf")) {
    const view: ReportPdfView = {
      company: company.name,
      title: name,
      subtitle: [t("Metrics → {view}", { view: t(viewLabel(doc.view)) }), doc.subject, periodLabel(doc.period, company, t.locale)].filter(Boolean).join(" · "),
      footer: t("Made {at}", { at: w.made(new Date(), company.timezone) }),
      paper: company.country === "US" || company.country === "CA" || !company.country ? "us-letter" : "a4",
      stats: doc.stats.map((s) => ({ label: s.label, value: s.value, note: s.note ?? null })),
      tables: doc.tables.map((table) => ({
        title: table.title,
        count: table.count ?? null,
        empty: table.empty,
        more: table.rows.length > PDF_ROWS ? t("And {count} more in the spreadsheet", { count: w.number(table.rows.length - PDF_ROWS) }) : null,
        columns: table.columns.map((c) => ({ label: c.label, num: Boolean(c.kind && c.kind !== "text" && c.kind !== "date") })),
        rows: table.rows.slice(0, PDF_ROWS).map((r) => table.columns.map((c) => shown(w, c.kind, r[c.key] ?? null))),
      })),
    };
    files.push({ filename: `${base}.pdf`, contentType: "application/pdf", content: new Uint8Array(await reportPdf(view)) });
  }
  if (formats.includes("csv")) {
    for (const table of doc.tables) {
      const csv = "﻿" + reportCsv(table.rows, table.columns);
      files.push({ filename: `${base}-${table.key}.csv`, contentType: "text/csv; charset=utf-8", content: new TextEncoder().encode(csv) });
    }
  }
  return files;
}

/** "Nov 30 – Dec 6, 2026", or a whole month as "November 2026". */
export function periodLabel(range: ReportRange, company: Pick<ReportCompany, "country" | "timezone">, language: Locale = "en"): string {
  const custom = resolveRange("custom", range.to, company.timezone, { from: range.from, to: range.to }, company.country, language).label;
  const year = range.to.slice(0, 4);
  return /\d{4}/.test(custom) ? custom : translator(language)("{range}, {year}", { range: custom, year });
}

/* ------------------------------------------------------------------ Unsubscribing */

interface StopToken { t: "report_stop"; c: string; r: string; u: string; exp: number }

/** The link in a report's email that stops it for the person it was sent to: good for ten years. */
export async function stopToken(env: Env, companyId: string, reportId: string, userId: string): Promise<string> {
  return signToken(env, { t: "report_stop", c: companyId, r: reportId, u: userId, exp: Math.floor(Date.now() / 1000) + 3650 * 86_400 });
}

export async function readStopToken(env: Env, token: string): Promise<StopToken | null> {
  const payload = await verifyToken<StopToken>(env, token);
  return payload?.t === "report_stop" && typeof payload.r === "string" && typeof payload.u === "string" && typeof payload.c === "string" ? payload : null;
}

/* ------------------------------------------------------------------ Sending */

export interface ReportJob {
  /** The outbox row: a person it's already gone to under this one isn't sent it again. */
  id: number;
  company_id: string;
  payload: { report_id?: string; from?: string; to?: string };
}

export interface SendResult {
  sent: Array<{ user_id: string; name: string }>;
  skipped: Array<{ user_id: string; name: string; reason: string }>;
  failed: Array<{ user_id: string; name: string; reason: string }>;
}

/** The files' sentence, in the same combinations it has always made. */
function attachmentWords(files: readonly EmailAttachment[], tables: number, t: Translate): string | null {
  if (!files.length) return null;
  const pdf = files.some((f) => f.contentType === "application/pdf");
  const csv = files.some((f) => f.contentType.startsWith("text/csv"));
  if (pdf && csv) return tables > 1 ? t("Attached: the report as a PDF and each table as a spreadsheet (CSV).") : t("Attached: the report as a PDF and the table as a spreadsheet (CSV).");
  if (pdf) return t("Attached: the report as a PDF.");
  return tables > 1 ? t("Attached: each table as a spreadsheet (CSV).") : t("Attached: the table as a spreadsheet (CSV).");
}

const lowerFirst = (text: string) => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;

/** The dates "Send now" sends: what the next scheduled email would cover if it went today, or the report's own dates. */
export function sendNowRange(report: Pick<SavedReportRow, "schedule" | "range_preset" | "range_from" | "range_to">, company: Pick<ReportCompany, "timezone" | "country">, now = new Date()): ReportRange {
  const today = localDate(now, company.timezone);
  if (report.schedule === "weekly" || report.schedule === "monthly") {
    const p = reportPeriod(report.schedule, today);
    return resolveRange("custom", today, company.timezone, p, company.country);
  }
  return resolveRange(report.range_preset as ReportPreset, today, company.timezone, { from: report.range_from, to: report.range_to }, company.country);
}

/**
 * Sends a saved report (the outbox's "report.send"): to each person on its list who may still see
 * it and hasn't stopped it, their own copy. A person it can't reach is listed in `failed`, and the
 * job throws once the rest have gone, so the outbox tries again for them alone.
 */
export async function sendSavedReport(env: Env, admin: Db, job: ReportJob, resultT: Translate = EN): Promise<SendResult> {
  const result: SendResult = { sent: [], skipped: [], failed: [] };
  const reportId = job.payload.report_id;
  if (!reportId) return result;
  const read = await admin.from("saved_reports").select(REPORT_FIELDS).eq("company_id", job.company_id).eq("id", reportId).maybeSingle();
  // The read failing isn't the report being gone: thrown, the outbox keeps the job and tries again
  // (and whoever it has already gone to under this job isn't sent it twice).
  if (read.error) throw new Error(`The saved report couldn't be read: ${read.error.message}`);
  const report = read.data as SavedReportRow | null;
  // Deleted since it was queued: nothing to send.
  if (!report) return result;
  const view = report.view as SavedReportView;
  const companyRow = must(await admin.from("companies").select("name, timezone, country, currency, settings, email").eq("id", job.company_id).single());
  const company: ReportCompany = { ...companyRow, timezone: companyRow.timezone || "UTC", settings: (companyRow.settings ?? null) as Record<string, unknown> | null };
  const today = localDate(new Date(), company.timezone);
  const range =
    job.payload.from && job.payload.to
      ? resolveRange("custom", today, company.timezone, { from: job.payload.from, to: job.payload.to }, company.country)
      : sendNowRange(report, company);
  const filters = reportFilters(view, report.filters);
  const [recipients, optouts, team] = await Promise.all([
    must(await admin.from("saved_report_recipients").select("user_id, last_sent_job").eq("report_id", report.id)),
    must(await admin.from("saved_report_optouts").select("user_id").eq("report_id", report.id)),
    teamAccess(admin, job.company_id, resultT),
  ]);
  const stopped = new Set(optouts.map((o) => o.user_id));
  const base = env.APP_URL?.replace(/\/$/, "") ?? null;
  const copies = new Map<string, Promise<{ doc: ReportDoc; files: EmailAttachment[] }>>();
  for (const r of recipients) {
    const member = team.get(r.user_id);
    const name = member?.name ?? resultT("Former team member");
    if (r.last_sent_job === job.id) continue;
    if (stopped.has(r.user_id)) { result.skipped.push({ user_id: r.user_id, name, reason: "They stopped these emails." }); continue; }
    const may = member ? mayReceiveReport(member, view, filters) : ({ ok: false, reason: "They're no longer on the team." } as const);
    if (!may.ok) { result.skipped.push({ user_id: r.user_id, name, reason: may.reason }); continue; }
    if (!member!.email) { result.skipped.push({ user_id: r.user_id, name, reason: "They have no email address." }); continue; }
    const t = translator(member!.locale);
    const label = periodLabel(range, company, t.locale);
    const when = scheduleWords(report.schedule as ReportSchedule, report.send_day, t);
    // One copy for each language and way of seeing it: what's in it depends on the person's role and areas.
    const key = [t.locale, member!.role === "owner" || member!.role === "admin" ? "lead" : "office", ...["invoices", "job_costs", "marketing"].map((p) => member!.permissions.includes(p as Permission))].join("|");
    let copy = copies.get(key);
    if (!copy) {
      copy = buildReport({ admin, companyId: job.company_id, role: member!.role, permissions: member!.permissions, company, locale: member!.locale }, view, range, filters).then(async (doc) => ({ doc, files: await reportFiles(company, report.name, doc, report.formats, member!.locale) }));
      copies.set(key, copy);
    }
    const { doc, files } = await copy;
    const stop = base ? await stopToken(env, job.company_id, report.id, r.user_id) : null;
    const stopUrl = stop ? `${base}/reports/stop/${stop}` : null;
    const open = base ? `${base}/metrics?${new URLSearchParams({ ...(view === "sales" ? {} : { tab: view }), range: "custom", from: range.from, to: range.to, ...(filters.person ? { person: filters.person } : {}), ...(filters.callback_days ? { callback_days: String(filters.callback_days) } : {}) })}` : null;
    const attached = attachmentWords(files, doc.tables.length, t);
    const stopWords = stopUrl ? t("To stop it, use the link below.") : t("To stop it, open it there.");
    const text = [
      doc.subject ? t("{report}, {period}, for {subject}.", { report: report.name, period: label, subject: doc.subject }) : t("{report}, {period}.", { report: report.name, period: label }),
      doc.stats.map((s) => (s.note ? t("{label}: {value} ({note})", { label: s.label, value: s.value, note: s.note }) : t("{label}: {value}", { label: s.label, value: s.value }))).join("\n"),
      attached,
      open ? `${t("Open it in Crewtavo:")}\n${open}` : null,
      when
        ? t("You get this {when} because you're on its list in Metrics → Saved. {stop}", { when: lowerFirst(when), stop: stopWords })
        : t("You get this when someone sends it because you're on its list in Metrics → Saved. {stop}", { stop: stopWords }),
    ]
      .filter(Boolean)
      .join("\n\n");
    const sent = await sendEmail(
      env,
      {
        to: member!.email,
        subject: t("{report}: {period}", { report: report.name, period: label }),
        ...renderEmail({ companyName: company.name, text, unsubscribeUrl: stopUrl, base, locale: member!.locale }),
        fromName: company.name,
        replyTo: company.email ?? undefined,
        attachments: files,
        ...(stop && base ? { headers: { "List-Unsubscribe": `<${base}/api/public/report-stop/${stop}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } } : {}),
      },
      job.company_id,
    );
    if (sent.sent) {
      result.sent.push({ user_id: r.user_id, name });
      const marked = await admin.from("saved_report_recipients").update({ last_sent_job: job.id }).eq("report_id", report.id).eq("user_id", r.user_id);
      if (marked.error) throw new Error(marked.error.message);
    } else result.failed.push({ user_id: r.user_id, name, reason: sent.reason ?? "The email didn't go." });
  }
  return result;
}

/** The outbox's "report.send": throws when someone wasn't reached, so it's tried again for them. */
export async function runReportJob(env: Env, admin: Db, job: ReportJob): Promise<void> {
  const result = await sendSavedReport(env, admin, job);
  if (result.failed.length) throw new Error(result.failed.map((f) => `${f.name}: ${f.reason}`).join("; "));
}

/** The "reports" task: every scheduled report whose time has come is queued in the outbox. */
export async function queueDueReports(admin: Db): Promise<{ queued: number }> {
  const { data, error } = await admin.rpc("claim_saved_reports", { p_limit: 50 });
  if (error) throw new Error(error.message);
  return { queued: Number(data ?? 0) };
}
