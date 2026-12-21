/**
 * Reading and changing the spreadsheets of a Tavo chat where they stand: a sheet Tavo made (files.ts),
 * open beside the chat or not, is changed cell by cell in its own file, so what the person typed in it
 * stays and nothing already there is written out again by the AI. Only Tavo's own chat has these: the
 * sheet's screen is there, and the chat says which files are its own (ctx.chatSheets).
 *
 * A workbook the person sent is read, never written over: the trip through the grid's own shape
 * (sheetIO.ts) leaves out what it doesn't know, such as charts, and their file stays theirs.
 */
import type { ChatPartFile } from "@crewtavo/core/assistantChat";
import { z } from "zod";
import { adminClient } from "../lib/supabase";
import { chatFolder } from "../services/chatFolder";
import { readOfficeFile } from "../services/files/officeRead";
import { editBook, type SheetEdited } from "../services/sheets/editBook";
import { sheetBookToXlsx, sheetFingerprint, xlsxToSheetBook, type SheetBook } from "../services/sheets/sheetIO";
import { currencyOf, FORMATS, MADE_FILE, storeMade } from "./files";
import { companyArg, tool, type ToolContext } from "./tool";

/** The most changed cells told back to the AI: enough to see a wrong row, not a sheet's worth. */
const MOST_TOLD = 40;

/** The chat's spreadsheet by that path or name, from the server's own record of the chat's files, never the AI's word for where one is. */
async function sheetOf(ctx: ToolContext, asked: string): Promise<{ path: string; name: string; made: boolean }> {
  if (!ctx.chatSheets) throw new Error("Only Tavo's own chat in Crewtavo can do this.");
  const folder = chatFolder(ctx.companyId, ctx.userId);
  const mine = ctx.chatSheets().reverse().filter((f) => f.path.startsWith(folder) && /^[0-9a-f-]{36}\.xlsx$/.test(f.path.slice(folder.length)));
  const wanted = asked.trim();
  const found = mine.find((f) => f.path === wanted) ?? mine.find((f) => f.name.toLowerCase() === wanted.toLowerCase());
  if (!found) {
    const names = [...new Map(mine.map((f) => [f.path, `${f.name} (${f.path})`])).values()];
    throw new Error(names.length ? `There's no spreadsheet "${asked}" in this chat. It has: ${names.slice(0, 8).join("; ")}.` : "There's no spreadsheet in this chat.");
  }
  if (mine.some((f) => f.path === found.path && f.made)) return { ...found, made: true };
  // Open beside a chat that didn't make it: one Tavo made is named by the answer that did, in a chat of
  // this person's own (what their own sign-in can read). A file they sent is only ever named by their message.
  const { data } = await ctx.db.from("assistant_messages").select("id").eq("role", "assistant").contains("files", JSON.stringify([{ path: found.path }])).limit(1);
  return { ...found, made: Boolean(data?.length) };
}

async function bytesOf(ctx: ToolContext, path: string): Promise<Uint8Array> {
  const { data, error } = await adminClient(ctx.env).storage.from("files").download(path);
  if (error || !data) throw new Error("That spreadsheet isn't there anymore.");
  return new Uint8Array(await data.arrayBuffer());
}

const cellValue = z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]);

export const sheetTools = {
  read_spreadsheet: tool({
    description:
      "Read a spreadsheet of this chat (one you made, or one the person sent) with its row numbers and column letters, as it is now, the person's own typing included. Use it before edit_spreadsheet when the sheet isn't open on their screen, and to see rows past the ones shown.",
    input: z.object({
      /** The spreadsheet's path (or its name), as export_to_spreadsheet or the note about their screen gave it. */
      path: z.string().min(1).max(300),
      sheet: z.string().max(31).optional().describe("One sheet's name. Every sheet when left out."),
      from_row: z.number().int().min(1).max(5000).optional().describe("The row to start at; 300 are read at a time."),
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      const file = await sheetOf(ctx, a.path);
      return { file: file.name, path: file.path, rows: await readOfficeFile("cells", await bytesOf(ctx, file.path), { sheet: a.sheet, from: a.from_row }) };
    },
  }),

  edit_spreadsheet: tool({
    description:
      "Change a spreadsheet you made, in its own file: only the cells you name change, and the rest stays as the person left it. Say cells by the row numbers and column letters you were shown (F4, A2:F2, 5:5 for a whole row, C:C for a whole column). `set` puts a value or a live formula (\"=D{r}*1.05\", {r} being each cell's row) in cells; give `was`, what you believe the cell holds, when you change one cell, so a wrong row is caught. `add_rows` puts rows under the last one, values in column order; give a formula for a column the rows above work out. `add_columns` puts a column after the last one, one value or formula for every row or a list. `format` shades (fill), bolds or sets a number format. All of it is done or none. Numbers go in as numbers and dates as YYYY-MM-DD. It can't sort, or put rows or columns in the middle or take them out: that's export_to_spreadsheet with `update`.",
    input: z.object({
      /** The spreadsheet's path (or its name), as export_to_spreadsheet or the note about their screen gave it. */
      path: z.string().min(1).max(300),
      sheet: z.string().max(31).optional().describe("The sheet's name; needed when there's more than one."),
      set: z.array(z.object({ cells: z.string().min(1).max(30), value: cellValue, was: cellValue.optional() })).max(300).optional(),
      add_rows: z.array(z.array(cellValue).max(200)).max(200).optional(),
      add_columns: z.array(z.object({ header: z.string().min(1).max(60), value: cellValue.optional(), values: z.array(cellValue).max(2000).optional(), format: z.string().max(40).optional() })).max(10).optional(),
      /** money, money_whole, number, whole, percent, date or text, or a raw Excel format; fill is a color like #FFF3CD, null for none. */
      format: z.array(z.object({ cells: z.string().min(1).max(30), fill: z.string().max(9).nullable().optional(), bold: z.boolean().optional(), format: z.string().max(40).optional() })).max(100).optional(),
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      if (!a.set?.length && !a.add_rows?.length && !a.add_columns?.length && !a.format?.length) throw new Error("Say what to change: set, add_rows, add_columns or format.");
      const file = await sheetOf(ctx, a.path);
      if (!file.made) throw new Error(`${file.name} is the person's own file, so it stays as it is. Make them a new spreadsheet with the change (export_to_spreadsheet), and say theirs wasn't touched.`);
      const currency = await currencyOf(ctx);
      const patternFor = (format: string) => FORMATS[format]?.(currency) ?? format;
      let bytes: Uint8Array;
      let book: SheetBook;
      let edited: SheetEdited;
      // The person may be typing in the grid, which saves over the same file: if it changed while this
      // worked, the changes are made again on what's there now, so neither writes over the other.
      for (let tries = 0; ; tries++) {
        const read = await bytesOf(ctx, file.path);
        book = await xlsxToSheetBook(read, file.name);
        edited = editBook(book, a.sheet, a, patternFor);
        bytes = await sheetBookToXlsx(book);
        if ((await sheetFingerprint(await bytesOf(ctx, file.path))) === (await sheetFingerprint(read))) break;
        if (tries === 2) throw new Error("The person is changing this spreadsheet right now, so nothing was changed. Try again.");
      }
      await storeMade(ctx, bytes, "xlsx", file.path);
      const sheets = book.sheetOrder.map((id) => book.sheets[id]!);
      const made: ChatPartFile = {
        path: file.path,
        name: file.name,
        kind: "spreadsheet",
        meta: { sheets: sheets.map((s) => s.name ?? ""), rows: sheets.reduce((n, s) => n + Math.max(0, Object.keys(s.cellData ?? {}).length - 1), 0), bytes: bytes.byteLength },
      };
      const { changed, ...rest } = edited;
      return {
        file: file.name,
        path: file.path,
        ...rest,
        changed: changed.slice(0, MOST_TOLD),
        ...(changed.length > MOST_TOLD ? { and_more_cells: changed.length - MOST_TOLD } : {}),
        [MADE_FILE]: made,
      };
    },
  }),
};
