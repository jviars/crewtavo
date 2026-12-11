import type { PostgrestError } from "@supabase/supabase-js";
import { dbError } from "./http";
import { reportError } from "./monitoring";

/**
 * supabase-js doesn't throw when a write fails: it returns `{ error }`. A write awaited on its own
 * line (`await db.from("x").update(...)`) therefore fails silently. Every write says what happens
 * when it fails, with one of these (test/uncheckedWrites.test.ts holds the API to it):
 *
 *   await mustWrite(db.from("x").update(...))          the work can't go on without it: throws, as
 *                                                     must() does for reads (an HttpError the error
 *                                                     handler answers with, or a task's own catch)
 *   await noteFailedWrite(db.from("x").update(...),    worth knowing about but not worth stopping
 *     "record the sync error", { company_id })         for: logged and reported, and the work goes on
 *
 * or by reading `{ error }` itself where it does something else with it.
 */
type WriteResult = { error: PostgrestError | null };

/** A write the work depends on: throws (dbError) when it fails. Returns the result for its data. */
export async function mustWrite<R extends WriteResult>(write: PromiseLike<R>): Promise<R> {
  const result = await write;
  if (result.error) throw dbError(result.error);
  return result;
}

/**
 * A write that's only bookkeeping: when it fails, the log says what wasn't saved and error
 * monitoring hears of it, and the work carries on as it did before. `what` finishes "Couldn't …"
 * ("mark the outbox job done"); `context` holds ids, never people's data (reportError).
 */
export async function noteFailedWrite<R extends WriteResult>(write: PromiseLike<R>, what: string, context?: Record<string, unknown>): Promise<R> {
  const result = await write;
  if (result.error) {
    const message = `Couldn't ${what}: ${result.error.message}`;
    console.error(message);
    reportError(new Error(message), { ...context, code: result.error.code });
  }
  return result;
}
