/**
 * Usage reports (services/usageReports.ts) and the problems counted for them (lib/problemCounts.ts):
 *
 *   GET  /api/usage-reports     the owner's switch: on or off, whether this server sends any, where
 *                               its errors go, and the report exactly as it would go now
 *                               (Settings → Your data)
 *   POST /api/usage-reports     turn them on or off for this business (owners), error reports with
 *                               them (lib/monitoring.ts)
 *   POST /api/problems/screen   a screen of the web app crashed (RouteError): counted, by its
 *                               address with the ids taken out, and nothing else
 */
import { ROLES } from "@crewtavo/core";
import { USAGE_REPORTS_DOCS, usageReportsAllowed, usageReportSettings } from "@crewtavo/core/usageReport";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireCompany, requireUser } from "../lib/auth";
import { dbError, must, readJson } from "../lib/http";
import { setOwnersAllowErrorReports, toCrewtavo } from "../lib/monitoring";
import { dropProblems, noteScreenProblem, takeProblems } from "../lib/problemCounts";
import { adminClient } from "../lib/supabase";
import { collectUsageReport, refreshErrorReports, serverVersion } from "../services/usageReports";

export const usageReports = new Hono<AppEnv>();

const OWNERS = ["owner"] as const;

usageReports.get("/usage-reports", requireUser, requireCompany(OWNERS), async (c) => {
  const admin = adminClient(c.env);
  const company = must(await admin.from("companies").select("id, settings, trade_preset, country").eq("id", c.var.companyId).single());
  const settings = usageReportSettings(company.settings);
  const server = usageReportsAllowed(c.env, serverVersion(c.env));
  const { count } = await admin.from("companies").select("id", { count: "exact", head: true });
  // The id it has, or the one it will be given: either way, never anything but random.
  const preview = await collectUsageReport(c.env, admin, company, settings.id ?? "00000000-0000-4000-8000-000000000000", takeProblems(company.id, count === 1, true));
  return c.json({
    on: settings.enabled !== false,
    server: server.allowed ? "on" : server.reason,
    notice_at: settings.notice_at ?? null,
    // Where this server's errors go: Crewtavo's tracker, the server's own (CREWTAVO_SENTRY_DSN), or nowhere.
    errors: c.env.CREWTAVO_SENTRY_DSN ? "own" : toCrewtavo(c.env) ? "crewtavo" : "off",
    docs: USAGE_REPORTS_DOCS,
    preview,
  });
});

usageReports.post("/usage-reports", requireUser, requireCompany(OWNERS), async (c) => {
  const body = await readJson(c, z.object({ on: z.boolean() }));
  const { error } = await c.var.db.rpc("merge_company_settings", { p_company: c.var.companyId, p_settings: { usage_reports: { enabled: body.on } } });
  if (error) throw dbError(error);
  if (!body.on) {
    dropProblems(c.var.companyId);
    // Errors stop going to Crewtavo now, not at the next hourly look.
    setOwnersAllowErrorReports(false);
  }
  await refreshErrorReports(adminClient(c.env));
  return c.json({ on: body.on });
});

/**
 * A screen's address inside the web app, as the app sends it ("/jobs/:id"): one slash, then only what
 * a path is written with. So never another site's address ("https://…", "//host"), a query, spaces
 * or anything unprintable, and never long: whatever is sent here ends up counted in the report.
 */
const appPath = z.string().max(200).regex(/^\/(?!\/)[A-Za-z0-9\-._~%!$&'()*+,;=:@/]*$/);

usageReports.post("/problems/screen", requireUser, requireCompany(ROLES), async (c) => {
  const body = await readJson(c, z.object({ screen: appPath }));
  noteScreenProblem(c.var.companyId, body.screen);
  return c.body(null, 204);
});
