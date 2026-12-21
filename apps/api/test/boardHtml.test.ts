import { describe, expect, it } from "vitest";
import { boardPictureRefs, replaceBoardPicture, replaceBoardText, sanitizeBoardHtml } from "../src/services/boardHtml";

const PAGE = `<!doctype html><html><head><title>x</title></head><body><main><h1 id="headline">Old <em>words</em></h1><div id="hero"><img src="crewtavo:file/11111111-1111-1111-1111-111111111111" srcset="old"></div></main></body></html>`;

describe("board HTML edits", () => {
  it("replaces an element's words as text, never markup", () => {
    const next = replaceBoardText(PAGE, "#headline", "New <strong>words</strong>");
    expect(next).toContain('id="headline">New &lt;strong&gt;words&lt;/strong&gt;</h1>');
    expect(next).not.toContain("<em>words</em>");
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

  it("reads the fixed file references in a frame", () => {
    expect(boardPictureRefs(PAGE)).toEqual(["crewtavo:file/11111111-1111-1111-1111-111111111111"]);
  });
});
