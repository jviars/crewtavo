/**
 * Usage reports (packages/core/src/usageReport.ts says what's in one, and why): the
 * "usage_reports" task runs hourly and sends each business's report once a day, at an hour set by
 * its random id, to crewtavo.com (CREWTAVO_USAGE_REPORTS_URL elsewhere, to try them).
 *
 * A business that was here before reports were gets a bell notice the first time (owners only, who
 * can turn them off in Settings → Your data), and sends nothing for a week after it. One set up
 * since was asked during setup, with the box ticked (POST /api/companies), and starts the next day.
 * Off for the whole server with CREWTAVO_USAGE_REPORTS=off, and never sent from the demo or a
 * development copy (usageReportsAllowed).
 *
 * The same choices decide whether the server's errors go to Crewtavo's own error tracker
 * (lib/monitoring.ts): refreshErrorReports reads them at start, every hour and as an owner changes
 * them, and errors go only while every business here lets them (errorReportsOn).
 */
import { randomUUID } from "node:crypto";
import { marketingOn } from "@crewtavo/core/marketing";
import {
  buildUsageReport,
  errorReportsOn,
  noticeWaitOver,
  reportHour,
  USAGE_REPORTS_URL,
  usageReportsAllowed,
  usageReportSettings,
  type UsageReport,
  type UsageReportSettings,
} from "@crewtavo/core/usageReport";
import type { Env } from "../env";
import { platformOf } from "../lib/address";
import { asJson } from "../lib/http";
import { emailConfigured, smsConfigured } from "../lib/notify";
import { dropProblems, takeProblems } from "../lib/problemCounts";
import { setOwnersAllowErrorReports } from "../lib/monitoring";
import type { Db } from "../lib/supabase";
import { companyAi } from "./ai";
import { analyticsSettings } from "./analytics";

export const serverVersion = (env: Env) => env.CREWTAVO_VERSION ?? "dev";

/** The built-in apps a business has on, by the names the Apps page uses. */
function appsOn(settings: Record<string, unknown> | null): string[] {
  const on = (key: string) => (settings?.[key] as { enabled?: unknown } | undefined)?.enabled === true;
  const apps: Array<[string, boolean]> = [
    ["team_chat", on("team_chat")],
    ["website_analytics", analyticsSettings(settings).enabled === true],
    ["website_forms", on("website_forms")],
    ["careers", on("careers")],
    ["drive", on("drive")],
    ["marketing", marketingOn(settings)],
    ["paving", on("paving_app")],
    ["roofing", on("roofing_app")],
    ["snow", on("snow_app")],
    ["inventory", on("inventory_app")],
  ];
  return apps.filter(([, yes]) => yes).map(([name]) => name);
}

interface CompanyRow {
  id: string;
  settings: unknown;
  trade_preset: string | null;
  country: string | null;
}

/** How many rows a query finds, without reading them. */
async function count(query: PromiseLike<{ count: number | null; error: { message: string } | null }>): Promise<number> {
  const { count: n, error } = await query;
  if (error) throw new Error(error.message);
  return n ?? 0;
}

/** This business's report as it would go now. `problems` are the counts to put in it. */
export async function collectUsageReport(env: Env, admin: Db, company: CompanyRow, id: string, problems: Pick<UsageReport["problems"], "server" | "screens">, now = new Date()): Promise<UsageReport> {
  const c = company.id;
  const week = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const head = { count: "exact" as const, head: true };
  const [people, integrations, ai, clients, quotesSent, jobs, invoicesSent, payments, quotes, newJobs, invoices, visitsDone] = await Promise.all([
    count(admin.from("memberships").select("user_id", head).eq("company_id", c).eq("active", true).neq("role", "subcontractor")),
    admin.from("integrations").select("provider, status").eq("company_id", c).neq("status", "disconnected").then(({ data }) => data ?? []),
    companyAi(env, admin, c).catch(() => null),
    count(admin.from("clients").select("id", head).eq("company_id", c)),
    count(admin.from("quotes").select("id", head).eq("company_id", c).not("sent_at", "is", null)),
    count(admin.from("jobs").select("id", head).eq("company_id", c)),
    count(admin.from("invoices").select("id", head).eq("company_id", c).not("sent_at", "is", null)),
    count(admin.from("payments").select("id", head).eq("company_id", c)),
    count(admin.from("quotes").select("id", head).eq("company_id", c).gte("created_at", week)),
    count(admin.from("jobs").select("id", head).eq("company_id", c).gte("created_at", week)),
    count(admin.from("invoices").select("id", head).eq("company_id", c).gte("created_at", week)),
    count(admin.from("visits").select("id", head).eq("company_id", c).eq("status", "completed").gte("completed_at", week)),
  ]);
  const providers = new Set(integrations.map((r) => r.provider as string));
  const connections: Record<string, boolean | string | null> = Object.fromEntries([...providers].map((p) => [p, true]));
  connections.stripe = providers.has("stripe") || Boolean(env.STRIPE_SECRET_KEY);
  connections.texting = providers.has("twilio") || providers.has("quo") || smsConfigured(env);
  connections.email = emailConfigured(env);
  connections.ai = ai?.service ?? null;
  return buildUsageReport({
    id,
    version: serverVersion(env),
    platform: platformOf(env),
    trade: company.trade_preset,
    country: company.country,
    people,
    apps: appsOn(company.settings as Record<string, unknown> | null),
    connections,
    milestones: { first_client: clients > 0, first_quote_sent: quotesSent > 0, first_job: jobs > 0, first_invoice_sent: invoicesSent > 0, first_payment: payments > 0 },
    counts: { quotes, jobs: newJobs, invoices, visits_done: visitsDone },
    server: problems.server,
    screens: problems.screens,
  });
}

/** Keeps a business's report settings, read fresh so a setting changed meanwhile isn't undone. */
async function saveSettings(admin: Db, companyId: string, next: UsageReportSettings) {
  const { data } = await admin.from("companies").select("settings").eq("id", companyId).maybeSingle();
  const settings = (data?.settings ?? {}) as Record<string, unknown>;
  const kept = usageReportSettings(settings);
  // The owner's choice made meanwhile wins.
  const merged = { ...next, ...(kept.enabled === false ? { enabled: false } : {}) };
  const { error } = await admin.from("companies").update({ settings: asJson({ ...settings, usage_reports: merged }) }).eq("id", companyId);
  if (error) throw new Error(error.message);
}

/** The bell, for the owners of a business that was here before reports were. */
async function tellOwners(admin: Db, companyId: string) {
  const { data: owners } = await admin.from("memberships").select("user_id").eq("company_id", companyId).eq("active", true).eq("role", "owner");
  if (!owners?.length) return;
  const rows = owners.map((o) => ({
    company_id: companyId,
    user_id: o.user_id,
    kind: "usage_reports",
    title: "Crewtavo now sends anonymous usage and error reports",
    body: "Once a day, which parts of Crewtavo you use and where people hit problems, as counts; and errors as they happen, with emails, phone numbers and your web address taken out. Never your clients' details, amounts or messages. It starts in a week; you can see it or turn it off in Settings → Your data.",
    link: "/settings?tab=data",
  }));
  const { error } = await admin.from("notifications").insert(rows);
  if (error) throw new Error(error.message);
}

/** The "usage_reports" task: each business whose hour it is sends its report. */
export async function sendUsageReports(env: Env, admin: Db, now = new Date()): Promise<Record<string, unknown>> {
  const allowed = usageReportsAllowed(env, serverVersion(env));
  if (!allowed.allowed) return { off: allowed.reason };
  const { data, error } = await admin.from("companies").select("id, settings, trade_preset, country");
  if (error) throw new Error(error.message);
  const companies = (data ?? []) as CompanyRow[];
  const url = env.CREWTAVO_USAGE_REPORTS_URL || USAGE_REPORTS_URL;
  let sent = 0;
  let failed = 0;
  for (const company of companies) {
    let settings = usageReportSettings(company.settings);
    if (settings.enabled === false) {
      dropProblems(company.id);
      continue;
    }
    if (!settings.id) {
      settings = { ...settings, id: randomUUID(), ...(settings.asked ? {} : { notice_at: now.toISOString() }) };
      if (!settings.asked) await tellOwners(admin, company.id);
      await saveSettings(admin, company.id, settings);
    }
    const id = settings.id as string;
    if (!noticeWaitOver(settings, now) || reportHour(id) !== now.getUTCHours()) continue;
    const report = await collectUsageReport(env, admin, company, id, takeProblems(company.id, companies.length === 1), now);
    const ok = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": `Crewtavo/${report.version}` },
      body: JSON.stringify(report),
      signal: AbortSignal.timeout(10_000),
    }).then((res) => res.ok, () => false);
    if (ok) sent++;
    else failed++;
  }
  // Not an error worth reporting: crewtavo.com may simply be out of reach. Tomorrow's goes as usual.
  if (failed) console.warn(`Usage report: ${failed} couldn't be sent to ${new URL(url).host}`);
  await refreshErrorReports(admin, now);
  return { companies: companies.length, sent, failed };
}

/**
 * Whether this server's errors may go to Crewtavo, as its businesses' owners chose (errorReportsOn),
 * for lib/monitoring.ts. When they can't be read, what it was stays.
 */
export async function refreshErrorReports(admin: Db, now = new Date()) {
  const { data, error } = await admin.from("companies").select("settings");
  if (error) return;
  setOwnersAllowErrorReports(errorReportsOn((data ?? []).map((row) => usageReportSettings((row as { settings: unknown }).settings)), now));
}
