/**
 * A web page's main text as Markdown, its links kept so the model can cite them: Readability picks the
 * page's own text out of its chrome, and turndown writes it out. A page is a stranger's and can be
 * written so that this takes minutes, so it runs in a process of its own that can be stopped
 * (services/files/pageProcess.ts).
 */
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";

/** The most text one page puts in the conversation: past it the rest is said to be cut off. */
export const MOST_PAGE_CHARS = 20_000;

export interface PageText {
  title: string | null;
  /** The page's text as Markdown, its links kept. */
  text: string;
  /** There was more than fits in the conversation. */
  cut: boolean;
}

/** As much of the text as fits in the conversation. */
export const fitted = (title: string | null, text: string): PageText => ({ title, text: text.slice(0, MOST_PAGE_CHARS), cut: text.length > MOST_PAGE_CHARS });

/** The page's main text as Markdown: Readability's picking of it, or the whole page where it can't say. */
export function pageText(html: string, url: string): PageText {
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
  let text = "";
  try {
    text = turndown.turndown(content).replace(/\n{3,}/g, "\n\n").trim();
  } catch {
    // Some can't be made Markdown, one made of frames for one: its bare words are.
  }
  if (!text) {
    try {
      const { document } = parseHTML(html);
      text = (document.documentElement?.textContent ?? "").replace(/\s+/g, " ").trim();
    } catch {
      text = "";
    }
  }
  return fitted(title, text);
}
