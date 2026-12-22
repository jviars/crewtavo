/**
 * The files Tavo makes: spreadsheets, Word documents and PDFs, each built here on the server and
 * stored in the person's own chat folder, so what the model writes is the file's shape — never
 * the rows, which it would only re-type (wrongly, sometimes) and pay to write out.
 *
 * A spreadsheet's rows come two ways: `from`, the name of a lookup tool and its arguments, which
 * this runs again itself — the rows go from the database into the file without ever passing
 * through the model — or `rows` written out, for the small tables it assembled itself (a summary
 * sheet). A column is either a key in the row or a formula pattern with {r} where the row number
 * goes, so totals and prices are live when the file opens in Excel.
 */
import { randomUUID } from "node:crypto";
import type { ChatPartFile } from "@crewtavo/core/assistantChat";
import { z } from "zod";
import { adminClient } from "../lib/supabase";
import { DOCUMENT_STYLES, wordTable } from "../lib/wordDoc";
import { chatFolder } from "../services/chatFolder";
import { dateSerial, isDatePattern } from "../services/sheets/editBook";
import { sheetBookToXlsx, type SheetBook } from "../services/sheets/sheetIO";
import { reportPdf } from "../services/documentPdf";
import { companyArg, rows as fetchRows, tool, type ToolContext } from "./tool";
import type { ICellData, IStyleData } from "@univerjs/core";
import { Document, HeadingLevel, Packer, Paragraph, TextRun, type Table } from "docx";

/** The mark a made file travels on: a symbol, so the model's copy of the result never carries it (runTool picks it up). */
export const MADE_FILE = Symbol.for("crewtavo.madeFile");

/** Where in the workbook the sheets of one export sit, for the file card's "3 sheets · 64 clients". */
interface MadeMeta {
  sheets?: string[];
  rows?: number;
  bytes?: number;
}

/** The number formats a column may ask for. Money follows the business's currency. */
export const FORMATS: Record<string, (currency: string) => string> = {
  money: (currency) => `"${currency.replace(/"/g, "")}"#,##0.00`,
  money_whole: (currency) => `"${currency.replace(/"/g, "")}"#,##0`,
  number: () => "#,##0.##",
  whole: () => "#,##0",
  percent: () => "0.0%",
  date: () => "m/d/yyyy",
  text: () => "@",
};

/** A row's field, dotted into nested objects ("client.display_name"); nothing for missing or shaped values. */
function fieldOf(row: unknown, key: string): unknown {
  let at = row;
  for (const part of key.split(".")) {
    if (!at || typeof at !== "object" || Array.isArray(at)) return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return at;
}

/** The most rows one sheet takes, so a file can't eat memory. A lookup with more is cut there, and the file and the answer say so. */
export const SHEET_ROWS = 5_000;
/** How many rows each page after a lookup's first asks for: the most of these it gives at once. */
const PAGE_ROWS = [200, 100, 80, 50];
/** One sheet's rows, however they came: a list of plain objects. */
const rowList = (value: unknown): Array<Record<string, unknown>> =>
  (Array.isArray(value) ? value : []).filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && !Array.isArray(r));

/**
 * Where a lookup's rows are in what it came back with: the array itself, the named place, or the
 * first list of objects in it. A lookup that answers several lists wants the name.
 */
function rowsIn(result: unknown, pick: string | undefined): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return rowList(result);
  if (!result || typeof result !== "object") return [];
  if (pick) return rowList(fieldOf(result, pick));
  for (const value of Object.values(result as Record<string, unknown>)) {
    const found = rowList(value);
    if (found.length) return found;
  }
  return [];
}

/**
 * A made file into the person's own chat folder: the same place their attachments live, which
 * only they read, and which the answer names so the nightly upkeep keeps it. Throws when the
 * store refuses it.
 */
export async function storeMade(ctx: ToolContext, bytes: Uint8Array, extension: string, update?: string): Promise<string> {
  const folder = chatFolder(ctx.companyId, ctx.userId);
  // Updating writes over the file it made before, so the sheet open beside the chat is the new one. The
  // store lets people add files, never write over one, so that is the server's to do, as the grid's own
  // save is (routes/assistant.ts): only ever a file in this person's own chat folder, checked here.
  const over = update && update.startsWith(folder) && /^[0-9a-f-]{36}\.[a-z0-9]{1,8}$/.test(update.slice(folder.length)) ? update : null;
  const path = over ?? `${folder}${randomUUID()}.${extension}`;
  const store = over ? adminClient(ctx.env) : ctx.db;
  const { error } = await store.storage.from("files").upload(path, bytes, { contentType: MIME[extension] ?? "application/octet-stream", upsert: Boolean(over) });
  if (error) throw new Error("The file couldn't be stored. Try again.");
  return path;
}

const MIME: Record<string, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  jpg: "image/jpeg",
};

const columnInput = z.object({
  /** The row's field for this column, dotted for nested data. A formula column has no key. */
  key: z.string().max(80).optional(),
  /** What the column is called in the file. */
  header: z.string().min(1).max(60),
  /** A formula for each row with {r} where its row number goes ("MAX(95, ROUND(D{r}/10890*95, 0))"), instead of a key. */
  formula: z.string().max(200).optional(),
  /** money, money_whole, number, whole, percent, date or text; a raw Excel format works too. Money and numbers sit right. */
  format: z.string().max(40).optional(),
  /** Width in characters, 6–60. */
  width: z.number().min(6).max(60).optional(),
});

const sheetInput = z.object({
  name: z.string().min(1).max(31),
  /** The lookup tool whose result holds the rows, and its arguments. Run again here, every page of it: the rows never pass through the model. */
  from: z.object({ tool: z.string().max(60), args: z.record(z.string(), z.unknown()).optional(), pick: z.string().max(80).optional() }).optional(),
  /** Rows written out, for a table the model assembled itself (a summary). Small only: use from for anything looked up. */
  rows: z.array(z.record(z.string(), z.unknown())).max(200).optional(),
  columns: z.array(columnInput).min(1).max(40),
  /** Rows to shade: the row's key field is one of these values ("I shaded their rows"). A warm yellow unless a color is given. */
  highlight: z.object({ key: z.string().max(80), values: z.array(z.union([z.string(), z.number()])).max(200), color: z.string().max(9).optional() }).optional(),
});

/** The currency symbol the business uses, for money formats. */
export async function currencyOf(ctx: ToolContext): Promise<string> {
  const found = await fetchRows(ctx.db.from("companies").select("currency").eq("id", ctx.companyId).limit(1));
  return symbolOf(typeof found[0]?.currency === "string" ? found[0].currency : "USD");
}

/** "$" for USD: the company keeps its currency's code, and a price in a sheet is written with its symbol, as everywhere else. */
export function symbolOf(code: string): string {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: code, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((part) => part.type === "currency")?.value ?? code;
  } catch {
    return code;
  }
}

/** A sheet with its rows filled in. `cut`: said beside the headers, where rows had to be left out. `note`: more for the model to know about them. */
type FilledSheet = z.infer<typeof sheetInput> & { rows: Array<Record<string, unknown>>; cut?: string; note?: string };

/** The workbook snapshot one export spec describes, rows filled in, for sheetBookToXlsx. */
export function bookFromSpec(sheets: FilledSheet[], title: string, currency: string): SheetBook {
  const styles: Record<string, IStyleData> = {};
  const styleIds = new Map<string, string>();
  const styleId = (style: IStyleData): string => {
    const key = JSON.stringify(style);
    let id = styleIds.get(key);
    if (!id) {
      id = `s${styleIds.size + 1}`;
      styleIds.set(key, id);
      styles[id] = style;
    }
    return id;
  };
  const headerStyle = styleId({ bl: 1, cl: { rgb: "#FFFFFF" }, bg: { rgb: "#1D4A34" } } as IStyleData);
  const out: SheetBook = {
    id: `book-${randomUUID().slice(0, 8)}`,
    name: title,
    appVersion: "1.6.3",
    locale: "EN_US" as SheetBook["locale"],
    styles,
    sheetOrder: [],
    sheets: {},
  };
  sheets.forEach((spec, index) => {
    const id = `sheet${index + 1}`;
    out.sheetOrder.push(id);
    const cellData: Record<number, Record<number, ICellData>> = {};
    const columnData: Record<number, { w: number }> = {};
    const heads: Record<number, ICellData> = {};
    spec.columns.forEach((column, c) => {
      heads[c] = { v: column.header, t: 1, s: headerStyle };
      columnData[c] = { w: Math.round((column.width ?? 14) * 7 + 5) };
    });
    // At the top, a column clear of the table: nobody scrolls past thousands of rows to learn some are missing.
    if (spec.cut) heads[spec.columns.length + 1] = { v: spec.cut, t: 1 };
    cellData[0] = heads;
    // Rows Tavo shaded: the row's key field is one of the values it named. The fill goes on every
    // cell of the row, so it shows wherever the row is looked at, here or in Excel.
    const shade = spec.highlight?.color ?? "#FFF3CD";
    const shaded = spec.highlight ? new Set(spec.highlight.values.map((v) => String(v))) : null;
    spec.rows.forEach((row, i) => {
      const r = i + 2; // the person-facing row number: headers are row 1
      const isShaded = shaded && spec.highlight && shaded.has(String(fieldOf(row, spec.highlight.key) ?? "\u0000"));
      const cells: Record<number, ICellData> = {};
      spec.columns.forEach((column, c) => {
        const numeric = column.format !== "text";
        const format = column.format ? (FORMATS[column.format]?.(currency) ?? column.format) : null;
        const style: IStyleData = {};
        if (format && format !== "@") style.n = { pattern: format };
        if (format === "@") style.n = { pattern: "@" };
        if ((numeric && column.format !== undefined && column.format !== "text") || column.format?.startsWith("money")) style.ht = 3;
        if (isShaded) style.bg = { rgb: shade } as IStyleData["bg"];
        const s = Object.keys(style).length ? styleId(style) : undefined;
        if (column.formula) {
          const cell: ICellData = { f: `=${column.formula.replace(/^=/, "").replaceAll("{r}", String(r))}`, ...(s ? { s } : {}) };
          cells[c] = cell;
          return;
        }
        const value = column.key ? fieldOf(row, column.key) : undefined;
        if (value == null) {
          if (s) cells[c] = { s };
          else if (isShaded) cells[c] = { s: styleId({ bg: { rgb: shade } } as IStyleData) };
          return;
        }
        if (typeof value === "number" && Number.isFinite(value)) {
          cells[c] = { v: value, t: 2, ...(s ? { s } : {}) };
          return;
        }
        if (typeof value === "boolean") {
          cells[c] = { v: value ? 1 : 0, t: 3, ...(s ? { s } : {}) };
          return;
        }
        const text = typeof value === "string" ? value : Array.isArray(value) ? value.join(", ") : JSON.stringify(value);
        const datePattern = !column.format ? FORMATS.date!(currency) : format && isDatePattern(format) ? format : null;
        if (datePattern && typeof value === "string") {
          const serial = dateSerial(value);
          if (serial != null) {
            const dateStyle: IStyleData = { n: { pattern: datePattern }, ...(isShaded ? { bg: { rgb: shade } as IStyleData["bg"] } : {}) };
            cells[c] = { v: serial, t: 2, s: styleId(dateStyle) };
            return;
          }
        }
        cells[c] = { v: text.slice(0, 2000), t: 1, ...(s ? { s } : {}) };
      });
      if (Object.keys(cells).length) cellData[i + 1] = cells;
    });
    out.sheets[id] = {
      id,
      name: spec.name,
      rowCount: Math.max(100, spec.rows.length + 20),
      columnCount: Math.max(26, spec.columns.length + 4),
      cellData,
      columnData: columnData as never,
      defaultColumnWidth: 88,
      defaultRowHeight: 24,
    };
  });
  return out;
}

/** What one export built, for the file card and the audit. */
interface BuiltFile {
  file: ChatPartFile;
  /** A line or two of what went in, which is all the model is told about the rows. */
  summary: Record<string, unknown>;
}

/**
 * One spreadsheet built and stored. The summary counts rows and totals numeric columns — enough
 * for "about $7,480 if everyone books again" without a row passing through the model.
 */
export async function buildSpreadsheet(ctx: ToolContext, title: string, sheets: FilledSheet[], update?: string): Promise<BuiltFile> {
  const currency = await currencyOf(ctx);
  const book = bookFromSpec(sheets, title, currency);
  const bytes = await sheetBookToXlsx(book);
  const path = await storeMade(ctx, bytes, "xlsx", update);
  const totals: Record<string, number> = {};
  let rowsWritten = 0;
  sheets.forEach((spec, index) => {
    rowsWritten += spec.rows.length;
    spec.columns.forEach((column, c) => {
      if (!column.key || !column.format?.startsWith("money")) return;
      const sum = spec.rows.reduce((n, row) => {
        const v = fieldOf(row, column.key!);
        return n + (typeof v === "number" && Number.isFinite(v) ? v : 0);
      }, 0);
      if (sum) totals[`${spec.name} ${column.header}`] = Math.round(sum * 100) / 100;
    });
  });
  const file: ChatPartFile = {
    path,
    name: `${title.replace(/\.xlsx$/i, "")}.xlsx`,
    kind: "spreadsheet",
    meta: { sheets: sheets.map((s) => s.name), rows: rowsWritten, bytes: bytes.byteLength },
  };
  return {
    file,
    summary: {
      file: file.name,
      path,
      sheets: sheets.map((s) => ({ name: s.name, rows: s.rows.length, ...(s.cut && { cut: s.cut }), ...(s.note && { note: s.note }) })),
      rows_written: rowsWritten,
      ...(Object.keys(totals).length ? { column_totals: totals } : {}),
    },
  };
}

type Lookups = Record<string, { area?: string; destructive?: boolean; input: z.ZodType; run: (ctx: ToolContext, args: unknown) => Promise<unknown> }>;

/**
 * One sheet input's rows: what was written out, or its lookup run again here, page after page
 * (next_offset) to the last one or SHEET_ROWS. A `limit` in the lookup's arguments is how many rows
 * were asked for, unless it's the most the lookup gives at once: that's asking for all it has.
 */
async function resolveRows(ctx: ToolContext, spec: z.infer<typeof sheetInput>, all: Lookups): Promise<Pick<FilledSheet, "rows" | "cut" | "note">> {
  if (!spec.from) return { rows: rowList(spec.rows) };
  const { tool: name, args: given = {}, pick } = spec.from;
  const t = all[name];
  if (!t) throw new Error(`There's no tool called ${name}.`);
  if (t.area || t.destructive) throw new Error(`${name} changes things; only lookups can fill a sheet.`);
  const parsed = t.input.safeParse(given);
  if (!parsed.success) throw new Error(`The arguments for ${name} aren't valid: ${parsed.error.issues.slice(0, 3).map((i) => i.message).join("; ")}`);
  const accepts = (args: Record<string, unknown>) => t.input.safeParse({ ...given, ...args }).success;
  const some = typeof given.limit === "number" && accepts({ limit: given.limit + 1 });
  const size = PAGE_ROWS.find((limit) => accepts({ limit }));
  const found: Array<Record<string, unknown>> = [];
  let at = typeof given.offset === "number" ? given.offset : 0;
  let next: number | null = null;
  let total: number | null = null;
  let note: string | undefined;
  for (let args = parsed.data; ; args = t.input.parse({ ...given, offset: at, ...(size && { limit: size }) })) {
    const result = (await t.run(ctx, args)) as { next_offset?: unknown; total?: unknown; note?: unknown } | null;
    const page = rowsIn(result, pick);
    found.push(...page);
    if (typeof result?.total === "number") total = result.total;
    if (typeof result?.note === "string") note = result.note;
    // Only ever on: a lookup that answered the same place again would never end.
    next = page.length && typeof result?.next_offset === "number" && result.next_offset > at ? result.next_offset : null;
    if (next === null || some || found.length >= SHEET_ROWS) break;
    at = next;
  }
  if (!found.length) throw new Error(`${name} came back with no rows.`);
  const rows = found.slice(0, SHEET_ROWS);
  const over = found.length - rows.length;
  if (next === null && !over) return { rows, note };
  // How many didn't go in, where the lookup says how many it has.
  const left = next === null ? over : total === null ? null : total - next + over;
  const more = left === null ? "more rows" : `${left.toLocaleString("en-US")} more`;
  const say = (words: string) => [words, note].filter(Boolean).join(" ");
  if (some) return { rows, note: say(`${name} has ${more} past the limit in args. For every row, leave limit out.`) };
  const rest = next === null ? "" : `, or add a sheet whose args have offset ${(typeof given.offset === "number" ? given.offset : 0) + SHEET_ROWS}`;
  return {
    rows,
    cut: `Cut short at ${SHEET_ROWS.toLocaleString("en-US")} rows: ${more} aren't here, so any total is of these rows only.`,
    note: say(`Tell the person it's cut short. For the rest, narrow the lookup on each sheet (by status or date, say)${rest}.`),
  };
}

export const fileTools = {
  export_to_spreadsheet: tool({
    description:
      "Make a real spreadsheet (.xlsx) the person can open in Excel or Google Sheets, with live formulas. NEVER type rows you can look up: give `from` the lookup tool and its arguments, and every row it has goes in straight from the database, up to 5,000 a sheet (the answer says if any were left out; put a limit in args only when they want just the first few). Write `rows` yourself only for small tables you assembled (a summary). Columns are a key in each row (dotted for nested fields) or a formula pattern with {r} for the row number. To change a spreadsheet you made before, use edit_spreadsheet where you have it: it changes only the cells you name and keeps what the person typed. Only to sort it, or to put rows or columns in the middle or take them out, pass its `path` as `update` here and write every sheet again as it should now be (never a new copy), and tell the person that anything they typed in it themselves was written over. Shade rows you picked out with the sheet's `highlight` (the key field and the values to match), and say what the marks mean. The file appears in the chat; say what it holds in a sentence.",
    input: z.object({
      title: z.string().min(1).max(80),
      sheets: z.array(sheetInput).min(1).max(5),
      /** The path an earlier export_to_spreadsheet answered with: write over that file instead of making a new one. */
      update: z.string().max(200).optional(),
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      const { TOOLS } = await import("./index");
      const sheets = [];
      for (const spec of a.sheets) sheets.push({ ...spec, ...(await resolveRows(ctx, spec, TOOLS as never)) });
      if (!sheets.some((s) => s.rows.length)) throw new Error("Every sheet came out empty.");
      const built = await buildSpreadsheet(ctx, a.title, sheets, a.update);
      return { ...built.summary, [MADE_FILE]: built.file };
    },
  }),

  export_to_document: tool({
    description: "Make a Word document (.docx): headings, paragraphs, bullet lists and small tables. The file appears in the chat.",
    input: z.object({
      title: z.string().min(1).max(80),
      sections: z
        .array(
          z.object({
            heading: z.string().max(120).optional(),
            paragraphs: z.array(z.string().max(4000)).max(30).optional(),
            bullets: z.array(z.string().max(500)).max(60).optional(),
            table: z.object({ columns: z.array(z.string().max(60)).min(1).max(12), rows: z.array(z.array(z.string().max(500))).max(200) }).optional(),
          }),
        )
        .min(1)
        .max(40),
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      const children: Array<Paragraph | Table> = [];
      children.push(new Paragraph({ text: a.title, heading: HeadingLevel.TITLE }));
      for (const section of a.sections) {
        if (section.heading) children.push(new Paragraph({ text: section.heading, heading: HeadingLevel.HEADING_2 }));
        for (const text of section.paragraphs ?? []) children.push(new Paragraph({ children: [new TextRun(text)], spacing: { after: 120 } }));
        for (const bullet of section.bullets ?? []) children.push(new Paragraph({ children: [new TextRun(bullet)], bullet: { level: 0 } }));
        if (section.table) {
          children.push(wordTable(section.table.columns, section.table.rows.map((row) => row.slice(0, section.table!.columns.length).map((text) => ({ text })))));
        }
      }
      const doc = new Document({ styles: DOCUMENT_STYLES, sections: [{ children }], title: a.title });
      const bytes = new Uint8Array(await Packer.toBuffer(doc));
      const path = await storeMade(ctx, bytes, "docx");
      const file: ChatPartFile = { path, name: `${a.title.replace(/\.docx$/i, "")}.docx`, kind: "document", meta: { bytes: bytes.byteLength } };
      return { file: file.name, sections: a.sections.length, [MADE_FILE]: file };
    },
  }),

  export_to_pdf: tool({
    description:
      "Make a PDF the person can print or send: a title, figures worth reading out (stats), and tables. Write the numbers yourself — they are few — or look them up first. The file appears in the chat.",
    input: z.object({
      title: z.string().min(1).max(120),
      subtitle: z.string().max(160).optional(),
      stats: z.array(z.object({ label: z.string().max(80), value: z.string().max(60), note: z.string().max(120).optional() })).max(12).optional(),
      tables: z
        .array(
          z.object({
            title: z.string().max(120),
            columns: z.array(z.object({ label: z.string().max(60), num: z.boolean().optional() })).min(1).max(10),
            rows: z.array(z.array(z.string().max(300))).max(500),
          }),
        )
        .max(8)
        .optional(),
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      if (!a.stats?.length && !a.tables?.length) throw new Error("A PDF needs figures or a table.");
      const business = await fetchRows(ctx.db.from("companies").select("name, country").eq("id", ctx.companyId).limit(1));
      const today = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: ctx.timezone });
      const us = !business[0]?.country || ["US", "CA"].includes(business[0].country);
      const pdf = await reportPdf({
        company: business[0]?.name ?? "",
        title: a.title,
        subtitle: a.subtitle ?? "",
        footer: `Made ${today}`,
        paper: us ? "us-letter" : "a4",
        stats: (a.stats ?? []).map((s) => ({ label: s.label, value: s.value, note: s.note ?? null })),
        tables: (a.tables ?? []).map((t) => ({
          title: t.title,
          count: null,
          empty: "",
          more: null,
          columns: t.columns.map((col) => ({ label: col.label, num: col.num ?? false })),
          rows: t.rows.map((row) => row.map((cell) => String(cell))),
        })),
      });
      const bytes = new Uint8Array(pdf);
      const path = await storeMade(ctx, bytes, "pdf");
      const file: ChatPartFile = { path, name: `${a.title.replace(/\.pdf$/i, "")}.pdf`, kind: "pdf", meta: { bytes: bytes.byteLength } };
      return { file: file.name, tables: a.tables?.length ?? 0, [MADE_FILE]: file };
    },
  }),
};
