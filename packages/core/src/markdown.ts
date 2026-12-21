/**
 * Markdown to a guide's HTML and plain text, for guides an AI assistant writes (it writes Markdown
 * naturally). Only the small set the guide editor makes comes out: headings, paragraphs, lists,
 * checklists ("- [ ] "), quotes, callouts (GitHub's "> [!TIP]", "> [!IMPORTANT]", "> [!WARNING]"),
 * dividers, code, bold, italics, links and YouTube or Vimeo videos (a link alone on its line).
 * Everything else is escaped, so no markup in the text gets through as markup. Pages sanitise
 * again when they show it (apps/web/src/lib/html.ts).
 *
 * A note someone typed (a job's instructions for the crew) is shown through it too, as a `note`:
 * its line breaks stay where they were typed, and a video's link stays a link.
 *
 * So are the AI chat's answers, as `chat`: links to Crewtavo's own screens (/jobs/…) stay links,
 * tables ("| Crew | Free |") are tables, and a list may have lists inside its items and blank lines
 * between them without its numbers starting over.
 */
import { videoEmbed, videoIframe } from "./video";

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const SAFE_LINK = /^(?:https?:\/\/|mailto:|tel:)/i;
/** A link to one of Crewtavo's own screens: /jobs/…, not //other.site. */
const APP_LINK = /^\/(?![/\\])/;

/** GitHub's alert kinds as the editor's three callouts. */
const CALLOUT: Record<string, string> = { note: "tip", tip: "tip", important: "important", warning: "warning", caution: "warning" };

/** Bold, italics, code and links in one line of text, as HTML and as plain text. */
function inlineMarks(source: string, appLinks = false): { html: string; text: string } {
  const codes: string[] = [];
  // The placeholder below is a NUL, so none comes in with the text (an AI's answer may hold anything).
  source = source.replace(/\u0000/g, "");
  // Code first, so nothing inside it is read as Markdown.
  let html = escapeHtml(source.replace(/`([^`]+)`/g, (_, code: string) => `\u0000${codes.push(code) - 1}\u0000`));
  html = html
    // Bounded, so a line of nothing but "[" isn't read again from each one.
    .replace(/\[([^\]]{1,400})\]\(([^)\s]{1,2000})\)/g, (_whole, label: string, url: string) => {
      const href = url.replace(/&amp;/g, "&");
      return SAFE_LINK.test(href) || (appLinks && APP_LINK.test(href)) ? `<a href="${escapeHtml(href)}">${label}</a>` : label;
    })
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a?: string, b?: string) => `<strong>${a ?? b}</strong>`)
    .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)|(^|[^_\w])_([^_\s][^_]*?)_(?!\w)/g, (_, p1?: string, a?: string, p2?: string, b?: string) => `${p1 ?? p2 ?? ""}<em>${a ?? b}</em>`)
    .replace(/\u0000(\d+)\u0000/g, (_, i: string) => `<code>${escapeHtml(codes[Number(i)])}</code>`);
  const text = source
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]{1,400})\]\(([^)\s]{1,2000})\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a?: string, b?: string) => a ?? b ?? "")
    .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)|(^|[^_\w])_([^_\s][^_]*?)_(?!\w)/g, (_, p1?: string, a?: string, p2?: string, b?: string) => `${p1 ?? p2 ?? ""}${a ?? b}`);
  return { html, text };
}

/** One cell of a chat answer's table: its formatted HTML and the plain words copies and CSV use. */
export interface MarkdownTableCell {
  html: string;
  text: string;
}

/** An answer's ordinary Markdown, a fenced block, or a table, for a screen that draws the rich kinds itself. */
export type MarkdownAnswerPart =
  | { type: "html"; html: string }
  /** `open`: its closing fence hasn't come, as while it's being written. */
  | { type: "code"; language: string; code: string; open?: true }
  | { type: "table"; head: MarkdownTableCell[] | null; rows: MarkdownTableCell[][] };

const tableRow = (line: string, inline: (source: string) => { html: string; text: string }): MarkdownTableCell[] =>
  line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => inline(cell.trim()));

/** The rows a run of Markdown table lines makes; a row of dashes under the first says it's the header. */
function markdownTable(lines: string[], inline: (source: string) => { html: string; text: string }): { head: MarkdownTableCell[] | null; rows: MarkdownTableCell[][] } {
  const rows = lines.map((line) => tableRow(line, inline));
  const head = rows.length > 1 && rows[1]!.every((cell) => /^:?-{2,}:?$/.test(cell.text)) ? rows.splice(0, 2)[0]! : null;
  return { head, rows };
}

/**
 * A chat answer split where a fenced block or table begins. The pieces between them go through
 * markdownToGuide exactly as they do there, so answers read the same; the screen decides whether a
 * fenced block is code to highlight, a diagram or a chart, and gives a table its copy actions.
 */
export function markdownAnswerParts(markdown: string): MarkdownAnswerPart[] {
  const inline = (source: string) => inlineMarks(source, true);
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const parts: MarkdownAnswerPart[] = [];
  let start = 0;
  const plain = (end: number) => {
    const chunk = lines.slice(start, end).join("\n");
    if (!chunk.trim()) return;
    const html = markdownToGuide(chunk, { chat: true }).html;
    if (html) parts.push({ type: "html", html });
  };

  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s*```\s*([\w.#+-]*)/.exec(lines[i]);
    if (fence) {
      plain(i);
      const code: string[] = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      parts.push({ type: "code", language: (fence[1] ?? "").toLowerCase(), code: code.join("\n"), ...(i >= lines.length ? { open: true as const } : {}) });
      start = i + 1;
      continue;
    }
    if (/^\s*\|/.test(lines[i])) {
      plain(i);
      const tableLines: string[] = [];
      for (; i < lines.length && /^\s*\|/.test(lines[i]); i++) tableLines.push(lines[i]);
      const table = markdownTable(tableLines, inline);
      parts.push({ type: "table", ...table });
      i--;
      start = i + 1;
    }
  }
  plain(lines.length);
  return parts;
}

interface ChatList {
  tag: "ul" | "ol" | "checklist";
  indent: number;
  /** The number the list begins at, as it was written. */
  start: number;
  items: Array<{ paragraphs: string[]; lists: ChatList[] }>;
}

const LIST_LINE = /^(\s*)(?:[-*+]|(\d{1,9})[.)])\s+(.*)$/;
/** How far in a line begins, a tab counting as four spaces. */
const indentOf = (space: string) => space.replace(/\t/g, "    ").length;
/** Lists deeper than this are read as part of the one they're in. */
const DEEPEST_LIST = 6;

/**
 * The lists that begin at line `from` of a chat answer, and the line after them. An item keeps the
 * lines and lists set in under it, and blank lines between items don't end the list: only a line
 * that isn't in one does.
 */
function chatLists(lines: string[], from: number): { lists: ChatList[]; next: number } {
  const roots: ChatList[] = [];
  const open: ChatList[] = [];
  let next = from;
  let gap = false;
  for (let i = from; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) {
      gap = true;
      continue;
    }
    const found = LIST_LINE.exec(line);
    if (!found) {
      // Words set in under an item are its own, after a blank line as a paragraph of theirs; anything else ends the list.
      if (!/^\s+\S/.test(line) || (gap && indentOf(/^\s*/.exec(line)![0]) < 2) || /^\s*(?:```|\||#{1,6}\s|>)/.test(line)) break;
      const { paragraphs } = open.at(-1)!.items.at(-1)!;
      if (gap) paragraphs.push(line.trim());
      else paragraphs[paragraphs.length - 1] += ` ${line.trim()}`;
    } else {
      const indent = indentOf(found[1]!);
      const words = found[3]!;
      const tag = found[2] ? "ol" : /^\[[ xX]?\]\s/.test(words) ? "checklist" : "ul";
      while (open.length > 1 && indent < open.at(-1)!.indent) open.pop();
      let list = open.at(-1);
      if (!list || (indent >= list.indent + 2 && open.length < DEEPEST_LIST)) {
        const inside: ChatList = { tag, indent, start: Number(found[2] ?? 1), items: [] };
        (list ? list.items.at(-1)!.lists : roots).push(inside);
        open.push(inside);
        list = inside;
      } else if (list.tag !== tag) {
        // The other kind of list, as far in as the last: one beside it.
        const beside: ChatList = { tag, indent: list.indent, start: Number(found[2] ?? 1), items: [] };
        open.pop();
        (open.at(-1)?.items.at(-1)!.lists ?? roots).push(beside);
        open.push(beside);
        list = beside;
      }
      list.items.push({ paragraphs: [words], lists: [] });
    }
    gap = false;
    next = i + 1;
  }
  return { lists: roots, next };
}

/** A chat answer's list as HTML and plain words, the lists inside it included. */
function chatListHtml(list: ChatList, inline: (source: string) => { html: string; text: string }, text: string[], top = true): string {
  const items = list.items.map((item, i) => {
    const checked = /^\[[xX]\]/.test(item.paragraphs[0]!);
    const words = item.paragraphs.map((p, n) => inline(list.tag === "checklist" && !n ? p.replace(/^\[[ xX]?\]\s*/, "") : p));
    text.push(...words.map((w) => w.text));
    const body = words.map((w) => `<p>${w.html}</p>`).join("") + item.lists.map((inside) => chatListHtml(inside, inline, text, false)).join("");
    if (list.tag === "checklist") return `<li data-type="taskItem" data-checked="${checked}"><div>${body}</div></li>`;
    // A list that carries on after something between (a table, say) keeps its numbers: the page draws them (data-n).
    return `<li${list.tag === "ol" && top && list.start !== 1 ? ` data-n="${list.start + i}"` : ""}>${body}</li>`;
  });
  return list.tag === "checklist" ? `<ul data-type="taskList">${items.join("")}</ul>` : `<${list.tag}>${items.join("")}</${list.tag}>`;
}

/** A guide's body_html and body_text from Markdown. `note`: a typed note's, each line break kept and no video shown. `chat`: an AI chat answer's, with app links and tables. */
export function markdownToGuide(markdown: string, { note = false, chat = false }: { note?: boolean; chat?: boolean } = {}): { html: string; text: string } {
  const inline = (source: string) => inlineMarks(source, chat);
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const html: string[] = [];
  const text: string[] = [];
  let paragraph: string[] = [];
  let list = null as { tag: "ul" | "ol" | "checklist"; items: string[] } | null;
  let quote: string[] = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    // A YouTube or Vimeo link alone on its line is the video, as when it's pasted in the editor.
    const video = !note && paragraph.length === 1 && /^https?:\/\/\S+$/i.test(paragraph[0]) ? videoEmbed(paragraph[0]) : null;
    if (video) {
      html.push(`<p>${videoIframe(video)}</p>`);
      paragraph = [];
      return;
    }
    const p = note ? paragraph.map(inline) : [inline(paragraph.join(" "))];
    html.push(`<p>${p.map((line) => line.html).join("<br>")}</p>`);
    text.push(p.map((line) => line.text).join("\n"));
    paragraph = [];
  };
  const flushList = () => {
    if (!list) return;
    if (list.tag === "checklist") {
      // As the editor's checklists: "- [ ] Do this", "- [x] Done".
      const items = list.items.map((item) => ({ checked: /^\[[xX]\]/.test(item), ...inline(item.replace(/^\[[ xX]?\]\s*/, "")) }));
      html.push(`<ul data-type="taskList">${items.map((i) => `<li data-type="taskItem" data-checked="${i.checked}"><div><p>${i.html}</p></div></li>`).join("")}</ul>`);
      text.push(...items.map((i) => i.text));
    } else {
      const items = list.items.map(inline);
      html.push(`<${list.tag}>${items.map((i) => `<li><p>${i.html}</p></li>`).join("")}</${list.tag}>`);
      text.push(...items.map((i) => i.text));
    }
    list = null;
  };
  const flushQuote = () => {
    if (!quote.length) return;
    const alert = quote[0].match(/^\[!(\w+)\]\s*(.*)$/);
    const tone = alert && CALLOUT[alert[1].toLowerCase()];
    const q = inline((tone ? [alert![2], ...quote.slice(1)].filter(Boolean) : quote).join(" "));
    html.push(tone ? `<div data-callout="${tone}"><p>${q.html}</p></div>` : `<blockquote><p>${q.html}</p></blockquote>`);
    text.push(q.text);
    quote = [];
  };
  const flush = () => {
    flushParagraph();
    flushList();
    flushQuote();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      html.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      text.push(code.join("\n"));
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    if (chat && /^\s*\|/.test(line)) {
      flush();
      const tableLines: string[] = [];
      for (; i < lines.length && /^\s*\|/.test(lines[i]); i++) tableLines.push(lines[i]);
      i--;
      const table = markdownTable(tableLines, inline);
      const cells = (row: MarkdownTableCell[], tag: "th" | "td") => row.map((cell) => `<${tag}>${cell.html}</${tag}>`).join("");
      html.push(`<table>${table.head ? `<thead><tr>${cells(table.head, "th")}</tr></thead>` : ""}<tbody>${table.rows.map((row) => `<tr>${cells(row, "td")}</tr>`).join("")}</tbody></table>`);
      text.push(...[table.head, ...table.rows].filter((row): row is MarkdownTableCell[] => Boolean(row)).map((row) => row.map((cell) => cell.text).join("  ")));
      continue;
    }
    const heading = line.match(/^\s*(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      flush();
      // The guide's title is the page's heading, so its own headings start a level down.
      const tag = heading[1].length === 1 ? "h2" : heading[1].length === 2 ? "h3" : "h4";
      const h = inline(heading[2]);
      html.push(`<${tag}>${h.html}</${tag}>`);
      text.push(h.text);
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      html.push("<hr>");
      continue;
    }
    const quoted = line.match(/^\s*>\s?(.*)$/);
    if (quoted) {
      flushParagraph();
      flushList();
      quote.push(quoted[1]);
      continue;
    }
    if (chat && LIST_LINE.test(line)) {
      flush();
      const { lists, next } = chatLists(lines, i);
      for (const found of lists) html.push(chatListHtml(found, inline, text));
      i = next - 1;
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      flushParagraph();
      flushQuote();
      const tag = bullet ? (/^\[[ xX]?\]\s/.test(bullet[1]) ? "checklist" : "ul") : "ol";
      if (list?.tag !== tag) {
        flushList();
        list = { tag, items: [] };
      }
      list!.items.push((bullet ?? numbered)![1]);
      continue;
    }
    // A line under a list item carries on that item.
    if (list && /^\s+\S/.test(line)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    flushList();
    flushQuote();
    // In an answer, a line that is only bold words is a heading typed as one: what's under it starts its own line rather than running on from it.
    if (chat && paragraph.length === 1 && /^\*\*[^*]+\*\*:?$/.test(paragraph[0])) flushParagraph();
    paragraph.push(line.trim());
  }
  flush();
  return { html: html.join(""), text: text.join("\n").trim() };
}
