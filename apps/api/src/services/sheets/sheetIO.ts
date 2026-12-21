/**
 * Workbooks in and out of .xlsx. The sheet screen, the file Tavo makes and the copy kept in
 * storage are all one shape: Univer's workbook snapshot (IWorkbookData) is what crosses the wire,
 * and ExcelJS turns it into the .xlsx file Excel and Google Sheets open, and back. Everything a
 * cell carries that we understand — values, formulas, number formats, weights and colours,
 * alignment, merges, column widths — survives the trip in both directions; what we don't
 * understand yet (charts, pivots, validation) is left out rather than guessed at.
 *
 * Formulas travel as text both ways and the sheet grid re-computes them, so a file Tavo wrote
 * reads the same in Excel. Cached results are written with each formula, because Excel shows them
 * before it recalculates.
 */
import ExcelJS from "exceljs";
import type { ICellData, IStyleData, IWorkbookData, IWorksheetData } from "@univerjs/core";
import { checkZipBudget } from "../files/zipBudget";

/** What a workbook is to the rest of Crewtavo: Univer's snapshot shape, minus what we never write. */
export type SheetBook = IWorkbookData;

/** A sheet never holds more than this, so a hostile or broken file can't eat the memory. */
export const SHEET_ROWS_MOST = 5_000;
export const SHEET_COLS_MOST = 200;
/** The most cells a workbook's merges may cover in all: a sheet's whole grid. Past it they're dropped or refused. */
const MERGED_CELLS_MOST = SHEET_ROWS_MOST * SHEET_COLS_MOST;

type Merge = { startRow: number; endRow: number; startColumn: number; endColumn: number };

/**
 * The merges a sheet can hold: each inside the grid's caps and well formed, and together covering no
 * more than one whole grid. Merging walks every cell it covers, so these bounds keep it quick.
 */
function mergesWithin(merges: readonly unknown[]): Merge[] {
  const kept: Merge[] = [];
  let covered = 0;
  for (const merge of merges) {
    const m = merge as Partial<Merge> | null;
    const parts = [m?.startRow, m?.endRow, m?.startColumn, m?.endColumn];
    if (!parts.every((n) => Number.isInteger(n) && (n as number) >= 0)) continue;
    const { startRow, endRow, startColumn, endColumn } = m as Merge;
    if (endRow < startRow || endColumn < startColumn || endRow >= SHEET_ROWS_MOST || endColumn >= SHEET_COLS_MOST) continue;
    const cells = (endRow - startRow + 1) * (endColumn - startColumn + 1);
    if (covered + cells > MERGED_CELLS_MOST) continue;
    covered += cells;
    kept.push({ startRow, endRow, startColumn, endColumn });
  }
  return kept;
}

/** The biggest workbook file the sheet tools read or write. */
export const SHEET_BYTES_MOST = 20 * 1024 * 1024;

/** Excel counts days from 1899-12-30 (its 1900 leap-year bug included); a date cell is that count with a date format. */
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const DAY_MS = 86_400_000;
const dateToSerial = (d: Date) => (d.getTime() - EXCEL_EPOCH) / DAY_MS;

/** ExcelJS's cell value types (it keeps them in an enum it doesn't export types for). */
const enum XType {
  Null = 0,
  Merge = 1,
  Number = 2,
  String = 3,
  Date = 4,
  Hyperlink = 5,
  Formula = 6,
  SharedString = 7,
  RichText = 8,
  Boolean = 9,
  Error = 10,
}

/** Univer's cell value types, as numbers so the API doesn't need the runtime. */
const UType = { STRING: 1, NUMBER: 2, BOOLEAN: 3, FORCE_STRING: 4 } as const;
/** Univer's alignment enums, for the styles we write. */
const UAlign = { LEFT: 1, CENTER: 2, RIGHT: 3 } as const;

/** True for the number formats that show a number as a date or time (so its serial stays a serial). */
const DATE_FORMAT = /^(?=.*[dmyhs])(?![^\[]*0)(?:\[[^\]]*\]|[^0#])*(?:d|m{1,5}|y{2,4}|h{1,2}|s{1,2})/i;

/** The argb colour ExcelJS uses, or null for none. */
function argb(color: unknown): string | null {
  if (!color || typeof color !== "object") return null;
  const a = (color as { argb?: unknown }).argb;
  return typeof a === "string" && a.length >= 7 ? `#${a.slice(-6)}` : null;
}

/** One cell's style as Univer keeps it; null when nothing about it differs from a blank cell. */
function styleOut(style: Partial<ExcelJS.Style> | undefined): IStyleData | null {
  if (!style) return null;
  const out: IStyleData = {};
  if (style.numFmt && style.numFmt !== "General") out.n = { pattern: style.numFmt };
  if (style.font) {
    if (style.font.name && style.font.name !== "Calibri") out.ff = style.font.name;
    if (style.font.size && style.font.size !== 11) out.fs = style.font.size;
    if (style.font.bold) out.bl = 1;
    if (style.font.italic) out.it = 1;
    const cl = argb(style.font.color);
    if (cl && cl !== "#000000") out.cl = { rgb: cl };
  }
  const fill = style.fill as ExcelJS.FillPattern | undefined;
  if (fill?.type === "pattern" && fill.pattern === "solid") {
    const bg = argb(fill.fgColor);
    if (bg && bg !== "#FFFFFF") out.bg = { rgb: bg };
  }
  if (style.alignment) {
    const h = style.alignment.horizontal;
    if (h === "left" || h === "center" || h === "right") out.ht = h === "left" ? UAlign.LEFT : h === "center" ? UAlign.CENTER : UAlign.RIGHT;
    if (style.alignment.vertical === "middle") out.vt = 2;
    if (style.alignment.wrapText) out.tb = 3;
  }
  return Object.keys(out).length ? out : null;
}

/** A style's dedupe key: two cells that look the same share one entry in the workbook's table. */
function styleKey(style: IStyleData): string {
  const s = style as Record<string, unknown>;
  return Object.keys(s)
    .sort()
    .map((k) => `${k}:${JSON.stringify(s[k])}`)
    .join("|");
}

/** One ExcelJS cell as Univer keeps it, or null for an empty one. */
function cellOut(cell: ExcelJS.Cell): ICellData | null {
  const value = cell.value;
  if (value == null) {
    const s = styleOut(cell.style);
    return s ? { s: s as unknown as string } : null; // placeholder; s rewritten to an id by the caller
  }
  const out: ICellData = {};
  const type = (cell as unknown as { type: number }).type;
  if (type === XType.Formula) {
    const v = value as ExcelJS.CellFormulaValue | ExcelJS.CellSharedFormulaValue;
    const formula = (v as ExcelJS.CellFormulaValue).formula ?? "";
    if (!formula) return null; // a shared-formula follower with no text of its own can't travel
    out.f = formula.startsWith("=") ? formula : `=${formula}`;
    const result = (v as { result?: unknown }).result;
    if (typeof result === "number") {
      out.v = result;
      out.t = UType.NUMBER;
    } else if (typeof result === "boolean") {
      out.v = result ? 1 : 0;
      out.t = UType.BOOLEAN;
    } else if (result instanceof Date) {
      out.v = dateToSerial(result);
      out.t = UType.NUMBER;
    } else if (typeof result === "string") {
      out.v = result;
      out.t = UType.STRING;
    } else if (result && typeof result === "object" && "error" in (result as object)) {
      out.v = String((result as { error: unknown }).error);
      out.t = UType.STRING;
    }
  } else if (type === XType.Date || value instanceof Date) {
    out.v = dateToSerial(value as Date);
    out.t = UType.NUMBER;
  } else if (type === XType.Number || typeof value === "number") {
    out.v = value as number;
    out.t = UType.NUMBER;
  } else if (type === XType.Boolean || typeof value === "boolean") {
    out.v = value ? 1 : 0;
    out.t = UType.BOOLEAN;
  } else if (type === XType.RichText) {
    out.v = ((value as ExcelJS.CellRichTextValue).richText ?? []).map((r) => r.text).join("");
    out.t = UType.STRING;
  } else if (type === XType.Hyperlink) {
    out.v = String((value as ExcelJS.CellHyperlinkValue).text ?? (value as ExcelJS.CellHyperlinkValue).hyperlink ?? "");
    out.t = UType.STRING;
  } else if (type === XType.Error) {
    out.v = String((value as ExcelJS.CellErrorValue).error ?? "");
    out.t = UType.STRING;
  } else {
    const text = String(value);
    out.v = text;
    out.t = UType.STRING;
  }
  const s = styleOut(cell.style);
  if (s) out.s = s as unknown as string; // rewritten to an id by the caller
  if (out.v == null && !out.f && !out.s) return null;
  return out;
}

/** The address part of a merge range ("A1:B2") as numbers, or null when it doesn't parse. */
function mergeRange(text: string): { startRow: number; endRow: number; startColumn: number; endColumn: number } | null {
  const m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(text);
  if (!m) return null;
  const col = (letters: string) => letters.split("").reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
  return { startColumn: col(m[1]), startRow: Number(m[2]) - 1, endColumn: col(m[3]), endRow: Number(m[4]) - 1 };
}

/**
 * An .xlsx file as a workbook snapshot for the grid. Throws when it isn't a real workbook or is
 * bigger than a sheet may be.
 */
export async function xlsxToSheetBook(bytes: Uint8Array, name: string): Promise<SheetBook> {
  if (bytes.byteLength > SHEET_BYTES_MOST) throw new Error("workbook too big");
  // This runs on the server's own thread: a file that unpacks too big, or merges more cells than a
  // sheet holds (opening walks every merged cell), is refused before it's opened.
  let merged = 0;
  checkZipBudget(bytes, (part, data) => {
    if (!/^xl\/worksheets\/[^/]+\.xml$/.test(part)) return;
    for (const m of new TextDecoder().decode(data).matchAll(/<mergeCell\b[^>]*\bref="([A-Z]+\d+:[A-Z]+\d+)"/g)) {
      const range = mergeRange(m[1]!);
      if (range) merged += (Math.abs(range.endRow - range.startRow) + 1) * (Math.abs(range.endColumn - range.startColumn) + 1);
    }
  });
  if (merged > MERGED_CELLS_MOST) throw new Error("That spreadsheet merges more cells than a sheet holds.");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const styles: Record<string, IStyleData> = {};
  const styleIds = new Map<string, string>();
  const styleIdFor = (style: IStyleData): string => {
    const key = styleKey(style);
    let id = styleIds.get(key);
    if (!id) {
      id = `s${styleIds.size + 1}`;
      styleIds.set(key, id);
      styles[id] = style;
    }
    return id;
  };
  const sheets: Record<string, Partial<IWorksheetData>> = {};
  const order: string[] = [];
  for (const ws of wb.worksheets.slice(0, 40)) {
    const id = `sheet${order.length + 1}`;
    order.push(id);
    const cellData: Record<number, Record<number, ICellData>> = {};
    const rowData: Record<number, { h?: number }> = {};
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber > SHEET_ROWS_MOST) return;
      const r = rowNumber - 1;
      if (row.height && row.height !== 15) rowData[r] = { h: row.height };
      const cells: Record<number, ICellData> = {};
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        if (colNumber > SHEET_COLS_MOST) return;
        const out = cellOut(cell);
        if (!out) return;
        // cellOut carries the style object itself in s; swap it for its id in the shared table.
        if (out.s) out.s = styleIdFor(out.s as unknown as IStyleData);
        cells[colNumber - 1] = out;
      });
      if (Object.keys(cells).length) cellData[r] = cells;
    });
    const columnData: Record<number, { w?: number }> = {};
    ws.columns?.forEach((column, i) => {
      const width = column?.width;
      if (width && i < SHEET_COLS_MOST) columnData[i] = { w: Math.round(width * 7 + 5) }; // Excel widths are characters; the grid wants pixels
    });
    const merges: Array<{ startRow: number; endRow: number; startColumn: number; endColumn: number }> = [];
    for (const text of (ws.model.merges as string[] | undefined) ?? []) {
      const range = mergeRange(text);
      if (range) merges.push(range);
    }
    sheets[id] = {
      id,
      name: ws.name.slice(0, 31) || `Sheet${order.length}`,
      rowCount: Math.max(100, ...Object.keys(cellData).map((r) => Number(r) + 20)),
      columnCount: Math.max(26, Object.keys(columnData).length + 10),
      cellData,
      rowData: rowData as IWorksheetData["rowData"],
      columnData: columnData as IWorksheetData["columnData"],
      mergeData: mergesWithin(merges),
      defaultColumnWidth: 88,
      defaultRowHeight: 24,
    };
  }
  return {
    id: `book-${Date.now().toString(36)}`,
    name: name.replace(/\.xlsx$/i, ""),
    appVersion: "1.6.3",
    locale: "EN_US" as IWorkbookData["locale"],
    styles: styles as IWorkbookData["styles"],
    sheetOrder: order,
    sheets,
  };
}

/** The colour ExcelJS wants ("FF" + rrggbb) from a sheet style's hex, or undefined. */
function xcolor(rgb: string | null | undefined | void): { argb: string } | undefined {
  if (!rgb) return undefined;
  const hex = rgb.replace(/^#/, "");
  return hex.length === 6 ? { argb: `FF${hex.toUpperCase()}` } : undefined;
}

/** A snapshot style as ExcelJS's per-cell style object. */
function styleIn(style: IStyleData | null | undefined): Partial<ExcelJS.Style> {
  if (!style) return {};
  const out: Partial<ExcelJS.Style> = {};
  const n = (style as { n?: { pattern?: string } }).n;
  if (n?.pattern) out.numFmt = n.pattern;
  const font: NonNullable<ExcelJS.Font["name"]> extends string ? Partial<ExcelJS.Font> : never = {};
  let hasFont = false;
  if (style.ff) (font.name = style.ff), (hasFont = true);
  if (style.fs) (font.size = style.fs), (hasFont = true);
  if (style.bl) (font.bold = true), (hasFont = true);
  if (style.it) (font.italic = true), (hasFont = true);
  if (xcolor(style.cl?.rgb)) (font.color = xcolor(style.cl?.rgb)), (hasFont = true);
  if (hasFont) out.font = font as ExcelJS.Font;
  if (xcolor(style.bg?.rgb)) out.fill = { type: "pattern", pattern: "solid", fgColor: xcolor(style.bg?.rgb)! } as ExcelJS.FillPattern;
  const alignment: Partial<ExcelJS.Alignment> = {};
  let hasAlign = false;
  if (style.ht === UAlign.LEFT) (alignment.horizontal = "left"), (hasAlign = true);
  if (style.ht === UAlign.CENTER) (alignment.horizontal = "center"), (hasAlign = true);
  if (style.ht === UAlign.RIGHT) (alignment.horizontal = "right"), (hasAlign = true);
  if (style.vt === 2) (alignment.vertical = "middle"), (hasAlign = true);
  if (style.tb === 3) (alignment.wrapText = true), (hasAlign = true);
  if (hasAlign) out.alignment = alignment as ExcelJS.Alignment;
  return out;
}

/** The letter for a zero-based column number (0 → A). */
export function colLetter(col: number): string {
  let out = "";
  let n = col + 1;
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** A cell's name as a person says it ("F4") from its zero-based row and column. */
export const cellName = (row: number, col: number) => `${colLetter(col)}${row + 1}`;

/**
 * A workbook snapshot as the bytes of an .xlsx file. Formula cells carry their cached results, so
 * the file reads right before Excel recalculates it.
 */
export async function sheetBookToXlsx(book: SheetBook): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Crewtavo";
  wb.created = new Date();
  // As many sheets as a file read in keeps.
  for (const id of (book.sheetOrder ?? []).slice(0, 40)) {
    const sheet = book.sheets[id];
    if (!sheet) continue;
    const ws = wb.addWorksheet((sheet.name ?? id).slice(0, 31));
    const cols = Object.entries((sheet.columnData ?? {}) as Record<string, { w?: number }>)
      .map(([c, d]) => ({ c: Number(c), w: d?.w }))
      .filter((x) => x.w && Number.isInteger(x.c) && x.c >= 0 && x.c < SHEET_COLS_MOST);
    if (cols.length) {
      const top = Math.max(...cols.map((x) => x.c));
      ws.columns = Array.from({ length: top + 1 }, (_, i) => {
        const found = cols.find((x) => x.c === i);
        return found?.w ? { width: Math.max(4, Math.round((found.w - 5) / 7)) } : {};
      });
    }
    for (const [rText, cells] of Object.entries((sheet.cellData ?? {}) as Record<string, Record<string, ICellData>>)) {
      const r = Number(rText);
      if (!Number.isInteger(r) || r < 0 || r >= SHEET_ROWS_MOST) continue;
      const row = ws.getRow(r + 1);
      const rowStyle = (sheet.rowData as Record<string, { h?: number }> | undefined)?.[rText];
      if (rowStyle?.h) row.height = rowStyle.h;
      for (const [cText, cell] of Object.entries(cells)) {
        const c = Number(cText);
        if (!Number.isInteger(c) || c < 0 || c >= SHEET_COLS_MOST) continue;
        const x = row.getCell(c + 1);
        if (cell.f) {
          const formula = cell.f.replace(/^=/, "");
          if (typeof cell.v === "number") x.value = { formula, result: cell.t === UType.BOOLEAN ? Boolean(cell.v) : cell.v } as ExcelJS.CellFormulaValue;
          else if (typeof cell.v === "string") x.value = { formula, result: cell.v } as ExcelJS.CellFormulaValue;
          else x.value = { formula } as ExcelJS.CellFormulaValue;
        } else if (cell.t === UType.BOOLEAN && typeof cell.v === "number") {
          x.value = Boolean(cell.v);
        } else if (typeof cell.v === "number") {
          x.value = cell.v;
        } else if (typeof cell.v === "string") {
          x.value = cell.v;
        } else if (cell.v != null) {
          x.value = String(cell.v);
        }
        const styleRef = typeof cell.s === "string" ? book.styles?.[cell.s] : (cell.s as IStyleData | null);
        if (styleRef) x.style = styleIn(styleRef as IStyleData) as ExcelJS.Style;
      }
      row.commit?.();
    }
    // The book comes from the browser: only merges a sheet can hold, so a huge one can't hold the server up.
    for (const merge of mergesWithin((sheet.mergeData as unknown[] | undefined) ?? [])) {
      try {
        ws.mergeCells(merge.startRow + 1, merge.startColumn + 1, merge.endRow + 1, merge.endColumn + 1);
      } catch {
        // overlapping merges from a hand-built snapshot are dropped rather than failing the file
      }
    }
  }
  const out = await wb.xlsx.writeBuffer();
  return new Uint8Array(out as ArrayBuffer);
}

/** A short fingerprint of a spreadsheet's bytes: what a save is checked against, so one never writes over another it didn't see. */
export async function sheetFingerprint(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  return Array.from(new Uint8Array(digest).slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
}
