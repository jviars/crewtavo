/**
 * The numbered citations in a web answer (features/assistant/RichAnswer.tsx citeHtml, citationOrder):
 * the numbers follow the order the pages are first linked in the words, the sup after a link points
 * to the same page, and a page the words never link still shows among the chips, after the cited ones.
 */
import { citationOrder } from "@crewtavo/core/assistantChat";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/html", () => ({
  // As the page's own does: a sup isn't among the tags it keeps.
  sanitizeHtml: (html: string) => html.replace(/<\/?sup[^>]*>/g, ""),
  escapeHtml: (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;"),
  isAppPath: (href: string) => href.startsWith("/"),
}));

const { default: RichAnswer, citeHtml } = await import("../src/features/assistant/RichAnswer");

const copper = { url: "https://news.example.com/copper", title: "Copper prices today", host: "news.example.com" };
const lumber = { url: "https://trade.example.com/lumber", title: "Lumber outlook", host: "trade.example.com" };
const silent = { url: "https://quiet.example.com/x", title: null, host: "quiet.example.com" };

describe("the order the chips are numbered in", () => {
  it("follows the pages' first links in the words, the unlinked after", () => {
    const text = "Copper is up ([prices](https://news.example.com/copper)) and lumber is flat ([outlook](https://trade.example.com/lumber)).";
    // The rows' own order (lumber first) doesn't count: the words do.
    expect(citationOrder(text, [lumber, copper, silent])).toEqual([copper, lumber, silent]);
  });

  it("with nothing linked, the rows' own order stands", () => {
    expect(citationOrder("No links here.", [lumber, copper])).toEqual([lumber, copper]);
  });
});

describe("the citation after a link", () => {
  it("carries the page's number and its link, once for one link", () => {
    const html = citeHtml('<p>Copper is up (<a href="https://news.example.com/copper">prices</a>).</p>', [copper, lumber]);
    expect(html).toContain('</a><sup class="cite"><a href="https://news.example.com/copper" target="_blank" rel="noreferrer noopener" aria-label="Source 1">1</a></sup>');
  });

  it("numbers by the first link in the words, not the rows' order", () => {
    // As the answer does it: the markdown's first-linked page is numbered 1, and the rendered HTML's sups agree.
    const text = "[lumber](https://trade.example.com/lumber) and [copper](https://news.example.com/copper)";
    const ordered = citationOrder(text, [copper, lumber]);
    expect(ordered[0]).toEqual(lumber);
    const html = citeHtml('<p><a href="https://trade.example.com/lumber">lumber</a> and <a href="https://news.example.com/copper">copper</a></p>', ordered);
    expect(html.indexOf('aria-label="Source 1"')).toBeLessThan(html.indexOf('aria-label="Source 2"'));
    expect(html).toContain('<a href="https://trade.example.com/lumber" target="_blank" rel="noreferrer noopener" aria-label="Source 1">1</a>');
  });

  it("a link that is no source gets nothing, and neither does one already marked", () => {
    const html = citeHtml('<p><a href="/jobs/1">a job</a> and <a href="https://news.example.com/copper">copper</a></p>', [copper]);
    expect(html.match(/sup class="cite"/g)?.length).toBe(1);
    expect(html).not.toContain('aria-label="Source 2"');
  });
});

describe("in the answer as a whole", () => {
  const render = (text: string, sources: never[] | typeof copper[] = []) =>
    renderToStaticMarkup(createElement(MemoryRouter, null, createElement(RichAnswer, { text, sources })));

  it("the citations show in the words where the pages are linked", () => {
    const html = render("Copper is up 4% ([Copper prices today](https://news.example.com/copper)), lumber flat.", [copper]);
    expect(html).toContain('<sup class="cite"><a href="https://news.example.com/copper" target="_blank" rel="noreferrer noopener" aria-label="Source 1">1</a></sup>');
    // The link itself still reads as the page's name.
    expect(html).toContain('>Copper prices today</a>');
  });

  it("no sources, no citations: the answer is as it was", () => {
    const html = render("Copper is up ([prices](https://news.example.com/copper)).", []);
    expect(html).not.toContain("cite");
  });
});
