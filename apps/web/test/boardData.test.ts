/** The locked document a board frame is drawn in. */
import { describe, expect, it } from "vitest";
import { frameDocument, hydrateBoardHtml, type BoardFile } from "../src/features/assistant/boardData";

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
