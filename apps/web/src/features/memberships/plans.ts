/**
 * Memberships (service plans), docs/memberships.md: the plans the office sells (Settings →
 * Memberships) and a client's plans (the client page). Read straight from the database under its
 * row rules (supabase/migrations/20261211100000_memberships.sql); joining, renewing and ending go
 * through the API (apps/api/src/routes/memberships.ts), which makes the plan's job and visits.
 */
import { formatMoneyCents } from "@/lib/format";
import { supabase, unwrap } from "@/lib/api";
import { t } from "@/lib/i18n";

export interface PlanItem {
  service_id: string;
  included: number;
  member_price: number | null;
  sort: number;
}

export interface Plan {
  id: string;
  name: string;
  description: string | null;
  price: number;
  billing: "monthly" | "term";
  term_months: number;
  renewal: "auto" | "lapse";
  remind_days: number;
  discount_percent: number | null;
  client_can_cancel: boolean;
  taxable: boolean;
  archived_at: string | null;
  sort: number;
  items: PlanItem[];
}

export const plansKey = (companyId: string) => ["membership-plans", companyId];

export const plansQuery = (companyId: string) => ({
  queryKey: plansKey(companyId),
  queryFn: async (): Promise<Plan[]> => {
    const rows = unwrap(
      await supabase()
        .from("membership_plans")
        .select("id, name, description, price, billing, term_months, renewal, remind_days, discount_percent, client_can_cancel, taxable, archived_at, sort, items:membership_plan_services(service_id, included, member_price, sort)")
        .eq("company_id", companyId)
        .order("sort")
        .order("name"),
    );
    return rows.map((p) => ({
      ...p,
      price: Number(p.price),
      billing: p.billing as Plan["billing"],
      renewal: p.renewal as Plan["renewal"],
      discount_percent: p.discount_percent === null ? null : Number(p.discount_percent),
      items: (p.items ?? []).map((i) => ({ ...i, member_price: i.member_price === null ? null : Number(i.member_price) })).sort((a, b) => a.sort - b.sort),
    }));
  },
});

/** "$45.00 a month", "$300.00 a year". Spanish needs the price and its period as one phrase ("$45.00 al mes"). */
export const planPriceWords = (price: number, billing: string, termMonths: number) => {
  const money = formatMoneyCents(price);
  if (billing === "monthly" || termMonths === 1) return t("{price} a month", { price: money });
  if (termMonths === 12) return t("{price} a year", { price: money });
  return termMonths % 12 === 0
    ? t.plural(termMonths / 12, { one: "{price} {count} year", other: "{price} {count} years" }, { price: money, count: termMonths / 12 })
    : t.plural(termMonths, { one: "{price} {count} month", other: "{price} {count} months" }, { price: money, count: termMonths });
};

/** A plan's name as typed, or the generated fallback in the reader's language when its plan row is gone. */
export const membershipPlanName = (name: string | null | undefined) => name ?? t("Plan", { context: "membership" });

/** A plan's term and what happens at its end: "12-month term, renews". */
export const planTermWords = (plan: Pick<Plan, "term_months" | "renewal">) => {
  const term = t.plural(plan.term_months, { one: "{count}-month term", other: "{count}-month term" });
  return plan.renewal === "auto" ? t("{term}, renews", { term }) : t("{term}, then ends", { term });
};

/** How many visits a term includes (each included item's count). */
export const includedCount = (items: Pick<PlanItem, "included">[]) => items.reduce((n, i) => n + i.included, 0);

/** A client's plans, newest first, with what they've used this term. */
export interface ClientMembership {
  id: string;
  plan_id: string;
  plan: string | null;
  property_id: string | null;
  job_id: string | null;
  quote_id: string | null;
  status: "active" | "lapsed" | "cancelled";
  starts_on: string;
  term_starts_on: string;
  term_ends_on: string;
  renews: boolean;
  price: number;
  billing: "monthly" | "term";
  client_cancelled_at: string | null;
  ended_on: string | null;
  end_reason: string | null;
  discount_percent: number | null;
  usage: { included: number; used: number; scheduled: number; next_visit: string | null } | null;
}

export const clientMembershipsKey = (clientId: string) => ["client", clientId, "memberships"];

export const clientMembershipsQuery = (clientId: string) => ({
  queryKey: clientMembershipsKey(clientId),
  queryFn: async (): Promise<ClientMembership[]> => {
    const db = supabase();
    const rows = unwrap(
      await db
        .from("client_memberships")
        .select("id, plan_id, property_id, job_id, quote_id, status, starts_on, term_starts_on, term_ends_on, renews, price, billing, client_cancelled_at, ended_on, end_reason, plan:membership_plans(name, discount_percent)")
        .eq("client_id", clientId)
        .order("created_at", { ascending: false }),
    );
    const active = rows.filter((r) => r.status === "active").map((r) => r.id);
    const usage = active.length ? unwrap(await db.from("client_membership_usage").select("membership_id, included, used, scheduled, next_visit").in("membership_id", active)) : [];
    return rows.map((r) => {
      const u = usage.find((x) => x.membership_id === r.id);
      return {
        ...r,
        plan: r.plan?.name ?? null,
        discount_percent: r.plan?.discount_percent == null ? null : Number(r.plan.discount_percent),
        status: r.status as ClientMembership["status"],
        billing: r.billing as ClientMembership["billing"],
        price: Number(r.price),
        usage: u ? { included: Number(u.included ?? 0), used: Number(u.used ?? 0), scheduled: Number(u.scheduled ?? 0), next_visit: u.next_visit } : null,
      };
    });
  },
});

/** The day after a term's last: when the next one starts. */
export const dayAfter = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
