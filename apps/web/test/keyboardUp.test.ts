/**
 * The phone's keyboard (lib/keyboardFit.ts): the tab bar steps aside and Team chat fits above it only
 * while the keyboard shows, not just while a box has focus, and the app's frame is as tall as what
 * shows, so iOS has nothing to scroll and leave scrolled (iOS 27, an app on the home screen).
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class Field {}
class TextArea extends Field {}

function screen(height: number) {
  const vv = { height, scale: 1 };
  const doc = { activeElement: {} as unknown };
  vi.stubGlobal("HTMLInputElement", class extends Field {});
  vi.stubGlobal("HTMLSelectElement", class extends Field {});
  vi.stubGlobal("HTMLTextAreaElement", TextArea);
  vi.stubGlobal("HTMLElement", Field);
  vi.stubGlobal("window", { visualViewport: vv, innerHeight: height });
  vi.stubGlobal("document", doc);
  return {
    focus: () => (doc.activeElement = new TextArea()),
    blur: () => (doc.activeElement = {}),
    showing: (h: number, page = height) => {
      vv.height = h;
      (window as { innerHeight: number }).innerHeight = page;
    },
  };
}

describe("whether the keyboard is up", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it("is up while it shows, and down again once iOS puts it away with the box still focused", async () => {
    const phone = screen(873);
    const { keyboardUp } = await import("../src/lib/keyboardFit");
    expect(keyboardUp()).toBe(false);
    phone.focus();
    expect(keyboardUp()).toBe(false);
    phone.showing(426);
    expect(keyboardUp()).toBe(true);
    phone.showing(873);
    expect(keyboardUp()).toBe(false);
  });

  it("is up in an app on the home screen, which shrinks the page along with the keyboard", async () => {
    const phone = screen(873);
    const { keyboardUp } = await import("../src/lib/keyboardFit");
    expect(keyboardUp()).toBe(false);
    phone.focus();
    phone.showing(426, 426);
    expect(keyboardUp()).toBe(true);
    phone.blur();
    expect(keyboardUp()).toBe(false);
  });
});

describe("the app's frame", () => {
  it("is as tall as what shows (100dvh), not 100vh, which on the home screen takes in the status bar too", () => {
    const css = readFileSync(new URL("../src/styles/base.css", import.meta.url), "utf8");
    expect(css).toContain(".shell { min-height: 100vh; min-height: 100dvh;");
  });
});
