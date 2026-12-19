/**
 * Memberships for the office (docs/memberships.md): put a client on a plan, turn its renewal off or
 * on, or end it now. Only the office with the invoices area, since a membership bills; the database
 * functions check the same, as the person (their own client), and look every plan, client, property,
 * crew and quote up by company. Plans themselves are written from Settings → Memberships straight
 * to the database, which holds them to the office with Business setup.
 */
import { OFFICE } from "@crewtavo/core";
import { parseRule } from "@crewtavo/core/recurrence";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireCompany, requireUser } from "../lib/auth";
import { HttpError, isoDate, must, param, readJson, uuid } from "../lib/http";
import { adminClient } from "../lib/supabase";
import { membershipError, membershipVisits } from "../services/memberships";
import { msg } from "@crewtavo/core/i18n";

export const memberships = new Hono<AppEnv>();

const enrollBody = z.object({
  plan_id: uuid,
  client_id: uuid,
  property_id: uuid.nullish(),
  starts_on: isoDate,
  /** The included visits' schedule (an RRULE without DTSTART); none for a plan with nothing to visit for. */
  rule: z.string().trim().max(300).nullish(),
  /** Months its visits happen in (a season), 1 to 12; none for all year. Billing runs every month of the term whatever it is. */
  active_months: z.array(z.number().int().min(1).max(12)).max(12).nullish(),
  visit_start_time: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, "use HH:MM").nullish(),
  visit_duration_min: z.number().int().min(5).max(24 * 60).nullish(),
  crew_id: uuid.nullish(),
  /** The approved quote it was sold on, when there is one: it's converted into the plan's job, so it isn't made a second job. */
  quote_id: uuid.nullish(),
});

/**
 * Puts a client on a plan: the membership and its job (enroll_membership), then the job's visits for
 * the year ahead, as the nightly run makes them. A plan paid by the term has its first invoice, a
 * draft to send or charge (`invoice_id`).
 */
memberships.post("/memberships", requireUser, requireCompany(OFFICE, "invoices"), async (c) => {
  const body = await readJson(c, enrollBody);
  const rule = body.rule?.trim() || null;
  if (rule) {
    try {
      parseRule(rule);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : msg("That schedule isn't one Crewtavo can repeat."));
    }
  }
  const { data: id, error } = await c.var.db.rpc("enroll_membership", {
    p_plan: body.plan_id,
    p_client: body.client_id,
    // Null for none: the function takes it as the client may have no property.
    p_property: (body.property_id ?? null) as string,
    p_starts_on: body.starts_on,
    p_rule: rule ?? undefined,
    p_active_months: body.active_months?.length ? [...new Set(body.active_months)].sort((a, b) => a - b) : undefined,
    p_visit_start_time: body.visit_start_time ?? undefined,
    p_visit_duration_min: body.visit_duration_min ?? undefined,
    p_crew: body.crew_id ?? undefined,
    p_quote: body.quote_id ?? undefined,
  });
  if (error) throw membershipError(error);
  const membership = must(await c.var.db.from("client_memberships").select("id, job_id, billing").eq("company_id", c.var.companyId).eq("id", id as string).maybeSingle(), msg("Membership not found."));
  const admin = adminClient(c.env);
  const visits = rule ? await membershipVisits(admin, membership.job_id) : 0;
  let invoiceId: string | null = null;
  if (membership.billing === "term" && membership.job_id) {
    const { data } = await c.var.db.from("invoices").select("id").eq("company_id", c.var.companyId).eq("job_id", membership.job_id).order("created_at", { ascending: false }).limit(1);
    invoiceId = data?.[0]?.id ?? null;
  }
  return c.json({ id: membership.id, job_id: membership.job_id, invoice_id: invoiceId, visits }, 201);
});

/** Whether it starts another term when this one ends (Don't renew / Renew on the client's page). */
memberships.post("/memberships/:id/renews", requireUser, requireCompany(OFFICE, "invoices"), async (c) => {
  const body = await readJson(c, z.object({ renews: z.boolean() }));
  const { error } = await c.var.db.rpc("set_membership_renews", { p_membership: param(c, "id"), p_renews: body.renews });
  if (error) throw membershipError(error);
  return c.json({ ok: true, renews: body.renews });
});

/**
 * Ends it today: the membership is cancelled and its job ends today, so its waiting visits after
 * today come off now. A month already started is still billed on its day.
 */
memberships.post("/memberships/:id/end", requireUser, requireCompany(OFFICE, "invoices"), async (c) => {
  await readJson(c, z.object({}).default({}));
  const { data: jobId, error } = await c.var.db.rpc("end_membership", { p_membership: param(c, "id") });
  if (error) throw membershipError(error);
  await membershipVisits(adminClient(c.env), (jobId as string | null) ?? null, true);
  return c.json({ ok: true });
});
