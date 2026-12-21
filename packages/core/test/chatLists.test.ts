import { describe, expect, it } from "vitest";
import { markdownToGuide } from "../src/markdown";

const html = (markdown: string) => markdownToGuide(markdown, { chat: true }).html;
const li = (words: string, inside = "") => `<li><p>${words}</p>${inside}</li>`;

describe("lists in a chat answer", () => {
  it("keeps a list set in under an item inside it, and the numbers going after it", () => {
    expect(html("1. Call both.\n2. Book a follow-up.\n   - Franklin: Dec 22\n   - Jordan: Dec 23\n3. Note how it went.")).toBe(
      `<ol>${li("Call both.")}${li("Book a follow-up.", `<ul>${li("Franklin: Dec 22")}${li("Jordan: Dec 23")}</ul>`)}${li("Note how it went.")}</ol>`,
    );
  });

  it("is one list with blank lines between its items, and an item's own second paragraph", () => {
    expect(html("1. First\n\n2. Second\n\n   More on it.\n\n3. Third\n\nAfter.")).toBe(`<ol>${li("First")}${li("Second", "<p>More on it.</p>")}${li("Third")}</ol><p>After.</p>`);
  });

  it("goes as deep as it's written and comes back out", () => {
    expect(html("- a\n  - b\n    1. c\n  - d\n- e")).toBe(`<ul>${li("a", `<ul>${li("b", `<ol>${li("c")}</ol>`)}${li("d")}</ul>`)}${li("e")}</ul>`);
  });

  it("puts the other kind of list beside the first, and carries its numbers on where they were written", () => {
    expect(html("1. One\n- loose\n2. Two")).toBe(`<ol>${li("One")}</ol><ul>${li("loose")}</ul><ol><li data-n="2"><p>Two</p></li></ol>`);
    expect(html("3. Third\n4. Fourth")).toBe('<ol><li data-n="3"><p>Third</p></li><li data-n="4"><p>Fourth</p></li></ol>');
  });

  it("ends at a heading, a table, a quote, code or plain words", () => {
    expect(html("- a\n## Next\n- b")).toBe(`<ul>${li("a")}</ul><h3>Next</h3><ul>${li("b")}</ul>`);
    expect(html("- a\n\nWords.")).toBe(`<ul>${li("a")}</ul><p>Words.</p>`);
    expect(html("- a\n> quoted")).toBe(`<ul>${li("a")}</ul><blockquote><p>quoted</p></blockquote>`);
    expect(html("- a\n```\nx\n```")).toBe(`<ul>${li("a")}</ul><pre><code>x</code></pre>`);
    expect(html("- a\n| A |\n|---|\n| 1 |")).toBe(`<ul>${li("a")}</ul><table><thead><tr><th>A</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>`);
  });

  it("draws checklists, wraps lines set in under an item, and gives the words in order", () => {
    expect(html("- [x] Done\n- [ ] Not yet")).toBe('<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><div><p>Done</p></div></li><li data-type="taskItem" data-checked="false"><div><p>Not yet</p></div></li></ul>');
    expect(html("- one\n  carries on")).toBe(`<ul>${li("one carries on")}</ul>`);
    expect(markdownToGuide("1. a\n   - b\n2. c", { chat: true }).text).toBe("a\nb\nc");
  });

  it("leaves guides and typed notes as they were", () => {
    expect(markdownToGuide("1. a\n   - b\n2. c").html).toBe(`<ol>${li("a")}</ol><ul>${li("b")}</ul><ol>${li("c")}</ol>`);
  });

  it("reads a very long or very deep list quickly", () => {
    const started = performance.now();
    html(Array.from({ length: 5_000 }, (_, i) => `${" ".repeat((i % 40) * 2)}- item ${i}`).join("\n"));
    expect(performance.now() - started).toBeLessThan(500);
  });
});
