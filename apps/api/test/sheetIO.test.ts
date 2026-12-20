/** The .xlsx round trip: what a workbook carries survives going out to Excel and coming back. */
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { cellName, colLetter, sheetBookToXlsx, xlsxToSheetBook } from "../src/services/sheets/sheetIO";

/** The trial's three sheets: clients with a formula column, a summary rolling them up, a notes sheet with a merge. */
async function trialFile(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const clients = wb.addWorksheet("Clients");
  clients.columns = [{ width: 22 }, { width: 14 }, { width: 12 }, { width: 12 }, { width: 12 }];
  clients.addRow(["Client", "Lawn (sq ft)", "Last year", "New price", "Since"]);
  clients.getRow(1).font = { bold: true };
  clients.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1D4A34" } } as ExcelJS.FillPattern;
  clients.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  const rows: Array<[string, number, number, number?]> = [
    ["Dana Ruiz", 9800, 85],
    ["Marcus Hale", 14200, 110],
    ["Priya Shah", 21500, 150],
    ["Tom and Ellen Brooks", 8600, 85],
  ];
  rows.forEach(([name, lawn, last], i) => {
    const r = i + 2;
    clients.getCell(`A${r}`).value = name;
    clients.getCell(`B${r}`).value = lawn;
    clients.getCell(`B${r}`).numFmt = "#,##0";
    clients.getCell(`C${r}`).value = last;
    clients.getCell(`C${r}`).numFmt = "$#,##0";
    clients.getCell(`C${r}`).alignment = { horizontal: "right" };
    clients.getCell(`D${r}`).value = { formula: `MAX(95, ROUND(B${r}/10890*95, 0))`, result: Math.max(95, Math.round((lawn / 10890) * 95)) } as ExcelJS.CellFormulaValue;
    clients.getCell(`D${r}`).numFmt = "$#,##0";
    clients.getCell(`E${r}`).value = new Date(Date.UTC(2026, 2, 14 + i));
    clients.getCell(`E${r}`).numFmt = "m/d/yyyy";
  });
  const summary = wb.addWorksheet("Summary");
  summary.getCell("A1").value = "Clients";
  summary.getCell("B1").value = { formula: "COUNTA(Clients!A2:A5)", result: 4 } as ExcelJS.CellFormulaValue;
  summary.getCell("A2").value = "New prices total";
  summary.getCell("B2").value = { formula: "SUM(Clients!D2:D5)", result: 419 } as ExcelJS.CellFormulaValue;
  summary.getCell("B2").numFmt = "$#,##0";
  const notes = wb.addWorksheet("Price rule");
  notes.getCell("A1").value = "New prices are $95 a quarter acre, rounded, never under $95.";
  notes.mergeCells("A1:D1");
  const out = await wb.xlsx.writeBuffer();
  return new Uint8Array(out as ArrayBuffer);
}

describe("sheetIO", () => {
  it("reads a workbook's sheets, values, formulas, formats and merges", async () => {
    const book = await xlsxToSheetBook(await trialFile(), "trial.xlsx");
    expect(book.sheetOrder).toEqual(["sheet1", "sheet2", "sheet3"]);
    const clients = book.sheets.sheet1!;
    expect(clients.name).toBe("Clients");
    const cells = clients.cellData as Record<number, Record<number, { v?: unknown; f?: string; s?: string }>>;
    expect(cells[0][0].v).toBe("Client");
    expect(cells[1][0].v).toBe("Dana Ruiz");
    expect(cells[1][1].v).toBe(9800);
    expect(cells[3][3].f).toBe("=MAX(95, ROUND(B4/10890*95, 0))");
    expect(cells[3][3].v).toBe(188);
    // cross-sheet formulas keep their sheet names
    const summary = book.sheets.sheet2!.cellData as Record<number, Record<number, { f?: string }>>;
    expect(summary[1][1].f).toBe("=SUM(Clients!D2:D5)");
    // formats become shared styles: bold white-on-green header, money formats, right alignment
    const styles = book.styles as Record<string, { n?: { pattern: string }; bl?: number; cl?: { rgb: string }; bg?: { rgb: string }; ht?: number }>;
    const headerStyle = styles[(clients.cellData as Record<number, Record<number, { s?: string }>>)[0][0].s!];
    expect(headerStyle.bl).toBe(1);
    expect(headerStyle.cl?.rgb).toBe("#FFFFFF");
    expect(headerStyle.bg?.rgb).toBe("#1D4A34");
    const moneyStyle = styles[(clients.cellData as Record<number, Record<number, { s?: string }>>)[1][2].s!];
    expect(moneyStyle.n?.pattern).toBe("$#,##0");
    expect(moneyStyle.ht).toBe(3); // right
    // the date is a serial number with a date format
    const dateCell = (clients.cellData as Record<number, Record<number, { v?: unknown; s?: string }>>)[1][4];
    expect(typeof dateCell.v).toBe("number");
    expect(styles[dateCell.s!].n?.pattern).toMatch(/m\/d\/yyyy/i);
    // merges travel
    expect((book.sheets.sheet3!.mergeData as Array<{ startRow: number; endColumn: number }>)[0]).toMatchObject({ startRow: 0, endColumn: 3 });
    // column widths travel as pixels
    const colA = (clients.columnData as Record<number, { w?: number }>)[0];
    expect(colA.w).toBeGreaterThan(100);
  });

  it("writes a snapshot back to .xlsx with its values, formulas and formats", async () => {
    const book = await xlsxToSheetBook(await trialFile(), "trial.xlsx");
    const bytes = await sheetBookToXlsx(book);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    const clients = wb.getWorksheet("Clients")!;
    expect(clients.getCell("A2").value).toBe("Dana Ruiz");
    expect(clients.getCell("B2").value).toBe(9800);
    expect(clients.getCell("B2").numFmt).toBe("#,##0");
    const d4 = clients.getCell("D4").value as ExcelJS.CellFormulaValue;
    expect(d4.formula).toBe("MAX(95, ROUND(B4/10890*95, 0))");
    expect(d4.result).toBe(188);
    expect(clients.getCell("D4").numFmt).toBe("$#,##0");
    expect(clients.getCell("A1").font?.bold).toBe(true);
    expect((clients.getCell("A1").fill as ExcelJS.FillPattern)?.fgColor?.argb).toBe("FF1D4A34");
    expect(clients.getCell("C2").alignment?.horizontal).toBe("right");
    const summary = wb.getWorksheet("Summary")!;
    expect((summary.getCell("B2").value as ExcelJS.CellFormulaValue).formula).toBe("SUM(Clients!D2:D5)");
    const notes = wb.getWorksheet("Price rule")!;
    expect((notes.model.merges as string[]).some((m) => m.startsWith("A1"))).toBe(true);
  });

  it("turns positions into the names people say", () => {
    expect(colLetter(0)).toBe("A");
    expect(colLetter(25)).toBe("Z");
    expect(colLetter(26)).toBe("AA");
    expect(cellName(3, 5)).toBe("F4");
  });
});
