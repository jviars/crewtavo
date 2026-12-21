/**
 * Reading a spreadsheet, a Word document or a PDF into words (officeReader.ts, pdfReader.ts), on a
 * thread of its own so a big or broken file never holds the server up: a few at once, each stopped
 * when it takes too long, with its memory capped (a file packed tight unpacks in there, never here).
 * Without the worker's file (running from the source, as the tests do) it's read on this thread instead.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { docxWords, xlsxCells, xlsxWords, type CellsPart } from "./officeReader";
import { pdfWords } from "./pdfReader";

/** What a file is read as: a spreadsheet (its words, or its cells by row and column), a Word document or a PDF. */
export type ReadKind = "sheet" | "cells" | "doc" | "pdf";

/** The reader for each kind, on whichever thread reads it. */
export const readAs = (kind: ReadKind, bytes: Uint8Array, part?: CellsPart): Promise<string> => (kind === "sheet" ? xlsxWords(bytes) : kind === "cells" ? xlsxCells(bytes, part) : kind === "pdf" ? pdfWords(bytes) : docxWords(bytes));

/** How long one file's reading may take before the thread is stopped. */
const OFFICE_READ_MS = 20_000;
/** At most this many files read at once; more wait their turn. */
const AT_ONCE = 4;

let worker: URL | null | undefined;
/** The worker thread's script next to the bundled server, or none running from the source. */
function officeWorker(): URL | null {
  if (worker === undefined) {
    const file = new URL("./office-worker.mjs", import.meta.url);
    worker = existsSync(fileURLToPath(file)) ? file : null;
  }
  return worker;
}

/** For tests: the worker's script to use, or null to read on this thread. */
export function setOfficeWorker(file: URL | null) {
  worker = file;
}

let running = 0;
const queue: Array<() => void> = [];

async function turn(): Promise<() => void> {
  if (running >= AT_ONCE) await new Promise<void>((resolve) => queue.push(resolve));
  running++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    running--;
    queue.shift()?.();
  };
}

/** The file's words, read on a thread of its own within the time allowed, or inline when there's no worker. */
export async function readOfficeFile(kind: ReadKind, bytes: Uint8Array, part?: CellsPart): Promise<string> {
  const file = officeWorker();
  if (!file) return readAs(kind, bytes, part);
  const done = await turn();
  try {
    // The bytes cross as a copy: the buffer stays the caller's.
    const copy = bytes.slice().buffer;
    return await new Promise<string>((resolve, reject) => {
      const thread = new Worker(file, { workerData: { kind, bytes: copy, part }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
      let settled = false;
      const finish = (error: Error | null, words?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        void thread.terminate();
        if (error) reject(error);
        else resolve(words!);
      };
      const timeout = setTimeout(() => finish(new Error("That file took too long to read.")), OFFICE_READ_MS);
      thread.once("message", (reply: { words?: string; error?: string }) => finish(reply.words ? null : new Error(reply.error ?? "That file couldn't be read."), reply.words));
      thread.once("error", (error: Error) => finish(error));
      thread.once("exit", () => finish(new Error("That file couldn't be read.")));
    });
  } finally {
    done();
  }
}
