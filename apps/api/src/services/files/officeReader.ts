/**
 * What an attached spreadsheet or Word document says, read out of its bytes: a spreadsheet as its
 * sheets of rows, pipe-separated, with each formula cell's cached value and the formula it came
 * from; a Word document as its plain text (mammoth). This is pure reading, run on a thread of its
 * own (officeRead.ts) so a big or broken file never holds the server up.
 */
import ExcelJS from "exceljs";
import mammoth from "mammoth";
import { checkZipBudget } from "./zipBudget";

/** The most rows read in one sheet, and cells in one row, before the rest is summed up. */
const MOST_ROWS = 300;
const MOST_COLS = 40;
/** The most characters the whole file reads into: about what a long report runs to. */
export const MOST_OFFICE_CHARS = 100_000;

/** One cell as its row reads it: its shown value; a formula cell's with the formula after it. */
function cellText(cell: ExcelJS.Cell): string {
  const value = cell.value;
  if (value == null) return "";
  const type = (cell as unknown as { type: number }).type;
  if (type === 6) {
    const v = value as ExcelJS.CellFormulaValue;
    const result = v.result == null ? "" : v.result instanceof Date ? v.result.toISOString().slice(0, 10) : typeof v.result === "object" ? "" : String(v.result);
    return result ? `${result} (=${v.formula ?? ""})` : `=${v.formula ?? ""}`;
  }
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("richText" in (value as object)) return ((value as ExcelJS.CellRichTextValue).richText ?? []).map((r) => r.text).join("");
    if ("text" in (value as object)) return String((value as { text: unknown }).text ?? "");
    if ("error" in (value as object)) return String((value as { error: unknown }).error ?? "");
    return "";
  }
  return String(value);
}

/** A spreadsheet's bytes as its sheets of rows in words. Throws when it isn't one. */
export async function xlsxWords(bytes: Uint8Array): Promise<string> {
  checkZipBudget(bytes);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const out: string[] = [];
  let chars = 0;
  for (const ws of wb.worksheets.slice(0, 20)) {
    const rows: string[] = [];
    let count = 0;
    ws.eachRow({ includeEmpty: false }, (row) => {
      count++;
      if (rows.length < MOST_ROWS) {
        const cells: string[] = [];
        row.eachCell({ includeEmpty: false }, (cell, col) => {
          if (col <= MOST_COLS) cells.push(cellText(cell).replace(/[|\n]/g, " ").slice(0, 200));
        });
        if (cells.length) rows.push(cells.join(" | "));
      }
    });
    const head = `Sheet: ${ws.name} (${count} row${count === 1 ? "" : "s"})`;
    const body = rows.join("\n") + (count > rows.length ? `\n… and ${count - rows.length} more rows` : "");
    if (chars + head.length + body.length > MOST_OFFICE_CHARS) {
      out.push(`${head}\n${body.slice(0, Math.max(0, MOST_OFFICE_CHARS - chars - head.length - 40))}\n… (cut short)`);
      break;
    }
    out.push(`${head}\n${body}`);
    chars += head.length + body.length;
  }
  if (!out.length) throw new Error("That spreadsheet is empty.");
  return out.join("\n\n");
}

/** Which part of a spreadsheet to read: one sheet of it by name, and the row to start at. */
export interface CellsPart {
  sheet?: string;
  from?: number;
}

/**
 * A spreadsheet's bytes as rows that can be pointed at: each row by its number, its cells under their
 * columns' letters with the empty ones kept, so "F4" is F4. What Tavo reads of a sheet in its chat;
 * xlsxWords is for finding words in one. Throws when it isn't a spreadsheet, or has no such sheet.
 */
export async function xlsxCells(bytes: Uint8Array, part: CellsPart = {}): Promise<string> {
  checkZipBudget(bytes);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const all = wb.worksheets.slice(0, 20);
  const wanted = part.sheet?.trim().toLowerCase();
  const sheets = wanted ? all.filter((ws) => ws.name.toLowerCase() === wanted) : all;
  if (!all.length) throw new Error("That spreadsheet is empty.");
  if (!sheets.length) throw new Error(`There's no sheet called "${part.sheet}". It has: ${all.map((ws) => ws.name).join(", ")}.`);
  const from = part.from ?? 1;
  const out: string[] = [];
  let chars = 0;
  for (const ws of sheets) {
    const rows: Array<{ number: number; cells: string[] }> = [];
    let last = 0;
    let more = 0;
    ws.eachRow({ includeEmpty: false }, (row, number) => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: false }, (cell, col) => {
        if (col <= MOST_COLS) cells[col - 1] = cellText(cell).replace(/[|\n]/g, " ").slice(0, 200);
      });
      if (!cells.some(Boolean)) return;
      last = number;
      if (number < from) return;
      if (rows.length < MOST_ROWS) rows.push({ number, cells: Array.from(cells, (text) => text ?? "") });
      else more ||= number;
    });
    const width = Math.max(0, ...rows.map((row) => row.cells.reduce((n, text, i) => (text ? i + 1 : n), 0)));
    const lines = rows.map((row) => `${row.number} | ${row.cells.slice(0, width).join(" | ")}`.trimEnd());
    const head = `Sheet: ${ws.name} (${last ? `filled to row ${last}` : "empty"})`;
    const letters = width ? `row | ${Array.from({ length: width }, (_, i) => ws.getColumn(i + 1).letter).join(" | ")}` : "";
    const text = [head, letters, ...lines, more ? `… rows ${more} to ${last} not shown` : ""].filter(Boolean).join("\n");
    if (chars + text.length > MOST_OFFICE_CHARS) {
      // Cut at a row's end: half a row would read as a row with empty cells.
      const room = text.slice(0, Math.max(0, MOST_OFFICE_CHARS - chars));
      out.push(`${room.slice(0, room.lastIndexOf("\n") + 1)}… (cut short here)`);
      break;
    }
    out.push(text);
    chars += text.length;
  }
  return out.join("\n\n");
}

/** A Word document's bytes as its plain text. Throws when it isn't one. */
export async function docxWords(bytes: Uint8Array): Promise<string> {
  checkZipBudget(bytes);
  const result = await mammoth.extractRawText({ buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) });
  const text = result.value.replace(/\n{3,}/g, "\n\n").trim();
  if (!text) throw new Error("That document is empty.");
  return text.length > MOST_OFFICE_CHARS ? `${text.slice(0, MOST_OFFICE_CHARS)}\n… (cut short)` : text;
}
