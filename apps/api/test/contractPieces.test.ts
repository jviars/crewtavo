/**
 * A contract section read into the pieces it prints in on the server (pdf/contractPieces.ts), for a
 * PDF no page reads first: the same blocks a browser's contractBlocks (apps/web lib/html) gives for
 * the same section, as the editor saves it. Each expectation here is what Chromium's contractBlocks
 * gave for it.
 */
import { describe, expect, it } from "vitest";
import { contractPieces } from "../src/pdf/contractPieces";

describe("a contract section read on the server", () => {
  it("reads headings, paragraphs, formatting, lists and rules into their own blocks", () => {
    expect(contractPieces("<h3>When payment is due</h3><p>Pay within <strong>15 days</strong> of the <em>invoice</em> date.</p><p>We accept:</p><ul><li>Cards</li><li>Checks</li></ul><hr><h4>Small <u>head</u></h4>")).toEqual([
      { kind: "h3", html: "When payment is due" },
      { kind: "p", html: "Pay within <strong>15 days</strong> of the <em>invoice</em> date." },
      { kind: "p", html: "We accept:" },
      { kind: "li", list: "ul", number: 1, html: "Cards" },
      { kind: "li", list: "ul", number: 2, html: "Checks" },
      { kind: "hr" },
      { kind: "h4", html: "Small <u>head</u>" },
    ]);
  });

  it("numbers a list's items with words, and keeps what's inside an item whole", () => {
    expect(contractPieces("<ol><li>One</li><li><p>Two</p><ul><li>nested</li></ul></li><li>&nbsp;</li><li>Four &amp; more</li></ol>")).toEqual([
      { kind: "li", list: "ol", number: 1, html: "One" },
      { kind: "li", list: "ol", number: 2, html: "<p>Two</p><ul><li>nested</li></ul>" },
      { kind: "li", list: "ol", number: 3, html: "Four &amp; more" },
    ]);
  });

  it("makes words outside any paragraph a paragraph, and leaves out empty ones", () => {
    expect(contractPieces("Words before <strong>any</strong> paragraph<p>Then one</p>and after<br>a break<p>&nbsp;</p><p></p><h4></h4>")).toEqual([
      { kind: "p", html: "Words before <strong>any</strong> paragraph" },
      { kind: "p", html: "Then one" },
      { kind: "p", html: "and after<br>a break" },
    ]);
  });

  it("reads each quote's paragraphs and lists, telling quotes apart", () => {
    expect(contractPieces("<blockquote><p>Quoted one</p>loose words<ul><li>in a quote</li></ul></blockquote><blockquote><p>Second</p></blockquote>")).toEqual([
      { kind: "quote", quote: 1, html: "<p>Quoted one</p>" },
      { kind: "quote", quote: 1, html: "<p>loose words</p>" },
      { kind: "quote", quote: 1, html: "<ul><li>in a quote</li></ul>" },
      { kind: "quote", quote: 2, html: "<p>Second</p>" },
    ]);
  });

  it("reads a table's rows, with its head, the cells that span, and none of a table inside a cell", () => {
    const table =
      '<table><thead><tr><th colspan="2">Head</th></tr></thead><tbody><tr><td rowspan="2">A</td><td>B</td></tr><tr><td>C</td></tr>' +
      '<tr><td>D<table><tbody><tr><td>inner</td></tr></tbody></table></td><td colspan="3">E</td></tr></tbody></table><p>after</p>';
    expect(contractPieces(table)).toEqual([
      { kind: "row", table: 1, head: true, columns: 4, cells: [{ tag: "th", html: "Head", colSpan: 2 }] },
      { kind: "row", table: 1, head: false, columns: 4, cells: [{ tag: "td", html: "A", colSpan: 1 }, { tag: "td", html: "B", colSpan: 1 }] },
      { kind: "row", table: 1, head: false, columns: 4, cells: [{ tag: "td", html: "", colSpan: 1 }, { tag: "td", html: "C", colSpan: 1 }] },
      { kind: "row", table: 1, head: false, columns: 4, cells: [{ tag: "td", html: "D<table><tbody><tr><td>inner</td></tr></tbody></table>", colSpan: 1 }, { tag: "td", html: "E", colSpan: 3 }] },
      { kind: "p", html: "after" },
    ]);
  });

  it("takes time in step with what it's sent, and goes only so deep, however its tags are left open", () => {
    const sent = [
      "<a".repeat(100_000),
      "<b>".repeat(30_000) + "x" + "</i>".repeat(30_000),
      "<blockquote><ul><li>".repeat(20_000) + "x",
      "<table><tr><td>".repeat(20_000) + "x" + "</td></tr></table>".repeat(20_000),
      "<p>a</p>".repeat(50_000),
    ];
    for (const html of sent) {
      const started = performance.now();
      contractPieces(html);
      expect(performance.now() - started, html.slice(0, 12)).toBeLessThan(1000);
    }
    expect(contractPieces("<b>".repeat(5_000) + "deep")).toEqual([{ kind: "p", html: "<b>".repeat(40) + "deep" + "</b>".repeat(40) }]);
  });
});
