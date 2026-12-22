/**
 * What's done with a stranger's picture or page on a thread of its own, one at a time, stopped when it
 * takes too long or too much memory: drawing or looking at a picture (lib/pictureDraw.ts), since an SVG
 * can ask for more shapes than there's room or time to draw, and finding a page's logos
 * (lib/pageLogos.ts), since a page can be made slow to read. Without the worker's file (running from
 * the source, as the tests do) it's done on this thread.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { logosOn, type LogoGuess } from "../../lib/pageLogos";
import { drawPicture, NotAPicture, type DrawJob, type Drawn } from "../../lib/pictureDraw";

const DRAW_MS = 6_000;
/** The renderer's own memory isn't held to the thread's limit, so the whole server's is watched while it draws. */
const MOST_MEMORY = 350 * 1024 * 1024;
const LOOK_MS = 40;

let worker: URL | null | undefined;
/** The worker thread's script next to the bundled server, or none running from the source. */
function pictureWorker(): URL | null {
  if (worker === undefined) {
    const file = new URL("./picture-worker.mjs", import.meta.url);
    worker = existsSync(fileURLToPath(file)) ? file : null;
  }
  return worker;
}

/** For tests: the worker's script to use, or null to draw on this thread. */
export function setPictureWorker(file: URL | null) {
  worker = file;
}

/** A picture to draw or look at, or a page to find the logos on. */
export type ThreadJob = DrawJob | { page: string; at: string };
export type ThreadReply = { done: unknown } | { not: string } | { error: string };

let last: Promise<unknown> = Promise.resolve();

/** The job's own work, on whichever thread this is. */
export async function doJob(job: ThreadJob): Promise<unknown> {
  if (!("page" in job)) return drawPicture(job);
  try {
    return logosOn(job.page, job.at);
  } catch {
    // Written so that it can't be read.
    throw new NotAPicture("broken");
  }
}

function safely<T>(job: ThreadJob): Promise<T> {
  const file = pictureWorker();
  if (!file) return doJob(job) as Promise<T>;
  const next = last.then(() => onThread(file, job) as Promise<T>);
  last = next.catch(() => undefined);
  return next;
}

/** The picture drawn or looked at. Throws NotAPicture when it isn't one, or can't be finished in time. */
export const drawSafely = (job: DrawJob): Promise<Drawn> => safely<Drawn>(job);

/** The logos on a page (lib/pageLogos.ts), best guess first. Throws NotAPicture when it can't be read, or not in time. */
export const logosSafely = (page: string, at: string): Promise<LogoGuess[]> => safely<LogoGuess[]>({ page, at });

function onThread(file: URL, job: ThreadJob): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const thread = new Worker(file, { workerData: job, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    let settled = false;
    const finish = (end: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearInterval(watch);
      void thread.terminate();
      end();
    };
    const timeout = setTimeout(() => finish(() => reject(new NotAPicture("too_slow"))), DRAW_MS);
    const before = process.memoryUsage.rss();
    const watch = setInterval(() => {
      if (process.memoryUsage.rss() - before > MOST_MEMORY) finish(() => reject(new NotAPicture("too_big")));
    }, LOOK_MS);
    thread.once("message", (reply: ThreadReply) => finish(() => ("done" in reply ? resolve(reply.done) : reject("not" in reply ? new NotAPicture(reply.not) : new Error(reply.error)))));
    thread.once("error", (error: Error & { code?: string }) => finish(() => reject(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? new NotAPicture("too_big") : error)));
    thread.once("exit", () => finish(() => reject(new Error("The picture couldn't be drawn."))));
  });
}
