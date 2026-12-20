import { msg } from "./i18n";

/**
 * What Crewtavo says (a 503) while the sign-in, data or storage service behind it isn't answering
 * yet, in the first few minutes after the server starts (the API's gateway, STARTING_MS). That's
 * the minute or two after every update and restart, so a report of it, from the server or from a
 * page that had one open, only tells the owner that an update happened, and every business that
 * updates would send one. It's still logged; it's just not an error to look into.
 */
export const STILL_STARTING = msg("This part of Crewtavo is still starting. Try again in a moment.");

/**
 * The same 503 once the server has been up for a while: a service that still isn't answering then
 * is down, not starting, so these words are reported like any other error.
 */
export const NOT_ANSWERING = msg("This part of Crewtavo isn't answering. Try again in a moment.");

/**
 * Whether an error (or the words a report carries) is that, including when a caller kept the words
 * inside its own ("Database error: This part of Crewtavo is still starting...").
 */
export function stillStarting(error: unknown): boolean {
  return says(error, STILL_STARTING);
}

/**
 * Whether an error (or the words a report carries) is NOT_ANSWERING, kept whole or inside a
 * caller's own words ("claim_autopay_charges failed: This part of Crewtavo isn't answering...").
 */
export function notAnswering(error: unknown): boolean {
  return says(error, NOT_ANSWERING);
}

function says(error: unknown, words: string): boolean {
  const said = typeof error === "string" ? error : error && typeof error === "object" ? (error as { message?: unknown }).message : null;
  return typeof said === "string" && said.includes(words);
}

/** Whether an error report, as the SDK hands it to beforeSend, is that. */
export function eventStillStarting(event: unknown): boolean {
  const e = event as { exception?: { values?: { value?: unknown }[] }; message?: unknown } | null;
  return [...(e?.exception?.values ?? []).map((v) => v.value), e?.message].some(stillStarting);
}
