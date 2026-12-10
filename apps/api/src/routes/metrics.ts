/**
 * Metrics figures the server works out: technician scorecards (services/scorecards.ts), which the
 * Metrics page shows and a saved report emails as it does.
 */
import { OFFICE } from "@crewtavo/core";
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { requireCompany, requireUser } from "../lib/auth";
import { HttpError, isoDate, uuid } from "../lib/http";
import { adminClient } from "../lib/supabase";
import { scorecardReport } from "../services/scorecards";

export const metrics = new Hono<AppEnv>();

metrics.get("/metrics/scorecards", requireUser, requireCompany(OFFICE, "reports"), async (c) => {
  const from = c.req.query("from");
  const to = c.req.query("to");
  const user = c.req.query("user_id") || null;
  if (!isoDate.safeParse(from).success || !isoDate.safeParse(to).success) throw new HttpError(400, "from and to must be YYYY-MM-DD");
  if (user && !uuid.safeParse(user).success) throw new HttpError(400, "user_id must be a person's id");
  return c.json(
    await scorecardReport(
      { admin: adminClient(c.env), companyId: c.var.companyId, role: c.var.role, permissions: c.var.permissions },
      { from: from!, to: to!, callback_days: c.req.query("callback_days"), user_id: user },
    ),
  );
});
