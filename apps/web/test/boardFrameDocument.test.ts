/**
 * @vitest-environment jsdom
 *
 * A board frame as it is drawn: the model's HTML cleaned with DOMPurify in a real DOM, inside a
 * document whose first element is the content policy. Each attack below once reached the network.
 */
import { describe, expect, it, vi } from "vitest";
import { frameDocument, hydrateBoardHtml, type BoardFile } from "../src/features/assistant/boardData";

vi.mock("../src/lib/api", async (original) => ({ ...(await original<typeof import("../src/lib/api")>()), supabaseUrl: () => "https://proj.example.co" }));

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

const ATTACKS: Array<[string, string]> = [
  ["a comment that looks like a head", `<!--<head>--><html><head><style>.a{color:red}</style></head><body><p>hi</p></body></html>`],
  ["a picture before the head", `<img src="https://evil.example/early.png"><html><head></head><body>x</body></html>`],
  ["background on the body", `<html><body background="https://evil.example/body.png"><p>x</p></body></html>`],
  ["background on a table and its cells", `<table background="https://evil.example/table.png"><tr><td background="https://evil.example/td.png">x</td></tr></table>`],
  ["a url with both kinds of quote", `<div style="background:url(&quot;https://evil.example/a'b&quot;)">x</div><style>.x{background:url("https://evil.example/a'b")}</style>`],
  ["image-set", `<div style="background-image:image-set(&quot;https://evil.example/set.png&quot; 1x)">x</div><style>.y{background-image:-webkit-image-set("https://evil.example/set2.png" 1x)}</style>`],
  ["a CSS escape", `<div style="background:u\\72l(https://evil.example/esc.png)">x</div><style>.z{background:\\75rl(https://evil.example/esc2.png)}</style>`],
  ["an import", `<style>@import "https://evil.example/x.css"; @IMPORT url(https://evil.example/y.css);</style>`],
  ["a backslash address", `<a href="\\\\evil.example/page">x</a><img src="/\\evil.example/p.png">`],
  ["a noscript picture", `<noscript><img src="https://evil.example/noscript.png"></noscript>`],
  ["a declarative shadow root", `<div><template shadowrootmode="open"><img src="https://evil.example/shadow.png"></template></div>`],
  ["an SVG animation that sets an address", `<svg><image href="#ok"><set attributeName="href" to="https://evil.example/set.svg"/></image></svg>`],
  ["an SVG paint from outside", `<svg><rect fill="url(https://evil.example/p.svg#g)" width="9" height="9"/><feImage href="https://evil.example/fe.png"/></svg>`],
  ["a ping and a preload", `<a href="#top" ping="https://evil.example/ping">x</a><link rel="preload" as="image" imagesrcset="https://evil.example/pre.png 1x">`],
  ["a refresh", `<meta http-equiv="refresh" content="0;url=https://evil.example/go">`],
];

describe("a drawn frame can't reach the network", () => {
  it("with a project's stylesheet folded in", () => {
    const css = `@import url(https://evil.example/a.css); h1{color:#f2b705;background:url(https://evil.example/b.png)} </style><img src="https://evil.example/c.png">`;
    const sheet = { id: "s", path: "site.css", kind: "text", content: css, storage_path: null, deleted: false } as BoardFile;
    const out = frameDocument(hydrateBoardHtml('<html><head><link rel="stylesheet" href="site.css"></head><body><h1>Hi</h1></body></html>', [sheet], {}, "index.html"));
    expect(out).toContain("color:#f2b705");
    expect(out).not.toMatch(/url\(["']?https:\/\/evil|@import/i);
    expect(parse(out).querySelector("img")).toBeNull();
  });

  for (const [what, html] of ATTACKS) {
    it(`with ${what}`, () => {
      const out = frameDocument(html);
      expect(out).not.toContain("evil.example");
      const doc = parse(out);
      const first = doc.head.firstElementChild;
      expect(first?.getAttribute("http-equiv")).toBe("Content-Security-Policy");
      expect(first?.getAttribute("content")).toContain("default-src 'none'");
    });
  }

  it("puts the content policy first even when the frame tries to come before it", () => {
    const out = frameDocument(`<!--<head>--><p id="early">first</p><head><style>p{color:red}</style></head><body><h1 id="title">Hi</h1></body>`);
    expect(out.startsWith('<!doctype html><html><head><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(out).not.toContain("<!--");
  });
});

describe("a drawn frame keeps the design", () => {
  it("keeps ids, styles, body attributes, inline pictures and in-frame references", () => {
    const html = `<!doctype html><html lang="en"><head><title>Fresh cut</title><style>.hero{background:url("data:image/png;base64,iVBORw0KGgo=") center;color:#123}.q::before{content:"a;b"}</style></head><body class="page" style="margin:0"><h1 id="title">Fresh <em id="cut">cut</em></h1><div id="hero" style="background:url(#none)"><img src="data:image/png;base64,iVBORw0KGgo=" alt="Lawn"></div><svg><defs><linearGradient id="g"></linearGradient></defs><rect fill="url(#g)" width="9" height="9"/></svg><a href="pricing.html">Prices</a><a href="tel:+15555550100">Call</a></body></html>`;
    const doc = parse(frameDocument(html));
    expect(doc.documentElement.getAttribute("lang")).toBe("en");
    expect(doc.body.getAttribute("class")).toBe("page");
    expect(doc.body.getAttribute("style")).toBe("margin:0");
    expect(doc.getElementById("title")?.textContent).toBe("Fresh cut");
    expect(doc.getElementById("cut")).not.toBeNull();
    expect(doc.querySelector("style")?.textContent).toContain('url("data:image/png;base64,iVBORw0KGgo=")');
    expect(doc.querySelector("style")?.textContent).toContain('content:"a;b"');
    expect(doc.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(doc.querySelector("rect")?.getAttribute("fill")).toBe("url(#g)");
    expect(doc.querySelector('a[href="pricing.html"]')).not.toBeNull();
    expect(doc.querySelector('a[href="tel:+15555550100"]')).not.toBeNull();
  });

  it("unwraps a mocked-up form so its fields still show", () => {
    const doc = parse(frameDocument(`<form action="https://evil.example/post"><input id="name" placeholder="Name"><button formaction="https://evil.example/b">Book</button></form>`));
    expect(doc.querySelector("form")).toBeNull();
    expect(doc.getElementById("name")).not.toBeNull();
    expect(doc.querySelector("button")?.hasAttribute("formaction")).toBe(false);
  });
});

describe("a drawn frame keeps the board's own photos", () => {
  const signed = "https://proj.example.co/storage/v1/object/sign/files/co/assistant-projects/p/hero.jpg?token=abc.def";
  const lookalike = "https://proj.example.co.evil.example/storage/v1/object/sign/files/x.jpg?token=abc";

  it("draws a signed storage picture as a source, a style and a stylesheet background", () => {
    const html = `<html><head><style>.hero{background:url("${signed}") center/cover}</style></head><body><img id="hero" src="${signed}"><div id="band" style="background-image:url('${signed}')"></div></body></html>`;
    const doc = parse(frameDocument(html));
    expect(doc.getElementById("hero")?.getAttribute("src")).toBe(signed);
    expect(doc.getElementById("band")?.getAttribute("style")).toContain(signed);
    expect(doc.querySelector("style")?.textContent).toContain(signed);
    expect(doc.head.firstElementChild?.getAttribute("content")).toContain("img-src 'self' data: blob: https://proj.example.co");
  });

  it("but not one from a host that only starts like the storage host", () => {
    const html = `<html><head><style>.hero{background:url("${lookalike}")}</style></head><body><img id="hero" src="${lookalike}"><div id="band" style="background-image:url(${lookalike})"></div></body></html>`;
    const out = frameDocument(html);
    expect(out).not.toContain("evil.example");
  });

  it("keeps a website page's live slots as the places they are", () => {
    const doc = parse(frameDocument(`<main><crewtavo-services class="grid" data-limit="6"></crewtavo-services><crewtavo-quote-form id="quote" onclick="x()"></crewtavo-quote-form></main>`));
    expect(doc.querySelector("crewtavo-services")?.getAttribute("class")).toBe("grid");
    expect(doc.querySelector("crewtavo-services")?.getAttribute("data-limit")).toBe("6");
    expect(doc.getElementById("quote")?.hasAttribute("onclick")).toBe(false);
  });
});

describe("the typefaces a design names", () => {
  const html = `<html><head><style>h1{font-family:Anton,sans-serif}</style></head><body><h1>Acme</h1></body></html>`;

  it("come from Crewtavo itself, after the content policy, and nowhere else", () => {
    const out = frameDocument(html);
    expect(out).toContain(`url(${window.location.origin}/design-fonts/anton.woff2)`);
    expect(parse(out).head.firstElementChild?.getAttribute("content")).toMatch(new RegExp(`font-src[^;]*${window.location.origin}`));
    expect(frameDocument("<p>Plain</p>")).not.toContain("@font-face");
  });

  it("aren't in an email, which a mail app shows without them", () => {
    expect(frameDocument(html, "email")).not.toContain("@font-face");
    expect(frameDocument(html)).toContain("@font-face");
  });
});
