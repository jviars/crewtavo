/**
 * What an error report says about the page it came from (sentry.ts), besides the error: nothing the
 * page showed and no address as it was. Pages name clients ("Call Helen Miller" on a button), and the
 * pages a business's clients open carry the business's name or a private link in their address, so:
 *
 *   - a click or a key press is the element's tag, role and type ("button[role=tab]"), never its
 *     label, title, name, id or text
 *   - a screen's address is the route that shows it ("/book/:company/:form", "/jobs/:id")
 *   - a request is its method, its status and the part of its address the code chose
 *     ("/api/quotes/…", "/rest/v1/jobs"); one to another site is only that
 *   - extra details are the short names the app's own code gave (reportError), not what the browser
 *     attached (a handler's arguments describe the element clicked, label and all)
 *
 * scrubEvent (core privacy.ts) still masks emails, phone numbers and tokens in the error's own words.
 * No Sentry or DOM imports here: the shapes are the SDK's, typed loosely, and tests pin them down.
 */
import { matchRoutes, type RouteObject } from "react-router-dom";

/** The site a report comes from: its origin ("https://ops.example.com") and the app's screens. */
export interface Site {
  origin: string;
  routes: RouteObject[];
}

type Loose = Record<string, any>;

const OTHER_SITE = "[another site]"; // i18n-ignore: goes to Sentry, not to a person
/** The services behind the app's own address whose paths start with names Crewtavo chose (lib/stack.ts on the server). */
const SUPABASE = new Set(["rest", "auth", "storage", "realtime", "functions"]);
const name = (part: string) => (/^[A-Za-z0-9_-]{1,40}$/.test(part) ? part : ":x");

/** A screen's address as the route that shows it ("/hub/:token"), or "/*" for one the app doesn't have. */
export function screenPattern(pathname: string, routes: RouteObject[]): string {
  const matches = matchRoutes(routes, { pathname });
  if (!matches) return "/*";
  return `/${matches.flatMap((match) => (match.route.path ?? "").split("/")).filter(Boolean).join("/")}`;
}

/**
 * A request's path as far as the code chose it: the API's area ("/api/hub/…"), a table or database
 * function ("/rest/v1/rpc/company_settings"), a service's own word ("/auth/v1/token"). What follows
 * is ids, tokens, a business's name in its links, or a file's name.
 */
export function requestArea(pathname: string): string {
  const parts = pathname.split("/").filter(Boolean);
  const keep = parts[0] === "api" ? 2 : SUPABASE.has(parts[0] ?? "") && parts[1] === "v1" ? (parts[2] === "rpc" ? 4 : 3) : 0;
  const kept = parts.slice(0, keep).map(name);
  return `/${[...kept, ...(parts.length > keep ? ["…"] : [])].join("/")}`;
}

function parsed(url: unknown, site: Site): URL | null {
  if (typeof url !== "string") return null;
  try {
    const at = new URL(url, site.origin);
    return at.origin === site.origin ? at : null;
  } catch {
    return null;
  }
}

/** Where a screen is, for a report: this site's route for it, without what came after ? or #. */
export function screenAddress(url: unknown, site: Site): string {
  const at = parsed(url, site);
  return at ? screenPattern(at.pathname, site.routes) : OTHER_SITE;
}

/** Where a request went, for a report. */
export function requestAddress(url: unknown, site: Site): string {
  const at = parsed(url, site);
  return at ? requestArea(at.pathname) : OTHER_SITE;
}

const TAG = /^[a-z][a-z0-9-]{0,30}$/;
const WORD = /^[a-z]{1,20}$/;

/** An element by what it is: "input[type=checkbox]", "div[role=dialog]". Nothing a person wrote or reads. */
function elementName(element: Loose): string | null {
  const tag = typeof element.tagName === "string" ? element.tagName.toLowerCase() : "";
  if (!TAG.test(tag)) return null;
  const attribute = (key: string) => {
    const value = typeof element.getAttribute === "function" ? element.getAttribute(key) : null;
    return typeof value === "string" && WORD.test(value) ? `[${key}=${value}]` : "";
  };
  return `${tag}${attribute("role")}${attribute("type")}`;
}

/** The element and up to four around it, outermost first, as the SDK lists them: "nav > a > svg". */
function elementPath(target: unknown): string {
  const names: string[] = [];
  let element = target as Loose | null | undefined;
  while (element && typeof element === "object" && names.length < 5) {
    const named = elementName(element);
    if (!named || named === "html") break;
    names.unshift(named);
    element = element.parentNode;
  }
  return names.join(" > ") || "[element]";
}

/**
 * A breadcrumb (what happened on the page before the error) as it may be kept, or null to drop it.
 * Rebuilt from its kind, so nothing the SDK or anything else put in it comes along. `hint` is what
 * the SDK passes beside it: for a click or key press, the browser's event.
 */
export function safeBreadcrumb(crumb: Loose, hint: Loose | undefined, site: Site): Loose | null {
  const category = typeof crumb.category === "string" ? crumb.category : "";
  const kept: Loose = { category };
  // What the SDK stamps on every breadcrumb: a kind, a level, a time, an event's id.
  for (const key of ["type", "level", "timestamp", "event_id"]) {
    const value = crumb[key];
    if (typeof value === "number" || (typeof value === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(value))) kept[key] = value;
  }
  if (/^ui\.[a-z]+$/.test(category)) {
    const event = hint?.event as Loose | undefined;
    return { ...kept, message: elementPath(event && typeof event === "object" && event.target ? event.target : event) };
  }
  if (category === "navigation") return { ...kept, data: { from: screenAddress(crumb.data?.from, site), to: screenAddress(crumb.data?.to, site) } };
  if (category === "fetch" || category === "xhr") {
    const data: Loose = { url: requestAddress(crumb.data?.url, site) };
    if (typeof crumb.data?.method === "string" && /^[A-Za-z]{1,10}$/.test(crumb.data.method)) data.method = crumb.data.method.toUpperCase();
    if (typeof crumb.data?.status_code === "number") data.status_code = crumb.data.status_code;
    return { ...kept, data };
  }
  // An error reported earlier: its words, treated as that error's own were.
  if (/^sentry\.[a-z]+$/.test(category)) return typeof crumb.message === "string" ? { ...kept, message: withoutAddresses(crumb.message, site) } : kept;
  return null;
}

/** This site's addresses written out in an error's words, each as its route or the area of its request. */
function withoutAddresses(text: string, site: Site): string {
  const escaped = site.origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`${escaped}(?![\\w.:-])[^\\s"'<>)\\]]*`, "gi"), (url) => {
    const at = parsed(url, site);
    if (!at) return site.origin;
    const first = at.pathname.split("/").filter(Boolean)[0] ?? "";
    // A file of the app itself (a screen's script) is named by the build, and says which screen.
    if (first === "assets") return `${site.origin}${at.pathname}`;
    return `${site.origin}${first === "api" || SUPABASE.has(first) ? requestArea(at.pathname) : screenPattern(at.pathname, site.routes)}`;
  });
}

/**
 * An event as it may be sent, before scrubEvent masks what's left: the page's address as its route,
 * this site's addresses in the error's words likewise, and of the extra details and tags only the
 * short plain values the app's own code gave. Returns the same event, changed in place.
 */
export function safeEvent<T>(event: T, site: Site): T {
  const e = event as Loose;
  if (e.request) {
    const { url, ...rest } = e.request as Loose;
    const screen = url ? screenAddress(url, site) : OTHER_SITE;
    e.request = screen === OTHER_SITE ? rest : { ...rest, url: `${site.origin}${screen}` };
  }
  if (typeof e.message === "string") e.message = withoutAddresses(e.message, site);
  for (const exception of e.exception?.values ?? []) {
    if (typeof exception.value === "string") exception.value = withoutAddresses(exception.value, site);
  }
  for (const field of ["extra", "tags"]) {
    if (!e[field]) continue;
    e[field] = Object.fromEntries(
      Object.entries(e[field] as Loose).filter(([, value]) => typeof value === "number" || typeof value === "boolean" || (typeof value === "string" && value.length <= 80)),
    );
  }
  return event;
}
