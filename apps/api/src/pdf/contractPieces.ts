/**
 * A contract section's body as the pieces it prints in (paragraphs, headings, rules, list items,
 * quotes and table rows), read on the server: what contractBlocks (apps/web lib/html) reads in a
 * browser, for a PDF the server makes on its own, with no page to read it first (an invoice on its
 * email, services/invoicePaper.ts). The body is a library section as the editor saved it, already
 * cleaned to what a contract may hold (sanitizeContractHtml), with its fill-ins filled and escaped.
 *
 * Read a tag at a time with no HTML parser (the server has none), as richText reads each piece's
 * words when it's drawn; a table's rows are worked out by the browser's own contractTable. Takes
 * time in step with the body's length, however its tags are (or aren't) closed and nested.
 */
import { contractTable, type ContractBlock, type ContractTableRow } from "../../../web/src/lib/html";

interface Element {
  name: string;
  /** What's in its tag after its name, for a table cell's colspan and rowspan. */
  attributes: string;
  children: Piece[];
}
/** Words as written (character references and all), or an element. */
type Piece = string | Element;

/** A tag (to its ">"), or the words up to the next tag, as richText reads them. */
const TOKENS = /<[^<>]*>|[^<]+/g;
/** Tags that hold nothing and have no end tag. */
const EMPTY = new Set(["br", "hr"]);
/** Words and their formatting, which run together into one paragraph between the blocks. */
const INLINE = new Set(["br", "strong", "b", "em", "i", "u", "s"]);
/**
 * How deep elements go: further in, a tag is passed over and its words kept where they are. A
 * contract never goes near it, and it keeps reading one from running out of stack.
 */
const MAX_DEPTH = 40;

/** `html` as its elements and words. An end tag with nothing of its name open is passed over; one that is closes everything opened inside it. */
function read(html: string): Piece[] {
  const top: Element = { name: "", attributes: "", children: [] };
  const stack: Element[] = [top];
  /** How many of each element are open, so an end tag with none open is passed over at once. */
  const open = new Map<string, number>();
  for (const token of html.match(TOKENS) ?? []) {
    const inside = stack[stack.length - 1]!;
    if (token[0] !== "<") {
      inside.children.push(token);
      continue;
    }
    const tag = /^<(\/)?([a-z][a-z0-9]*)([^>]*)/i.exec(token);
    // A comment, a doctype or a stray "<": nothing on the page.
    if (!tag) continue;
    const name = tag[2]!.toLowerCase();
    if (tag[1]) {
      if (!open.get(name)) continue;
      while (stack.length > 1) {
        const closed = stack.pop()!;
        open.set(closed.name, open.get(closed.name)! - 1);
        if (closed.name === name) break;
      }
      continue;
    }
    if (EMPTY.has(name)) {
      inside.children.push({ name, attributes: "", children: [] });
      continue;
    }
    if (stack.length > MAX_DEPTH) continue;
    const element: Element = { name, attributes: tag[3] ?? "", children: [] };
    inside.children.push(element);
    stack.push(element);
    open.set(name, (open.get(name) ?? 0) + 1);
  }
  return top.children;
}

const isElement = (piece: Piece): piece is Element => typeof piece !== "string";

/** The HTML of `pieces`, as written, but for attributes (nothing prints them). */
const html = (pieces: readonly Piece[]): string => pieces.map((p) => (isElement(p) ? outer(p) : p)).join("");
const outer = (el: Element): string => (EMPTY.has(el.name) ? `<${el.name}>` : `<${el.name}>${html(el.children)}</${el.name}>`);
const inner = (el: Element) => html(el.children).trim();

/** Whether there are words in it: more than spaces (a no-break space is a space, as in a browser). */
const hasWords = (piece: Piece): boolean => (isElement(piece) ? piece.children.some(hasWords) : /\S/.test(piece.replace(/&(nbsp|#160|#xa0);/gi, " ")));

/** Runs of words and inline formatting in `pieces`, each as one paragraph, between the blocks (contractBlocks' groupInline). */
function groupInline(pieces: readonly Piece[], each: (part: { inline: string } | { element: Element }) => void) {
  let run: Piece[] = [];
  const flush = () => {
    if (run.some(hasWords)) each({ inline: html(run).trim() });
    run = [];
  };
  for (const piece of pieces) {
    if (!isElement(piece) || INLINE.has(piece.name)) run.push(piece);
    else {
      flush();
      each({ element: piece });
    }
  }
  flush();
}

/** A table's rows, each with whether it's in the table's head: not those of a table inside one of its cells. */
function tableRows(table: Element): Array<{ tr: Element; thead: boolean }> {
  const rows: Array<{ tr: Element; thead: boolean }> = [];
  const walk = (el: Element) => {
    for (const child of el.children) {
      if (!isElement(child) || child.name === "table") continue;
      if (child.name === "tr") rows.push({ tr: child, thead: el.name === "thead" });
      else walk(child);
    }
  };
  walk(table);
  return rows;
}

/** How many columns or rows a cell spans, from 1 to 50, as a browser reads it. */
const span = (cell: Element, name: string) => Math.max(1, Math.min(50, Number(new RegExp(`\\b${name}\\s*=\\s*["']?\\s*(\\d+)`, "i").exec(cell.attributes)?.[1]) || 1));

/** A contract section's body (as saved, fill-ins filled) as the blocks it prints in: contractBlocks' pieces, read without a browser. */
export function contractPieces(body: string): ContractBlock[] {
  const blocks: ContractBlock[] = [];
  let tables = 0;
  let quotes = 0;
  groupInline(read(body), (part) => {
    if ("inline" in part) return void blocks.push({ kind: "p", html: part.inline });
    const el = part.element;
    if (el.name === "hr") return void blocks.push({ kind: "hr" });
    if (el.name === "h3" || el.name === "h4") return void (hasWords(el) && blocks.push({ kind: el.name, html: inner(el) }));
    if (el.name === "ul" || el.name === "ol") {
      let number = 0;
      for (const li of el.children) if (isElement(li) && li.name === "li" && hasWords(li)) blocks.push({ kind: "li", list: el.name, number: ++number, html: inner(li) });
      return;
    }
    if (el.name === "blockquote") {
      const quote = ++quotes;
      groupInline(el.children, (child) => blocks.push({ kind: "quote", quote, html: "inline" in child ? `<p>${child.inline}</p>` : outer(child.element) }));
      return;
    }
    if (el.name === "table") {
      const rows = tableRows(el).map(({ tr, thead }): ContractTableRow => ({
        thead,
        cells: tr.children
          .filter((c): c is Element => isElement(c) && (c.name === "td" || c.name === "th"))
          .map((c) => ({ tag: c.name === "th" ? "th" : "td", html: inner(c), colSpan: span(c, "colspan"), rowSpan: span(c, "rowspan") })),
      }));
      blocks.push(...contractTable(rows, ++tables));
      return;
    }
    // Anything else left at the top (a list item out of its list, say) prints as a paragraph.
    if (hasWords(el)) blocks.push({ kind: "p", html: inner(el) });
  });
  return blocks;
}
