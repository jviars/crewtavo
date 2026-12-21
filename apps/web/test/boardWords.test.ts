/**
 * @vitest-environment jsdom
 *
 * The words double-clicked on a board frame are one run of text, counted as the server counts them
 * (apps/api/test/boardHtml.test.ts uses the same section), so a word edit changes only that run.
 */
import { describe, expect, it } from "vitest";
import { wordsIn, textAt } from "../src/features/assistant/boardWords";

const SERVICES = `<section id="services"><h2>Mowing</h2><p>Weekly <b>mowing</b> and edging</p><p>Weekly</p><style>p{}</style></section>`;

function section() {
  document.body.innerHTML = SERVICES;
  return document.getElementById("services")!;
}

const runReading = (root: Element, text: string, which = 0) => {
  const runs: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if ((walker.currentNode as Text).data.trim() === text) runs.push(walker.currentNode as Text);
  return runs[which]!;
};

describe("the words double-clicked on a frame", () => {
  it("are the run under the pointer, and which of the same words it is", () => {
    const root = section();
    expect(wordsIn(root, runReading(root, "and edging"))).toEqual({ text: "and edging", nth: 0 });
    expect(wordsIn(root, runReading(root, "Weekly", 1))).toEqual({ text: "Weekly", nth: 1 });
    expect(wordsIn(root, runReading(root, "mowing"))).toEqual({ text: "mowing", nth: 0 });
  });

  it("aren't a style's text or something outside the element", () => {
    const root = section();
    const style = root.querySelector("style")!.firstChild as Text;
    expect(wordsIn(root, style)).toBeNull();
    const outside = document.createTextNode("Weekly");
    document.body.appendChild(outside);
    expect(wordsIn(root, outside)).toBeNull();
  });

  it("fall back to the element's own words when the browser can't say which run is under the pointer", () => {
    const root = section();
    const paragraph = root.querySelectorAll("p")[0]!;
    expect(textAt(document, 0, 0, paragraph)?.data).toBe("Weekly ");
    expect(textAt(document, 0, 0, root)).toBeNull();
  });
});
