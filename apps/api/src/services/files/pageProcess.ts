/**
 * What's done with a stranger's page: making it text (lib/pageText.ts) or finding its logos
 * (lib/pageLogos.ts), in a process of its own (pdf/threads.ts), stopped when it takes too long or too
 * much memory, since a page can be written so that either takes minutes or all the memory there is. A
 * process rather than a thread: a thread that runs out of memory can take the whole server with it.
 * Without the worker's file (running from the source, as the tests do) it's done on this thread.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { logosOn, type LogoGuess } from "../../lib/pageLogos";
import { pageText, type PageText } from "../../lib/pageText";
import { gate, onProcess, Stopped, TookTooLong } from "../../pdf/threads";

/**
 * Two pages at once, twenty more waiting their turn. The slowest honest page tried, near the 5 MB cap,
 * took 5.7 s in the server's image, and a price list of 54,000 rows (4 MB) didn't fit in 256 MB.
 */
const PROCESSES = { size: 2, waiting: 20, timeoutMs: 15_000, memoryMb: 384 };
/** When the process ends itself, should the server that would have stopped it be gone. */
export const PAGE_DEADLINE_MS = PROCESSES.timeoutMs + 5_000;
const turn = gate(PROCESSES.size, PROCESSES.waiting);

let worker: URL | null | undefined;
let timeoutMs = PROCESSES.timeoutMs;
/** The page process's script next to the bundled server, or none running from the source. */
function pageWorker(): URL | null {
  if (worker === undefined) {
    const file = new URL("./page-worker.mjs", import.meta.url);
    worker = existsSync(fileURLToPath(file)) ? file : null;
  }
  return worker;
}

/** For tests: the process's script to use, or null to read on this thread, and how long it may take. */
export function setPageWorker(file: URL | null, ms = PROCESSES.timeoutMs) {
  worker = file;
  timeoutMs = ms;
}

/** The page is written so that it can't be read, or not in the time or memory there is. */
export class UnreadablePage extends Error {
  override name = "UnreadablePage";
}

/** A page to make text, or to find the logos on, and where it is. */
export type PageJob = { read: string; at: string } | { logos: string; at: string };
export type PageReply = { done: unknown } | { broken: string };

/** The job's own work, wherever it's done. */
export function doPageJob(job: PageJob): PageReply {
  try {
    return { done: "read" in job ? pageText(job.read, job.at) : logosOn(job.logos, job.at) };
  } catch (error) {
    return { broken: error instanceof Error ? error.message : String(error) };
  }
}

async function safely<T>(job: PageJob, signal: AbortSignal): Promise<T> {
  const file = pageWorker();
  let reply: PageReply;
  if (!file) reply = doPageJob(job);
  else {
    const done = await turn(signal);
    try {
      reply = await onProcess<PageReply>(file, job, null, { timeoutMs, memoryMb: PROCESSES.memoryMb, signal });
    } catch (error) {
      if (error instanceof TookTooLong) throw new UnreadablePage("too slow");
      // Running out of memory ends a process with a signal, and so does a system that needs its memory back.
      if (error instanceof Stopped && error.signal) throw new UnreadablePage("too big");
      throw error;
    } finally {
      done();
    }
  }
  if ("broken" in reply) throw new UnreadablePage(reply.broken);
  return reply.done as T;
}

/** A page's main text. Throws UnreadablePage, or the signal's reason once it's given up. */
export const readSafely = (read: string, at: string, signal: AbortSignal): Promise<PageText> => safely<PageText>({ read, at }, signal);

/** The logos on a page, best guess first. Throws UnreadablePage, or the signal's reason once it's given up. */
export const logosSafely = (logos: string, at: string, signal: AbortSignal): Promise<LogoGuess[]> => safely<LogoGuess[]>({ logos, at }, signal);
