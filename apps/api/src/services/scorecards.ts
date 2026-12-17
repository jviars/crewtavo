/**
 * Technician scorecards (Metrics → Scorecards, and the reports emailed on a schedule): the rows
 * each figure needs, read with the server's key once the person's access is checked here, then
 * added up by packages/core/src/scorecards.ts, where what counts is written down.
 *
 * Who sees what: Metrics is for owners, admins and office staff with "Finance and metrics". Owners
 * and admins compare the whole team; office staff look at one person at a time. Money (revenue,
 * average ticket, revenue per hour, won value) is for those who see invoices.
 */
import { arrivalWindowMin, breakPay, callbackDays, hoursBetween, isUnpaidBreak, localDate, OFFICE, resolveRange, scorecards, type LaterVisit, type Permission, type ReportRange, type Role, type Scorecard, type ScoreVisit } from "@crewtavo/core";
import { translator, type Locale } from "@crewtavo/core/i18n";
import { HttpError, must } from "../lib/http";
import type { Db } from "../lib/supabase";

export interface ScorecardScope {
  /** The server's key: reads aren't limited by the database, so who sees what is checked here. */
  admin: Db;
  companyId: string;
  role: Role;
  permissions: readonly Permission[];
  /** Whose copy it is: their profile's language, English until people may choose one. */
  locale?: Locale | null;
}

/** What this person may see of scorecards, or null for none. */
export function scorecardAccess(role: Role, permissions: readonly Permission[]): { team: boolean; money: boolean } | null {
  if (!(OFFICE as readonly Role[]).includes(role) || !permissions.includes("reports")) return null;
  return { team: role === "owner" || role === "admin", money: permissions.includes("invoices") };
}

export const TEAM_ONLY = "Comparing the whole team is for owners and admins. Choose one person.";

/** The most rows one read takes in: what the server can hold at once and still add up. */
export const MOST_ROWS = 100_000;

/** Said when a range holds more than that: figures from a part of the rows would be wrong, and nobody could tell. */
export const TOO_MUCH = "There's too much in these dates to add up at once. Choose a shorter range.";

/**
 * Every row, a page of 1,000 at a time in a set order, until there are no more. A read that would
 * pass `most` rows is refused (TOO_MUCH) rather than stopped short: these rows are added up into
 * figures, and a figure from the first part of them would look as right as a whole one.
 */
export async function every<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, most = MOST_ROWS): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message);
    const batch = data ?? [];
    out.push(...batch);
    if (out.length > most) throw new HttpError(400, TOO_MUCH);
    if (batch.length < 1000) return out;
  }
}

/** The ids 200 at a time, so a request's address stays short. */
async function inChunks<T>(ids: readonly string[], read: (ids: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 200) out.push(...(await read(ids.slice(i, i + 200))));
  return out;
}

export interface ScorecardQuery {
  from: string;
  to: string;
  callback_days?: number | string | null;
  /** One person; for owners and admins, leave it out for the whole team. */
  user_id?: string | null;
}

export interface VisitNote { id: string; title: string; date: string | null; client: string | null; job_id: string | null }

export interface ScorecardReport {
  period: ReportRange;
  callback_days: number;
  arrival_window_min: number;
  /** Whether the figures compare the whole team (owners and admins). */
  team_view: boolean;
  money: boolean;
  /** Everyone who can be scored, to choose one. */
  members: Array<{ user_id: string; name: string }>;
  people: Scorecard[];
  team: ReturnType<typeof scorecards>["team"] | null;
  /** The visits the cards name (callbacks, the visits they returned to, late arrivals), to show them. */
  visits: Record<string, VisitNote>;
}

const NO_MONEY = { revenue: 0, avg_ticket: null, revenue_per_hour: null, won_value: 0 } as const;

export async function scorecardReport(s: ScorecardScope, q: ScorecardQuery): Promise<ScorecardReport> {
  const access = scorecardAccess(s.role, s.permissions);
  if (!access) throw new HttpError(403, "You don't have permission to do that. Ask an admin if you need it.");
  const company = must(await s.admin.from("companies").select("timezone, country, settings").eq("id", s.companyId).single());
  const tz = company.timezone || "UTC";
  const period = resolveRange("custom", localDate(new Date(), tz), tz, { from: q.from, to: q.to }, company.country);
  const days = callbackDays(q.callback_days);
  const window = arrivalWindowMin(company.settings);

  // The team: everyone but subs, who are paid by the job.
  const memberships = await every((f, t) => s.admin.from("memberships").select("user_id, role, active").eq("company_id", s.companyId).neq("role", "subcontractor").order("user_id").range(f, t));
  const profiles = memberships.length
    ? await inChunks(memberships.map((m) => m.user_id), async (ids) => must(await s.admin.from("profiles").select("user_id, full_name").in("user_id", ids)) ?? [])
    : [];
  const fallback = translator(s.locale ?? "en")("Team member");
  const nameOf = new Map(profiles.map((p) => [p.user_id, p.full_name?.trim() || fallback]));
  const team = memberships.map((m) => ({ user_id: m.user_id, name: nameOf.get(m.user_id) ?? fallback, active: m.active }));
  const members = team.filter((m) => m.active).map(({ user_id, name }) => ({ user_id, name })).sort((a, b) => a.name.localeCompare(b.name));

  const one = q.user_id ?? null;
  if (one && !team.some((m) => m.user_id === one)) throw new HttpError(404, "That person isn't on your team.");
  const empty: ScorecardReport = { period, callback_days: days, arrival_window_min: window, team_view: access.team && !one, money: access.money, members, people: [], team: null, visits: {} };
  if (!one && !access.team) return empty;

  const [visitRows, laterRows, timeRows, quotes, reviews, crews] = await Promise.all([
    every((f, t) =>
      s.admin
        .from("visits")
        .select("id, title, job_id, property_id, price, starts_at, scheduled_on, completed_at, crew_id, job:jobs(kind, title, property_id, client:clients(display_name), financials:job_financials(contract_total), lines:job_line_items(quantity, unit_price, discount_billing, service_id))")
        .eq("company_id", s.companyId)
        .eq("kind", "job")
        .eq("status", "completed")
        .gte("completed_at", period.start)
        .lt("completed_at", period.end)
        .order("id")
        .range(f, t),
    ),
    // Visits booked from the range's start until the window's end after it: callbacks, maybe.
    every((f, t) =>
      s.admin
        .from("visits")
        .select("id, title, job_id, property_id, created_at, scheduled_on, job:jobs(kind, title, property_id, client:clients(display_name), lines:job_line_items(service_id))")
        .eq("company_id", s.companyId)
        .eq("kind", "job")
        .neq("status", "cancelled")
        .gte("created_at", period.start)
        .lt("created_at", new Date(Date.parse(period.end) + days * 86_400_000).toISOString())
        .order("id")
        .range(f, t),
    ),
    every((f, t) => s.admin.from("time_entries").select("id, user_id, visit_id, category, started_at, ended_at").eq("company_id", s.companyId).gte("started_at", period.start).lt("started_at", period.end).order("id").range(f, t)),
    every((f, t) => s.admin.from("quotes").select("id, status, total, salesperson_id, created_by").eq("company_id", s.companyId).eq("is_template", false).gte("sent_at", period.start).lt("sent_at", period.end).order("id").range(f, t)),
    every((f, t) => s.admin.from("reviews").select("id, comment, rating, reviewer_name, posted_at").eq("company_id", s.companyId).is("deleted_at", null).gte("posted_at", period.start).lt("posted_at", period.end).order("id").range(f, t)),
    every((f, t) => s.admin.from("crew_members").select("crew_id, user_id").eq("company_id", s.companyId).order("crew_id").order("user_id").range(f, t)),
  ]);

  const visitIds = visitRows.map((v) => v.id);
  const oneOffJobs = [...new Set(visitRows.flatMap((v) => (v.job_id && v.job?.kind === "one_off" && (v.price === null || v.price === undefined) ? [v.job_id] : [])))];
  const [assignees, jobVisits] = await Promise.all([
    inChunks(visitIds, async (ids) => must(await s.admin.from("visit_assignees").select("visit_id, user_id").in("visit_id", ids)) ?? []),
    inChunks(oneOffJobs, async (ids) => must(await s.admin.from("visits").select("job_id").in("job_id", ids).eq("kind", "job").neq("status", "cancelled")) ?? []),
  ]);
  const own = new Map<string, string[]>();
  for (const a of assignees) own.set(a.visit_id, [...(own.get(a.visit_id) ?? []), a.user_id]);
  const crewOf = new Map<string, string[]>();
  for (const m of crews) crewOf.set(m.crew_id, [...(crewOf.get(m.crew_id) ?? []), m.user_id]);
  const perJob = new Map<string, number>();
  for (const v of jobVisits) if (v.job_id) perJob.set(v.job_id, (perJob.get(v.job_id) ?? 0) + 1);

  const visits: ScoreVisit[] = visitRows.map((v) => ({
    id: v.id,
    job_id: v.job_id,
    property_id: v.property_id,
    price: v.price,
    starts_at: v.starts_at,
    completed_at: v.completed_at!,
    people: own.get(v.id) ?? (v.crew_id ? (crewOf.get(v.crew_id) ?? []) : []),
    job: v.job
      ? { kind: v.job.kind, title: v.job.title, property_id: v.job.property_id, contract_total: v.job.financials?.contract_total ?? null, lines: v.job.lines ?? [], visit_count: (v.job_id && perJob.get(v.job_id)) || 1 }
      : null,
  }));
  const later: LaterVisit[] = laterRows.map((l) => ({ id: l.id, job_id: l.job_id, property_id: l.property_id, created_at: l.created_at, job: l.job ? { kind: l.job.kind, title: l.job.title, property_id: l.job.property_id, lines: l.job.lines ?? [] } : null }));
  const pay = breakPay(company.settings);
  const now = new Date().toISOString();
  const time = timeRows.map((e) => ({ user_id: e.user_id, visit_id: e.visit_id, started_at: e.started_at, paid_hours: isUnpaidBreak(e, pay) ? 0 : hoursBetween(e.started_at, e.ended_at ?? now) }));

  const result = scorecards({ team, visits, later, time, quotes, reviews, arrivalWindowMin: window, callbackDays: days });
  let people = one ? result.people.filter((p) => p.user_id === one) : result.people;
  if (one && !people.length) {
    // Nothing in the range: an empty card, not none.
    people = scorecards({ team: team.filter((m) => m.user_id === one), visits: [], later: [], time: [{ user_id: one, visit_id: null, started_at: period.start, paid_hours: 0 }], quotes: [], reviews: [], arrivalWindowMin: window, callbackDays: days }).people;
  }
  if (!access.money) people = people.map((p) => ({ ...p, ...NO_MONEY }));

  // The visits the cards point to, by name and date.
  const named = new Set(people.flatMap((p) => [...p.callbacks.flatMap((c) => [c.visit_id, c.return_visit_id]), ...p.late.map((l) => l.visit_id)]));
  const notes: Record<string, VisitNote> = {};
  for (const v of visitRows) if (named.has(v.id)) notes[v.id] = { id: v.id, title: v.title, date: v.completed_at ? localDate(new Date(v.completed_at), tz) : v.scheduled_on, client: v.job?.client?.display_name ?? null, job_id: v.job_id };
  for (const v of laterRows) if (named.has(v.id) && !notes[v.id]) notes[v.id] = { id: v.id, title: v.title, date: v.scheduled_on ?? localDate(new Date(v.created_at), tz), client: v.job?.client?.display_name ?? null, job_id: v.job_id };

  const teamFigures = one ? null : access.money ? result.team : { ...result.team, ...NO_MONEY };
  return { ...empty, team_view: !one, people, team: teamFigures, visits: notes };
}
