/** The locked document a board frame is drawn in. */
import { describe, expect, it } from "vitest";
import { frameDocument, hydrateBoardHtml, type BoardFile } from "../src/features/assistant/boardData";

describe("a website page on the board", () => {
  const sheet = (path: string, content: string): BoardFile => ({ id: path, project_id: "p", path, kind: "text", content, storage_path: null, size_bytes: 1, version: 1, deleted: false, updated_at: "" });
  const files = [sheet("site.css", "h1{color:#f2b705;content:'$&'}"), sheet("blog/post.css", "p{margin:0}")];

  it("is drawn with its project's stylesheet, found from the page's own folder", () => {
    const page = '<head><link rel="stylesheet" href="site.css"></head><body><h1>Hi</h1></body>';
    expect(hydrateBoardHtml(page, files, {}, "index.html")).toBe("<head><style>h1{color:#f2b705;content:'$&'}</style></head><body><h1>Hi</h1></body>");
    expect(hydrateBoardHtml('<link href="../site.css" rel="stylesheet"><link rel=stylesheet href=post.css>', files, {}, "blog/one.html")).toBe("<style>h1{color:#f2b705;content:'$&'}</style><style>p{margin:0}</style>");
  });

  it("leaves a link to anything that isn't the project's own", () => {
    const outside = '<link rel="stylesheet" href="https://fonts.example/a.css"><link rel="icon" href="site.css"><link rel="stylesheet" href="gone.css">';
    expect(hydrateBoardHtml(outside, files, {}, "index.html")).toBe(outside);
  });
});

describe("frameDocument", () => {
  it("allows no scripts, forms, connections or outside pictures and fonts", () => {
    const html = frameDocument("<html><head></head><body><h1>Hello</h1></body></html>");
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("script-src 'none'");
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("form-action 'none'");
    expect(html).not.toContain("img-src 'self' data: blob: https:");
    expect(html).not.toContain("font-src 'self' data: https:");
  });
});

describe("hydrateBoardHtml", () => {
  it("swaps a fixed project reference for the picture's signed address", () => {
    const file = { id: "11111111-1111-1111-1111-111111111111", storage_path: "co/assistant-projects/p/one.jpg" } as BoardFile;
    expect(hydrateBoardHtml('<img src="crewtavo:file/11111111-1111-1111-1111-111111111111">', [file], { "co/assistant-projects/p/one.jpg": "https://storage.test/sign" })).toContain("https://storage.test/sign");
  });

  it("never leaves the fixed reference scheme in a frame while an address is still loading", () => {
    const file = { id: "11111111-1111-1111-1111-111111111111", storage_path: "co/assistant-projects/p/one.jpg" } as BoardFile;
    const html = hydrateBoardHtml('<img src="crewtavo:file/11111111-1111-1111-1111-111111111111">', [file], {});
    expect(html).not.toContain("crewtavo:file/");
    expect(html).toContain("data:image/gif");
  });
});
