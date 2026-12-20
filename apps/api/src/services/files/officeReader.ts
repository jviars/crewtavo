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

/** A Word document's bytes as its plain text. Throws when it isn't one. */
export async function docxWords(bytes: Uint8Array): Promise<string> {
  checkZipBudget(bytes);
  const result = await mammoth.extractRawText({ buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) });
  const text = result.value.replace(/\n{3,}/g, "\n\n").trim();
  if (!text) throw new Error("That document is empty.");
  return text.length > MOST_OFFICE_CHARS ? `${text.slice(0, MOST_OFFICE_CHARS)}\n… (cut short)` : text;
}
