/**
 * Saved and emailed reports (Metrics → Saved reports; supabase/migrations/20261211141000_saved_reports.sql,
 * apps/api/src/services/savedReports.ts): a Metrics view with its dates and filters, kept under a
 * name and, when scheduled, emailed weekly or monthly at 7am where the business is.
 *
 * - A scheduled email covers the period just ended: the 7 days before the day it's sent (Monday to
 *   Sunday for a report sent on Mondays), or the calendar month before. "Send now" sends what the
 *   next scheduled email would hold if it went today; a report that isn't scheduled sends its own dates.
 * - It goes only to team members who can open Metrics (owners, admins, and office staff with
 *   "Finance and metrics"), and the whole team's scorecards only to owners and admins. Each person's
 *   copy is made with their own role and areas, so it leaves out what they don't see on the page
 *   (labor cost without job costs, revenue without invoices, referrals without marketing).
 */
import { addDays } from "./time";
import { msg, translator, type Translate } from "./i18n";
import type { Permission, Role } from "./roles";

export const SAVED_REPORT_VIEWS = [
  { key: "sales", label: msg("Sales") },
  { key: "work", label: msg("Work") },
  { key: "team", label: msg("Team") },
  { key: "scorecards", label: msg("Scorecards") },
  { key: "clients", label: msg("Clients") },
] as const;
export type SavedReportView = (typeof SAVED_REPORT_VIEWS)[number]["key"];
export const isSavedReportView = (value: unknown): value is SavedReportView => SAVED_REPORT_VIEWS.some((v) => v.key === value);

export type ReportSchedule = "none" | "weekly" | "monthly";
export type ReportFormat = "pdf" | "csv";

/** ISO weekdays, as send_day keeps a weekly report's day. */
export const REPORT_WEEKDAYS = [
  { day: 1, label: msg("Monday") },
  { day: 2, label: msg("Tuesday") },
  { day: 3, label: msg("Wednesday") },
  { day: 4, label: msg("Thursday") },
  { day: 5, label: msg("Friday") },
  { day: 6, label: msg("Saturday") },
  { day: 7, label: msg("Sunday") },
] as const;

/** The hour (where the business is) scheduled reports are sent at. */
export const REPORT_SEND_HOUR = 7;

const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;
const EN = translator("en");

/** "Every Monday at 7am", "On the 1st of each month at 7am", or null when it isn't scheduled. */
export function scheduleWords(schedule: ReportSchedule, day: number, t: Translate = EN): string | null {
  if (schedule === "weekly") {
    const weekday = REPORT_WEEKDAYS.find((d) => d.day === day)?.label ?? msg("Monday");
    return t("Every {weekday} at {hour}am", { weekday: t(weekday), hour: REPORT_SEND_HOUR });
  }
  if (schedule === "monthly") return t("On the {day} of each month at {hour}am", { day: t.locale === "en" ? ordinal(day) : String(day), hour: REPORT_SEND_HOUR });
  return null;
}

/** What each scheduled email covers, in words. */
export function periodWords(schedule: ReportSchedule, t: Translate = EN): string | null {
  if (schedule === "weekly") return t("the 7 days before it's sent");
  if (schedule === "monthly") return t("the month before");
  return null;
}

/**
 * The dates a report sent on `today` (a date where the business is) covers: the 7 days before it,
 * or the calendar month before. The database's private.report_period works out the same.
 */
export function reportPeriod(schedule: "weekly" | "monthly", today: string): { from: string; to: string } {
  if (schedule === "weekly") return { from: addDays(today, -7), to: addDays(today, -1) };
  const [y, m] = today.split("-").map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
  return { from: first, to: last };
}

/** A saved report's own choices: on scorecards, one person's card and the callback window. */
export interface SavedReportFilters {
  person?: string | null;
  callback_days?: number | null;
}

/**
 * Whether a team member may get a report: they can open Metrics, and, for the whole team's
 * scorecards, compare the team. An answer of false says why in `reason`.
 */
export function mayReceiveReport(member: { role: Role; permissions: readonly Permission[]; active?: boolean }, view: SavedReportView, filters: SavedReportFilters = {}): { ok: true } | { ok: false; reason: string } {
  if (member.active === false) return { ok: false, reason: "They're no longer on the team." };
  if (!["owner", "admin", "office"].includes(member.role) || !member.permissions.includes("reports")) return { ok: false, reason: "They can't open Metrics." };
  if (view === "scorecards" && !filters.person && member.role !== "owner" && member.role !== "admin") return { ok: false, reason: "Only owners and admins compare the whole team's scorecards." };
  return { ok: true };
}

/** A cell, as spreadsheets read it: quoted when it must be, and never a formula. */
function csvCell(value: unknown): string {
  const s = value == null ? "" : String(value);
  // Leading = + - @ (or a tab/CR) would run as formulas in spreadsheets; plain numbers like -250.5 are fine.
  const isNumber = typeof value === "number" || /^-?\d+(\.\d+)?$/.test(s);
  const safe = !isNumber && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Rows as CSV (RFC 4180), with a header of the columns' labels, as the web's table downloads write them. */
export function reportCsv(rows: ReadonlyArray<Record<string, unknown>>, columns: ReadonlyArray<{ key: string; label: string }>): string {
  return [columns.map((c) => csvCell(c.label)).join(","), ...rows.map((r) => columns.map((c) => csvCell(r[c.key])).join(","))].join("\r\n");
}

/** A name fit for a file: "Weekly sales" -> "weekly-sales". */
export function fileSlug(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "report"
  );
}
