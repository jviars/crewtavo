/**
 * Talking to Tavo: how a recording is cut up, and how its words are put together. A site walk can
 * run an hour, and OpenAI takes a file of 25 MB at most and has been seen to stop writing partway
 * through a long one, so it's recorded a couple of minutes at a time and each piece is written out
 * on its own, while the walk goes on.
 */

/** One piece of a recording, in seconds. */
export const WALK_PIECE_SECONDS = 150;
/** The biggest piece the server takes: Safari records at up to four times the rate asked for, and that's still under 3 MB. */
export const WALK_PIECE_BYTES = 8 * 1024 * 1024;
/** How long a site walk may run, and one go at voice typing, in seconds. */
export const WALK_MOST_SECONDS = 2 * 60 * 60;
export const TYPING_MOST_SECONDS = 10 * 60;

/** A piece's words, and how far into the recording it starts. */
export interface WalkWords {
  at: number;
  words: string;
}

const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
};

/** What was said on a walk, as the text file that goes with the question: each piece under the time it started. Empty when nothing was heard. */
export function walkText(pieces: readonly WalkWords[]): string {
  return pieces
    .map((p) => ({ at: p.at, words: p.words.replace(/\s+/g, " ").trim() }))
    .filter((p) => p.words)
    .sort((a, b) => a.at - b.at)
    .map((p) => `[${clock(p.at)}] ${p.words}`)
    .join("\n\n");
}

/**
 * Spoken words put into a message box where the cursor is, with a space each side where there's a
 * word to keep them from, and where the cursor goes next.
 */
export function putWords(text: string, cursor: number, words: string): { text: string; cursor: number } {
  const said = words.replace(/\s+/g, " ").trim();
  const at = Math.max(0, Math.min(cursor, text.length));
  if (!said) return { text, cursor: at };
  const before = text.slice(0, at);
  const after = text.slice(at);
  const put = `${before && !/\s$/.test(before) ? " " : ""}${said}${after && !/^[\s.,;:!?)]/.test(after) ? " " : ""}`;
  return { text: before + put + after, cursor: at + put.length };
}
