/**
 * Drawing or looking at a stranger's picture (lib/pictureDraw.ts) on a thread of its own, one at a time,
 * stopped when it takes too long or too much memory, since an SVG can ask for more shapes than there's
 * room or time to draw. Without the worker's file (running from the source, as the tests do) it's done
 * on this thread.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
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

export type ThreadReply = { done: Drawn } | { not: string } | { error: string };

let last: Promise<unknown> = Promise.resolve();

/** The picture drawn or looked at. Throws NotAPicture when it isn't one, or can't be finished in time. */
export async function drawSafely(job: DrawJob): Promise<Drawn> {
  const file = pictureWorker();
  if (!file) return drawPicture(job);
  const next = last.then(() => onThread(file, job));
  last = next.catch(() => undefined);
  return next;
}

function onThread(file: URL, job: DrawJob): Promise<Drawn> {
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
