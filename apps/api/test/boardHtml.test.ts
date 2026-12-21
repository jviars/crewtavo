import { describe, expect, it } from "vitest";
import { boardPictureRefs, replaceBoardPicture, replaceBoardText, sanitizeBoardHtml } from "../src/services/boardHtml";

const PAGE = `<!doctype html><html><head><title>x</title></head><body><main><h1 id="headline">Old <em>words</em></h1><div id="hero"><img src="crewtavo:file/11111111-1111-1111-1111-111111111111" srcset="old"></div></main></body></html>`;

describe("board HTML edits", () => {
  it("replaces the words double-clicked as text, never markup, keeping what's around them", () => {
    const next = replaceBoardText(PAGE, "#headline", "New <strong>words</strong>", { text: "Old", nth: 0 });
    expect(next).toContain('id="headline">New &lt;strong&gt;words&lt;/strong&gt; <em>words</em></h1>');
  });

  it("changes only the run of words double-clicked inside a section, never the whole section", () => {
    const services = `<!doctype html><html><head><style>p{color:red}</style></head><body><section id="services"><h2>Mowing</h2><p>Weekly <b>mowing</b> and edging</p><p>Weekly</p></section></body></html>`;
    const next = replaceBoardText(services, "#services", "Every other week", { text: "Weekly", nth: 1 });
    expect(next).toContain('<section id="services"><h2>Mowing</h2><p>Weekly <b>mowing</b> and edging</p><p>Every other week</p></section>');
    const middle = replaceBoardText(services, "#services", "and trimming", { text: "and edging", nth: 0 });
    expect(middle).toContain("<p>Weekly <b>mowing</b> and trimming</p>");
    expect(middle).toContain("<h2>Mowing</h2>");
    expect(() => replaceBoardText(services, "#services", "x", { text: "Biweekly", nth: 0 })).toThrow("aren't in the frame anymore");
    expect(() => replaceBoardText(services, "#services", "x", { text: "Weekly", nth: 2 })).toThrow("aren't in the frame anymore");
    // Without the run, a section full of markup isn't flattened into one line.
    expect(() => replaceBoardText(services, "#services", "Everything")).toThrow("Double-click the words themselves");
    expect(replaceBoardText(`<html><body><p id="price">$45</p></body></html>`, "#price", "$50")).toContain('<p id="price">$50</p>');
  });

  it("points a picture slot at a project file", () => {
    const next = replaceBoardPicture(PAGE, "#hero", "crewtavo:file/22222222-2222-2222-2222-222222222222");
    expect(next).toContain("crewtavo:file/22222222-2222-2222-2222-222222222222");
    expect(next).not.toContain("srcset");
  });

  it("refuses a spot that isn't there or isn't a picture", () => {
    expect(() => replaceBoardText(PAGE, "#missing", "x")).toThrow("isn't in the frame");
    expect(() => replaceBoardPicture(PAGE, "#headline", "crewtavo:file/22222222-2222-2222-2222-222222222222")).toThrow("picture slot");
  });


  it("locks scripts, embedded documents, refresh metadata and inline handlers out of a frame", () => {
    const dirty = `<!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://evil.example"><script>alert(1)</script></head><body><h1 id="headline" onclick="alert(1)">Hello</h1><form action="javascript:alert(1)"><input id="name"></form><iframe srcdoc="<script>alert(1)</script>"></iframe><a href="javascript:alert(1)">Go</a></body></html>`;
    const clean = sanitizeBoardHtml(dirty);
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("http-equiv");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("<iframe");
    expect(clean).not.toContain("<form");
    expect(clean).not.toContain("javascript:");
    expect(clean).toContain('id="headline"');
    expect(clean).toContain('id="name"');
  });

  it("strips outside resource references while keeping project pictures and artboard links", () => {
    const dirty = `<html><head><style>@import url("https://evil.example/x.css"); .hero { background: url('https://evil.example/pixel.png'); } .mark { background: url("crewtavo:file/11111111-1111-1111-1111-111111111111"); }</style></head><body><img src="https://evil.example/pixel.png" srcset="https://evil.example/x.png 1x"><img src="crewtavo:file/11111111-1111-1111-1111-111111111111"><a href="page-two.html">Next</a><a href="https://evil.example">Away</a><div style="background-image:url(https://evil.example/pixel.png)"></div></body></html>`;
    const clean = sanitizeBoardHtml(dirty);
    expect(clean).not.toContain("evil.example");
    expect(clean).not.toContain("srcset");
    expect(clean).toContain('src="crewtavo:file/11111111-1111-1111-1111-111111111111"');
    expect(clean).toContain('href="page-two.html"');
    expect(clean).toContain('background: url("crewtavo:file/11111111-1111-1111-1111-111111111111")');
  });

  it("keeps nothing that loads from outside, however it's written", () => {
    const attacks = [
      `<!--<head>--><html><head><style>.a{color:red}</style></head><body><!-- https://evil.example/c --><p>hi</p></body></html>`,
      `<html><body background="https://evil.example/body.png"><table background="https://evil.example/t.png"><tr><td background="https://evil.example/td.png">x</td></tr></table></body></html>`,
      `<div style="background:url(&quot;https://evil.example/a'b&quot;)">x</div><style>.x{background:url("https://evil.example/a'b")}</style>`,
      `<div style="background-image:image-set(&quot;https://evil.example/set.png&quot; 1x)">x</div><style>.y{background-image:-webkit-image-set("https://evil.example/s2.png" 1x)}</style>`,
      `<div style="background:u\\72l(https://evil.example/esc.png)">x</div><style>.z{background:\\75rl(https://evil.example/esc2.png)}</style>`,
      `<style>@import "https://evil.example/x.css"; @IMPORT url(https://evil.example/y.css);</style>`,
      `<link rel="stylesheet" href="\\\\evil.example/x.css"><link rel="stylesheet" href="/\\evil.example/y.css"><a href="\\\\evil.example">x</a>`,
      `<noscript><img src="https://evil.example/noscript.png"></noscript><div><template shadowrootmode="open"><img src="https://evil.example/shadow.png"></template></div>`,
      `<svg><image href="#ok"><set attributeName="href" to="https://evil.example/set.svg"/></image><rect fill="url(https://evil.example/p.svg#g)"/></svg>`,
      `<a href="#top" ping="https://evil.example/ping">x</a><link rel="preload" as="image" imagesrcset="https://evil.example/pre.png 1x">`,
    ];
    for (const dirty of attacks) {
      const clean = sanitizeBoardHtml(dirty);
      expect(clean, dirty).not.toContain("evil.example");
      expect(clean, dirty).not.toContain("<!--");
    }
  });

  it("keeps the design itself: ids, inline pictures, in-frame references and quoted semicolons", () => {
    const page = `<!doctype html><html><head><style>.hero{background:url("data:image/png;base64,iVBORw0KGgo=") center}.q::before{content:"a;b"}</style></head><body><h1 id="title">Fresh</h1><svg><rect fill="url(#g)"/></svg><link rel="stylesheet" href="css/site.css"></body></html>`;
    const clean = sanitizeBoardHtml(page);
    expect(clean).toContain('url("data:image/png;base64,iVBORw0KGgo=") center');
    expect(clean).toContain('content:"a;b"');
    expect(clean).toContain('id="title"');
    expect(clean).toContain('fill="url(#g)"');
    expect(clean).toContain('href="css/site.css"');
  });

  it("keeps a piece of a page a piece, not a whole page", () => {
    expect(sanitizeBoardHtml(`<header id="top"><a href="index.html">Home</a></header>`)).toBe(`<header id="top"><a href="index.html">Home</a></header>`);
  });

  it("reads the fixed file references in a frame", () => {
    expect(boardPictureRefs(PAGE)).toEqual(["crewtavo:file/11111111-1111-1111-1111-111111111111"]);
  });
});
