/**
 * Memberships (service plans), docs/memberships.md: what the Client Hub shows of a client's plans,
 * and making a membership's visits. Enrolling, renewing and ending are database functions
 * (supabase/migrations/20261211100000_memberships.sql); routes/memberships.ts calls them as the
 * person, and the Hub's cancel (routes/public.ts) as the server for the client's link.
 */
import type { PostgrestError } from "@supabase/supabase-js";
import { reportError } from "../lib/monitoring";
import { HttpError, dbError } from "../lib/http";
import type { Db } from "../lib/supabase";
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
  return dbError(error);
}

/**
 * Brings a membership's job's visits in line with its schedule, as the nightly run would (`prune`
 * takes off waiting ones it no longer has, for one ended today). A failure is reported, not thrown:
 * the membership is made, and the nightly run makes the visits.
 */
export async function membershipVisits(admin: Db, jobId: string | null, prune = false): Promise<number> {
  if (!jobId) return 0;
  try {
    const job = await recurringJob(admin, jobId);
    if (!job) return 0;
    const done = await materializeJob(admin, job, prune);
    return done.created;
  } catch (error) {
    reportError(error);
    return 0;
  }
}
