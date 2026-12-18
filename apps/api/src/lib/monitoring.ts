/**
 * Error reporting to GlitchTip, or to any Sentry-compatible service such as Sentry itself.
 * server.ts starts @sentry/node (monitoring-node.ts); everything else reports through reportError(),
 * which does nothing while reporting is off. Errors only: no tracing or sessions. scrubEvent
 * (packages/core/src/privacy.ts) strips personal data first.
 *
 * Where errors go:
 *   * CREWTAVO_SENTRY_DSN set: to that project, the server's own.
 *   * Otherwise, on a released server: to Crewtavo's own error tracker (core usageReport.ts
 *     ERROR_REPORTS), anonymously (anonymizeEvent: no web address, no server name), under the same
 *     consent as the usage report: not when CREWTAVO_USAGE_REPORTS=off, on the demo or a development
 *     copy, nor while any business's owner has turned reports off or is in the week after being told
 *     of them (errorReportsOn, read by refreshErrorReports in services/usageReports.ts).
 */
import { anonymizeEvent, SENTRY_DATA_COLLECTION, scrubEvent } from "@crewtavo/core/privacy";
import { eventStillStarting, stillStarting } from "@crewtavo/core/stillStarting";
import { ERROR_REPORTS, usageReportsAllowed } from "@crewtavo/core/usageReport";
import { captureException, getClient } from "@sentry/core";
import type { Env } from "../env";

type MonitoringEnv = Pick<
  Env,
  "CREWTAVO_SENTRY_DSN" | "CREWTAVO_SENTRY_WEB_DSN" | "CREWTAVO_SENTRY_ENVIRONMENT" | "CREWTAVO_USAGE_REPORTS" | "CREWTAVO_DEMO" | "CREWTAVO_VERSION" | "APP_URL"
>;

/** Whether errors go to Crewtavo's own tracker: a released server with none of its own, reports not turned off. */
export const toCrewtavo = (env: MonitoringEnv) => !env.CREWTAVO_SENTRY_DSN && usageReportsAllowed(env, env.CREWTAVO_VERSION ?? "dev").allowed;

/**
 * Whether every business here lets errors go to Crewtavo (errorReportsOn): null until it's been read,
 * and nothing is sent until then. One process's view, read at start, every hour, and as an owner
 * changes it here; another replica catches up within the hour.
 */
let ownersAllow: boolean | null = null;
export const setOwnersAllowErrorReports = (allow: boolean | null) => {
  ownersAllow = allow;
};
export const ownersAllowErrorReports = () => ownersAllow === true;

const release = (env: MonitoringEnv) => (env.CREWTAVO_VERSION && env.CREWTAVO_VERSION !== "dev" ? `crewtavo@${env.CREWTAVO_VERSION}` : undefined);

/** The server's own web address, taken out of what goes to Crewtavo. */
function ownHosts(env: MonitoringEnv): string[] {
  try {
    return env.APP_URL ? [new URL(env.APP_URL).host] : [];
  } catch {
    return [];
  }
}

/**
 * PostgREST's words for a database it can't reach (PGRST000-002) or whose every connection stayed
 * busy (PGRST003, "Timed out acquiring connection from connection pool."). Many callers keep only
 * the words ("claim_autopay_charges failed: Timed out acquiring ..."), so the words count as much
 * as the code.
 */
const UNREACHABLE = /\bPGRST00[0-3]\b|Timed out acquiring connection from connection pool|Could not connect with the database/i;

/** Whether this is the database out of reach for a while, not a fault in what was asked of it. */
export function databaseUnreachable(error: unknown): boolean {
  if (typeof error === "string") return UNREACHABLE.test(error);
  if (!error || typeof error !== "object") return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return (typeof code === "string" && /^PGRST00[0-3]$/.test(code)) || (typeof message === "string" && UNREACHABLE.test(message));
}

/**
 * Every report of the database out of reach as one issue, whichever task or page met it: one
 * outage, one issue (it was eight for 90 seconds at one server, a new issue for each task).
 */
export function groupOutage<T>(event: T): T {
  const e = event as { exception?: { values?: { value?: string }[] }; message?: string; fingerprint?: string[] };
  const said = [...(e.exception?.values ?? []).map((v) => v.value ?? ""), e.message ?? ""];
  if (said.some((text) => UNREACHABLE.test(text))) e.fingerprint = ["database-unreachable"];
  return event;
}

/** Options for @sentry/node, or undefined when reporting is off. */
export function sentryOptions(env: MonitoringEnv) {
  const environment = env.CREWTAVO_SENTRY_ENVIRONMENT || "production";
  if (env.CREWTAVO_SENTRY_DSN) {
    return { dsn: env.CREWTAVO_SENTRY_DSN, environment, release: release(env), dataCollection: SENTRY_DATA_COLLECTION, beforeSend: <T>(event: T): T | null => (eventStillStarting(event) ? null : groupOutage(scrubEvent(event))) };
  }
  if (!toCrewtavo(env)) return undefined;
  const hosts = ownHosts(env);
  return {
    dsn: ERROR_REPORTS.server,
    environment,
    release: release(env),
    dataCollection: SENTRY_DATA_COLLECTION,
    includeServerName: false,
    beforeSend: <T>(event: T): T | null => (ownersAllow === true && !eventStillStarting(event) ? anonymizeEvent(groupOutage(scrubEvent(event)), hosts) : null),
  };
}

/** The web app's reporting, for /api/config, or null when it's off. `anonymous`: going to Crewtavo. */
export function webSentry(env: MonitoringEnv) {
  const environment = env.CREWTAVO_SENTRY_ENVIRONMENT || "production";
  const own = env.CREWTAVO_SENTRY_WEB_DSN || env.CREWTAVO_SENTRY_DSN;
  if (own) return { dsn: own, environment, release: release(env) ?? null, anonymous: false };
  if (!toCrewtavo(env) || ownersAllow !== true) return null;
  return { dsn: ERROR_REPORTS.web, environment, release: release(env) ?? null, anonymous: true };
}

let afterReport: (() => void) | undefined;
/** For entry points that must keep the process alive until a report is sent. */
export const onReport = (fn: () => void) => {
  afterReport = fn;
};

/**
 * While the database is out of reach every page and task meets it, often many a minute; one report
 * in this long says it's still so, with how many were held back, rather than using up the error
 * monitoring's quota. Pages (dbError) and tasks (server.ts) log each one as well.
 */
const OUTAGE_REPORT_EVERY_MS = 10 * 60_000;
/** Held-back reports older than this were another outage, over by now: not counted in the next. */
const OUTAGE_OVER_MS = 60 * 60_000;
let outageReport: { at: number; heldBack: number } | null = null;

/** Report something unexpected. `context` should be ids and names of things, never people's data. */
export function reportError(error: unknown, context?: Record<string, unknown>, now = Date.now()) {
  if (!getClient()) return;
  // A server mid-update, which every update does: logged where it happened, but nothing to look into.
  if (stillStarting(error)) return;
  if (databaseUnreachable(error)) {
    if (outageReport && now - outageReport.at < OUTAGE_REPORT_EVERY_MS) {
      outageReport.heldBack += 1;
      return;
    }
    const heldBack = outageReport && now - outageReport.at < OUTAGE_OVER_MS ? outageReport.heldBack : 0;
    outageReport = { at: now, heldBack: 0 };
    if (heldBack) context = { ...context, reports_held_back: heldBack };
  }
  captureException(error, context ? { extra: context } : undefined);
  afterReport?.();
}

/** For the tests: forget the last outage report. */
export const resetOutageReports = () => {
  outageReport = null;
};
