/**
 * Memberships (service plans), docs/memberships.md: putting a client on a plan, turning its renewal
 * off or on and ending it, for the office's routes (routes/memberships.ts) and Tavo
 * (assistant-tools/membershipChanges.ts), and what the Client Hub shows of a client's plans.
 * Enrolling, renewing and ending are database functions (supabase/migrations/20261211100000_memberships.sql),
 * called as the person, which hold them to the office with invoices; the Hub's cancel
 * (routes/public.ts) calls its own as the server for the client's link.
 */
import type { PostgrestError } from "@supabase/supabase-js";
import { msg } from "@crewtavo/core/i18n";
import { parseRule } from "@crewtavo/core/recurrence";
import type { Env } from "../env";
import { reportError } from "../lib/monitoring";
import { HttpError, dbError, must } from "../lib/http";
import { adminClient, type Db } from "../lib/supabase";
import { materializeJob, recurringJob } from "../tasks";

/** A client's plan on their Hub home: what's included, used and left this term, and when it renews or ends. */
export interface HubMembership {
  id: string;
  plan: string | null;
  description: string | null;
  /** Each included item and how many a term includes. */
  included: Array<{ name: string | null; count: number }>;
  /** Visits included this term, done, and left (never below zero). */
  visits: { included: number; used: number; left: number };
  next_visit: string | null;
  term_starts_on: string;
  term_ends_on: string;
  /** Renews the day after the term ends; false: it ends then. */
  renews: boolean;
  /** Members' percent off other work, and the items with a member price of their own (only with the money). */
  discount_percent: number | null;
  member_prices: Array<{ name: string | null; price: number }>;
  /** What it costs and how it's billed (only with the money: an office copy without it leaves these out). */
  price: number | null;
  billing: "monthly" | "term" | null;
  /** Whether the client may cancel it here (the plan allows it and it still renews). */
  can_cancel: boolean;
}

type PlanRow = {
  name: string;
  description: string | null;
  discount_percent: number | string | null;
  client_can_cancel: boolean;
  items: Array<{ included: number; member_price: number | string | null; sort: number; service: { name: string } | null }> | null;
};

/** The client's active plans for their Hub home, oldest first. `money` false leaves out the prices. */
export async function hubMemberships(admin: Db, companyId: string, clientId: string, money: boolean): Promise<HubMembership[]> {
  const { data, error } = await admin
    .from("client_memberships")
    .select("id, renews, term_starts_on, term_ends_on, price, billing, created_at, plan:membership_plans(name, description, discount_percent, client_can_cancel, items:membership_plan_services(included, member_price, sort, service:services(name)))")
    .eq("company_id", companyId)
    .eq("client_id", clientId)
    .eq("status", "active")
    .order("created_at");
  if (error) throw dbError(error);
  const rows = data ?? [];
  if (!rows.length) return [];
  const { data: usage, error: usageError } = await admin
    .from("client_membership_usage")
    .select("membership_id, included, used, next_visit")
    .in("membership_id", rows.map((m) => m.id));
  if (usageError) throw dbError(usageError);
  return rows.map((m) => {
    const plan = m.plan as unknown as PlanRow | null;
    const items = [...(plan?.items ?? [])].sort((a, b) => a.sort - b.sort);
    const used = usage?.find((u) => u.membership_id === m.id);
    const included = Number(used?.included ?? 0);
    const done = Number(used?.used ?? 0);
    return {
      id: m.id,
      plan: plan?.name ?? null,
      description: plan?.description?.trim() || null,
      included: items.filter((i) => i.included > 0).map((i) => ({ name: i.service?.name ?? null, count: i.included })),
      visits: { included, used: done, left: Math.max(0, included - done) },
      next_visit: used?.next_visit ?? null,
      term_starts_on: m.term_starts_on,
      term_ends_on: m.term_ends_on,
      renews: m.renews,
      discount_percent: money && plan?.discount_percent != null ? Number(plan.discount_percent) : null,
      member_prices: money ? items.filter((i) => i.member_price != null).map((i) => ({ name: i.service?.name ?? null, price: Number(i.member_price) })) : [],
      price: money ? Number(m.price) : null,
      billing: money ? (m.billing as "monthly" | "term") : null,
      can_cancel: Boolean(plan?.client_can_cancel) && m.renews,
    };
  });
}

/**
 * A membership function's refusal, in its own words: the database raises readable ones for "already
 * on this plan" (23505) and "only the office…" (42501), which dbError would make generic.
 */
export function membershipError(error: PostgrestError | { message: string; code?: string }): HttpError {
  const own = (prefix: RegExp) => !prefix.test(error.message);
  if (error.code === "23505" && own(/^duplicate key/)) return new HttpError(409, error.message);
  if (error.code === "42501" && own(/^(permission denied|new row violates)/)) return new HttpError(403, error.message);
  // An assistant connected from outside can only read here (hooks.before_request).
  if (error.code === "25006") return new HttpError(403, "A connected assistant can't change who's on a plan. Do it on the client's page in Crewtavo.");
  return dbError(error);
}

/**
 * Brings a membership's job's visits in line with its schedule, as the nightly run would (`prune`
 * takes off waiting ones it no longer has, for one ended today). A failure is reported, not thrown
 * (null): the membership is made, and the nightly run makes the visits.
 */
async function membershipVisits(admin: Db, jobId: string | null, prune = false): Promise<{ created: number; removed: number } | null> {
  if (!jobId) return { created: 0, removed: 0 };
  try {
    const job = await recurringJob(admin, jobId);
    return job ? await materializeJob(admin, job, prune) : { created: 0, removed: 0 };
  } catch (error) {
    reportError(error);
    return null;
  }
}

/** Whose company it is, and the person's own client: the database functions check who they are. */
interface Office {
  db: Db;
  companyId: string;
}

export interface Enrollment {
  plan_id: string;
  client_id: string;
  property_id?: string | null;
  starts_on: string;
  /** The included visits' schedule (an RRULE without DTSTART); none for a plan with nothing to visit for. */
  rule?: string | null;
  /** Months its visits happen in (a season), 1 to 12; none for all year. */
  active_months?: readonly number[] | null;
  visit_start_time?: string | null;
  visit_duration_min?: number | null;
  crew_id?: string | null;
  /** The approved quote it was sold on, when there is one: it's converted into the plan's job. */
  quote_id?: string | null;
}

/**
 * Puts a client on a plan: the membership and its job (enroll_membership), then the job's visits for
 * the year ahead, as the nightly run makes them. A plan paid by the term has its first invoice, a
 * draft to send or charge (`invoice_id`). `visits_failed`: they couldn't be made now, and the
 * nightly run makes them.
 */
export async function enrollMembership({ db, companyId }: Office, env: Env, e: Enrollment) {
  const rule = e.rule?.trim() || null;
  if (rule) {
    try {
      parseRule(rule);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : msg("That schedule isn't one Crewtavo can repeat."));
    }
  }
  const { data: id, error } = await db.rpc("enroll_membership", {
    p_plan: e.plan_id,
    p_client: e.client_id,
    // Null for none: the function takes it as the client may have no property.
    p_property: (e.property_id ?? null) as string,
    p_starts_on: e.starts_on,
    p_rule: rule ?? undefined,
    p_active_months: e.active_months?.length ? [...new Set(e.active_months)].sort((a, b) => a - b) : undefined,
    p_visit_start_time: e.visit_start_time ?? undefined,
    p_visit_duration_min: e.visit_duration_min ?? undefined,
    p_crew: e.crew_id ?? undefined,
    p_quote: e.quote_id ?? undefined,
  });
  if (error) throw membershipError(error);
  const membership = must(await db.from("client_memberships").select("id, job_id, billing").eq("company_id", companyId).eq("id", id as string).maybeSingle(), msg("Membership not found."));
  const visits = rule ? await membershipVisits(adminClient(env), membership.job_id) : { created: 0 };
  let invoiceId: string | null = null;
  if (membership.billing === "term" && membership.job_id) {
    const { data } = await db.from("invoices").select("id").eq("company_id", companyId).eq("job_id", membership.job_id).order("created_at", { ascending: false }).limit(1);
    invoiceId = data?.[0]?.id ?? null;
  }
  return { id: membership.id, job_id: membership.job_id, invoice_id: invoiceId, visits: visits?.created ?? 0, visits_failed: !visits };
}

/** Whether it starts another term when this one ends (Don't renew / Renew on the client's page). */
export async function setMembershipRenews(db: Db, membershipId: string, renews: boolean) {
  const { error } = await db.rpc("set_membership_renews", { p_membership: membershipId, p_renews: renews });
  if (error) throw membershipError(error);
}

/**
 * Ends it today: the membership is cancelled and its job ends today, so its waiting visits after
 * today come off now (how many; null when they couldn't be taken off now, which the nightly run
 * doesn't do for it). A month already started is still billed on its day.
 */
export async function endMembership(db: Db, env: Env, membershipId: string): Promise<{ visits_removed: number | null }> {
  const { data: jobId, error } = await db.rpc("end_membership", { p_membership: membershipId });
  if (error) throw membershipError(error);
  const visits = await membershipVisits(adminClient(env), (jobId as string | null) ?? null, true);
  return { visits_removed: visits && visits.removed };
}
