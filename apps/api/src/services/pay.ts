/**
 * Pay periods: each person on the team's approved hours and pay for a stretch of dates, their piece
 * pay (job pay done in it, per square, per job or per day) and commission (earned in it, from the
 * database's ledger: 20261211140000_commissions.sql), and marking them paid once the business
 * has paid them (through its own payroll or bank: Crewtavo moves no money). Subs aren't in them, even
 * with their hours kept: they're paid by the job. Marking someone paid marks their piece
 * pay in the period paid with it, and taking the mark back puts it back to done: the database does
 * both (20261025003003_piece_pay_periods.sql). Periods can overlap ("Last week", then "Last 2
 * weeks"), and hours are paid once: time on a day someone is already marked paid for, under another
 * period, is shown as already paid and is never owed or recorded again (the database checks that
 * too, 20261112000400_paid_hours_once.sql). Business trips in people's own cars are paid back with
 * it, at the business's rate, while it pays mileage back (settings.mileage; the database marks the
 * trips paid back with the line, 20261211150000_mileage.sql). Timesheets → Pay (routes/pay.ts) and AI
 * assistants' pay tools both use these. Pay rates are read with the server's key, so who may ask (office and up
 * with job costs) is checked here.
 */
import { addDays, breakPay, carriedMileage, localDate, mileageSettings, mondayOf, OFFICE, paySummary, periodMileage, zonedTimeToUtc, type CommissionEntry, type PayEntry, type Permission, type Role, type TripLike } from "@crewtavo/core";
import type { Env } from "../env";
import { HttpError, must } from "../lib/http";
import { adminClient, type Db } from "../lib/supabase";
import { timeRates } from "./payRates";
import { companyTimeZone, companyZone } from "./schedule";
import { msg } from "@crewtavo/core/i18n";

export interface PayScope {
  db: Db;
  env: Env;
  companyId: string;
  userId: string;
  role: Role;
  permissions: readonly Permission[];
}

export const PAY_METHODS = ["direct_deposit", "check", "cash", "payroll_service", "other"] as const;

function mayPay(s: PayScope) {
  if (!(OFFICE as readonly string[]).includes(s.role) || !s.permissions.includes("job_costs")) {
    throw new HttpError(403, msg("Pay is for the office, with Job costs and profit. Ask an owner or admin."));
  }
}

export const OWN_PAY = msg("Ask an owner to mark your own pay paid, or take the mark back.");

/**
 * Someone's own pay in a period is an owner's to mark paid or take back, as their pay rate is (the
 * database holds pay_period_lines to it): anyone else who handles pay leaves their own line alone.
 * Named on purpose, it's refused; with nobody named, they're left out.
 */
function ownPayOut(s: PayScope, named: readonly string[] | undefined): boolean {
  if (s.role === "owner") return false;
  if (named?.includes(s.userId)) throw new HttpError(403, OWN_PAY);
  return true;
}

async function names(s: PayScope) {
  const members = must(await s.db.from("memberships").select("user_id").eq("company_id", s.companyId));
  const profiles = members.length ? must(await s.db.from("profiles").select("user_id, full_name").in("user_id", members.map((m) => m.user_id))) : [];
  const byId = new Map(profiles.map((p) => [p.user_id, p.full_name]));
  return (id: string) => byId.get(id) ?? "Former team member";
}

export interface PiecePayLine {
  id: string;
  user_id: string;
  job_id: string;
  job_number: number | null;
  job_title: string;
  total: number;
  status: string;
  earned_on: string | null;
}

/**
 * Team members' piece pay for a period: done and earned on a day in it, or already paid with it
 * (`periodId`). The same rule the database uses when the period is marked paid (private.period_piece).
 */
async function periodPiecePay(s: PayScope, from: string, to: string, periodId: string | null): Promise<PiecePayLine[]> {
  let query = s.db.from("job_pay").select("id, user_id, job_id, total, status, earned_on, job:jobs(number, title)").eq("company_id", s.companyId).not("user_id", "is", null);
  query = periodId
    ? query.or(`and(status.eq.done,earned_on.gte.${from},earned_on.lte.${to}),and(status.eq.paid,pay_period_id.eq.${periodId})`)
    : query.eq("status", "done").gte("earned_on", from).lte("earned_on", to);
  const rows = must(await query.order("earned_on").order("id").limit(5000));
  return rows.map((r) => {
    const job = (Array.isArray(r.job) ? r.job[0] : r.job) as { number: number | null; title: string } | null;
    return { id: r.id, user_id: r.user_id!, job_id: r.job_id, job_number: job?.number ?? null, job_title: job?.title ?? "", total: Number(r.total), status: r.status, earned_on: r.earned_on };
  });
}

/**
 * Team members' commission for a period: earned on a day in it and not paid yet, or paid with it
 * (`periodId`). The same rule the database uses when the period is marked paid (private.period_commission).
 */
export async function periodCommission(s: Pick<PayScope, "db" | "companyId">, from: string, to: string, periodId: string | null): Promise<CommissionEntry[]> {
  const owed = `and(pay_period_id.is.null,earned_on.gte.${from},earned_on.lte.${to})`;
  const found: CommissionEntry[] = [];
  for (let page = 0; page < 25; page++) {
    const batch = must(
      await s.db
        .from("commission_entries")
        .select("id, user_id, basis, event, quote_id, invoice_id, payment_id, label, category, base, share, percent, amount, earned_on, pay_period_id")
        .eq("company_id", s.companyId)
        .or(periodId ? `${owed},pay_period_id.eq.${periodId}` : owed)
        .order("earned_on")
        .order("id")
        .range(page * 1000, page * 1000 + 999),
    );
    found.push(...(batch as CommissionEntry[]));
    if (batch.length < 1000) break;
  }
  return found;
}

/**
 * The company's subs' sign-ins. A sub the office keeps the hours of (Uses the clock) has time
 * entries, but their pay goes through job pay and the 1099, not payroll: they're never in a pay
 * period. Read with the server's key, so nothing the asker can't see lets one slip in.
 */
async function subSignIns(s: PayScope): Promise<Set<string>> {
  const rows = must(await adminClient(s.env).from("memberships").select("user_id").eq("company_id", s.companyId).eq("role", "subcontractor"));
  return new Set(rows.map((m) => m.user_id));
}

/** Subs are paid by the job, under Subs: their hours aren't payroll. */
export const SUBS_NOT_PAYROLL = msg("Subs are paid by the job, under Subs, not with a pay period. Their hours on Timesheets are only for your records.");

interface PeriodLine { user_id: string; hours: number; overtime_hours: number; break_hours: number; amount: number; paid_amount: number | null; piece_amount: number; commission_amount: number; mileage_distance: number; mileage_amount: number; method: string | null; reference: string | null; paid_at: string | null }

/** The pay periods with a day between `from` and `to`, with their lines: this one and any that overlap it. */
async function periodsTouching(s: PayScope, from: string, to: string) {
  const periods: Array<{ id: string; starts_on: string; ends_on: string; status: string; lines: PeriodLine[] }> = [];
  for (let page = 0; page < 25; page++) {
    const batch = must(
      await s.db
        .from("pay_periods")
        .select("id, starts_on, ends_on, status, lines:pay_period_lines(user_id, hours, overtime_hours, break_hours, amount, paid_amount, piece_amount, commission_amount, mileage_distance, mileage_amount, method, reference, paid_at)")
        .eq("company_id", s.companyId)
        .lte("starts_on", to)
        .gte("ends_on", from)
        .order("id")
        .range(page * 1000, page * 1000 + 999),
    );
    periods.push(...batch.map((p) => ({ ...p, lines: (p.lines ?? []) as PeriodLine[] })));
    if (batch.length < 1000) break;
  }
  return periods;
}

/**
 * Whether the business pays mileage back, and at what rate (settings.mileage, core mileage.ts). Not
 * without a rate: a business in kilometres sets its own.
 */
async function mileageRule(s: PayScope, settings: Record<string, unknown>) {
  const company = must(await s.db.from("companies").select("country").eq("id", s.companyId).maybeSingle()) as { country: string | null } | null;
  const rule = mileageSettings(settings, company?.country);
  return rule.reimburse && rule.rate != null ? rule.rate : null;
}

/**
 * The trips a period pays back (core periodMileage, as the database's private.period_trips): the
 * team's business trips in their own cars on its days, not paid back with another period, and any
 * already paid back with this one. A trip logged for a day the person had already been paid for
 * counts on the day the database put it on instead (pay_on, the first day after it they hadn't
 * been), so the period after pays it back.
 */
async function periodTrips(s: PayScope, from: string, to: string, periodId: string | null): Promise<TripLike[]> {
  const owed = "pay_period_id.is.null,purpose.eq.business,equipment_id.is.null";
  const own = `and(${owed},pay_on.is.null,trip_on.gte.${from},trip_on.lte.${to}),and(${owed},pay_on.gte.${from},pay_on.lte.${to})`;
  const found: TripLike[] = [];
  for (let page = 0; page < 25; page++) {
    const batch = must(
      await s.db
        .from("trips")
        .select("id, user_id, trip_on, pay_on, purpose, distance, equipment_id, pay_period_id")
        .eq("company_id", s.companyId)
        .or(periodId ? `${own},pay_period_id.eq.${periodId}` : own)
        .order("id")
        .range(page * 1000, page * 1000 + 999),
    );
    found.push(...(batch as TripLike[]));
    if (batch.length < 1000) break;
  }
  return found;
}

/**
 * Each person on the team's hours and pay from `from` to `to` (local dates, inclusive): hourly, piece
 * pay (with the jobs it's for), commission (with its entries, their statement) and all of it together,
 * and whether they've been marked paid. Subs'
 * hours are left out: they're paid by the job. Someone not yet paid for these dates shows what's
 * still owed: their time on days they're marked paid for under another period is already_paid_hours.
 * Someone marked paid for exactly these dates shows what that payment recorded.
 */
export async function payPeriodSummary(s: PayScope, from: string, to: string) {
  mayPay(s);
  if (to < from) throw new HttpError(400, "The period has to end on or after it starts.");
  const { tz, settings } = await companyZone(s);
  const start = zonedTimeToUtc(from, "00:00", tz).toISOString();
  const end = zonedTimeToUtc(addDays(to, 1), "00:00", tz).toISOString();
  const subs = await subSignIns(s);
  const timeBetween = async (since: string, before: string) => {
    const found: PayEntry[] = [];
    for (let page = 0; page < 25; page++) {
      const batch = must(await s.db.from("time_entries").select("id, user_id, started_at, ended_at, category, approved_at").eq("company_id", s.companyId).gte("started_at", since).lt("started_at", before).order("id").range(page * 1000, page * 1000 + 999));
      found.push(...batch.filter((e) => !subs.has(e.user_id)));
      if (batch.length < 1000) break;
    }
    return found;
  };
  const entries = await timeBetween(start, end);
  // A period that starts mid-week (a month, most often) needs the days of that week before it:
  // overtime is judged on the whole week (paySummary). They aren't paid or shown here.
  const weekStart = mondayOf(from);
  const weekBefore = weekStart < from ? await timeBetween(zonedTimeToUtc(weekStart, "00:00", tz).toISOString(), start) : [];
  const [rates, nameOf, periods] = await Promise.all([timeRates(adminClient(s.env), s.companyId, { from: start, to: end }), names(s), periodsTouching(s, from, to)]);
  const period = periods.find((p) => p.starts_on === from && p.ends_on === to) ?? null;
  const paid = new Map((period?.lines ?? []).filter((l) => l.paid_at).map((l) => [l.user_id, l]));
  // The days each person is marked paid for under another period. The same rule as the lock on paid
  // time (private.paid_for): the entry's day, in the company's zone, is in a period they're paid for.
  const paidDays = new Map<string, Array<{ starts_on: string; ends_on: string }>>();
  for (const other of periods) {
    if (other === period) continue;
    for (const l of other.lines) if (l.paid_at) paidDays.set(l.user_id, [...(paidDays.get(l.user_id) ?? []), other]);
  }
  const alreadyPaid = (e: { user_id: string; started_at: string }) => {
    const day = localDate(new Date(e.started_at), tz);
    return (paidDays.get(e.user_id) ?? []).some((p) => p.starts_on <= day && day <= p.ends_on);
  };
  const [piece, commission, mileageRate] = await Promise.all([periodPiecePay(s, from, to, period?.id ?? null), periodCommission(s, from, to, period?.id ?? null), mileageRule(s, settings)]);
  // Someone marked paid for this period shows the commission paid with it; anyone else, what's owed.
  const counted = commission.filter((e) => (paid.has(e.user_id) ? e.pay_period_id === period?.id : !e.pay_period_id));
  const commissionBy = new Map<string, number>();
  for (const e of counted) commissionBy.set(e.user_id, (commissionBy.get(e.user_id) ?? 0) + Number(e.amount));
  // Trips paid back with this period still show, as the line recorded them, if the business has since stopped.
  const trips = mileageRate != null || period ? await periodTrips(s, from, to, period?.id ?? null) : [];
  const tripsCounted = (mileageRate != null ? trips : trips.filter((t) => t.pay_period_id)).filter((t) => !subs.has(t.user_id));
  const mileage = periodMileage(tripsCounted, from, to, period?.id ?? null);
  const summary = paySummary(entries, (e) => rates[e.id] ?? 0, nameOf, tz, breakPay(settings), piece, {
    alreadyPaid,
    paidLines: [...paid.values()],
    weekBefore,
    commission: [...commissionBy].map(([user_id, total]) => ({ user_id, total })),
    mileage,
    mileageRate,
  });
  return {
    from,
    to,
    timezone: tz,
    period_id: period?.id ?? null,
    status: period?.status ?? "open",
    /** The rate business trips in people's own cars are paid back at, while the business pays mileage back. */
    mileage_rate: mileageRate,
    /** How much of the mileage was driven before the period: trips logged for days already paid. */
    mileage_carried: carriedMileage(tripsCounted, from, to, period?.id ?? null),
    ...summary,
    people: summary.people.map((p) => ({ ...p, piece: piece.filter((x) => x.user_id === p.user_id), commission: counted.filter((x) => x.user_id === p.user_id), paid: paid.get(p.user_id) ?? null })),
  };
}

/**
 * Record that people were paid for a period (everyone with approved hours, piece pay or commission
 * still owed, or the ones given): the amount (default what their hours, piece pay and commission come
 * to), how, and a reference. Their time, piece pay and commission in it are then locked. Only what's still owed is recorded:
 * hours already paid with another period aren't in the line, and someone already marked paid for
 * this period keeps the line they were paid with (take the mark back to change it). Refused while
 * any of them has time that isn't approved or a clock still running, and (by the database) when
 * their piece pay, commission or the hours left to pay have changed since the summary.
 */
export async function markPaid(s: PayScope, body: { from: string; to: string; user_ids?: readonly string[]; method: (typeof PAY_METHODS)[number]; reference?: string | null; paid_on?: string; amounts?: Readonly<Record<string, number>>; notes?: string | null }) {
  const summary = await payPeriodSummary(s, body.from, body.to);
  if (body.user_ids?.length) {
    const subs = await subSignIns(s);
    if (body.user_ids.some((id) => subs.has(id))) throw new HttpError(400, SUBS_NOT_PAYROLL);
  }
  const notMine = ownPayOut(s, body.user_ids);
  const owed = (p: { hours: number; piece_amount: number; commission_amount: number; mileage_amount: number }) => p.hours > 0 || p.piece_amount > 0 || p.commission_amount !== 0 || p.mileage_amount > 0;
  const named = summary.people.filter((p) => (body.user_ids ? body.user_ids.includes(p.user_id) : owed(p) && !(notMine && p.user_id === s.userId)));
  // A paid line is the record of a payment: marking again never writes over it.
  const people = named.filter((p) => !p.paid);
  if (!people.length) {
    throw new HttpError(400, named.length ? msg("They're already marked paid for that period. Take back the paid mark first to change it.") : msg("Nobody has approved hours, piece pay, commission or mileage left to pay in that period."));
  }
  const waiting = people.filter((p) => p.unapproved_hours > 0 || p.running);
  if (waiting.length) {
    throw new HttpError(400, `Approve everyone's time first: ${waiting.map((p) => `${p.name} (${p.running ? "a clock is still running" : `${p.unapproved_hours} h not approved`})`).join(", ")}.`);
  }
  const tz = await companyTimeZone(s);
  const paidAt = zonedTimeToUtc(body.paid_on ?? localDate(new Date(), tz), "12:00", tz).toISOString();
  const period = must(
    await s.db
      .from("pay_periods")
      .upsert({ company_id: s.companyId, starts_on: body.from, ends_on: body.to, ...(body.notes !== undefined && { notes: body.notes }) }, { onConflict: "company_id,starts_on,ends_on" })
      .select("id")
      .single(),
  );
  const lines = people.map((p) => ({
    company_id: s.companyId,
    period_id: period.id,
    user_id: p.user_id,
    hours: p.hours,
    overtime_hours: p.overtime_hours,
    break_hours: p.break_hours,
    amount: p.amount,
    piece_amount: p.piece_amount,
    commission_amount: p.commission_amount,
    // Paid back on top of their pay, at the rate shown (the database checks both against its trips).
    mileage_distance: p.mileage_distance,
    mileage_rate: p.mileage_distance > 0 ? summary.mileage_rate : null,
    mileage_amount: p.mileage_amount,
    paid_amount: body.amounts?.[p.user_id] ?? p.total,
    method: body.method,
    reference: body.reference ?? null,
    paid_at: paidAt,
    paid_by: s.userId,
  }));
  must(await s.db.from("pay_period_lines").upsert(lines, { onConflict: "period_id,user_id" }).select("id"));
  // Paid once everyone with approved hours, piece pay or commission in it is.
  const everyone = summary.people.filter(owed).map((p) => p.user_id);
  const paidNow = new Set([...people.map((p) => p.user_id), ...summary.people.filter((p) => p.paid).map((p) => p.user_id)]);
  const allPaid = everyone.every((id) => paidNow.has(id));
  must(await s.db.from("pay_periods").update(allPaid ? { status: "paid", paid_at: paidAt, paid_by: s.userId } : { status: "open" }).eq("id", period.id).select("id"));
  return {
    period_id: period.id,
    status: allPaid ? "paid" : "open",
    paid: lines.map((l) => ({ user_id: l.user_id, name: people.find((p) => p.user_id === l.user_id)!.name, hours: l.hours, overtime_hours: l.overtime_hours, piece_amount: l.piece_amount, commission_amount: l.commission_amount, mileage_amount: l.mileage_amount, paid_amount: l.paid_amount })),
  };
}

/** Take back a paid mark (for the period, or some people), so their time can be changed again (and their piece pay is done again, owed). */
export async function unmarkPaid(s: PayScope, body: { from: string; to: string; user_ids?: readonly string[] }) {
  mayPay(s);
  const notMine = ownPayOut(s, body.user_ids);
  const period = must(await s.db.from("pay_periods").select("id").eq("company_id", s.companyId).eq("starts_on", body.from).eq("ends_on", body.to).maybeSingle(), msg("No pay period with those dates has been marked paid."));
  let query = s.db.from("pay_period_lines").update({ paid_at: null, paid_by: null, paid_amount: null, method: null, reference: null, mileage_distance: 0, mileage_rate: null, mileage_amount: 0 }).eq("period_id", period.id);
  if (body.user_ids) query = query.in("user_id", [...body.user_ids]);
  else if (notMine) query = query.neq("user_id", s.userId);
  const changed = must(await query.select("user_id"));
  must(await s.db.from("pay_periods").update({ status: "open", paid_at: null, paid_by: null }).eq("id", period.id).select("id"));
  return { period_id: period.id, unmarked: changed.length };
}

/** Pay periods someone is marked paid for, newest first, with who and their totals. */
export async function payHistory(s: PayScope, limit = 20) {
  mayPay(s);
  const periods = must(
    await s.db
      .from("pay_periods")
      .select("id, starts_on, ends_on, status, paid_at, notes, lines:pay_period_lines(user_id, hours, overtime_hours, amount, piece_amount, commission_amount, mileage_distance, mileage_amount, paid_amount, method, reference, paid_at)")
      .eq("company_id", s.companyId)
      .order("starts_on", { ascending: false })
      .limit(limit),
  );
  const nameOf = await names(s);
  // Only the people still marked paid: a mark taken back leaves nothing to show.
  return periods.flatMap((p) => {
    const lines = (p.lines as Array<{ user_id: string; hours: number; overtime_hours: number; amount: number; piece_amount: number; commission_amount: number; paid_amount: number | null; method: string | null; reference: string | null; paid_at: string | null }>)
      .filter((l) => l.paid_at)
      .map((l) => ({ ...l, name: nameOf(l.user_id) }));
    return lines.length ? [{ ...p, lines, paid_total: Math.round(lines.reduce((sum, l) => sum + Number(l.paid_amount ?? 0), 0) * 100) / 100 }] : [];
  });
}
