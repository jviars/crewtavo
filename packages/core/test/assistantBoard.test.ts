/** A board holds anything, so what a design is for is recorded, never guessed at from "design work". */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BOARD_SIZES, boardFrameForInches, boardFrameInches, boardFrameIsWebPage, boardPrintScale, type BoardFrameKind, type BoardSizeKey } from "../src/assistantBoard";
import { DESIGN_FONTS, designFontFaces, designFontsIn } from "../src/designFonts";

const frame = (width: number, height: number, meta: Record<string, unknown> = {}, kind: BoardFrameKind = "design") => ({ kind, width, height, meta });
const sized = (key: BoardSizeKey) => {
  const size = BOARD_SIZES[key];
  return frame(size.width, size.height, { web: size.web ?? false, inches: size.inches ?? null });
};

describe("whether a design is a page for a website", () => {
  it("is only so for the pages: no shirt, card, sign, logo, slide or post", () => {
    const pages = (Object.keys(BOARD_SIZES) as BoardSizeKey[]).filter((key) => boardFrameIsWebPage(sized(key)));
    expect(pages).toEqual(["desktop_page", "phone_page"]);
  });
  it("goes by the shape of a design from before that was recorded", () => {
    expect(boardFrameIsWebPage(frame(1440, 900))).toBe(true);
    expect(boardFrameIsWebPage(frame(390, 844))).toBe(true);
    expect(boardFrameIsWebPage(frame(1800, 1200))).toBe(false); // the old yard sign
    expect(boardFrameIsWebPage(frame(1200, 1400))).toBe(false); // a shirt
    expect(boardFrameIsWebPage(frame(1200, 800))).toBe(false); // a logo
    expect(boardFrameIsWebPage(frame(350, 200))).toBe(false);
    expect(boardFrameIsWebPage(frame(1440, 900, {}, "post"))).toBe(false);
    expect(boardFrameIsWebPage(frame(1440, 900, { web: false }))).toBe(false);
  });
});

describe("a printed design's real size", () => {
  it("is a hundred pixels an inch, and less for what's bigger than a door", () => {
    expect(boardFrameForInches(3.5, 2)).toEqual({ width: 350, height: 200 });
    expect(boardFrameForInches(72, 36)).toEqual({ width: 2400, height: 1200 });
    expect(boardFrameForInches(120, 1)).toEqual({ width: 4800, height: 40 }); // a trailer's stripe keeps its shape
  });
  it("prints at 300 dots an inch until a browser couldn't draw it", () => {
    expect(boardPrintScale({ width: 350, height: 200 }, [3.5, 2])).toBe(3);
    expect(boardPrintScale({ width: 1200, height: 1600 }, [12, 16])).toBe(3);
    const banner = boardPrintScale({ width: 2400, height: 1200 }, [72, 36]);
    expect(2400 * banner * 1200 * banner).toBeLessThanOrEqual(40_000_001);
    expect(banner).toBeGreaterThan(3);
  });
  it("is known for the postcards and flyers made before inches were kept", () => {
    expect(boardFrameInches(frame(625, 425, {}, "postcard"))).toEqual([6.25, 4.25]);
    expect(boardFrameInches(frame(1080, 1080, {}, "post"))).toBeNull();
  });
});

describe("the typefaces kept with Crewtavo", () => {
  it("are found by the family a design names, and only then", () => {
    const names = (html: string) => designFontsIn(html).map((font) => font.family);
    expect(names(`<style>h1{font-family:'Bebas Neue',Arial}</style>`)).toEqual(["Bebas Neue"]);
    expect(names(`<p style="font:700 20px &quot;Barlow Condensed&quot;, sans-serif">Hi</p>`)).toEqual(["Barlow Condensed"]);
    expect(names(`<p>Our interior work</p><style>p{font-family:Arial}</style>`)).toEqual([]);
    expect(designFontFaces(designFontsIn(`font-family: Barlow Condensed`))).toContain('font-weight:700;font-display:block;src:url(/design-fonts/barlow-condensed-700.woff2)');
  });
  it("each have their file", () => {
    for (const font of DESIGN_FONTS) for (const { file } of font.files) expect(existsSync(new URL(`../../../apps/web/public/design-fonts/${file}`, import.meta.url)), file).toBe(true);
  });
});
