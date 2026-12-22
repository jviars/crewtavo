/**
 * Memberships for the office (docs/memberships.md): put a client on a plan, turn its renewal off or
 * on, or end it now. Only the office with the invoices area, since a membership bills; the database
 * functions check the same, as the person (their own client), and look every plan, client, property,
 * crew and quote up by company. Plans themselves are written from Settings → Memberships straight
 * to the database, which holds them to the office with Business setup.
 */
import { OFFICE } from "@crewtavo/core";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireCompany, requireUser } from "../lib/auth";
import { isoDate, param, readJson, uuid } from "../lib/http";
import { endMembership, enrollMembership, setMembershipRenews } from "../services/memberships";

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

/** Puts a client on a plan, with its job, its visits and a term's first invoice (enrollMembership). */
memberships.post("/memberships", requireUser, requireCompany(OFFICE, "invoices"), async (c) => {
  const { visits_failed: _, ...made } = await enrollMembership({ db: c.var.db, companyId: c.var.companyId }, c.env, await readJson(c, enrollBody));
  return c.json(made, 201);
});

/** Whether it starts another term when this one ends (Don't renew / Renew on the client's page). */
memberships.post("/memberships/:id/renews", requireUser, requireCompany(OFFICE, "invoices"), async (c) => {
  const body = await readJson(c, z.object({ renews: z.boolean() }));
  await setMembershipRenews(c.var.db, param(c, "id"), body.renews);
  return c.json({ ok: true, renews: body.renews });
});

/** Ends it today, and its waiting visits after today come off (endMembership). */
memberships.post("/memberships/:id/end", requireUser, requireCompany(OFFICE, "invoices"), async (c) => {
  await readJson(c, z.object({}).default({}));
  await endMembership(c.var.db, c.env, param(c, "id"));
  return c.json({ ok: true });
});
