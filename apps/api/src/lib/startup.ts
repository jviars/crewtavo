/**
 * How starting up went: server.ts checks the Firebase project before the instance takes traffic
 * and records the outcome here, for /api/health (Railway waits on it) and /api/setup (the
 * "Finish setting up" page explains a failure in plain words). Unset when nothing ran the check.
 * There are no database migrations on Firebase — Firestore is schema-less — so the check is
 * connectivity: Firestore answers, Auth answers, and the Storage bucket exists.
 */
export type StartupProblem = "wrong_credentials" | "unreachable" | "bad_config" | "not_configured";

export interface Startup {
  state: "checking" | "ready" | "failed";
  /** No companies exist yet: a brand-new instance, not an update. */
  firstInstall?: boolean;
  /**
   * Why it failed. `not_configured` means the Firebase settings are missing entirely (the setup
   * page says how to add them); the others mean the settings are there but wrong or unreachable.
   */
  problem?: StartupProblem;
  /** For wrong_credentials/unreachable: what Firebase said (no secrets). */
  detail?: string;
}

let current: Startup | null = null;

export const startup = () => current;
export const setStartup = (next: Startup | null) => {
  current = next;
};

/**
 * Failures that pass by themselves: Firebase was unreachable (a cold start, a network blip).
 * Wrong credentials or a bad/missing config needs someone, so trying those again would only loop.
 */
const PASSES = new Set<StartupProblem>(["unreachable"]);

export const worthRetrying = (s: Startup | null) => s?.state === "failed" && s.problem !== undefined && PASSES.has(s.problem);

/**
 * How long to wait before trying again: 5 seconds, then twice as long each time, up to five
 * minutes, where it stays. A try costs next to nothing, and this way an instance whose network
 * was down for an hour is back within five minutes of it.
 */
export const retryDelay = (attempt: number) => Math.min(5_000 * 2 ** attempt, 5 * 60_000);

/**
 * After a start that failed for a reason that passes by itself, runs `again` until the instance is
 * ready, or fails for a reason that doesn't, or the server is stopping. Without it the server stayed
 * up but failed, with no background tasks, until someone redeployed.
 */
export async function retryStartup(
  again: () => Promise<void>,
  pause: (ms: number) => Promise<unknown> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  stopping: () => boolean = () => false,
): Promise<void> {
  for (let attempt = 0; worthRetrying(current) && !stopping(); attempt++) {
    await pause(retryDelay(attempt));
    if (stopping()) return;
    await again();
  }
}

/**
 * For stopping: resolves true once `idle()` says nothing is under way, looking every `every` ms,
 * or false when `limit` ms have gone by and something still is.
 */
export async function whenIdle(idle: () => boolean, limit: number, every = 100): Promise<boolean> {
  const deadline = Date.now() + limit;
  while (!idle()) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, every));
  }
  return true;
}
