/**
 * A page on the web, read for the assistant (Phase 2): the main text as Markdown, through
 * lib/publicHttp.ts so the server's own network is never asked. The limits are OpenCode's
 * (the handoff, Appendix C): https only, at most 5 MB, each redirect checked again, nothing with
 * a password in the link, text pages only, and an honest user agent. The page is made text
 * (lib/pageText.ts) in a process of its own, so one written to be slow never holds the server up.
 */
import type { IncomingMessage } from "node:http";
import { fitted, type PageText } from "../lib/pageText";
import { privateHost, publicGet, readLimited, PrivateAddressError, TooLargeError } from "../lib/publicHttp";
import { readSafely, UnreadablePage } from "./files/pageProcess";

/** The most of a page read, before it is made text: 5 MB, the handoff's cap. */
const MOST_BYTES = 5 * 1024 * 1024;
/** The redirects followed before the page is given up on. */
const MOST_HOPS = 5;
/** How reading a page introduces itself. OpenCode's words: an honest user agent. */
export const READER_AGENT = "Crewtavo-Assistant/1.0 (+https://crewtavo.com)";

export type Unreadable = "private" | "password" | "missing" | "not_text" | "too_big" | "cut_off" | "unreadable" | "redirects" | "unreachable";

/** The page couldn't be read, why in one word. The tool puts it in words for the model. */
export class PageProblem extends Error {
  constructor(readonly kind: Unreadable, message?: string) {
    super(message ?? kind);
    this.name = "PageProblem";
  }
}

export interface ReadPage extends PageText {
  /** Where it ended up, after the redirects. */
  url: string;
}

const TEXT_TYPES = /^\s*(text\/html|application\/xhtml\+xml|text\/plain)/i;

/**
 * Asks for a public https link and follows its redirects, each checked again: the successful answer,
 * its body not read yet, and where it ended up. Throws PageProblem (or the fetch's own error).
 */
export async function openLink(link: string, accept: string, signal: AbortSignal): Promise<{ url: URL; response: IncomingMessage }> {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new PageProblem("missing");
  }
  if (url.username || url.password) throw new PageProblem("password");
  for (let hop = 0; hop <= MOST_HOPS; hop++) {
    // https only, as OpenCode reads the web (the handoff): anything else is never asked.
    if (url.protocol !== "https:") throw new PageProblem("private");
    if (privateHost(url)) throw new PageProblem("private");
    let response;
    try {
      response = await publicGet(url, { Accept: accept, "User-Agent": READER_AGENT, "Accept-Encoding": "gzip, br" }, signal);
    } catch (error) {
      if (error instanceof PrivateAddressError) throw new PageProblem("private");
      throw error instanceof Error && error.name === "TimeoutError" ? new PageProblem("unreachable") : error;
    }
    const status = response.statusCode ?? 0;
    const location = response.headers.location;
    if (status >= 300 && status < 400 && location) {
      response.destroy();
      try {
        url = new URL(location, url);
      } catch {
        throw new PageProblem("missing");
      }
      if (url.username || url.password) throw new PageProblem("password");
      continue;
    }
    if (status === 404 || status === 410) {
      response.destroy();
      throw new PageProblem("missing");
    }
    if (status < 200 || status >= 300) {
      response.destroy();
      throw new PageProblem("unreachable", `The page answered ${status}.`);
    }
    return { url, response };
  }
  throw new PageProblem("redirects");
}

/**
 * The page at `link`, its main text as Markdown. Throws PageProblem (or the fetch's own error)
 * when it can't be read.
 */
export async function readWebPage(link: string, signal: AbortSignal): Promise<ReadPage> {
  const { url, response } = await openLink(link, "text/html, application/xhtml+xml, text/plain;q=0.8", signal);
  const type = String(response.headers["content-type"] ?? "");
  if (!TEXT_TYPES.test(type)) {
    response.destroy();
    throw new PageProblem("not_text", type.split(";")[0]);
  }
  let body: string;
  try {
    body = await readLimited(response, MOST_BYTES);
  } catch (error) {
    if (error instanceof TooLargeError) throw new PageProblem("too_big");
    throw new PageProblem("cut_off");
  }
  if (/text\/plain/i.test(type)) return { url: url.toString(), ...fitted(null, body.replace(/\r\n?/g, "\n").trim()) };
  try {
    return { url: url.toString(), ...(await readSafely(body, url.toString(), signal)) };
  } catch (error) {
    // A fault of the server's own isn't the page's.
    throw error instanceof UnreadablePage ? new PageProblem("unreadable") : error;
  }
}
