/**
 * Reading an attached spreadsheet or Word document into the words the AI is shown (services/files/
 * officeReader.ts, on officeRead.ts's thread): a spreadsheet as its sheets of rows, pipe-separated,
 * each formula cell with the formula it came from; a Word document as its plain text; both capped;
 * and the first bytes saying what the file really is before either is tried (sniffedType).
 */
import { Packer } from "docx";
import { Document, Paragraph, TextRun } from "docx";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { sniffedType } from "../src/services/assistantChat";
import { readOfficeFile } from "../src/services/files/officeRead";
import { docxWords, MOST_OFFICE_CHARS, xlsxWords } from "../src/services/files/officeReader";

async function xlsxBytes(make: (wb: ExcelJS.Workbook) => void): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  make(wb);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

async function docxBytes(text: string): Promise<Uint8Array> {
  const doc = new Document({ sections: [{ children: text.split("\n").map((line) => new Paragraph({ children: [new TextRun(line)] })) }] });
  return new Uint8Array(await Packer.toBuffer(doc));
}

describe("reading a spreadsheet into words", () => {
  it("reads each sheet's rows, pipe-separated, with a formula cell's value and formula", async () => {
    const bytes = await xlsxBytes((wb) => {
      const ws = wb.addWorksheet("Clients");
      ws.addRow(["Client", "Lawn (sq ft)", "Price"]);
      ws.addRow(["Dana Ruiz", 9800, 85]);
      ws.addRow(["Total", null, { formula: "SUM(C2:C2)", result: 85 } as unknown as ExcelJS.CellValue]);
      const other = wb.addWorksheet("Notes");
      other.addRow(["second sheet"]);
    });
    const words = await xlsxWords(bytes);
    expect(words).toContain("Sheet: Clients (3 rows)");
    expect(words).toContain("Client | Lawn (sq ft) | Price");
    expect(words).toContain("Dana Ruiz | 9800 | 85");
    expect(words).toContain("85 (=SUM(C2:C2))");
    expect(words).toContain("Sheet: Notes (1 row)");
    expect(words).toContain("second sheet");
  });

  it("reads dates as dates and caps a big sheet, saying how much was left out", async () => {
    const bytes = await xlsxBytes((wb) => {
      const ws = wb.addWorksheet("Big");
      ws.addRow(["when"]);
      ws.addRow([new Date(Date.UTC(2026, 0, 15))]);
      for (let i = 0; i < 400; i++) ws.addRow([`row ${i}`, i]);
    });
    const words = await xlsxWords(bytes);
    expect(words).toContain("2026-01-15");
    expect(words).toContain("more rows");
    expect(words.length).toBeLessThan(MOST_OFFICE_CHARS + 200);
  });

  it("throws for an empty workbook and for bytes that aren't one", async () => {
    await expect(xlsxWords(await xlsxBytes(() => undefined))).rejects.toThrow("empty");
    await expect(xlsxWords(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow();
  });
});

describe("reading a Word document into words", () => {
  it("reads its text", async () => {
    const bytes = await docxBytes("Dear Dana,\nYour lawn care plan for spring.\n\nRegards, crew");
    const words = await docxWords(bytes);
    expect(words).toContain("Dear Dana,");
    expect(words).toContain("lawn care plan");
    expect(words).toContain("Regards, crew");
  });

  it("throws for an empty one", async () => {
    await expect(docxWords(await docxBytes(""))).rejects.toThrow("empty");
  });
});

describe("the first bytes saying what a file is", () => {
  it("knows a real spreadsheet and a real document, whatever they're called", async () => {
    const sheet = await xlsxBytes((wb) => wb.addWorksheet("A").addRow(["x"]));
    const doc = await docxBytes("hello");
    expect(sniffedType(sheet, { name: "not-a-photo.png", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(sniffedType(doc, { name: "x.docx", type: "" })).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    // A spreadsheet renamed as a document doesn't pass as one, nor a zip of something else.
    expect(sniffedType(sheet, { name: "x.docx", type: "" })).toBeNull();
    expect(sniffedType(doc, { name: "x.xlsx", type: "" })).toBeNull();
  });
});

describe("readOfficeFile, the thread or inline reading", () => {
  it("reads a spreadsheet inline where there's no worker file, as the tests run", async () => {
    const bytes = await xlsxBytes((wb) => wb.addWorksheet("A").addRow(["hello", 42]));
    const words = await readOfficeFile("sheet", bytes);
    expect(words).toContain("hello | 42");
  });

  it("reads a Word document the same way, and rejects what it can't", async () => {
    const words = await readOfficeFile("doc", await docxBytes("plain words"));
    expect(words).toContain("plain words");
    await expect(readOfficeFile("sheet", new Uint8Array([9, 9, 9]))).rejects.toThrow();
  });
});
