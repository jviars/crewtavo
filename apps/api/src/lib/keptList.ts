/**
 * A list a service gives out for a key (the models it can use), kept so each ask doesn't wait for it.
 * A copy is fresh for an hour. After that it's still used while a new one is read behind the ask, so
 * only the very first ask on a server waits. When the service can't be reached the last copy stays,
 * and it's tried again in a few minutes.
 */
import { createHash } from "node:crypto";

const FRESH_MS = 60 * 60_000;
const RETRY_MS = 5 * 60_000;
/** The most copies kept at once: one for each key the server's companies have. */
const MOST = 500;

export interface KeptList<T> {
  /** The list for this key (kept by a fingerprint of it, never the key), read with `load` when there's no fresh copy. Null when it has never been read. */
  get(key: string, load: () => Promise<T>): Promise<T | null>;
  /** For tests. */
  forget(): void;
}

export function keptList<T>(freshMs = FRESH_MS): KeptList<T> {
  const kept = new Map<string, { value: T | null; until: number }>();
  const loading = new Map<string, Promise<T | null>>();
  return {
    async get(key, load) {
      const id = createHash("sha256").update(key).digest("hex");
      const hit = kept.get(id);
      if (hit && Date.now() < hit.until) return hit.value;
      let asked = loading.get(id);
      if (!asked) {
        asked = load()
          .then(
            (value): { value: T | null; until: number } => ({ value, until: Date.now() + freshMs }),
            () => ({ value: hit?.value ?? null, until: Date.now() + RETRY_MS }),
          )
          .then((entry) => {
            kept.delete(id);
            kept.set(id, entry);
            if (kept.size > MOST) kept.delete(kept.keys().next().value!);
            return entry.value;
          })
          .finally(() => loading.delete(id));
        loading.set(id, asked);
      }
      return hit?.value ?? asked;
    },
    forget() {
      kept.clear();
      loading.clear();
    },
  };
}
