/**
 * Error reporting to Sentry, or to any Sentry-compatible service such as a self-hosted GlitchTip.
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

/** Options for @sentry/node, or undefined when reporting is off. */
export function sentryOptions(env: MonitoringEnv) {
  const environment = env.CREWTAVO_SENTRY_ENVIRONMENT || "production";
  if (env.CREWTAVO_SENTRY_DSN) {
    return { dsn: env.CREWTAVO_SENTRY_DSN, environment, release: release(env), dataCollection: SENTRY_DATA_COLLECTION, beforeSend: scrubEvent };
  }
  if (!toCrewtavo(env)) return undefined;
  const hosts = ownHosts(env);
  return {
    dsn: ERROR_REPORTS.server,
    environment,
    release: release(env),
    dataCollection: SENTRY_DATA_COLLECTION,
    includeServerName: false,
    beforeSend: <T>(event: T): T | null => (ownersAllow === true ? anonymizeEvent(scrubEvent(event), hosts) : null),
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

/** Report something unexpected. `context` should be ids and names of things, never people's data. */
export function reportError(error: unknown, context?: Record<string, unknown>) {
  if (!getClient()) return;
  captureException(error, context ? { extra: context } : undefined);
  afterReport?.();
}
