/**
 * What a PDF says, read out of its bytes with PDF.js (pdfjs-dist, Apache-2.0): each page's text in
 * order, lines kept, capped like an Office file's words. This is pure reading, run on officeRead.ts's
 * thread of its own, so a big or broken PDF never holds the server up. A scanned PDF (pictures of
 * pages) has no words to read, and says so.
 *
 * PDF.js is loaded the first time a PDF is read, not when the server starts. Its "worker" is run on
 * this same thread (globalThis.pdfjsWorker), so nothing is loaded from a path the server's bundle
 * doesn't have. Only text is read: no page is ever drawn.
 */
import { MOST_OFFICE_CHARS } from "./officeReader";

/** The most pages read from one PDF; the words of a long one are capped well before this anyway. */
const MOST_PAGES = 500;

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let loading: Promise<PdfJs> | null = null;

/**
 * PDF.js, set up once. As it loads it looks for a drawing package the server doesn't have (it only
 * draws pages, which reading text never does) and says so on the console; that is quieted here.
 */
function pdfjs(): Promise<PdfJs> {
  loading ??= (async () => {
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker ??= await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
      return await import("pdfjs-dist/legacy/build/pdf.mjs");
    } finally {
      console.warn = warn;
    }
  })();
  return loading;
}

/** Why a PDF couldn't be read, in words for the person and Tavo. */
function pdfProblem(error: unknown): Error {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === "PasswordException") return new Error("That PDF has a password, so its words can't be read.");
  if (name === "InvalidPDFException") return new Error("That file isn't a PDF Crewtavo can open.");
  return new Error("That PDF couldn't be read.");
}

/** A PDF's bytes as its words, page after page. Throws when it isn't one, or has no words in it. */
export async function pdfWords(bytes: Uint8Array): Promise<string> {
  const lib = await pdfjs();
  // PDF.js may take the buffer it's given over: it reads a copy, and the caller's stays theirs.
  const task = lib.getDocument({ data: bytes.slice(), disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0 });
  try {
    let doc;
    try {
      doc = await task.promise;
    } catch (error) {
      throw pdfProblem(error);
    }
    const pages: string[] = [];
    let chars = 0;
    let cut = false;
    for (let n = 1; n <= Math.min(doc.numPages, MOST_PAGES); n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let words = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        words += item.str + (item.hasEOL ? "\n" : "");
      }
      page.cleanup();
      words = words.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
      if (!words) continue;
      pages.push(words);
      chars += words.length + 2;
      if (chars >= MOST_OFFICE_CHARS) {
        cut = n < doc.numPages || chars > MOST_OFFICE_CHARS;
        break;
      }
    }
    if (doc.numPages > MOST_PAGES) cut = true;
    const text = pages.join("\n\n");
    if (!text.trim()) throw new Error("That PDF has no words in it to read: it may be scanned pages, which are pictures.");
    return cut || text.length > MOST_OFFICE_CHARS ? `${text.slice(0, MOST_OFFICE_CHARS)}\n… (cut short)` : text;
  } finally {
    await task.destroy();
  }
}
