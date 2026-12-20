/**
 * Reporting a problem: the GitHub issue that Help's "Report a problem" and the error screen's
 * "Report this on GitHub" open, with what's known filled in (the version, the device, and on the
 * error screen what it said, with emails, phone numbers and secret links masked). Nothing is sent
 * from here: the person reads it on GitHub and submits it themselves, or doesn't.
 *
 * And the count of a screen crashing, for the business's usage report (routes/usageReports.ts on
 * the server): only the screen's address with its ids taken out.
 */
import { scrubText } from "@crewtavo/core/privacy";
import { screenOf } from "@crewtavo/core/usageReport";
import { activeCompany, api } from "./api";

const ISSUES = "https://github.com/jviars/crewtavo/issues/new";
/** GitHub fills a form from the address, which has a limit of its own: leave room for the rest. */
const MAX_LOGS = 3000;

/** The browser and system in a few words ("Chrome on Windows"), as the bug form asks for them. */
export function deviceName(agent: string): string {
  const browser = /Edg\//.test(agent) ? "Edge" : /OPR\//.test(agent) ? "Opera" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "";  // i18n-ignore: browser names, as GitHub's bug form takes them
  const system = /iPhone/.test(agent) ? "iPhone" : /iPad/.test(agent) ? "iPad" : /Android/.test(agent) ? "Android" : /Mac OS X|Macintosh/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows" : /Linux/.test(agent) ? "Linux" : "";  // i18n-ignore: system names, as GitHub's bug form takes them
  return [browser, system].filter(Boolean).join(" on ");
}

export interface ProblemDetails {
  /** The release this server runs, from /api/health. */
  version?: string;
  /** Where it happened: the address, whose ids are taken out here. */
  pathname?: string;
  /** What the error screen said, and the error itself: masked here. */
  error?: string;
  at?: Date;
}

/** A new issue on GitHub with the bug form filled in as far as it can be. */
export function bugReportUrl(details: ProblemDetails = {}, agent = typeof navigator === "undefined" ? "" : navigator.userAgent): string {
  const screen = details.pathname ? screenOf(details.pathname) : null;
  const params: Record<string, string> = { template: "bug_report.yml" };
  if (details.version) params.version = details.version;
  const device = deviceName(agent);
  if (device) params.device = device;
  if (details.error) {
    params.title = `Something went wrong on ${screen ?? "a screen"}`;  // i18n-ignore: the issue is written for the developer, in English
    params.what = `Crewtavo showed "Something went wrong" on the ${screen ?? ""} screen.\n\nWhat I was doing just before:\n`;  // i18n-ignore: the issue is written for the developer, in English
    const logs = [screen && `Screen: ${screen}`, details.at && `Time: ${details.at.toISOString()}`, scrubText(details.error)].filter(Boolean).join("\n");  // i18n-ignore: the issue is written for the developer, in English
    params.logs = logs.length > MAX_LOGS ? `${logs.slice(0, MAX_LOGS)}\n[cut]` : logs;
  }
  return `${ISSUES}?${new URLSearchParams(params)}`;
}

/**
 * Where a problem with the Spanish goes: GitHub's Spanish translation form (Spanish is in beta,
 * mostly translated by AI), with the screen filled in, its ids taken out. The one place to change
 * if reports move somewhere that doesn't need a GitHub account.
 */
export function translationReportUrl(pathname?: string, version?: string): string {
  const screen = pathname ? screenOf(pathname) : null;
  const params = new URLSearchParams({ template: "translation.yml", title: `Spanish: ${screen ?? "a screen"}` });  // i18n-ignore: the issue is written for the developer, in English
  if (screen) params.set("screen", screen);
  if (version) params.set("version", version);
  return `${ISSUES}?${params}`;
}

/** The release this server runs ("0.5.75"), or "" when it can't be read. */
export async function serverVersion(): Promise<string> {
  try {
    const res = await fetch("/api/health");
    return (((await res.json()) as { version?: string }).version ?? "").replace(/^dev$/, "");
  } catch {
    return "";
  }
}

/** A screen crashed: counted for the usage report. Only signed in to a business, and never in the way. */
export function noteScreenCrash(pathname: string) {
  if (!activeCompany()) return;
  void api.post("/problems/screen", { screen: screenOf(pathname) }).catch(() => undefined);
}
