/**
 * The thread an attached spreadsheet or Word document is read on (officeRead.ts), bundled next to
 * the server as office-worker.mjs (scripts/build-server.mjs). It reads one file, from the bytes it's
 * sent, and answers with its words or what went wrong; the thread is then stopped, or stopped sooner
 * when it takes too long. Its memory is capped, so a file packed tight can't unpack to more than
 * that wherever it lands.
 */
import { parentPort, workerData } from "node:worker_threads";
import { docxWords, xlsxWords } from "./officeReader";

void (async () => {
  const bytes = new Uint8Array(workerData.bytes as ArrayBuffer);
  try {
    const words = workerData.kind === "sheet" ? await xlsxWords(bytes) : await docxWords(bytes);
    parentPort!.postMessage({ words });
  } catch (error) {
    parentPort!.postMessage({ error: error instanceof Error ? error.message : "That file couldn't be read." });
  }
})();
