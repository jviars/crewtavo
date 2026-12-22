/**
 * A page on the web, read for the assistant (Phase 2): the main text as Markdown, through
 * lib/publicHttp.ts so the server's own network is never asked. The limits are OpenCode's
 * (the handoff, Appendix C): https only, at most 5 MB, each redirect checked again, nothing with
 * a password in the link, text pages only, and an honest user agent. Readability picks the page's
 * own text out of its chrome, and turndown makes it Markdown with its links kept, so the model
 * can cite them.
 */
import type { IncomingMessage } from "node:http";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import { privateHost, publicGet, readLimited, PrivateAddressError, TooLargeError } from "../lib/publicHttp";

/** The most of a page read, before it is made text: 5 MB, the handoff's cap. */
const MOST_BYTES = 5 * 1024 * 1024;
/** The most text one page puts in the conversation: past it the rest is said to be cut off. */
export const MOST_PAGE_CHARS = 20_000;
/** The redirects followed before the page is given up on. */
const MOST_HOPS = 5;
/** How reading a page introduces itself. OpenCode's words: an honest user agent. */
export const READER_AGENT = "Crewtavo-Assistant/1.0 (+https://crewtavo.com)";

export type Unreadable = "private" | "password" | "missing" | "not_text" | "too_big" | "cut_off" | "redirects" | "unreachable";

/** The page couldn't be read, why in one word. The tool puts it in words for the model. */
export class PageProblem extends Error {
  constructor(readonly kind: Unreadable, message?: string) {
    super(message ?? kind);
    this.name = "PageProblem";
  }
}

export interface ReadPage {
  /** Where it ended up, after the redirects. */
  url: string;
  title: string | null;
  /** The page's text as Markdown, its links kept. */
  text: string;
  /** There was more than fits in the conversation. */
  cut: boolean;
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
  return { url: url.toString(), ...pageText(url.toString(), body, type) };
}

/** The page's main text as Markdown: Readability's picking of it, or the whole page where it can't say. */
function pageText(url: string, html: string, type: string): { title: string | null; text: string; cut: boolean } {
  if (/text\/plain/i.test(type)) {
    const text = html.replace(/\r\n?/g, "\n").trim();
    return { title: null, text: text.slice(0, MOST_PAGE_CHARS), cut: text.length > MOST_PAGE_CHARS };
  }
  const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
  turndown.remove(["script", "style", "noscript", "iframe", "svg", "form", "button", "input", "select", "textarea"] as never[]);
  // A picture is its alt words only: the model can't see it here, and the bytes would cost a fortune.
  turndown.addRule("imagesToAlt", {
    filter: "img",
    replacement: (_content, node) => {
      const alt = (node as { alt?: string }).alt?.trim();
      return alt ? ` ${alt} ` : "";
    },
  });
  let title: string | null = null;
  let content = html;
  try {
    const { document } = parseHTML(html);
    const base = document.createElement("base");
    base.setAttribute("href", url);
    document.head?.appendChild(base);
    const parsed = new Readability(document as never).parse();
    if (parsed?.content) {
      title = typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim().slice(0, 200) : null;
      content = String(parsed.content);
    } else {
      title = document.querySelector("title")?.textContent?.trim().slice(0, 200) || null;
    }
  } catch {
    // Readability gives up on some pages: the whole page, as it is, is better than nothing.
  }
  let text = turndown.turndown(content).replace(/\n{3,}/g, "\n\n").trim();
  if (!text) {
    try {
      const { document } = parseHTML(html);
      text = (document.documentElement?.textContent ?? "").replace(/\s+/g, " ").trim();
    } catch {
      text = "";
    }
  }
  return { title, text: text.slice(0, MOST_PAGE_CHARS), cut: text.length > MOST_PAGE_CHARS };
}
