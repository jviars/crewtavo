/**
 * The thread a stranger's picture is drawn on (pictureThread.ts), bundled next to the server as
 * picture-worker.mjs (scripts/build-server.mjs). It draws the one it's sent and answers with it or
 * what went wrong; the thread is then stopped, or stopped sooner when it takes too long.
 */
import { parentPort, workerData } from "node:worker_threads";
import { drawPicture, NotAPicture } from "../../lib/pictureDraw";
import type { ThreadReply } from "./pictureThread";

void (async () => {
  let reply: ThreadReply;
  try {
    reply = { done: await drawPicture(workerData) };
  } catch (error) {
    reply = error instanceof NotAPicture ? { not: error.message } : { error: error instanceof Error ? error.message : "It couldn't be done." };
  }
  parentPort!.postMessage(reply);
})();
