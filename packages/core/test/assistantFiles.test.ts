import { describe, expect, it } from "vitest";
import { chatFileKind, chatFileKindFor } from "../src/assistantChat";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

describe("what Tavo's chat takes", () => {
  it("takes spreadsheets and Word documents only with the beta switch on", () => {
    expect(chatFileKind({ name: "Prices.xlsx", type: XLSX })).toBe("sheet");
    expect(chatFileKindFor({ name: "Prices.xlsx", type: XLSX }, true)).toBe("sheet");
    expect(chatFileKindFor({ name: "Letter.docx", type: DOCX }, true)).toBe("doc");
    expect(chatFileKindFor({ name: "Prices.xlsx", type: XLSX }, false)).toBeNull();
    expect(chatFileKindFor({ name: "Letter.docx", type: "" }, false)).toBeNull();
  });

  it("takes photos, PDFs and text either way", () => {
    for (const office of [true, false]) {
      expect(chatFileKindFor({ name: "roof.jpg", type: "image/jpeg" }, office)).toBe("photo");
      expect(chatFileKindFor({ name: "permit.pdf", type: "application/pdf" }, office)).toBe("pdf");
      expect(chatFileKindFor({ name: "notes.txt", type: "text/plain" }, office)).toBe("text");
    }
  });
});
