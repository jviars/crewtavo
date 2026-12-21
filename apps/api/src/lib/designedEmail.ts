/**
 * A designed campaign email (a board piece's HTML) made safe to send, at the moment it's sent. The
 * piece is stored as written: Tavo's file tools write it whole, and an office member can write a
 * campaign's html_body straight through the Data API. So whatever it carries, this is the one place
 * it's read for a client, and nothing in it may:
 *
 * - fetch anything from another address when the email is opened (a tracking pixel, a stylesheet, a
 *   background, a srcset, a font): pictures come only from this Crewtavo's frozen copies of the
 *   project's own (campaign-art) or are written inline;
 * - reach the footer: the piece's <style> rules are inlined into its own elements and every style
 *   tag is then dropped, so no selector of the piece can match the postal address or the
 *   unsubscribe link, and declarations that could lift the piece over them (fixed positions,
 *   negative margins) go too. The footer is drawn after the piece's own box, which clips it.
 * - run, embed another document, or swallow what follows it (scripts, frames, forms, raw-text
 *   elements): only ordinary email elements are kept, the rest unwrapped or dropped.
 *
 * Links are read from the parsed piece, so an address written with &amp; is the address the click
 * goes to, and the same parse is what the tracked links are counted from.
 */
import juice from "juice";
import { parse, serialize } from "parse5";
import type { DefaultTreeAdapterMap } from "parse5";

type Node = DefaultTreeAdapterMap["node"];
type ParentNode = DefaultTreeAdapterMap["parentNode"];
type Element = DefaultTreeAdapterMap["element"];
type Document = DefaultTreeAdapterMap["document"];

const isElement = (node: Node): node is Element => "tagName" in node && Array.isArray((node as Element).attrs);
const childrenOf = (node: Node): Node[] => ("childNodes" in node ? (node.childNodes as Node[]) : []);
const attr = (element: Element, name: string) => element.attrs.find((a) => a.name === name)?.value ?? null;

function* walk(node: Node): Generator<Node> {
  yield node;
  for (const child of [...childrenOf(node)]) yield* walk(child);
}

/** Inline styles the way mail apps need them, and no <style> left over: media queries and fonts included, since a rule left in a style tag can reach the footer. */
const JUICE = {
  applyStyleTags: true,
  removeStyleTags: true,
  preserveMediaQueries: false,
  preserveFontFaces: false,
  preserveImportant: true,
  applyWidthAttributes: true,
  applyHeightAttributes: true,
  applyAttributesTableElements: true,
  xmlMode: false,
};

/** Elements dropped with everything inside them: they run, fetch, embed, or turn what follows into their own text. */
const DROPPED = new Set([
  "script", "style", "link", "meta", "base", "title", "noscript", "noembed", "noframes", "template",
  "iframe", "frame", "frameset", "object", "embed", "applet", "param", "portal",
  "svg", "math", "canvas", "video", "audio", "source", "track",
  "plaintext", "xmp", "listing", "textarea", "select", "option", "optgroup", "datalist", "input", "map", "area",
]);

/** Ordinary email elements, kept with their allowed attributes. Anything else is unwrapped: its words stay, the element goes. */
const KEPT = new Set([
  "html", "head", "body", "a", "abbr", "address", "article", "aside", "b", "bdi", "bdo", "big", "blockquote", "br",
  "caption", "center", "cite", "code", "col", "colgroup", "dd", "del", "details", "dfn", "div", "dl", "dt", "em",
  "figcaption", "figure", "font", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "i", "img", "ins",
  "kbd", "li", "main", "mark", "nav", "ol", "p", "pre", "q", "s", "samp", "section", "small", "span", "strike",
  "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "time", "tr", "tt", "u", "ul",
  "var", "wbr",
]);

/** Attributes that only describe: none of them fetches, links or runs anything. */
const PLAIN_ATTRIBUTES = new Set([
  "id", "class", "title", "lang", "dir", "role", "width", "height", "align", "valign", "bgcolor", "color", "border",
  "cellpadding", "cellspacing", "colspan", "rowspan", "alt", "face", "size", "nowrap", "start", "type", "span",
  "scope", "headers", "abbr", "datetime", "reversed", "value", "target", "rel", "name",
]);
const BACKGROUND_TAGS = new Set(["body", "table", "thead", "tbody", "tfoot", "tr", "td", "th"]);

const PROJECT_PICTURE = /^crewtavo:file\/[0-9a-f-]{36}$/i;
const INLINE_PICTURE = /^data:image\/(png|jpe?g|gif|webp)[;,]/i;
/** CSS functions that can fetch a bare string, with no url() around it. */
const FETCHING_FUNCTIONS = /(?:^|[^a-z0-9-])(?:-webkit-|-moz-)?(?:image-set|image|cross-fade|element|paint|expression|src)\s*\(/i;

const compact = (value: string) => value.replace(/[\u0000-\u0020\u007f]+/g, "");

/** Where a picture may be read from: inline, or this Crewtavo's frozen copy of the project's own picture. */
export interface PictureRules {
  /** Address prefixes the frozen copies live under (campaign-art). */
  bases?: readonly string[];
  /** Whether a project picture reference (crewtavo:file/…) counts as the project's own: yes when checking the piece on the board, no in the email itself. */
  projectRefs?: boolean;
}

function pictureAllowed(value: string, rules: PictureRules): boolean {
  const clean = compact(value);
  if (INLINE_PICTURE.test(clean)) return true;
  if (rules.projectRefs && PROJECT_PICTURE.test(clean)) return true;
  return (rules.bases ?? []).some((base) => base.length > 12 && clean.startsWith(base));
}

/** A style text's declarations, split where a ; isn't inside quotes or brackets (a data: picture has one). */
function declarations(css: string): string[] {
  const out: string[] = [];
  let quote: string | null = null;
  let depth = 0;
  let start = 0;
  for (let index = 0; index < css.length; index++) {
    const char = css[index]!;
    if (quote) {
      if (char === "\\") index++;
      else if (char === quote) quote = null;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth++;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (char === ";" && depth === 0) {
      out.push(css.slice(start, index));
      start = index + 1;
    }
  }
  out.push(css.slice(start));
  return out.map((d) => d.trim()).filter(Boolean);
}

/** The addresses every url(…) in a style text points at, quotes taken off. */
function cssUrls(css: string): string[] {
  return [...css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)].map((match) => (match[1] ?? match[2] ?? match[3] ?? "").trim());
}

/**
 * One element's inline style with everything that could fetch, or lift the piece over the footer,
 * taken out. Escapes and comments go first, since either can hide a url( from a reader. Left as
 * written when nothing needed taking out.
 */
export function cleanEmailCss(css: string, rules: PictureRules, outside: string[] = []): string {
  const kept: string[] = [];
  let changed = false;
  for (const declaration of declarations(css.replace(/\/\*[\s\S]*?\*\//g, " "))) {
    const colon = declaration.indexOf(":");
    const property = colon > 0 ? declaration.slice(0, colon).trim().toLowerCase() : "";
    const value = colon > 0 ? declaration.slice(colon + 1).trim() : "";
    let keep = Boolean(property && value);
    if (keep && declaration.includes("\\")) {
      outside.push(declaration);
      keep = false;
    }
    if (keep && FETCHING_FUNCTIONS.test(value)) {
      outside.push(declaration);
      keep = false;
    }
    let written = declaration;
    if (keep && /url\(/i.test(value)) {
      // An outside picture becomes none, so a background's colour in the same declaration stays.
      const swapped = value.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi, (whole, double?: string, single?: string, bare?: string) => {
        const url = (double ?? single ?? bare ?? "").trim();
        if (pictureAllowed(url, rules)) return whole;
        outside.push(url);
        return "none";
      });
      if (swapped !== value) {
        written = `${declaration.slice(0, colon).trim()}: ${swapped}`;
        changed = true;
      }
    }
    if (keep && (property === "behavior" || property === "-moz-binding")) keep = false;
    if (keep && property === "position" && !/^(static|relative)\b/i.test(value)) keep = false;
    if (keep && property.startsWith("margin") && /(^|[\s,(])-\s*[\d.]/.test(value)) keep = false;
    if (keep) kept.push(written);
    else changed = true;
  }
  return changed ? kept.join("; ") : css;
}

function unwrap(element: Element) {
  const parent = element.parentNode as ParentNode | null;
  if (!parent || !("childNodes" in parent)) return;
  const siblings = parent.childNodes as Node[];
  const at = siblings.indexOf(element as Node);
  if (at < 0) return;
  const inside = element.childNodes as Node[];
  for (const child of inside) (child as { parentNode?: unknown }).parentNode = parent;
  siblings.splice(at, 1, ...inside);
  element.childNodes = [];
}

function detach(node: Node) {
  const parent = (node as { parentNode?: ParentNode | null }).parentNode;
  if (!parent || !("childNodes" in parent)) return;
  const siblings = parent.childNodes as Node[];
  const at = siblings.indexOf(node);
  if (at >= 0) siblings.splice(at, 1);
}

/** A link a client can follow from an email: the web, mail, a phone number, or a place in the email itself. */
function linkKind(href: string): "web" | "kept" | null {
  const clean = compact(href).toLowerCase();
  if (/^https?:\/\/[^/]/.test(clean)) return "web";
  if (clean.startsWith("mailto:") || clean.startsWith("tel:") || clean.startsWith("#")) return "kept";
  return null;
}

/**
 * The parsed piece cleaned in place: only ordinary email elements and describing attributes, no
 * fetch from anywhere but `rules`, links kept only to the web, mail and phones. Returns what was
 * taken out that would have fetched from elsewhere, and the piece's web links in order.
 */
function cleanTree(document: Document, rules: PictureRules): { outside: string[]; anchors: Element[] } {
  const outside: string[] = [];
  const anchors: Element[] = [];
  for (const node of [...walk(document as Node)]) {
    if (node.nodeName === "#comment") {
      detach(node);
      continue;
    }
    if (!isElement(node)) continue;
    const tag = node.tagName.toLowerCase();
    if (DROPPED.has(tag)) {
      for (const name of ["src", "href", "srcset", "data", "poster"]) {
        const value = attr(node, name);
        if (value) outside.push(value);
      }
      detach(node);
      continue;
    }
    if (!KEPT.has(tag)) {
      unwrap(node);
      continue;
    }
    node.attrs = node.attrs.filter((attribute) => {
      const name = attribute.name.toLowerCase();
      if (attribute.namespace) return false;
      if (name === "style") {
        attribute.value = cleanEmailCss(attribute.value, rules, outside);
        return Boolean(attribute.value.trim());
      }
      if (name === "href") {
        if (tag !== "a") return false;
        const kind = linkKind(attribute.value);
        if (kind === "web") anchors.push(node);
        return kind !== null;
      }
      if (name === "src" || name === "background") {
        if (name === "src" ? tag !== "img" : !BACKGROUND_TAGS.has(tag)) return false;
        if (pictureAllowed(attribute.value, rules)) return true;
        outside.push(attribute.value);
        return false;
      }
      if (name === "srcset") outside.push(attribute.value);
      return PLAIN_ATTRIBUTES.has(name) || name.startsWith("aria-");
    });
    // A picture with nothing it may draw is no picture: left, it shows as broken.
    if (tag === "img" && !attr(node, "src")) detach(node);
  }
  return { outside, anchors };
}

/**
 * What a piece would fetch from another address when opened, as the board stores it: the
 * campaign's check, and why a send is refused. Project pictures (crewtavo:file) are the piece's
 * own: they're copied for sending. Read from the parsed piece with its <style> rules, so a
 * background in a rule counts as much as one written on the element.
 */
export function outsideFetches(html: string): string[] {
  const document = parse(html);
  const rules: PictureRules = { projectRefs: true };
  const outside: string[] = [];
  for (const node of walk(document as Node)) {
    if (!isElement(node) || node.tagName.toLowerCase() !== "style") continue;
    const text = childrenOf(node).map((child) => (child as { value?: string }).value ?? "").join("").replace(/\/\*[\s\S]*?\*\//g, " ");
    if (/@import/i.test(text)) outside.push("@import");
    for (const url of cssUrls(text)) if (!pictureAllowed(url, rules)) outside.push(url);
    for (const match of text.matchAll(/(?:image-set|image|cross-fade|src)\s*\(([^)]*)\)/gi)) if (/["']\s*(https?:)?\/\//i.test(match[1] ?? "")) outside.push(match[0]);
  }
  outside.push(...cleanTree(document, rules).outside.filter((value) => /^\s*(https?:)?\/\/|^\s*[a-z][a-z0-9+.-]*:/i.test(value) || value.includes("\\") || value.includes("(")));
  return [...new Set(outside)];
}

const LINK_LIMIT = 30;

export interface PreparedEmail {
  /** The piece's web links, decoded and in order of first use (at most 30): what its tracked links may go to. */
  links: string[];
  /** The piece's content for the email's own document: its body's children, cleaned, with each web link sent through `href`. */
  content: (href: (url: string) => string) => string;
}

/**
 * The piece ready to be put in an email: styles inlined, then cleaned of everything an email
 * mustn't carry (see the top of this file). `rules.bases` are where its frozen pictures live.
 */
export function prepareDesignedEmail(html: string, rules: PictureRules): PreparedEmail {
  let inlined = html;
  try {
    inlined = juice(html, JUICE);
  } catch {
    // CSS juice can't read: the piece goes with its own inline styles only (its style tags are dropped below).
  }
  const document = parse(inlined);
  const { anchors } = cleanTree(document, { bases: rules.bases ?? [], projectRefs: false });
  const original = new Map(anchors.map((anchor) => [anchor, attr(anchor, "href")!.trim()]));
  const links: string[] = [];
  for (const url of original.values()) {
    if (!links.includes(url)) links.push(url);
    if (links.length >= LINK_LIMIT) break;
  }
  return {
    links,
    content: (href) => {
      for (const [anchor, url] of original) {
        const at = anchor.attrs.find((a) => a.name === "href");
        if (at) at.value = href(url);
      }
      const body = [...walk(document as Node)].find((node): node is Element => isElement(node) && node.tagName.toLowerCase() === "body");
      if (!body) return "";
      const inner = serialize(body).trim();
      const style = attr(body, "style");
      return style ? `<div style="${style.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}">${inner}</div>` : inner;
    },
  };
}
