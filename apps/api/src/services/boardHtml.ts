/**
 * Small, exact edits inside a board frame's HTML. parse5 — not text matching — finds the element,
 * so rewriting the words never turns into markup, and a picture slot can only become a picture
 * reference Crewtavo already knows. The selectors the board keeps are element ids (#headline),
 * which name the element's place in its file.
 */
import { BOARD_PICTURE_REF, boardAddress, boardCssValueLoads, cleanBoardCss } from "@crewtavo/core/assistantBoard";
import { msg } from "@crewtavo/core/i18n";
import { parse, parseFragment, serialize } from "parse5";

/** The one CSS cleaner, shared with the board screen (packages/core); the website's pages use it from here. */
export { cleanBoardCss };
import type { DefaultTreeAdapterMap } from "parse5";

type Node = DefaultTreeAdapterMap["node"];
type ParentNode = DefaultTreeAdapterMap["parentNode"];
type Element = DefaultTreeAdapterMap["element"];
type TextNode = DefaultTreeAdapterMap["textNode"];

const childrenOf = (node: Node): Node[] => ("childNodes" in node ? (node.childNodes as Node[]) : []);
const isElement = (node: Node): node is Element => "tagName" in node && Array.isArray((node as Element).attrs);
const attr = (element: Element, name: string) => element.attrs.find((a) => a.name === name)?.value ?? null;
const setAttr = (element: Element, name: string, value: string) => {
  const existing = element.attrs.find((a) => a.name === name);
  if (existing) existing.value = value;
  else element.attrs.push({ name, value, namespace: undefined, prefix: undefined });
};
const removeAttr = (element: Element, name: string) => {
  element.attrs = element.attrs.filter((a) => a.name !== name);
};

function* walk(node: Node): Generator<Element> {
  if (isElement(node)) yield node;
  for (const child of childrenOf(node)) yield* walk(child);
}

const isComment = (node: Node) => node.nodeName === "#comment";

function cleanStyleText(element: Element) {
  for (const child of element.childNodes as Node[]) if (child.nodeName === "#text") (child as TextNode).value = cleanBoardCss((child as TextNode).value);
}

/** Elements that run, embed, animate or redirect: never part of a design file, and removed with what's inside them. */
const REMOVED_ELEMENTS = new Set(["script", "iframe", "frame", "frameset", "object", "embed", "applet", "portal", "fencedframe", "base", "noscript", "template", "set", "animate", "animatemotion", "animatetransform", "animatecolor", "discard"]);
/** Attributes that load or send by themselves (or once clicked): never kept, whatever they name. */
const DROPPED_ATTRIBUTES = new Set(["srcset", "imagesrcset", "imagesizes", "background", "ping", "lowsrc", "dynsrc", "longdesc", "manifest", "codebase", "archive", "classid", "data", "icon", "profile", "xml:base", "srcdoc", "action", "formaction", "shadowrootmode", "attributename"]);
/** Attributes holding an address, each kept only where its address is allowed below. */
const ADDRESS_ATTRIBUTES = new Set(["src", "href", "xlink:href", "poster"]);
/** Elements a project picture (or an inline image) may be the source of. */
const PICTURE_ELEMENTS = new Set(["img", "source", "video", "audio", "track", "image", "feimage"]);

/** Whether an address attribute may stay on its element in a stored frame. */
function addressAllowed(tag: string, name: string, raw: string, rel: string | null, links = false): boolean {
  const value = boardAddress(raw);
  if (value.startsWith("javascript:") || value.startsWith("vbscript:") || value.startsWith("//")) return false;
  if (value.startsWith("#")) return true;
  if (value.startsWith("data:")) return tag === "img" && name === "src" && value.startsWith("data:image/");
  if (BOARD_PICTURE_REF.test(value)) return (PICTURE_ELEMENTS.has(tag) && name !== "poster") || (name === "poster" && tag === "video");
  // An email piece's links go to the web (its "Book now"): the email is read in a mail app,
  // never inside the board, and its send tracks each one. Every other frame keeps none.
  if (links && tag === "a" && name === "href" && /^https?:\/\/[^/]/.test(value)) return true;
  if (/^[a-z][a-z0-9+.-]*:/.test(value)) return tag === "a" && name === "href" && (value.startsWith("tel:") || value.startsWith("mailto:"));
  // A website page may link its stylesheet project file; publishing folds that file in. The
  // board frame itself still cannot load it: its policy allows inline styles only.
  return (tag === "a" && name === "href") || (tag === "link" && name === "href" && (rel ?? "").toLowerCase() === "stylesheet");
}

/** A whole page, rather than a piece of one (a header, say), so it's kept as a page. */
const isWholePage = (html: string) => /^\s*(?:<!--[\s\S]*?-->\s*)*<(?:!doctype|html|head|body)[\s>]/i.test(html);

/**
 * Lock frame HTML before it is stored. The iframe's policy is the enforcement, but scripts,
 * embedded documents, animation, refresh metadata, comments and anything that loads from an
 * outside address never belong in a design file at all: an export, a publish or an email isn't
 * drawn under that policy. Forms are unwrapped rather than deleted so a mocked-up booking form
 * still looks like one. A piece of a page stays a piece; a page stays a page. `links` keeps an
 * <a>'s web address, for a campaign's email piece.
 */
export function sanitizeBoardHtml(html: string, options: { links?: boolean } = {}): string {
  const whole = isWholePage(html);
  const document = whole ? parse(html) : parseFragment(html);
  const detach = (node: Node) => {
    const parent = (node as { parentNode?: ParentNode | null }).parentNode;
    if (!parent || !("childNodes" in parent)) return;
    const children = parent.childNodes as Node[];
    const at = children.indexOf(node);
    if (at >= 0) children.splice(at, 1);
  };
  const comments: Node[] = [];
  const findComments = (node: Node) => {
    for (const child of childrenOf(node)) {
      if (isComment(child)) comments.push(child);
      else findComments(child);
    }
  };
  findComments(document as Node);
  for (const comment of comments) detach(comment);
  for (const element of [...walk(document as Node)]) {
    const tag = element.tagName.toLowerCase();
    if (REMOVED_ELEMENTS.has(tag)) {
      detach(element as Node);
      continue;
    }
    if (tag === "meta" && (attr(element, "http-equiv") ?? "").trim().toLowerCase() === "refresh") {
      detach(element as Node);
      continue;
    }
    if (tag === "form") {
      const parent = element.parentNode as ParentNode | null;
      if (parent && "childNodes" in parent) {
        const children = parent.childNodes as Node[];
        const at = children.indexOf(element as Node);
        if (at >= 0) {
          const inside = element.childNodes as Node[];
          for (const child of inside) (child as { parentNode?: unknown }).parentNode = parent;
          children.splice(at, 1, ...inside);
          element.childNodes = [];
        }
      }
      continue;
    }
    if (tag === "style") cleanStyleText(element);
    const rel = attr(element, "rel");
    element.attrs = element.attrs.filter((attribute) => {
      const name = (attribute.prefix ? `${attribute.prefix}:${attribute.name}` : attribute.name).toLowerCase();
      if (name === "style") {
        attribute.value = cleanBoardCss(attribute.value);
        return true;
      }
      if (name.startsWith("on") || DROPPED_ATTRIBUTES.has(name) || DROPPED_ATTRIBUTES.has(attribute.name.toLowerCase())) return false;
      if (ADDRESS_ATTRIBUTES.has(name) || attribute.name.toLowerCase() === "href") return addressAllowed(tag, name === "xlink:href" ? "href" : name, attribute.value, rel, options.links === true);
      // Anything else written like CSS (fill="url(#shine)") may only point inside the frame.
      return !attribute.value.includes("(") || !boardCssValueLoads(attribute.value);
    });
  }
  return serialize(document as DefaultTreeAdapterMap["parentNode"]);
}

/**
 * HTML written into a board, website or campaign project, as it's stored: the writer's own text
 * when the sanitizer finds nothing to take out (so the model's next exact edit still matches it),
 * and the sanitized page when it does.
 */
export function lockBoardHtml(html: string): string {
  const clean = sanitizeBoardHtml(html);
  const same = serialize((isWholePage(html) ? parse(html) : parseFragment(html)) as DefaultTreeAdapterMap["parentNode"]);
  return clean === same ? html : clean;
}

/** A project path the board may draw as a frame, or a website publishes as a page. */
export const isBoardHtmlPath = (path: string) => /\.html?$/i.test(path);

/** An id selector only: the board's own anchors, never a query language the person has to know. */
export function boardSelectorId(selector: string): string {
  const trimmed = selector.trim();
  if (!/^#[A-Za-z][A-Za-z0-9_-]{0,80}$/.test(trimmed)) throw new Error(msg("Pick an element on the frame first."));
  return trimmed.slice(1);
}

function elementFor(html: string, selector: string): { document: DefaultTreeAdapterMap["document"]; element: Element } {
  const document = parse(html);
  const id = boardSelectorId(selector);
  const element = [...walk(document as Node)].find((node) => attr(node, "id") === id);
  if (!element) throw new Error(msg("That element isn't in the frame anymore. Select it again."));
  return { document, element };
}

function textNode(parent: ParentNode, value: string): TextNode {
  return { nodeName: "#text", value, parentNode: parent as never } as TextNode;
}

/** Elements whose text isn't words on the page; the board screen skips the same ones (BoardFrame.tsx wordsAt). */
const NOT_WORDS = new Set(["style", "script", "noscript", "template", "title", "textarea"]);

/** The text runs inside an element, in document order, as the board screen counts them. */
function textRuns(node: Node, out: TextNode[] = []): TextNode[] {
  for (const child of childrenOf(node)) {
    if (child.nodeName === "#text") out.push(child as TextNode);
    else if (isElement(child) && !NOT_WORDS.has(child.tagName.toLowerCase())) textRuns(child, out);
  }
  return out;
}

/** Which words were picked on the board: one run of text under the element, and which of the runs reading the same it is. */
export interface BoardWords {
  text: string;
  nth: number;
}

/**
 * Change words on a frame. With the run that was double-clicked, only that run changes: the markup
 * around it (a heading, a bold word, the rest of a section) stays. Without one, the element's words
 * are replaced only when it holds nothing but text, so a whole section never becomes one line.
 */
export function replaceBoardText(html: string, selector: string, words: string, picked?: BoardWords): string {
  if (!words.trim() || words.length > 2000) throw new Error(msg("Write between 1 and 2,000 characters."));
  const { document, element } = elementFor(html, selector);
  if (picked) {
    const want = picked.text.trim();
    const run = want ? textRuns(element).filter((node) => node.value.trim() === want)[picked.nth] : undefined;
    if (!run) throw new Error(msg("Those words aren't in the frame anymore. Select them again."));
    const lead = /^\s*/.exec(run.value)![0];
    const trail = /\s*$/.exec(run.value)![0];
    run.value = `${lead}${words.trim()}${trail}`;
    return serialize(document);
  }
  if (childrenOf(element).some(isElement)) throw new Error(msg("Double-click the words themselves to change them."));
  element.childNodes = [textNode(element, words)];
  return serialize(document);
}

/**
 * Point one picture slot at a project picture. The slot may be the <img> itself or an element
 * holding one; a slot with no <img> can't take a photo because its shape would be invented here.
 */
export function replaceBoardPicture(html: string, selector: string, source: string): string {
  if (!/^crewtavo:file\/[0-9a-f-]{36}$/i.test(source)) throw new Error(msg("That isn't a picture in this project."));
  const { document, element } = elementFor(html, selector);
  const image = element.tagName.toLowerCase() === "img" ? element : [...walk(element as Node)].find((node) => node.tagName.toLowerCase() === "img");
  if (!image) throw new Error(msg("That spot isn't a picture slot."));
  setAttr(image, "src", source);
  removeAttr(image, "srcset");
  return serialize(document);
}

/** The fixed picture references in a frame's HTML, in the order they appear. */
export function boardPictureRefs(html: string): string[] {
  const refs = new Set<string>();
  for (const match of html.matchAll(/crewtavo:file\/[0-9a-f-]{36}/gi)) refs.add(match[0].replace(/^[a-z]+:/i, "crewtavo:").toLowerCase());
  return [...refs];
}
