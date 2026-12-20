import ExcelJS from "exceljs";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { xlsxWords } from "../src/services/files/officeReader";
import { checkZipBudget, ZipTooBig } from "../src/services/files/zipBudget";
import { sheetBookToXlsx, xlsxToSheetBook } from "../src/services/sheets/sheetIO";

/** A zip of deflated parts, each saying it unpacks to `says` bytes (its real size unless given). */
function zipOf(parts: Array<{ name: string; data: Uint8Array; says?: number }>): Uint8Array {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const name = Buffer.from(part.name);
    const packed = deflateRawSync(part.data);
    const size = part.says ?? part.data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(size, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    directory.push(entry, name);
    offset += local.length + name.length + packed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, central, end]));
}

describe("an Office file's unpacked size", () => {
  it("lets a real spreadsheet through", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("Clients").addRow(["Dana Ruiz", 85]);
    const bytes = new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
    const names: string[] = [];
    checkZipBudget(bytes, (name) => names.push(name));
    expect(names).toContain("xl/worksheets/sheet1.xml");
    await expect(xlsxWords(bytes)).resolves.toContain("Dana Ruiz");
  });

  it("refuses a file packed tight that unpacks past the limit", () => {
    const bomb = zipOf([{ name: "xl/worksheets/sheet1.xml", data: new Uint8Array(3 * 1024 * 1024) }]);
    expect(bomb.byteLength).toBeLessThan(10_000);
    expect(() => checkZipBudget(bomb, undefined, 1024 * 1024)).toThrow(ZipTooBig);
  });

  it("catches a part whose header says it is small when it isn't", () => {
    const lying = zipOf([{ name: "word/document.xml", data: new Uint8Array(3 * 1024 * 1024), says: 100 }]);
    expect(() => checkZipBudget(lying, undefined, 1024 * 1024)).toThrow(ZipTooBig);
  });

  it("refuses what isn't a zip at all", () => {
    expect(() => checkZipBudget(new TextEncoder().encode("PK\x03\x04not really a zip"))).toThrow(/can open/);
  });
});

describe("a sheet's merges", () => {
  it("refuses to open a spreadsheet that merges more cells than a sheet holds", async () => {
    const sheet = '<worksheet><mergeCells count="1"><mergeCell ref="A1:XFD1048576"/></mergeCells></worksheet>';
    const file = zipOf([{ name: "xl/worksheets/sheet1.xml", data: new TextEncoder().encode(sheet) }]);
    await expect(xlsxToSheetBook(file, "huge.xlsx")).rejects.toThrow(/merges more cells/);
  });

  it("writes only the merges a sheet can hold when the grid sends a book back", async () => {
    const book = {
      id: "b",
      name: "b",
      appVersion: "",
      locale: "enUS",
      styles: {},
      sheetOrder: ["s1"],
      sheets: {
        s1: {
          id: "s1",
          name: "Notes",
          cellData: { 0: { 0: { v: "Kept" } } },
          columnData: { 1_000_000_000: { w: 90 }, 2: { w: 90 } },
          mergeData: [
            { startRow: 0, endRow: 1_000_000_000, startColumn: 0, endColumn: 1_000_000 },
            { startRow: -1, endRow: 2, startColumn: 0, endColumn: 2 },
            { startRow: 2, endRow: 3, startColumn: 0, endColumn: 3 },
          ],
        },
      },
    };
    const started = Date.now();
    const bytes = await sheetBookToXlsx(book as never);
    expect(Date.now() - started).toBeLessThan(5_000);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    const ws = wb.getWorksheet("Notes")!;
    expect(ws.getCell("A1").value).toBe("Kept");
    expect(ws.model.merges).toEqual(["A3:D4"]);
    expect(ws.columns.length).toBeLessThanOrEqual(200);
  });
});
