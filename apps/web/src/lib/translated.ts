/**
 * Keeps Crewtavo working while the browser translates the page (Chrome's and Edge's Translate, and
 * extensions that do the same). Translating takes each piece of text out of the page and puts
 * <font> elements of its own there instead. React still holds the text it put there, so the next
 * time that part of the screen changes (a button turning busy, a row going away) it asks the
 * browser to insert next to, or remove, a node that is no longer where it was. The browser throws
 * NotFoundError and the whole screen is replaced by "Something went wrong"
 * (github.com/facebook/react/issues/11538).
 *
 * With this the screen carries on: what has already left is left alone, and what's new goes as near
 * to where it was meant as can still be found. Text React changes after it was translated can stay
 * as it was until the page is reloaded. A page nobody translates behaves exactly as before.
 */

/** The three calls React makes on a parent, as Node has them. */
type Parent = Pick<Node, "removeChild" | "insertBefore" | "appendChild">;

export function surviveTranslation(proto: Parent | undefined = typeof Node === "function" ? Node.prototype : undefined): void {
  if (!proto) return;
  const { removeChild, insertBefore } = proto;

  proto.removeChild = function <T extends Node>(this: Node, child: T): T {
    if (child.parentNode === this) return removeChild.call(this, child) as T;
    // Moved into a translator's wrapper, or taken out of the page already: gone from wherever it is.
    child.parentNode?.removeChild(child);
    return child;
  };

  proto.insertBefore = function <T extends Node>(this: Node, node: T, before: Node | null): T {
    if (!before || before.parentNode === this) return insertBefore.call(this, node, before) as T;
    // Still in here, inside a wrapper: in front of the wrapper. Out of the page: last, rather than nowhere.
    let at: Node | null = before;
    while (at && at.parentNode !== this) at = at.parentNode;
    return at ? (insertBefore.call(this, node, at) as T) : this.appendChild(node);
  };
}
