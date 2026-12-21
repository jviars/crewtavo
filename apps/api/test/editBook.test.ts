/**
 * Changing a spreadsheet where it stands (services/sheets/editBook.ts), each time through a real .xlsx
 * and back: only what was named changes, totals take in added rows, and a wrong cell stops it all.
 */
import { describe, expect, it } from "vitest";
import { bookFromSpec, FORMATS } from "../src/assistant-tools/files";
import { readOfficeFile } from "../src/services/files/officeRead";
import { editBook, type SheetEdits } from "../src/services/sheets/editBook";
import { sheetBookToXlsx, xlsxToSheetBook, type SheetBook } from "../src/services/sheets/sheetIO";

const patternFor = (format: string) => FORMATS[format]?.("$") ?? format;

/** Three clients with a worked-out price, and a summary that adds them up. */
async function prices(): Promise<SheetBook> {
  const book = bookFromSpec(
    [
      {
        name: "Clients",
        columns: [
          { key: "client", header: "Client" },
          { key: "last", header: "Last year", format: "money_whole" },
          { formula: "B{r}*1.1", header: "New price", format: "money_whole" },
          { key: "since", header: "Since", format: "date" },
        ],
        rows: [
          { client: "Dana Ruiz", last: 85, since: "2026-03-14" },
          { client: "Marcus Hale", last: 110, since: "2026-03-15" },
          { client: "Priya Shah", last: 150, since: "2026-03-16" },
        ],
        highlight: { key: "client", values: ["Priya Shah"] },
      },
      { name: "Summary", columns: [{ key: "what", header: "What" }, { key: "n", header: "Amount" }], rows: [{ what: "All of it", n: 0 }] },
    ],
    "Prices",
    "$",
  );
  editBook(book, "Summary", { set: [{ cells: "B2", value: "=SUM(Clients!C2:C4)" }, { cells: "B3", value: '=COUNTIF(Clients!$A$2:$A$4,"A2:A4")' }] }, patternFor);
  return xlsxToSheetBook(await sheetBookToXlsx(book), "Prices.xlsx");
}

/** A change made to the sheet and the file read back. */
async function changed(edits: SheetEdits, sheet = "Clients") {
  const book = await prices();
  const said = editBook(book, sheet, edits, patternFor);
  const bytes = await sheetBookToXlsx(book);
  const after = await xlsxToSheetBook(bytes, "Prices.xlsx");
  const cell = (name: string, on = "Clients") => {
    const at = /^([A-Z])(\d+)$/.exec(name)!;
    const ws = Object.values(after.sheets).find((s) => s.name === on)!;
    const found = (ws.cellData as Record<number, Record<number, { v?: unknown; f?: string; s?: string }>>)[Number(at[2]) - 1]?.[at[1]!.charCodeAt(0) - 65];
    return { v: found?.v, f: found?.f, style: (found?.s ? after.styles[found.s] : null) as { bg?: { rgb: string }; bl?: number; n?: { pattern: string } } | null };
  };
  return { said, cell, words: await readOfficeFile("cells", bytes) };
}

describe("setting cells", () => {
  it("changes the cell named, keeps its look, and leaves the rest alone", async () => {
    const { said, cell } = await changed({ set: [{ cells: "B3", value: 120, was: 110 }] });
    expect(said.changed).toEqual([{ cell: "B3", before: 110, after: 120 }]);
    expect(cell("B3")).toMatchObject({ v: 120, style: { n: { pattern: '"$"#,##0' } } });
    expect(cell("B2").v).toBe(85);
    expect(cell("C3").f).toBe("=B3*1.1");
  });

  it("puts a formula down a whole range, each with its own row", async () => {
    const { cell } = await changed({ set: [{ cells: "C2:C4", value: "=B{r}*1.05" }] });
    expect([cell("C2").f, cell("C3").f, cell("C4").f]).toEqual(["=B2*1.05", "=B3*1.05", "=B4*1.05"]);
  });

  it("refuses when the cell doesn't hold what was believed, naming what it does hold", async () => {
    await expect(changed({ set: [{ cells: "B2", value: 1, was: 85 }, { cells: "B3", value: 120, was: 85 }] })).rejects.toThrow("B3 holds 110, not 85");
  });

  it("takes a formula cell by its formula, its result, or both as the rows show it", async () => {
    for (const was of ["=B2*1.1", 93.5, "93.5 (=B2*1.1)"]) {
      const book = await prices();
      Object.assign((book.sheets.sheet1!.cellData as never as Record<number, Record<number, object>>)[1]![2]!, { v: 93.5, t: 2 });
      expect(() => editBook(book, "Clients", { set: [{ cells: "C2", value: "=B2*1.1", was }] }, patternFor), String(was)).not.toThrow();
    }
  });

  it("reads and writes a date as a day", async () => {
    const { said, cell } = await changed({ set: [{ cells: "D2", value: "2026-04-01", was: "2026-03-14" }] });
    expect(said.changed[0]).toEqual({ cell: "D2", before: "2026-03-14", after: "2026-04-01" });
    expect(typeof cell("D2").v).toBe("number");
  });

  it("won't put a number in as words among numbers, where totals would skip it", async () => {
    await expect(changed({ set: [{ cells: "B2", value: "$95" }] })).rejects.toThrow("plain number");
  });

  it("clears a cell with null, and names a cell or sheet it can't find", async () => {
    expect((await changed({ set: [{ cells: "A2", value: null }] })).cell("A2").v).toBeUndefined();
    await expect(changed({ set: [{ cells: "Clients!A2", value: 1 }] })).rejects.toThrow("isn't a cell or a range");
    await expect(changed({ set: [{ cells: "A2", value: 1 }] }, "Client")).rejects.toThrow("It has: Clients, Summary");
  });
});

describe("adding rows", () => {
  it("puts them under the last one, looking like it but unshaded, and widens the totals that ran to it", async () => {
    const { said, cell } = await changed({ add_rows: [["Tom Brooks", 90, "=B{r}*1.1", "2026-03-20"], ["Ana Diaz", 70]] });
    expect(said.rows_added).toBe("5-6");
    expect(cell("A5").v).toBe("Tom Brooks");
    expect(cell("C5").f).toBe("=B5*1.1");
    expect(cell("B5").style?.n?.pattern).toBe('"$"#,##0');
    expect(cell("A4").style?.bg?.rgb).toBe("#FFF3CD");
    expect(cell("A5").style?.bg).toBeUndefined();
    expect(cell("B2", "Summary").f).toBe("=SUM(Clients!C2:C6)");
    // The words in quotes aren't a range, and stay.
    expect(cell("B3", "Summary").f).toBe('=COUNTIF(Clients!$A$2:$A$6,"A2:A4")');
    expect(said.now_include_the_new_rows).toEqual(["Summary!B2: =SUM(Clients!C2:C6)", 'Summary!B3: =COUNTIF(Clients!$A$2:$A$6,"A2:A4")']);
    expect(said.left_blank_under_a_formula).toEqual(["C6"]);
  });

  it("leaves a running total in the last row, and another sheet's own ranges, as they were", async () => {
    const book = await prices();
    editBook(book, "Clients", { add_columns: [{ header: "So far", value: "=SUM(B$2:B{r})" }] }, patternFor);
    editBook(book, "Summary", { set: [{ cells: "A5", value: "=SUM(B2:B4)" }] }, patternFor);
    editBook(book, "Clients", { add_rows: [["Tom Brooks", 90]] }, patternFor);
    const at = (sheet: string, r: number, c: number) => (book.sheets[sheet]!.cellData as never as Record<number, Record<number, { f?: string }>>)[r]![c]!.f;
    expect([at("sheet1", 2, 4), at("sheet1", 3, 4)]).toEqual(["=SUM(B$2:B3)", "=SUM(B$2:B4)"]);
    expect(at("sheet2", 4, 0)).toBe("=SUM(B2:B4)");
  });

  it("refuses under a row that adds the others up", async () => {
    const book = await prices();
    editBook(book, "Clients", { add_rows: [["Total", "=SUM(B2:B4)"]] }, patternFor);
    expect(() => editBook(book, "Clients", { add_rows: [["Tom Brooks", 90]] }, patternFor)).toThrow("Row 5 adds up the rows above it");
  });

  it("refuses more values than there are columns", async () => {
    await expect(changed({ add_rows: [["a", 1, 2, null, "extra"]] })).rejects.toThrow("4 columns (A to D)");
  });
});

describe("adding columns and looks", () => {
  it("puts a column after the last one, for the rows and not a total under them", async () => {
    const book = await prices();
    editBook(book, "Clients", { add_rows: [["Total", "=SUM(B2:B4)"]] }, patternFor);
    const said = editBook(book, "Clients", { add_columns: [{ header: "Change", value: "=C{r}-B{r}", format: "money" }] }, patternFor);
    expect(said.columns_added).toEqual(["E"]);
    expect(said.changed.map((c) => c.cell)).toEqual(["E1", "E2", "E3", "E4"]);
    expect(said.changed[1]!.after).toBe("=C2-B2");
  });

  it("shades a whole row as far as it's filled, and takes shading off", async () => {
    const { cell } = await changed({ format: [{ cells: "2:2", fill: "#FDE2E1", bold: true }, { cells: "A4:D4", fill: null }] });
    expect(cell("D2").style).toMatchObject({ bg: { rgb: "#FDE2E1" }, bl: 1 });
    expect(cell("D2").v).toBeTypeOf("number");
    expect(cell("A4").style?.bg).toBeUndefined();
    await expect(changed({ format: [{ cells: "A1", fill: "yellow" }] })).rejects.toThrow("isn't a color");
  });

  it("drops what every formula came to before the change, so nothing shows an old total", async () => {
    const book = await prices();
    const total = (book.sheets.sheet2!.cellData as never as Record<number, Record<number, { v?: number; t?: number }>>)[1]![1]!;
    Object.assign(total, { v: 379.5, t: 2 });
    editBook(book, "Clients", { set: [{ cells: "B2", value: 100 }] }, patternFor);
    expect(total.v).toBeUndefined();
  });
});

describe("reading a sheet by its cells", () => {
  it("gives each row its number and keeps empty cells in their columns", async () => {
    const { words } = await changed({ set: [{ cells: "B3", value: null }] });
    expect(words).toContain("Sheet: Clients (filled to row 4)\nrow | A | B | C | D\n1 | Client | Last year | New price | Since\n2 | Dana Ruiz | 85 | =B2*1.1 | 2026-03-14\n3 | Marcus Hale |  | =B3*1.1 | 2026-03-15");
  });

  it("reads on from a row, of one sheet, and says what it left out", async () => {
    const rows = Array.from({ length: 700 }, (_, i) => ({ n: i + 1 }));
    const bytes = await sheetBookToXlsx(bookFromSpec([{ name: "Big", columns: [{ key: "n", header: "N" }], rows }], "Big", "$"));
    expect(await readOfficeFile("cells", bytes)).toContain("… rows 301 to 701 not shown");
    const on = await readOfficeFile("cells", bytes, { sheet: "big", from: 301 });
    expect(on).toContain("\n301 | 300\n");
    expect(on).toContain("… rows 601 to 701 not shown");
    await expect(readOfficeFile("cells", bytes, { sheet: "Other" })).rejects.toThrow("It has: Big");
  });
});
