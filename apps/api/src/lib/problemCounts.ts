/**
 * Where people ran into problems since the last usage report (services/usageReports.ts): requests
 * the API refused or failed, by method, route and status ("POST /api/quotes/:id/send" 500), and
 * screens that crashed in the web app ("/jobs/:id"). Counts only, kept in this process's memory
 * for each business: a restart starts them again, which is fine for spotting where it hurts.
 *
 * Nothing about the request is kept: not its address, ids, body, who sent it or the error.
 */
import { screenOf, type ScreenProblem, type ServerProblem } from "@crewtavo/core/usageReport";

/** Statuses that mean someone hit a problem. Not 401 (signed out) or 404 (a link to something gone), which are mostly normal. */
const COUNTED = new Set([400, 403, 409, 413, 422, 429]);
/** Different routes and screens kept for each business, so a flood of odd ones can't use up memory. */
const MAX_KEYS = 200;
/** A business's problems, or the server's own (setup, signing in), under "". */
const SERVER = "";

const server = new Map<string, Map<string, number>>();
const screens = new Map<string, Map<string, number>>();

export const countedStatus = (status: number) => status >= 500 || COUNTED.has(status);

function bump(store: Map<string, Map<string, number>>, company: string, key: string) {
  let counts = store.get(company);
  if (!counts) {
    if (store.size >= MAX_KEYS * 5) return;
    counts = new Map();
    store.set(company, counts);
  }
  if (!counts.has(key) && counts.size >= MAX_KEYS) return;
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

/** A request the API answered with a problem. `route` is the route as written ("/api/quotes/:id/send"), never the address asked for. */
export function noteServerProblem(companyId: string | null | undefined, method: string, route: string, status: number) {
  if (!countedStatus(status) || !route.startsWith("/api/")) return;
  bump(server, companyId ?? SERVER, `${method.toUpperCase()} ${route}\u0000${status}`);
}

/** A screen of the web app that crashed (RouteError), by its address with the ids taken out. */
export function noteScreenProblem(companyId: string, pathname: string) {
  bump(screens, companyId, screenOf(pathname));
}

/**
 * The problems counted for a business since its last report, emptied as they're taken (`keep`
 * leaves them, for showing the owner the report as it stands). The server's own go with them when
 * it's the only business here (one per server is the usual way).
 */
export function takeProblems(companyId: string, withServer: boolean, keep = false): { server: ServerProblem[]; screens: ScreenProblem[] } {
  const take = (store: Map<string, Map<string, number>>, key: string) => {
    const counts = store.get(key);
    if (!keep) store.delete(key);
    return counts ? [...counts] : [];
  };
  const serverCounts = [...take(server, companyId), ...(withServer ? take(server, SERVER) : [])];
  const merged = new Map<string, number>();
  for (const [key, count] of serverCounts) merged.set(key, (merged.get(key) ?? 0) + count);
  return {
    server: [...merged].map(([key, count]) => {
      const [route = "", status = "0"] = key.split("\u0000");
      return { route, status: Number(status), count };
    }),
    screens: take(screens, companyId).map(([screen, count]) => ({ screen, kind: "crash" as const, count })),
  };
}

/** Forget a business's counts (its reports are off), and, for tests, everything. */
export function dropProblems(companyId?: string) {
  if (companyId === undefined) {
    server.clear();
    screens.clear();
    return;
  }
  server.delete(companyId);
  screens.delete(companyId);
}
