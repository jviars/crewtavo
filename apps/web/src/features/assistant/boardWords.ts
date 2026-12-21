/**
 * Which words were double-clicked on a frame: the one run of text under the pointer, and which of
 * the runs reading the same it is under its element. The server changes only that run
 * (apps/api/src/services/boardHtml.ts replaceBoardText), skipping the same elements counted here.
 */
export interface BoardWords {
  text: string;
  nth: number;
}

/** Elements whose text isn't words on the page. */
const NOT_WORDS = new Set(["style", "script", "noscript", "template", "title", "textarea"]);

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

function textRuns(node: Node, out: Text[] = []): Text[] {
  for (const child of node.childNodes) {
    if (child.nodeType === TEXT_NODE) out.push(child as Text);
    else if (child.nodeType === ELEMENT_NODE && !NOT_WORDS.has((child as Element).tagName.toLowerCase())) textRuns(child, out);
  }
  return out;
}

/** The run `node` is under `anchor`, or null when it has no words or isn't inside it. */
export function wordsIn(anchor: Element, node: Text): BoardWords | null {
  const text = node.data.trim();
  if (!text || !anchor.contains(node)) return null;
  const nth = textRuns(anchor)
    .filter((run) => run.data.trim() === text)
    .indexOf(node);
  return nth < 0 ? null : { text, nth };
}

type CaretDocument = Document & {
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node } | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

/** The run of text under a point in a frame's document, or else the first words directly in `fallback`. */
export function textAt(doc: Document, x: number, y: number, fallback: Element | null): Text | null {
  const caret = doc as CaretDocument;
  const node = caret.caretPositionFromPoint?.(x, y)?.offsetNode ?? caret.caretRangeFromPoint?.(x, y)?.startContainer ?? null;
  if (node && node.nodeType === TEXT_NODE && (node as Text).data.trim()) return node as Text;
  for (const child of fallback?.childNodes ?? []) if (child.nodeType === TEXT_NODE && (child as Text).data.trim()) return child as Text;
  return null;
}
