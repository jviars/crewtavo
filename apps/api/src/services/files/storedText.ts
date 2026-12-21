/**
 * The words of the business's stored files, the ones in Drive and in Plans and files (both are
 * plan_files rows), for Tavo's file search (assistant-tools/storedFiles.ts). They're kept in
 * file_texts (supabase/migrations/20261224030000_file_texts.sql), readable under the same rules as
 * the file itself, and written only here, with the server's key.
 *
 * Text, CSV, Markdown, JSON and web pages are read here directly; Word documents, spreadsheets and
 * PDFs on officeRead.ts's thread of its own, with its time and memory limits. A photo, or a kind of
 * file Crewtavo can't read (old .doc and .xls, slides, drawings, video), has no words: that's kept
 * too, so it isn't tried again. What a file is, is decided by its first bytes once it's downloaded,
 * not by its name.
 *
 * The "file_texts" task reads a few files a run, oldest first, only while Tavo's beta switch is on
 * (indexFileTexts); Tavo reads one on the spot when it opens a file that hasn't been read yet. A file
 * that can't be read says why and isn't read again, since a stored file never changes. Only a read
 * that failed because Storage didn't answer is tried again, a few times, further apart each time.
 *
 * Nothing here costs the business anything per file: no outside service reads them.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { tavoBeta, type Env } from "../../env";
import { storedFile } from "../../lib/storedFile";
import { adminClient, type Db } from "../../lib/supabase";
import { MOST_OFFICE_CHARS } from "./officeReader";
import { readOfficeFile } from "./officeRead";

/** The biggest stored file read for its words. */
export const MOST_STORED_BYTES = 25 * 1024 * 1024;
/** The most characters of a file's words kept: what an Office file reads into. */
export const MOST_STORED_CHARS = MOST_OFFICE_CHARS;
/** What a file whose words were cut at MOST_STORED_CHARS ends with (officeReader.ts and pdfReader.ts say the same). */
const CUT_MARK = "\n… (cut short)";
/** The most bytes of a text file, or a web page, made into words: plenty for MOST_STORED_CHARS of either. */
const MOST_TEXT_BYTES = 1024 * 1024;
const MOST_HTML_BYTES = 4 * 1024 * 1024;
/** A read Storage didn't answer is tried this many times in all, an hour apart and then further. */
const MOST_TRIES = 4;
const RETRY_MS = 60 * 60_000;

/** How a file is read: its own words (text, html), a document (pdf, doc, sheet), or no words to read. */
export type TextKind = "text" | "html" | "pdf" | "doc" | "sheet" | "photo" | "other";

/** A stored file, as far as reading it goes. */
export interface StoredFileRow {
  id: string;
  company_id: string;
  path: string;
  file_name: string;
  content_type: string | null;
  size_bytes: number | null;
}

/** What reading a file came to: its words, or why there are none. */
export interface StoredText {
  kind: TextKind;
  text: string;
  /** The file says more than is kept. */
  cut: boolean;
  /** Why no words could be read, in a sentence; null when they were, or there are none to read. */
  error: string | null;
  /** The reason may pass (Storage didn't answer): tried again later. */
  retry: boolean;
}

/**
 * file_texts and its functions are newer than the generated database types, which are made again
 * once the branches working on Tavo come together: until then they're reached through the client
 * untyped, with the rows' shapes written here.
 */
export const untyped = (db: Db) => db as unknown as SupabaseClient;

const PHOTO = /\.(jpe?g|png|gif|webp|heic|heif|avif|bmp|tiff?|svg)$/i;

/** What a file looks like it is, by its name and type, before any of it is downloaded. */
export function claimedKind(file: Pick<StoredFileRow, "file_name" | "content_type">): TextKind {
  const name = file.file_name.toLowerCase();
  const type = (file.content_type ?? "").toLowerCase().split(";")[0]!.trim();
  if (PHOTO.test(name) || type.startsWith("image/")) return "photo";
  if (name.endsWith(".pdf") || type === "application/pdf") return "pdf";
  if (name.endsWith(".docx") || type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "doc";
  if (name.endsWith(".xlsx") || type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return "sheet";
  if (/\.html?$/.test(name) || type === "text/html") return "html";
  if (/\.(txt|text|csv|tsv|md|markdown|json|log)$/.test(name) || ["text/plain", "text/csv", "text/tab-separated-values", "text/markdown", "application/json"].includes(type)) return "text";
  return "other";
}

const starts = (bytes: Uint8Array, ...sig: number[]) => sig.every((b, i) => bytes[i] === b);
const utf16 = (bytes: Uint8Array) => starts(bytes, 0xff, 0xfe) || starts(bytes, 0xfe, 0xff);

/**
 * What the file's first bytes say it is: a PDF, a Word document or spreadsheet (a zip, told apart by
 * the names in its directory), a photo, or words (no zero bytes, unless it's UTF-16). A file whose
 * bytes are none of what its name says is one Crewtavo doesn't read.
 */
export function sniffedKind(bytes: Uint8Array, claimed: TextKind): TextKind {
  const head = bytes.subarray(0, 1024);
  if (new TextDecoder("latin1").decode(head).includes("%PDF-")) return "pdf";
  if (starts(bytes, 0x50, 0x4b, 0x03, 0x04)) {
    const tail = new TextDecoder("latin1").decode(bytes.subarray(Math.max(0, bytes.length - 65536)));
    if (tail.includes("word/document.xml")) return "doc";
    if (tail.includes("xl/workbook.xml")) return "sheet";
    return "other";
  }
  if (starts(bytes, 0xff, 0xd8, 0xff) || starts(bytes, 0x89, 0x50, 0x4e, 0x47) || starts(bytes, 0x47, 0x49, 0x46, 0x38) || (starts(bytes, 0x52, 0x49, 0x46, 0x46) && starts(bytes.subarray(8), 0x57, 0x45, 0x42, 0x50))) return "photo";
  if ((claimed === "text" || claimed === "html") && (utf16(bytes) || !bytes.subarray(0, 8192).includes(0))) return claimed;
  return "other";
}

/** Bytes of words as a string: UTF-8, or UTF-16 when it starts by saying so. */
function decoded(bytes: Uint8Array): string {
  if (starts(bytes, 0xff, 0xfe)) return new TextDecoder("utf-16le").decode(bytes);
  if (starts(bytes, 0xfe, 0xff)) return new TextDecoder("utf-16be").decode(bytes);
  return new TextDecoder("utf-8").decode(bytes);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", copy: "©", reg: "®", trade: "™", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
/** Tags whose insides aren't words on the page. */
const SKIPPED = new Set(["script", "style", "template", "noscript", "svg"]);
/** Tags that start a new line. */
const BLOCK = new Set(["p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article", "header", "footer", "table", "ul", "ol", "blockquote", "pre", "hr", "dt", "dd", "title"]);

/**
 * A web page's words: its tags taken out, scripts and styles with their insides, a new line where a
 * block starts, and the usual character references read. One pass along the page, whatever it holds.
 */
export function htmlWords(html: string): string {
  const lower = html.toLowerCase();
  let out = "";
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) {
      out += html.slice(at);
      break;
    }
    out += html.slice(at, open);
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    const next = html[open + 1] ?? "";
    // A "<" that doesn't start a tag ("a < b") is a word like any other.
    if (!/[a-zA-Z/!?]/.test(next)) {
      out += "<";
      at = open + 1;
      continue;
    }
    const close = html.indexOf(">", open + 1);
    if (close < 0) break;
    const name = /^<\/?([a-zA-Z][a-zA-Z0-9-]*)/.exec(html.slice(open, Math.min(close + 1, open + 64)))?.[1]?.toLowerCase() ?? "";
    if (next !== "/" && SKIPPED.has(name) && !html.slice(open, close).endsWith("/")) {
      const end = lower.indexOf(`</${name}`, close + 1);
      const after = end < 0 ? -1 : html.indexOf(">", end);
      at = after < 0 ? html.length : after + 1;
      continue;
    }
    if (BLOCK.has(name)) out += "\n";
    else if (name === "td" || name === "th") out += " ";
    at = close + 1;
  }
  const text = out.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (whole, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[ref.toLowerCase()] ?? whole;
  });
  // A block's start and end both break the line: one line between blocks is plenty.
  return text.replace(/[ \t\f\v\r]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{2,}/g, "\n").trim();
}

/**
 * Words ready to keep: no control characters (Postgres can't hold a zero byte), no half of a
 * character split in two, and at most MOST_STORED_CHARS, saying when it was cut.
 */
export function keptWords(words: string): { text: string; cut: boolean } {
  let text = words
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "");
  let cut = text.endsWith(CUT_MARK.trim());
  if (text.length > MOST_STORED_CHARS + CUT_MARK.length) {
    let end = MOST_STORED_CHARS;
    if (/[\ud800-\udbff]/.test(text[end - 1] ?? "")) end--;
    text = text.slice(0, end) + CUT_MARK;
    cut = true;
  }
  return { text, cut };
}

/** The words of bytes already known to be of this kind. Throws, in a sentence, when there are none. */
export async function wordsOf(kind: TextKind, bytes: Uint8Array): Promise<{ text: string; cut: boolean }> {
  if (kind === "text" || kind === "html") {
    const most = kind === "html" ? MOST_HTML_BYTES : MOST_TEXT_BYTES;
    const raw = decoded(bytes.subarray(0, most));
    const words = kind === "html" ? htmlWords(raw) : raw.trim();
    if (!words) throw new Error("That file is empty.");
    const kept = keptWords(words);
    return { text: kept.text, cut: kept.cut || bytes.length > most };
  }
  if (kind === "pdf" || kind === "doc" || kind === "sheet") return keptWords(await readOfficeFile(kind, bytes));
  throw new Error("Crewtavo can't read the words in this kind of file.");
}

/**
 * A stored file's words, read with the server's key from the path of a row already read (never a
 * path from anywhere else). It never throws: what went wrong is in the answer.
 */
export async function readStoredText(admin: Db, file: Pick<StoredFileRow, "path" | "file_name" | "content_type" | "size_bytes">): Promise<StoredText> {
  const claimed = claimedKind(file);
  const none = (kind: TextKind, error: string | null = null, retry = false): StoredText => ({ kind, text: "", cut: false, error, retry });
  if (claimed === "photo" || claimed === "other") return none(claimed);
  if ((file.size_bytes ?? 0) > MOST_STORED_BYTES) return none(claimed, `It's over ${MOST_STORED_BYTES / (1024 * 1024)} MB, more than Crewtavo reads for its words.`);
  const bytes = await storedFile(admin, file.path, MOST_STORED_BYTES);
  if (!bytes) return none(claimed, "The stored file couldn't be opened just now.", true);
  const kind = sniffedKind(bytes, claimed);
  if (kind === "photo" || kind === "other") return none(kind);
  try {
    const words = await wordsOf(kind, bytes);
    return { kind, text: words.text, cut: words.cut, error: null, retry: false };
  } catch (error) {
    return none(kind, (error instanceof Error ? error.message : "That file couldn't be read.").slice(0, 300));
  }
}

/** A file_texts row as Tavo reads it. */
export interface KeptText {
  kind: TextKind;
  text: string;
  cut: boolean;
  error: string | null;
  path: string;
  tries: number;
  retry_after: string | null;
}

/**
 * Keeps what reading a file came to, for the file at that path: "gone" when the file was deleted
 * meanwhile (nothing to keep it for). A failed write throws.
 */
export async function keepStoredText(admin: Db, file: Pick<StoredFileRow, "id" | "company_id" | "path">, read: StoredText, tries = 1, now = Date.now()): Promise<"kept" | "gone"> {
  const again = read.retry && tries < MOST_TRIES ? new Date(now + RETRY_MS * 2 ** (tries - 1)).toISOString() : null;
  const { error } = await untyped(admin)
    .from("file_texts")
    .upsert(
      { file_id: file.id, company_id: file.company_id, path: file.path, kind: read.kind, text: read.text, cut: read.cut, error: read.error, read_at: new Date(now).toISOString(), tries, retry_after: again },
      { onConflict: "file_id" },
    );
  if (error) {
    // The file is gone (deleted for good, or its company): nothing to keep its words for.
    if (error.code === "23503") return "gone";
    throw new Error(`Couldn't keep a file's words: ${error.message}`);
  }
  return "kept";
}

/** A file the server reads next (file_texts_due). */
interface Due extends StoredFileRow {
  tries: number | null;
}

/** Files read in one run, and how long a run keeps starting new ones: the task runs every five minutes. */
const BATCH = 20;
const RUN_MS = 2 * 60_000;

/**
 * The background reading (the "file_texts" task): a few files with no words kept yet, oldest first,
 * one at a time. One that fails never stops the rest, and says why on its own row, so it isn't the
 * first picked again. Off with Tavo's beta switch: then nothing is read and nothing asked.
 */
export async function indexFileTexts(env: Env, { limit = BATCH, clock = Date.now }: { limit?: number; clock?: () => number } = {}): Promise<{ read: number; unreadable: number; problems?: string[] }> {
  if (!tavoBeta(env)) return { read: 0, unreadable: 0 };
  const admin = adminClient(env);
  const { data, error } = await untyped(admin).rpc("file_texts_due", { p_limit: limit });
  if (error) throw new Error(error.message);
  const started = clock();
  let read = 0;
  let unreadable = 0;
  const problems: string[] = [];
  for (const file of (data ?? []) as Due[]) {
    if (clock() - started > RUN_MS) break;
    const tries = (file.tries ?? 0) + 1;
    try {
      const got = await readStoredText(admin, file);
      if ((await keepStoredText(admin, file, got, tries, clock())) === "gone") continue;
      if (!got.error) read++;
      else {
        unreadable++;
        // A file that can't be read is the file's own matter, kept on its row; Storage not answering isn't.
        if (got.retry) problems.push(`file ${file.id}: ${got.error}`);
      }
    } catch (error) {
      problems.push(`file ${file.id}: ${error instanceof Error ? error.message : String(error)}`);
      // Kept as a read to try again later, where that can still be written, so the next run starts with the others.
      await keepStoredText(admin, file, { kind: claimedKind(file), text: "", cut: false, error: "Crewtavo couldn't read it just now.", retry: true }, tries, clock()).catch(() => undefined);
    }
  }
  return { read, unreadable, ...(problems.length ? { problems } : {}) };
}
