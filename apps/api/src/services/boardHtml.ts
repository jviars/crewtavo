/**
 * Small, exact edits inside a board frame's HTML. parse5 — not text matching — finds the element,
 * so rewriting the words never turns into markup, and a picture slot can only become a picture
 * reference Crewtavo already knows. The selectors the board keeps are element ids (#headline),
 * which name the element's place in its file.
 */
import { parse, serialize } from "parse5";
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

/** CSS with no network fetch in it: imports go, and url() keeps only project pictures, inline images and fragments. */
export function cleanBoardCss(css: string): string {
  return css
    .replace(/@import\b[^;]*;?/gi, "")
    .replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (whole, quote: string, value: string) => {
      const clean = value.trim().replace(/[\u0000-\u0020\u007f]+/g, "").toLowerCase();
      if (clean.startsWith("#") || /^crewtavo:file\/[0-9a-f-]{36}$/.test(clean) || clean.startsWith("data:image/")) return whole;
      return "none";
    });
}

function cleanStyleText(element: Element) {
  for (const child of element.childNodes as Node[]) if (child.nodeName === "#text") (child as TextNode).value = cleanBoardCss((child as TextNode).value);
}


/**
 * Lock frame HTML before it is stored. The iframe's CSP is the enforcement, but scripts, embedded
 * documents, refresh metadata and inline event handlers never belong in a design file at all: an
 * export or a later surface should not be able to carry them somewhere the CSP isn't written.
 * Forms are unwrapped rather than deleted so a mocked-up booking form still looks like one.
 */
export function sanitizeBoardHtml(html: string): string {
  const document = parse(html);
  const detach = (element: Element) => {
    const parent = element.parentNode as ParentNode | null;
    if (!parent || !("childNodes" in parent)) return;
    const children = parent.childNodes as Node[];
    const at = children.indexOf(element as Node);
    if (at >= 0) children.splice(at, 1);
  };
  for (const element of [...walk(document as Node)]) {
    const tag = element.tagName.toLowerCase();
    if (tag === "script" || tag === "iframe" || tag === "object" || tag === "embed" || tag === "base") {
      detach(element);
      continue;
    }
    if (tag === "meta" && (attr(element, "http-equiv") ?? "").toLowerCase() === "refresh") {
      detach(element);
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
    element.attrs = element.attrs.filter((attribute) => {
      const name = attribute.name.toLowerCase();
      if (name === "style") {
        attribute.value = cleanBoardCss(attribute.value);
        return true;
      }
      if (name.startsWith("on")) return false;
      if (!["src", "srcset", "href", "xlink:href", "action", "formaction", "poster"].includes(name)) return true;
      const value = attribute.value.replace(/[\u0000-\u0020\u007f]+/g, "").toLowerCase();
      if (value.startsWith("javascript:") || value.startsWith("vbscript:") || value.startsWith("//")) return false;
      if (name === "srcset") return false;
      if (value.startsWith("data:")) return tag === "img" && name === "src" && value.startsWith("data:image/");
      const fixedPicture = /^crewtavo:file\/[0-9a-f-]{36}$/.test(value);
      if (fixedPicture) return (name === "src" && ["img", "source", "video", "audio", "track", "image"].includes(tag)) || (name === "poster" && tag === "video");
      if (/^[a-z][a-z0-9+.-]*:/.test(value)) return tag === "a" && name === "href" && (value.startsWith("tel:") || value.startsWith("mailto:"));
      if (value.startsWith("#")) return true;
      // A website page may link its stylesheet project file; publishing folds that file in. The
      // board frame itself still cannot load it: its CSP allows inline styles only.
      return (tag === "a" && name === "href") || (tag === "link" && name === "href" && (attr(element, "rel") ?? "").toLowerCase() === "stylesheet");
    });
  }
  return serialize(document);
}

/** An id selector only: the board's own anchors, never a query language the person has to know. */
export function boardSelectorId(selector: string): string {
  const trimmed = selector.trim();
  if (!/^#[A-Za-z][A-Za-z0-9_-]{0,80}$/.test(trimmed)) throw new Error("Pick an element on the frame first.");
  return trimmed.slice(1);
}

function elementFor(html: string, selector: string): { document: DefaultTreeAdapterMap["document"]; element: Element } {
  const document = parse(html);
  const id = boardSelectorId(selector);
  const element = [...walk(document as Node)].find((node) => attr(node, "id") === id);
  if (!element) throw new Error("That element isn't in the frame anymore. Select it again.");
  return { document, element };
}

function textNode(parent: ParentNode, value: string): TextNode {
  return { nodeName: "#text", value, parentNode: parent as never } as TextNode;
}

/** Replace one element's words, dropping any markup inside it while keeping the element itself. */
export function replaceBoardText(html: string, selector: string, words: string): string {
  if (!words.trim() || words.length > 2000) throw new Error("Write between 1 and 2,000 characters.");
  const { document, element } = elementFor(html, selector);
  element.childNodes = [textNode(element, words)];
  return serialize(document);
}

/**
 * Point one picture slot at a project picture. The slot may be the <img> itself or an element
 * holding one; a slot with no <img> can't take a photo because its shape would be invented here.
 */
export function replaceBoardPicture(html: string, selector: string, source: string): string {
  if (!/^crewtavo:file\/[0-9a-f-]{36}$/i.test(source)) throw new Error("That isn't a picture in this project.");
  const { document, element } = elementFor(html, selector);
  const image = element.tagName.toLowerCase() === "img" ? element : [...walk(element as Node)].find((node) => node.tagName.toLowerCase() === "img");
  if (!image) throw new Error("That spot isn't a picture slot.");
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
