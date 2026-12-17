/**
 * Metrics figures the server works out: technician scorecards (services/scorecards.ts), which the
 * Metrics page shows and a saved report emails as it does; and saved reports (services/savedReports.ts):
 * a view kept under a name, emailed on a schedule or now.
 */
import { mayReceiveReport, OFFICE, REPORT_PRESETS, SAVED_REPORT_VIEWS, scheduleWords, type ReportPreset, type ReportSchedule, type SavedReportView } from "@crewtavo/core";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { requireCompany, requireUser } from "../lib/auth";
import { noteFailedWrite } from "../lib/dbWrite";
import { dbError, HttpError, isoDate, must, param, readJson, uuid } from "../lib/http";
import { adminClient } from "../lib/supabase";
import { REPORT_FIELDS, reportFilters, sendNowRange, sendSavedReport, teamAccess, type SavedReportRow } from "../services/savedReports";
import { scorecardReport, TEAM_ONLY } from "../services/scorecards";

export const metrics = new Hono<AppEnv>();

metrics.get("/metrics/scorecards", requireUser, requireCompany(OFFICE, "reports"), async (c) => {
  const from = c.req.query("from");
  const to = c.req.query("to");
  const user = c.req.query("user_id") || null;
  if (!isoDate.safeParse(from).success || !isoDate.safeParse(to).success) throw new HttpError(400, "from and to must be YYYY-MM-DD");
  if (user && !uuid.safeParse(user).success) throw new HttpError(400, "user_id must be a person's id");
  return c.json(
    await scorecardReport(
      { admin: adminClient(c.env), companyId: c.var.companyId, role: c.var.role, permissions: c.var.permissions, locale: c.var.t.locale },
      { from: from!, to: to!, callback_days: c.req.query("callback_days"), user_id: user },
    ),
  );
});

/* ------------------------------------------------------------------ Saved reports */

const LEADS: readonly string[] = ["owner", "admin"];

const reportBody = z.object({
  name: z.string().trim().min(1, "Give it a name.").max(80),
  view: z.enum(SAVED_REPORT_VIEWS.map((v) => v.key) as [SavedReportView, ...SavedReportView[]]),
  range_preset: z.enum(REPORT_PRESETS.map((p) => p.key) as [ReportPreset, ...ReportPreset[]]),
  range_from: isoDate.nullish(),
  range_to: isoDate.nullish(),
  filters: z.object({ person: uuid.nullish(), callback_days: z.coerce.number().int().nullish() }).default({}),
  schedule: z.enum(["none", "weekly", "monthly"]).default("none"),
  send_day: z.number().int().min(1).max(28).default(1),
  formats: z.array(z.enum(["pdf", "csv"])).min(1, "Choose PDF, CSV or both.").max(2).default(["pdf", "csv"]),
  recipients: z.array(uuid).max(50).default([]),
});
type ReportBody = z.infer<typeof reportBody>;

/** What's kept of a body: custom dates only for a custom range, filters only for scorecards. */
async function checked(c: Context<AppEnv>, b: ReportBody) {
  if (b.range_preset === "custom" && !(b.range_from && b.range_to && b.range_from <= b.range_to)) throw new HttpError(400, "Choose the custom range's dates.");
  if (b.schedule === "weekly" && b.send_day > 7) throw new HttpError(400, "Choose a day of the week.");
  const filters = reportFilters(b.view, b.filters);
  const team = await teamAccess(adminClient(c.env), c.var.companyId, c.var.t);
  if (filters.person && (!team.has(filters.person) || team.get(filters.person)!.role === "subcontractor")) throw new HttpError(400, "That person isn't on the team.");
  if (b.view === "scorecards" && !filters.person && !LEADS.includes(c.var.role)) throw new HttpError(403, TEAM_ONLY);
  // Only people who may see it: a report never goes to someone the page wouldn't show it to.
  for (const id of new Set(b.recipients)) {
    const member = team.get(id);
    const may = member ? mayReceiveReport(member, b.view, filters) : ({ ok: false, reason: "They aren't on the team." } as const);
    if (!may.ok) throw new HttpError(400, `${member?.name ?? "Someone you chose"} can't get this report. ${may.reason}`);
  }
  const row = {
    name: b.name,
    view: b.view,
    range_preset: b.range_preset,
    range_from: b.range_preset === "custom" ? b.range_from! : null,
    range_to: b.range_preset === "custom" ? b.range_to! : null,
    filters: b.view === "scorecards" ? { person: filters.person ?? null, callback_days: filters.callback_days ?? null } : {},
    schedule: b.schedule,
    send_day: b.send_day,
    formats: [...new Set(b.formats)],
  };
  return { row, recipients: [...new Set(b.recipients)] };
}

/** The report, if this person may change it (who saved it, or an owner or admin). */
async function editable(c: Context<AppEnv>, id: string): Promise<SavedReportRow> {
  const found = await c.var.db.from("saved_reports").select(REPORT_FIELDS).eq("company_id", c.var.companyId).eq("id", id).maybeSingle();
  if (found.error) throw dbError(found.error);
  const report = found.data as SavedReportRow | null;
  if (!report) throw new HttpError(404, "That saved report is gone.");
  if (report.created_by !== c.var.userId && !LEADS.includes(c.var.role)) throw new HttpError(403, "Only the person who saved it, an owner or an admin can change it.");
  return report;
}

/** Puts the list as given: people taken off come off, new ones go on. Whoever stopped it stays stopped. */
async function putRecipients(c: Context<AppEnv>, reportId: string, ids: string[]) {
  const db = c.var.db;
  const gone = db.from("saved_report_recipients").delete().eq("report_id", reportId);
  const removed = ids.length ? await gone.not("user_id", "in", `(${ids.join(",")})`) : await gone;
  if (removed.error) throw dbError(removed.error);
  if (ids.length) {
    const added = await db.from("saved_report_recipients").upsert(ids.map((user_id) => ({ report_id: reportId, company_id: c.var.companyId, user_id })), { onConflict: "report_id,user_id", ignoreDuplicates: true });
    if (added.error) throw dbError(added.error);
  }
}

metrics.get("/metrics/reports", requireUser, requireCompany(OFFICE, "reports"), async (c) => {
  const admin = adminClient(c.env);
  const reports = must(await c.var.db.from("saved_reports").select(REPORT_FIELDS).eq("company_id", c.var.companyId).order("name")) as SavedReportRow[];
  const ids = reports.map((r) => r.id);
  const [recipients, optouts, team] = await Promise.all([
    ids.length ? must(await admin.from("saved_report_recipients").select("report_id, user_id").in("report_id", ids)) : [],
    ids.length ? must(await admin.from("saved_report_optouts").select("report_id, user_id").in("report_id", ids)) : [],
    teamAccess(admin, c.var.companyId, c.var.t),
  ]);
  const stopped = new Set(optouts.map((o) => `${o.report_id}:${o.user_id}`));
  const former = c.var.t("Former team member");
  const savedBy = reports.map((r) => (r.created_by ? (team.get(r.created_by)?.name ?? former) : null));
  return c.json({
    reports: reports.map((r, i) => ({
      ...r,
      filters: reportFilters(r.view, r.filters),
      saved_by: savedBy[i],
      can_edit: r.created_by === c.var.userId || LEADS.includes(c.var.role),
      schedule_words: scheduleWords(r.schedule as ReportSchedule, r.send_day, c.var.t),
      recipients: recipients.filter((x) => x.report_id === r.id).map((x) => ({ user_id: x.user_id, name: team.get(x.user_id)?.name ?? former, stopped: stopped.has(`${r.id}:${x.user_id}`) })),
      mine: { on_list: recipients.some((x) => x.report_id === r.id && x.user_id === c.var.userId), stopped: stopped.has(`${r.id}:${c.var.userId}`) },
    })),
    // Who can be put on a list: everyone who can open Metrics, and for the whole team's scorecards, owners and admins.
    people: [...team.values()]
      .filter((m) => mayReceiveReport(m, "sales").ok)
      .map((m) => ({ user_id: m.user_id, name: m.name, compares_team: LEADS.includes(m.role), has_email: Boolean(m.email) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  });
});

metrics.post("/metrics/reports", requireUser, requireCompany(OFFICE, "reports"), async (c) => {
  const { row, recipients } = await checked(c, await readJson(c, reportBody));
  const saved = must(await c.var.db.from("saved_reports").insert({ ...row, company_id: c.var.companyId }).select("id").single());
  await putRecipients(c, saved.id, recipients);
  return c.json({ id: saved.id }, 201);
});

metrics.put("/metrics/reports/:id", requireUser, requireCompany(OFFICE, "reports"), async (c) => {
  const report = await editable(c, param(c, "id"));
  const { row, recipients } = await checked(c, await readJson(c, reportBody));
  const updated = await c.var.db.from("saved_reports").update(row).eq("id", report.id).select("id");
  if (updated.error) throw dbError(updated.error);
  if (!updated.data?.length) throw new HttpError(403, "Only the person who saved it, an owner or an admin can change it.");
  await putRecipients(c, report.id, recipients);
  return c.json({ id: report.id });
});

metrics.delete("/metrics/reports/:id", requireUser, requireCompany(OFFICE, "reports"), async (c) => {
  const report = await editable(c, param(c, "id"));
  const removed = await c.var.db.from("saved_reports").delete().eq("id", report.id).select("id");
  if (removed.error) throw dbError(removed.error);
  if (!removed.data?.length) throw new HttpError(403, "Only the person who saved it, an owner or an admin can delete it.");
  return c.json({ deleted: true });
});

/**
 * Send now: what the next scheduled email would hold if it went today (or, unscheduled, the report's
 * own dates), to everyone on its list. It's sent through the outbox like a scheduled one, here and
 * now; anyone it couldn't reach is tried again from the outbox.
 */
metrics.post("/metrics/reports/:id/send", requireUser, requireCompany(OFFICE, "reports"), async (c) => {
  const report = await editable(c, param(c, "id"));
  const admin = adminClient(c.env);
  const company = must(await admin.from("companies").select("timezone, country").eq("id", c.var.companyId).single());
  const range = sendNowRange(report, { timezone: company.timezone || "UTC", country: company.country });
  const queued = must(
    await admin
      .from("outbox")
      .insert({ company_id: c.var.companyId, topic: "report.send", payload: { report_id: report.id, from: range.from, to: range.to }, attempts: 1, locked_until: new Date(Date.now() + 5 * 60_000).toISOString() })
      .select("id")
      .single(),
  );
  const retry = () => new Date(Date.now() + 2 * 60_000).toISOString();
  let result: Awaited<ReturnType<typeof sendSavedReport>>;
  try {
    result = await sendSavedReport(c.env, admin, { id: queued.id, company_id: c.var.companyId, payload: { report_id: report.id, from: range.from, to: range.to } }, c.var.t);
  } catch (error) {
    // More in its dates than can be added up (services/scorecards.ts every): another try would find
    // the same, so the job is closed and the person is told why, as the page would tell them.
    if (error instanceof HttpError && error.status === 400) {
      await noteFailedWrite(admin.from("outbox").update({ locked_until: null, last_error: error.message.slice(0, 1000), dead_at: new Date().toISOString() }).eq("id", queued.id), "close a report that can't be made", { company_id: c.var.companyId });
      throw error;
    }
    // It couldn't be built (or the list couldn't be read): the outbox tries again shortly, as for a scheduled one.
    // Kept locked, the outbox still takes it once the lock runs out.
    await noteFailedWrite(admin.from("outbox").update({ locked_until: null, last_error: String((error as Error)?.message ?? error).slice(0, 1000), run_after: retry() }).eq("id", queued.id), "leave a report to the outbox", { company_id: c.var.companyId });
    console.error(error);
    throw new HttpError(502, "The report couldn't be made just now. It'll be tried again in a few minutes.");
  }
  const failed = result.failed.length > 0;
  // It went to whoever it went to either way, so that's what's answered.
  await noteFailedWrite(
    admin
      .from("outbox")
      .update(failed ? { locked_until: null, last_error: result.failed.map((f) => `${f.name}: ${f.reason}`).join("; ").slice(0, 1000), run_after: retry() } : { done_at: new Date().toISOString(), locked_until: null })
      .eq("id", queued.id),
    "note how a report's sending went",
    { company_id: c.var.companyId },
  );
  return c.json({ ...result, from: range.from, to: range.to, retrying: failed });
});

/** Stop or start the emails of a report one is on, for oneself. */
metrics.put("/metrics/reports/:id/mine", requireUser, requireCompany(OFFICE, "reports"), async (c) => {
  const { stopped } = await readJson(c, z.object({ stopped: z.boolean() }));
  const id = param(c, "id");
  const report = must(await c.var.db.from("saved_reports").select("id").eq("company_id", c.var.companyId).eq("id", id).maybeSingle(), "That saved report is gone.");
  const result = stopped
    ? await c.var.db.from("saved_report_optouts").upsert({ report_id: report.id, company_id: c.var.companyId, user_id: c.var.userId }, { onConflict: "report_id,user_id", ignoreDuplicates: true })
    : await c.var.db.from("saved_report_optouts").delete().eq("report_id", report.id).eq("user_id", c.var.userId);
  if (result.error) throw dbError(result.error);
  return c.json({ stopped });
});
