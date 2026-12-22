/**
 * The thread a stranger's picture is drawn on, or their page searched for a logo (pictureThread.ts),
 * bundled next to the server as picture-worker.mjs (scripts/build-server.mjs). It does the one thing
 * it's sent and answers with it or what went wrong; the thread is then stopped, or stopped sooner
 * when it takes too long.
 */
import { parentPort, workerData } from "node:worker_threads";
import { NotAPicture } from "../../lib/pictureDraw";
import { doJob, type ThreadReply } from "./pictureThread";

void (async () => {
  let reply: ThreadReply;
  try {
    reply = { done: await doJob(workerData) };
  } catch (error) {
    reply = error instanceof NotAPicture ? { not: error.message } : { error: error instanceof Error ? error.message : "It couldn't be done." };
  }
  parentPort!.postMessage(reply);
})();
