/**
 * The process a stranger's page is made text in, or searched for a logo (pageProcess.ts), bundled next
 * to the server as page-worker.mjs (scripts/build-server.mjs). It does the one thing it's sent and
 * answers with it or what went wrong; the server then stops it, or stops it sooner when it takes too long.
 */
import { Worker } from "node:worker_threads";
import { doPageJob, PAGE_DEADLINE_MS, type PageJob } from "./pageProcess";

// Busy with a page it wouldn't notice that the server has gone, so a thread beside it keeps the time.
new Worker(`setTimeout(() => process.kill(process.pid, "SIGKILL"), ${PAGE_DEADLINE_MS})`, { eval: true }).unref();

process.once("message", ({ message: job }: { message: PageJob }) => {
  process.send!(doPageJob(job));
});
