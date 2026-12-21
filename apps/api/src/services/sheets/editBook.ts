/**
 * Changing a spreadsheet Tavo made where it stands (assistant-tools/sheets.ts): cells set, formatted
 * or shaded, rows added under the last one and columns added after the last one. Nothing here moves a
 * cell that's already there, so no formula ever has to be rewritten to follow one; putting rows in the
 * middle, taking them out and sorting are a whole new sheet's work (export_to_spreadsheet's update).
 *
 * All of a call's changes are made or none are: anything that can't be done throws, saying which cell.
 */
import type { ICellData, IStyleData } from "@univerjs/core";
import { cellName, colLetter, SHEET_COLS_MOST, SHEET_ROWS_MOST, type SheetBook } from "./sheetIO";

/** What a cell may be given: words, a number, yes or no, a formula ("=B{r}*2"), or null to clear it. */
export type CellValue = string | number | boolean | null;

export interface SheetEdits {
  set?: Array<{ cells: string; value: CellValue; was?: CellValue }>;
  add_rows?: CellValue[][];
  add_columns?: Array<{ header: string; value?: CellValue; values?: CellValue[]; format?: string }>;
  format?: Array<{ cells: string; fill?: string | null; bold?: boolean; format?: string }>;
}

export interface SheetEdited {
  /** Each cell given something, as it was and as it is. */
  changed: Array<{ cell: string; before: CellValue; after: CellValue }>;
  /** The rows added, by the numbers they have in the sheet. */
  rows_added?: string;
  columns_added?: string[];
  /** Formulas elsewhere that ran to the old last row, and now run to the new one. */
  now_include_the_new_rows?: string[];
  /** Cells left empty in the new rows where the row above has a formula. */
  left_blank_under_a_formula?: string[];
}

type Cells = Record<number, Record<number, ICellData>>;
interface Area {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** The most cells one call sets, and the most it formats. */
const MOST_SET = 2_000;
const MOST_FORMATTED = 50_000;

const columnOf = (letters: string) => [...letters.toUpperCase()].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
const filled = (cell: ICellData | undefined): cell is ICellData => Boolean(cell && (cell.f || (cell.v != null && cell.v !== "")));

/** The rows and columns that hold something, or null for an empty sheet. Cells with only a look don't count. */
function usedArea(cells: Cells): Area | null {
  let area: Area | null = null;
  for (const [rowText, row] of Object.entries(cells))
    for (const [colText, cell] of Object.entries(row)) {
      if (!filled(cell)) continue;
      const r = Number(rowText);
      const c = Number(colText);
      area = area ? { top: Math.min(area.top, r), bottom: Math.max(area.bottom, r), left: Math.min(area.left, c), right: Math.max(area.right, c) } : { top: r, bottom: r, left: c, right: c };
    }
  return area;
}

/** "F4", "A2:F2", a whole row ("5:5") or a whole column ("C:C"), as far as the sheet is filled. */
function areaOf(text: string, used: Area | null): Area {
  const wanted = text.trim().replaceAll("$", "");
  const last = used ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const cell = /^([A-Z]{1,3})(\d{1,5})(?::([A-Z]{1,3})(\d{1,5}))?$/i.exec(wanted);
  const rows = /^(\d{1,5}):(\d{1,5})$/.exec(wanted);
  const columns = /^([A-Z]{1,3}):([A-Z]{1,3})$/i.exec(wanted);
  let area: Area;
  if (cell) area = { top: Number(cell[2]) - 1, left: columnOf(cell[1]!), bottom: Number(cell[4] ?? cell[2]) - 1, right: columnOf(cell[3] ?? cell[1]!) };
  else if (rows) area = { top: Number(rows[1]) - 1, bottom: Number(rows[2]) - 1, left: last.left, right: last.right };
  else if (columns) area = { left: columnOf(columns[1]!), right: columnOf(columns[2]!), top: last.top, bottom: last.bottom };
  else throw new Error(`"${text}" isn't a cell or a range: use names like F4, A2:F2, 5:5 for a whole row or C:C for a whole column, without the sheet's name.`);
  area = { top: Math.min(area.top, area.bottom), bottom: Math.max(area.top, area.bottom), left: Math.min(area.left, area.right), right: Math.max(area.left, area.right) };
  if (area.top < 0 || area.bottom >= SHEET_ROWS_MOST || area.right >= SHEET_COLS_MOST) throw new Error(`${text} is outside what a sheet holds here (${SHEET_ROWS_MOST} rows, ${SHEET_COLS_MOST} columns).`);
  return area;
}

/** The xlsx serial for a date-only or ISO timestamp string, or null when it isn't one. */
export function dateSerial(text: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(text)) return null;
  const ms = Date.parse(text.length === 10 ? `${text}T00:00:00Z` : text);
  if (Number.isNaN(ms)) return null;
  return (ms - Date.UTC(1899, 11, 30)) / 86_400_000;
}

/** Whether an Excel format shows a date ("mmm d, yyyy"): it has a day or a year outside its quoted words, and no digits' places. */
export const isDatePattern = (pattern: string): boolean => {
  const bare = pattern.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
  return /[dy]/i.test(bare) && !/[0#?]/.test(bare);
};

const patternOf = (style: IStyleData | null): string => (style as { n?: { pattern?: string } } | null)?.n?.pattern ?? "";

/** What a cell holds, as the AI is shown it: a formula as written, a date as a day. */
function shown(cell: ICellData | undefined, style: IStyleData | null): CellValue {
  if (!filled(cell)) return null;
  if (cell.f) return cell.f;
  if (cell.t === 3) return Boolean(cell.v);
  if (typeof cell.v === "number" && isDatePattern(patternOf(style))) return new Date(Date.UTC(1899, 11, 30) + cell.v * 86_400_000).toISOString().slice(0, 10);
  return cell.v as string | number;
}

/** Whether what the AI believes a cell holds is what it holds; a formula may be given as itself, or as what it came to. */
function matches(was: CellValue, cell: ICellData | undefined, style: IStyleData | null): boolean {
  const now = shown(cell, style);
  const plain = (value: unknown) => String(value ?? "").trim().replace(/^=\s*/, "=");
  const same = (a: unknown, b: unknown) => plain(a) === plain(b) || (plain(a) !== "" && plain(b) !== "" && Math.abs(Number(plain(a)) - Number(plain(b))) < 1e-6);
  if (same(was, now)) return true;
  // The rows it was shown read a formula cell as "85 (=B2*2)".
  return Boolean(cell?.f) && (same(was, cell!.v) || plain(was) === `${plain(cell!.v)} (${plain(cell!.f)})`);
}

const NUMBER_IN_WORDS = /^\s*[^\d\s\w.-]?\s*-?\d[\d,]*(\.\d+)?\s*%?\s*$/;

/** A cell with a value in it, keeping the look it's given. `like` is the cell whose kind it should have. */
function cellWith(value: CellValue, at: string, r: number, style: IStyleData | null, like: ICellData | undefined): ICellData {
  const s = style && Object.keys(style).length ? { s: style } : {};
  if (value === null || value === "") return s;
  if (typeof value === "number") return { v: value, t: 2, ...s };
  if (typeof value === "boolean") return { v: value ? 1 : 0, t: 3, ...s };
  if (value.startsWith("=")) return { f: value.replaceAll("{r}", String(r + 1)), ...s };
  const pattern = patternOf(style);
  const serial = pattern === "@" ? null : dateSerial(value);
  if (serial != null) return { v: serial, t: 2, s: isDatePattern(pattern) ? style! : { ...style, n: { pattern: "m/d/yyyy" } } };
  // "$95" in a column of numbers would drop out of every total: it has to come as the number.
  if (like && like.t === 2 && !like.f && pattern !== "@" && NUMBER_IN_WORDS.test(value)) throw new Error(`${at} sits with numbers: give its value as a plain number, not the words "${value}".`);
  return { v: value.slice(0, 2000), t: 1, ...s };
}

/** A range in a formula, with the sheet it names if it names one. */
const RANGE = /(?:('(?:[^']|'')+'|[^\s!'"(),:;+\-*/^&=<>{}]+)!)?(\$?[A-Z]{1,3})(\$?)(\d+):(\$?[A-Z]{1,3})(\$?)(\d+)(?![\d(])/g;
/** A formula's text with its quoted words left alone and the rest put through `change`. */
const outsideQuotes = (formula: string, change: (text: string) => string) => formula.split(/("(?:[^"]|"")*")/).map((part, i) => (i % 2 ? part : change(part))).join("");

/** Whether the last row adds up the ones above it: a row under it would be left out. */
function addsUpAbove(row: Record<number, ICellData>, r: number): boolean {
  return Object.values(row).some((cell) => {
    if (typeof cell.v === "string" && /^\s*(grand\s+|sub)?totals?\b/i.test(cell.v)) return true;
    let found = false;
    if (cell.f) outsideQuotes(cell.f, (text) => text.replace(RANGE, (whole, sheet, _a, _b, from, _c, _d, to) => ((found ||= !sheet && Number(from) < Number(to) && Number(to) >= r - 1 && Number(to) <= r), whole)));
    return found;
  });
}

/** Makes a call's changes to one sheet of the workbook, in place, and says what they were. */
export function editBook(book: SheetBook, sheetName: string | undefined, edits: SheetEdits, patternFor: (format: string) => string): SheetEdited {
  const ids = book.sheetOrder.filter((id) => book.sheets[id]);
  const names = ids.map((id) => book.sheets[id]!.name ?? id);
  const at = sheetName === undefined ? (ids.length === 1 ? 0 : -1) : names.findIndex((name) => name.toLowerCase() === sheetName.trim().toLowerCase());
  if (at < 0) throw new Error(`${sheetName === undefined ? "Say which sheet" : `There's no sheet called "${sheetName}"`}. It has: ${names.join(", ")}.`);
  const sheet = book.sheets[ids[at]!]!;
  const cells = (sheet.cellData ??= {}) as Cells;
  const styleAt = (r: number, c: number): IStyleData | null => {
    const s = cells[r]?.[c]?.s;
    return ((typeof s === "string" ? book.styles[s] : s) as IStyleData | null | undefined) ?? null;
  };
  const put = (r: number, c: number, cell: ICellData) => {
    (cells[r] ??= {})[c] = cell;
  };
  const out: SheetEdited = { changed: [] };
  const merges = (sheet.mergeData ?? []) as Array<{ startRow: number; endRow: number; startColumn: number; endColumn: number }>;

  let count = 0;
  for (const change of edits.set ?? []) {
    const area = areaOf(change.cells, usedArea(cells));
    count += (area.bottom - area.top + 1) * (area.right - area.left + 1);
    if (count > MOST_SET) throw new Error(`That sets more than ${MOST_SET} cells. Write the sheet again with export_to_spreadsheet and its path as update.`);
    for (let r = area.top; r <= area.bottom; r++)
      for (let c = area.left; c <= area.right; c++) {
        const name = cellName(r, c);
        const merge = merges.find((m) => r >= m.startRow && r <= m.endRow && c >= m.startColumn && c <= m.endColumn);
        if (merge && (r !== merge.startRow || c !== merge.startColumn)) throw new Error(`${name} is inside the merged cell ${cellName(merge.startRow, merge.startColumn)}: set that one.`);
        const cell = cells[r]?.[c];
        const style = styleAt(r, c);
        const before = shown(cell, style);
        if (change.was !== undefined && !matches(change.was, cell, style)) throw new Error(`${name} holds ${before === null ? "nothing" : JSON.stringify(before)}, not ${JSON.stringify(change.was)}. Read the sheet's rows again (read_spreadsheet) before changing it. Nothing was changed.`);
        put(r, c, cellWith(change.value, name, r, style, cell));
        out.changed.push({ cell: name, before, after: shown(cells[r]![c], styleAt(r, c)) });
      }
  }

  if (edits.add_rows?.length) {
    const used = usedArea(cells);
    if (!used) throw new Error("That sheet is empty: make it with export_to_spreadsheet.");
    const last = used.bottom;
    if (addsUpAbove(cells[last] ?? {}, last)) throw new Error(`Row ${last + 1} adds up the rows above it, so rows after it would be left out. Write the whole sheet again with export_to_spreadsheet and its path as update, with the new rows above that one.`);
    if (last + edits.add_rows.length >= SHEET_ROWS_MOST) throw new Error(`A sheet holds ${SHEET_ROWS_MOST} rows at most here.`);
    const blanks: string[] = [];
    edits.add_rows.forEach((values, i) => {
      const r = last + 1 + i;
      if (values.length > used.right - used.left + 1) throw new Error(`Row ${r + 1} was given ${values.length} values and the sheet has ${used.right - used.left + 1} columns (${colLetter(used.left)} to ${colLetter(used.right)}). Add a column with add_columns first.`);
      for (let c = used.left; c <= used.right; c++) {
        const above = cells[last]?.[c];
        // It looks like the row above it, but for shading, which marks that row and not this one.
        const { bg: _bg, ...style } = (styleAt(last, c) ?? {}) as IStyleData;
        const cell = cellWith(values[c - used.left] ?? null, cellName(r, c), r, style, above);
        if (above?.f && !filled(cell)) blanks.push(cellName(r, c));
        if (Object.keys(cell).length) put(r, c, cell);
        if (filled(cell)) out.changed.push({ cell: cellName(r, c), before: null, after: shown(cell, styleAt(r, c)) });
      }
    });
    const end = last + edits.add_rows.length;
    out.rows_added = edits.add_rows.length === 1 ? String(end + 1) : `${last + 2}-${end + 1}`;
    if (blanks.length) out.left_blank_under_a_formula = blanks.slice(0, 20);
    const widened: string[] = [];
    for (const [i, id] of ids.entries()) {
      for (const [rowText, row] of Object.entries((book.sheets[id]!.cellData ?? {}) as Cells)) {
        // The last row's own formulas (a running total up to it) and the new rows' say what they mean already.
        if (i === at && Number(rowText) >= last) continue;
        for (const [colText, cell] of Object.entries(row)) {
          if (!cell.f) continue;
          const formula = outsideQuotes(cell.f, (text) =>
            text.replace(RANGE, (whole: string, named: string | undefined, a: string, b: string, from: string, c: string, d: string, to: string) => {
              const names_ = named === undefined ? i === at : named.replace(/^'|'$/g, "").replaceAll("''", "'").toLowerCase() === names[at]!.toLowerCase();
              if (!names_ || Number(to) !== last + 1 || Number(from) >= Number(to)) return whole;
              return `${named === undefined ? "" : `${named}!`}${a}${b}${from}:${c}${d}${end + 1}`;
            }),
          );
          if (formula === cell.f) continue;
          cell.f = formula;
          widened.push(`${i === at ? "" : `${names[i]}!`}${cellName(Number(rowText), Number(colText))}: ${formula}`);
        }
      }
    }
    if (widened.length) out.now_include_the_new_rows = widened.slice(0, 20);
  }

  for (const column of edits.add_columns ?? []) {
    const used = usedArea(cells);
    if (!used) throw new Error("That sheet is empty: make it with export_to_spreadsheet.");
    const c = used.right + 1;
    if (c >= SHEET_COLS_MOST) throw new Error(`A sheet holds ${SHEET_COLS_MOST} columns at most here.`);
    // A row of totals is no client or job: the column's values stop above it.
    const bottom = used.bottom > used.top + 1 && addsUpAbove(cells[used.bottom] ?? {}, used.bottom) ? used.bottom - 1 : used.bottom;
    if (column.values && column.values.length > bottom - used.top) throw new Error(`"${column.header}" was given ${column.values.length} values and there are ${bottom - used.top} rows under the headers.`);
    const head = styleAt(used.top, used.right);
    put(used.top, c, { v: column.header.slice(0, 200), t: 1, ...(head ? { s: head } : {}) });
    out.changed.push({ cell: cellName(used.top, c), before: null, after: column.header });
    const pattern = column.format ? patternFor(column.format) : null;
    for (let r = used.top + 1; r <= bottom; r++) {
      const beside = styleAt(r, used.right);
      const style: IStyleData = { ...(beside?.bg ? { bg: beside.bg } : {}), ...(pattern ? { n: { pattern }, ...(pattern === "@" ? {} : { ht: 3 }) } : {}) };
      const cell = cellWith((column.values ? column.values[r - used.top - 1] : column.value) ?? null, cellName(r, c), r, style, undefined);
      if (Object.keys(cell).length) put(r, c, cell);
      if (filled(cell)) out.changed.push({ cell: cellName(r, c), before: null, after: shown(cell, styleAt(r, c)) });
    }
    ((sheet.columnData ??= {}) as Record<number, { w: number }>)[c] = { w: Math.round(Math.min(40, Math.max(14, column.header.length + 2)) * 7 + 5) };
    (out.columns_added ??= []).push(colLetter(c));
  }

  let formatted = 0;
  for (const change of edits.format ?? []) {
    if (change.fill === undefined && change.bold === undefined && change.format === undefined) throw new Error(`Say what ${change.cells} should look like: fill, bold or format.`);
    if (change.fill && !/^#[0-9a-f]{6}$/i.test(change.fill)) throw new Error(`"${change.fill}" isn't a color: use one like #FFF3CD, or null for no shading.`);
    const area = areaOf(change.cells, usedArea(cells));
    formatted += (area.bottom - area.top + 1) * (area.right - area.left + 1);
    if (formatted > MOST_FORMATTED) throw new Error("That formats too many cells at once.");
    for (let r = area.top; r <= area.bottom; r++)
      for (let c = area.left; c <= area.right; c++) {
        const style: IStyleData = { ...(styleAt(r, c) ?? {}) };
        if (change.fill === null) delete style.bg;
        else if (change.fill) style.bg = { rgb: change.fill };
        if (change.bold !== undefined) {
          if (change.bold) style.bl = 1;
          else delete style.bl;
        }
        if (change.format !== undefined) style.n = { pattern: patternFor(change.format) };
        const { s: _s, ...cell } = cells[r]?.[c] ?? {};
        put(r, c, { ...cell, ...(Object.keys(style).length ? { s: style } : {}) });
      }
  }

  // What each formula came to was worked out before these changes: left in, the file would show the old
  // numbers until something recalculated it. With none, Excel and the grid work them out as they open it.
  for (const id of ids)
    for (const row of Object.values((book.sheets[id]!.cellData ?? {}) as Cells))
      for (const cell of Object.values(row))
        if (cell.f) {
          delete cell.v;
          delete cell.t;
        }
  return out;
}
