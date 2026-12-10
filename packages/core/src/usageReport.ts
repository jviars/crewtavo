/**
 * Usage reports: once a day each business on a Crewtavo server sends crewtavo.com an anonymous
 * report of which parts of Crewtavo it uses and where people ran into problems, so the next
 * version can fix what trips people up (apps/api/src/services/usageReports.ts sends it; the
 * website's Worker keeps it). It's on unless the owner turns it off in Settings → Your data, or the
 * server sets CREWTAVO_USAGE_REPORTS=off. https://crewtavo.com/docs/hosting/usage-reports/ lists
 * every field.
 *
 * Everything in it is a yes or no, a range, a name Crewtavo itself chose (an app, a screen's
 * address with its ids taken out), or a count. Never a name, client, address, amount, message,
 * note, IP address, error message or stack trace: buildUsageReport only takes values of those kinds,
 * and cuts anything long.
 */

export const USAGE_REPORT_SCHEMA = 1;
export const USAGE_REPORTS_URL = "https://crewtavo.com/api/usage";
export const USAGE_REPORTS_DOCS = "https://crewtavo.com/docs/hosting/usage-reports/";
/** A server that was running before reports arrived sends its first this long after its owner is told. */
export const USAGE_NOTICE_DAYS = 7;

/**
 * Crewtavo's own error tracker (Sentry): where a released server sends its errors, and the web app's,
 * under the same consent as the usage report (errorReportsOn), unless the server sends them to its
 * own (CREWTAVO_SENTRY_DSN). Each event is scrubbed (privacy.ts scrubEvent) and has the server's web
 * address taken out (anonymizeEvent). A DSN only lets errors be sent, and is meant to be public.
 */
export const ERROR_REPORTS = {
  server: "https://bd1da99e2e9fe16661ef1603e5374bda@o4512578559934464.ingest.us.sentry.io/4512578567733248",
  web: "https://eb7bb76ec236e76d323e703fb9d27b39@o4512578559934464.ingest.us.sentry.io/4512578567864320",
} as const;

export type TeamBand = "1" | "2-5" | "6-15" | "16-50" | "51+";
export type ActivityBand = "0" | "1-5" | "6-20" | "21-100" | "100+";

export interface ServerProblem {
  /** The method and the route as the API names it, with no ids: "POST /api/quotes/:id/send". */
  route: string;
  status: number;
  count: number;
}

export interface ScreenProblem {
  /** The screen's address with its ids taken out: "/jobs/:id". */
  screen: string;
  kind: "crash";
  count: number;
}

export interface UsageReport {
  schema: typeof USAGE_REPORT_SCHEMA;
  /** Made up at random for this business on this server, the first time; it stands for nothing else. */
  id: string;
  version: string;
  platform: "railway" | "docker" | "other";
  business: { trade: string | null; country: string | null; team: TeamBand };
  /** The built-in apps that are on. */
  apps: string[];
  /** Which connections are set up: yes or no, or which kind ("claude"). */
  connections: Record<string, boolean | string | null>;
  milestones: { first_client: boolean; first_quote_sent: boolean; first_job: boolean; first_invoice_sent: boolean; first_payment: boolean };
  /** The last 7 days, as ranges. */
  activity: { quotes: ActivityBand; jobs: ActivityBand; invoices: ActivityBand; visits_done: ActivityBand };
  problems: { server: ServerProblem[]; screens: ScreenProblem[] };
}

/** What a business's settings keep about its reports (companies.settings.usage_reports). */
export interface UsageReportSettings {
  /** Off only when the owner turned it off. */
  enabled?: boolean;
  id?: string;
  /** Asked during setup, with the box ticked: nothing more to tell them. */
  asked?: boolean;
  /** When the owner of a business that was here before reports were was told (the bell). */
  notice_at?: string;
}

export const usageReportSettings = (settings: unknown): UsageReportSettings => {
  const value = (settings as { usage_reports?: unknown } | null)?.usage_reports;
  return value && typeof value === "object" ? (value as UsageReportSettings) : {};
};

/** Whether this business sends a report (the server may still be off: usageReportsAllowed). */
export const usageReportsOn = (settings: unknown) => usageReportSettings(settings).enabled !== false;

/**
 * Whether this server sends reports at all: not when its host turned them off, not from the public
 * demo (made-up businesses), and not from a development copy (no release version) unless it's
 * turned on there by hand, to try them.
 */
export function usageReportsAllowed(env: { CREWTAVO_USAGE_REPORTS?: string; CREWTAVO_DEMO?: string }, version: string): { allowed: boolean; reason?: "off" | "demo" | "dev" } {
  const setting = env.CREWTAVO_USAGE_REPORTS?.trim().toLowerCase();
  if (setting === "off" || setting === "0" || setting === "false" || setting === "no") return { allowed: false, reason: "off" };
  if (setting === "on") return { allowed: true };
  if (env.CREWTAVO_DEMO && env.CREWTAVO_DEMO !== "0") return { allowed: false, reason: "demo" };
  if (!version || version === "dev") return { allowed: false, reason: "dev" };
  return { allowed: true };
}

export function teamBand(people: number): TeamBand {
  if (people <= 1) return "1";
  if (people <= 5) return "2-5";
  if (people <= 15) return "6-15";
  if (people <= 50) return "16-50";
  return "51+";
}

export function activityBand(count: number): ActivityBand {
  if (count <= 0) return "0";
  if (count <= 5) return "1-5";
  if (count <= 20) return "6-20";
  if (count <= 100) return "21-100";
  return "100+";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A part of an address that is an id or a secret, not a screen's name: a uuid, a number, a long token. */
const ID_SEGMENT = (segment: string) => UUID.test(segment) || /^\d+$/.test(segment) || segment.length > 24 || (/\d/.test(segment) && /[a-z]/i.test(segment) && segment.length >= 12);

/**
 * A screen's address with its ids and anything after ? or # taken out ("/jobs/8b3e…/visits" →
 * "/jobs/:id/visits"), for counting the screens where people hit a problem, and in a problem report.
 */
export function screenOf(pathname: string): string {
  const path = pathname.split(/[?#]/)[0] ?? "";
  const parts = path.split("/").filter(Boolean).slice(0, 6).map((segment) => {
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      // A broken escape is an id as much as anything.
    }
    return ID_SEGMENT(decoded) || !/^[a-z0-9_-]+$/i.test(decoded) ? ":id" : decoded.toLowerCase();
  });
  return `/${parts.join("/")}`;
}

const word = (value: unknown, max = 40): string | null => (typeof value === "string" && /^[a-z0-9_-]+$/i.test(value) ? value.slice(0, max).toLowerCase() : null);
const route = (value: string) => value.replace(/[^A-Za-z0-9_:/ .-]/g, "").slice(0, 120);

export interface UsageReportInput {
  id: string;
  version: string;
  platform: string;
  trade: string | null;
  country: string | null;
  people: number;
  apps: string[];
  connections: Record<string, boolean | string | null | undefined>;
  milestones: UsageReport["milestones"];
  /** The last 7 days' counts; only their ranges are sent. */
  counts: { quotes: number; jobs: number; invoices: number; visits_done: number };
  server: ServerProblem[];
  screens: ScreenProblem[];
}

/** The report as it's sent: only values of the kinds above, the longest lists cut to 100. */
export function buildUsageReport(input: UsageReportInput): UsageReport {
  const platform = input.platform === "railway" ? "railway" : input.platform === "compose" || input.platform === "docker" ? "docker" : "other";
  const connections: UsageReport["connections"] = {};
  for (const [key, value] of Object.entries(input.connections)) {
    const name = word(key, 30);
    if (!name || value === undefined) continue;
    connections[name] = typeof value === "string" ? word(value, 30) : value;
  }
  const busiest = <T extends { count: number }>(list: T[]) => [...list].filter((p) => p.count > 0).sort((a, b) => b.count - a.count).slice(0, 100);
  return {
    schema: USAGE_REPORT_SCHEMA,
    id: input.id.toLowerCase(),
    version: (/^[0-9A-Za-z.+-]{1,40}$/.test(input.version) ? input.version : "unknown"),
    platform,
    business: {
      trade: word(input.trade),
      country: typeof input.country === "string" && /^[A-Z]{2}$/.test(input.country) ? input.country : null,
      team: teamBand(input.people),
    },
    apps: [...new Set(input.apps.map((a) => word(a)).filter((a): a is string => Boolean(a)))].sort().slice(0, 100),
    connections,
    milestones: { ...input.milestones },
    activity: {
      quotes: activityBand(input.counts.quotes),
      jobs: activityBand(input.counts.jobs),
      invoices: activityBand(input.counts.invoices),
      visits_done: activityBand(input.counts.visits_done),
    },
    problems: {
      server: busiest(input.server).map((p) => ({ route: route(p.route), status: Math.trunc(p.status), count: Math.trunc(p.count) })),
      screens: busiest(input.screens).map((p) => ({ screen: screenOf(p.screen), kind: "crash" as const, count: Math.trunc(p.count) })),
    },
  };
}

/** The hour of the day (UTC) a business sends its report: spread across the day by its id, so servers don't all send at once. */
export function reportHour(id: string): number {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 24;
}

/** Whether a business told about reports by the bell has had its week to turn them off. */
export function noticeWaitOver(settings: UsageReportSettings, now: Date): boolean {
  if (!settings.notice_at) return true;
  const at = Date.parse(settings.notice_at);
  return Number.isNaN(at) || now.getTime() - at >= USAGE_NOTICE_DAYS * 86_400_000;
}

/**
 * Whether the businesses on a server let its errors go to Crewtavo (ERROR_REPORTS): none of their
 * owners turned reports off, and each was asked during setup or was told on the bell a week ago, as
 * for the usage report. A server with no business yet (its first-run setup) sends them.
 */
export function errorReportsOn(companies: readonly UsageReportSettings[], now: Date): boolean {
  return companies.every((settings) => settings.enabled !== false && (settings.asked === true || (Boolean(settings.notice_at) && noticeWaitOver(settings, now))));
}
