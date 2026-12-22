import { describe, expect, it } from "vitest";
import { jpegPicturePdf } from "../src/features/assistant/boardExport";

// A minimal JFIF-shaped payload; the writer doesn't decode it, so the test only needs bytes.
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);

describe("jpegPicturePdf", () => {
  it("writes one picture page at the physical size asked for", () => {
    const pdf = jpegPicturePdf([{ jpeg, width: 2550, height: 3300, pageWidth: 612, pageHeight: 792 }]);
    const text = new TextDecoder("latin1").decode(pdf);
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("/MediaBox [0 0 612 792]");
    expect(text).toContain("/Width 2550 /Height 3300");
    expect(text).toContain("/Filter /DCTDecode");
    expect(text).toContain("612 0 0 792 0 0 cm");
    expect(text).toContain("%%EOF");
  });

  it("writes a page longer than 200 inches in bigger units, at its real size still", () => {
    // A trailer's side, 240 by 36 inches.
    const text = new TextDecoder("latin1").decode(jpegPicturePdf([{ jpeg, width: 4800, height: 720, pageWidth: 17280, pageHeight: 2592 }]));
    expect(text.startsWith("%PDF-1.6")).toBe(true);
    expect(text).toContain("/MediaBox [0 0 14400 2160] /UserUnit 1.2 ");
    expect(text).toContain("14400 0 0 2160 0 0 cm");
  });

  it("writes several pages in order", () => {
    const pdf = jpegPicturePdf([
      { jpeg, width: 300, height: 300, pageWidth: 200, pageHeight: 200 },
      { jpeg, width: 600, height: 300, pageWidth: 400, pageHeight: 200 },
    ]);
    const text = new TextDecoder("latin1").decode(pdf);
    expect(text).toContain("/Count 2");
    expect(text).toContain("/Im0 Do");
    expect(text).toContain("/Im1 Do");
  });
});
