import { describe, expect, it } from "vitest";
import { surviveTranslation } from "../src/lib/translated";

/** As much of a DOM node as React's three calls need, throwing where a browser throws NotFoundError. */
class El {
  parentNode: El | null = null;
  kids: El[] = [];
  constructor(readonly name: string) {}

  appendChild(node: El): El {
    node.parentNode?.kids.splice(node.parentNode.kids.indexOf(node), 1);
    node.parentNode = this;
    this.kids.push(node);
    return node;
  }

  removeChild(child: El): El {
    const i = this.kids.indexOf(child);
    if (i < 0) throw new Error("NotFoundError: The node to be removed is not a child of this node.");
    this.kids.splice(i, 1);
    child.parentNode = null;
    return child;
  }

  insertBefore(node: El, before: El | null): El {
    if (!before) return this.appendChild(node);
    if (!this.kids.includes(before)) throw new Error("NotFoundError: The node before which the new node is to be inserted is not a child of this node.");
    node.parentNode?.kids.splice(node.parentNode.kids.indexOf(node), 1);
    node.parentNode = this;
    this.kids.splice(this.kids.indexOf(before), 0, node);
    return node;
  }

  get names(): string[] {
    return this.kids.map((k) => k.name);
  }
}

/** A class of its own each time, so one test's guard isn't under the next one's. */
function page(guarded = true) {
  class Guarded extends El {}
  Guarded.prototype.appendChild = El.prototype.appendChild;
  Guarded.prototype.removeChild = El.prototype.removeChild;
  Guarded.prototype.insertBefore = El.prototype.insertBefore;
  if (guarded) surviveTranslation(Guarded.prototype as unknown as Node);
  const el = (name: string) => new Guarded(name);
  // A button with its label, as React made it.
  const button = el("button");
  const label = button.appendChild(el("Send invoice"));
  return { el, button, label };
}

/** What Chrome's and Edge's Translate do: the text leaves the page, <font> elements take its place. */
function translate(parent: El, text: El, el: (name: string) => El) {
  const font = el("font");
  parent.insertBefore(font, text);
  parent.removeChild(text);
  return font;
}

describe("a page the browser is translating", () => {
  it("breaks React's next change without the guard, the way Sentry saw it", () => {
    const { el, button, label } = page(false);
    translate(button, label, el);
    expect(() => button.insertBefore(el("spinner"), label)).toThrow(/NotFoundError/);
    expect(() => button.removeChild(label)).toThrow(/NotFoundError/);
  });

  it("lets a button turn busy: the spinner goes in though the label it went before has left", () => {
    const { el, button, label } = page();
    translate(button, label, el);
    const spinner = el("spinner");
    expect(button.insertBefore(spinner, label)).toBe(spinner);
    expect(button.names).toEqual(["font", "spinner"]);
    // And comes out again as usual once the work is done.
    button.removeChild(spinner);
    expect(button.names).toEqual(["font"]);
  });

  it("lets text that has left be removed", () => {
    const { el, button, label } = page();
    translate(button, label, el);
    expect(button.removeChild(label)).toBe(label);
    expect(button.names).toEqual(["font"]);
  });

  it("goes by the wrapper when a translator wraps the text rather than replacing it", () => {
    const { el, button, label } = page();
    const after = button.appendChild(el("after"));
    const font = button.insertBefore(el("font"), label);
    font.appendChild(label);
    expect(button.names).toEqual(["font", "after"]);

    // New content lands where the text is now, in front of its wrapper.
    button.insertBefore(el("spinner"), label);
    expect(button.names).toEqual(["spinner", "font", "after"]);
    // Removing the text takes it out of the wrapper, so it's no longer on the page.
    button.removeChild(label);
    expect(font.kids).toEqual([]);
    expect(label.parentNode).toBeNull();
    expect(after.parentNode).toBe(button);
  });
});

describe("a page nobody translates", () => {
  it("inserts and removes exactly as before", () => {
    const { el, button, label } = page();
    const spinner = button.insertBefore(el("spinner"), label);
    expect(button.names).toEqual(["spinner", "Send invoice"]);
    button.insertBefore(el("hint"), null);
    expect(button.names).toEqual(["spinner", "Send invoice", "hint"]);
    button.removeChild(spinner);
    button.removeChild(label);
    expect(button.names).toEqual(["hint"]);
  });

  it("does nothing where there's no DOM", () => {
    expect(() => surviveTranslation(undefined)).not.toThrow();
  });
});
