/**
 * The files Tavo makes (assistant-tools/files.ts): a spreadsheet's rows go from the database into
 * the file without passing through the model, formulas are live, the Word document and the PDF are
 * real files, and each lands in the person's own chat folder.
 */
import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";
import { fileTools, MADE_FILE, symbolOf } from "../src/assistant-tools/files";
import type { ToolContext } from "../src/assistant-tools/tool";
import { memoryClient, memoryDb, type MemoryDb } from "./fixtures/memoryDb";

// The store as it is: a person may add a file to their folder and never write over one (no update rule on
// the files bucket), so only the server's own client can.
const server = vi.hoisted(() => ({ world: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<object>()), adminClient: () => memoryClient(server.world as MemoryDb) }));

const COMPANY = "11111111-1111-1111-1111-111111111111";
const USER = "22222222-2222-2222-2222-222222222222";

function worldWith(rows: Record<string, unknown[]>): MemoryDb {
  return memoryDb({
    companies: [{ id: COMPANY, name: "Green Acres", currency: "USD", country: "US" }],
    ...rows,
  });
}

function personClient(world: MemoryDb) {
  const client = memoryClient(world);
  const files = client.storage.from();
  const upload = async (path: string, body: Uint8Array) => (world.files[path] ? { data: null, error: { message: "new row violates row-level security policy" } } : files.upload(path, body));
  return { ...client, storage: { from: () => ({ ...files, upload }) } };
}

function ctxOf(world: MemoryDb): ToolContext {
  server.world = world;
  return {
    db: personClient(world) as never,
    env: {} as never,
    userId: USER,
    companyId: COMPANY,
    timezone: "America/Chicago",
    role: "owner",
    permissions: [],
    access: null,
    origin: "https://app.crewtavo.com",
    assistants: { enabled: true, read_only: false },
  };
}

async function readXlsx(bytes: Uint8Array): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  return wb;
}

describe("export_to_spreadsheet", () => {
  it("fills a sheet from a lookup's rows, which never enter what the model is shown", async () => {
    const world = worldWith({
      requests: [
        { id: "r1", company_id: COMPANY, number: 11, title: "Aeration", status: "new", source: "form", created_at: "2026-12-01" },
        { id: "r2", company_id: COMPANY, number: 12, title: "Overseeding", status: "quoted", source: "form", created_at: "2026-12-02" },
      ],
    });
    const worldRef = world;
    const ctx = ctxOf(worldRef);
    const result = (await fileTools.export_to_spreadsheet.run(ctx, {
      title: "Spring requests",
      sheets: [
        {
          name: "Requests",
          from: { tool: "list_requests", args: {} },
          columns: [
            { key: "number", header: "Number", format: "whole" },
            { key: "title", header: "Title", width: 30 },
            { key: "status", header: "Status" },
          ],
        },
      ],
    })) as Record<string | symbol, unknown>;
    const file = result[MADE_FILE] as { path: string; name: string; kind: string };
    expect(file.kind).toBe("spreadsheet");
    expect(file.name).toBe("Spring requests.xlsx");
    // the file is in the person's own chat folder
    expect(file.path).toMatch(new RegExp(`^${COMPANY}/ai-chat/${USER}/[0-9a-f-]+\\.xlsx$`));
    const bytes = world.files[file.path];
    expect(bytes).toBeTruthy();
    const wb = await readXlsx(bytes!);
    const ws = wb.getWorksheet("Requests")!;
    expect(ws.getCell("A1").value).toBe("Number");
    expect(ws.getCell("A1").font?.bold).toBe(true);
    expect(ws.getCell("B2").value).toBe("Aeration");
    // the rows are not in what the model is shown: only counts and the file's name
    const json = JSON.stringify(result);
    expect(json).not.toContain("Aeration");
    expect(json).not.toContain("Overseeding");
    expect(json).toContain("rows_written");
    expect((result.sheets as Array<{ rows: number }>)[0].rows).toBe(2);
  });

  it("writes formula columns live, with {r} as the row number", async () => {
    const world = worldWith({});
    const ctx = ctxOf(world);
    const result = (await fileTools.export_to_spreadsheet.run(ctx, {
      title: "Prices",
      sheets: [
        {
          name: "Clients",
          rows: [
            { client: "Dana Ruiz", lawn: 9800, last: 85 },
            { client: "Priya Shah", lawn: 21500, last: 150 },
          ],
          columns: [
            { key: "client", header: "Client", width: 24 },
            { key: "lawn", header: "Lawn (sq ft)", format: "whole" },
            { key: "last", header: "Last year", format: "money_whole" },
            { formula: "MAX(95, ROUND(B{r}/10890*95, 0))", header: "New price", format: "money_whole" },
          ],
        },
      ],
    })) as Record<string | symbol, unknown>;
    const file = result[MADE_FILE] as { path: string };
    const wb = await readXlsx(world.files[file.path]!);
    const ws = wb.getWorksheet("Clients")!;
    const d2 = ws.getCell("D2").value as ExcelJS.CellFormulaValue;
    expect(d2.formula).toBe("MAX(95, ROUND(B2/10890*95, 0))");
    const d3 = ws.getCell("D3").value as ExcelJS.CellFormulaValue;
    expect(d3.formula).toBe("MAX(95, ROUND(B3/10890*95, 0))");
    // money formats carry the business's currency
    expect(ws.getCell("C2").numFmt).toBe('"$"#,##0');
    expect(ws.getCell("D2").numFmt).toBe('"$"#,##0');
  });

  it("turns ISO dates into real date cells", async () => {
    const world = worldWith({});
    const result = (await fileTools.export_to_spreadsheet.run(ctxOf(world), {
      title: "Dates",
      sheets: [
        {
          name: "Visits",
          rows: [{ when: "2026-03-14" }],
          columns: [{ key: "when", header: "Last aeration", format: "date" }],
        },
      ],
    })) as Record<string | symbol, unknown>;
    const file = result[MADE_FILE] as { path: string };
    const wb = await readXlsx(world.files[file.path]!);
    const cell = wb.getWorksheet("Visits")!.getCell("A2");
    // stored as a serial with a date format, which ExcelJS reads back as a date
    expect(cell.value).toEqual(new Date(Date.UTC(2026, 2, 14)));
    expect(cell.numFmt).toBe("m/d/yyyy");
  });

  it("makes a real date of one asked for in its own Excel format, and leaves other words alone", async () => {
    const world = worldWith({});
    const result = (await fileTools.export_to_spreadsheet.run(ctxOf(world), {
      title: "Calls",
      sheets: [
        {
          name: "Calls",
          rows: [{ on: "2026-12-28", code: "2026-12-28", id: "2026-12-28" }],
          columns: [
            { key: "on", header: "Call back", format: "mmm d, yyyy" },
            { key: "code", header: "Code", format: "text" },
            { key: "id", header: "Id", format: '"day" 000' },
          ],
        },
      ],
    })) as Record<string | symbol, unknown>;
    const wb = await readXlsx(world.files[(result[MADE_FILE] as { path: string }).path]!);
    const row = wb.getWorksheet("Calls")!.getRow(2);
    expect(row.getCell(1).value).toEqual(new Date(Date.UTC(2026, 11, 28)));
    expect(row.getCell(1).numFmt).toBe("mmm d, yyyy");
    expect(row.getCell(2).value).toBe("2026-12-28");
    expect(row.getCell(3).value).toBe("2026-12-28");
  });

  it("refuses to fill a sheet from a tool that changes things", async () => {
    const world = worldWith({});
    await expect(
      fileTools.export_to_spreadsheet.run(ctxOf(world), {
        title: "Bad",
        sheets: [{ name: "X", from: { tool: "create_request", args: {} }, columns: [{ key: "id", header: "id" }] }],
      }),
    ).rejects.toThrow(/changes things|valid/);
  });

  it("shades the rows its highlight names, fill and all, in the file itself", async () => {
    const world = worldWith({});
    const result = (await fileTools.export_to_spreadsheet.run(ctxOf(world), {
      title: "Shaded",
      sheets: [
        {
          name: "Clients",
          rows: [
            { client: "Grace Whitfield", price: 227 },
            { client: "Priya Shah", price: 188 },
            { client: "Ben Carter", price: 165 },
            { client: "Dana Ruiz", price: 95 },
          ],
          columns: [
            { key: "client", header: "Client" },
            { key: "price", header: "New price", format: "money_whole" },
          ],
          highlight: { key: "client", values: ["Grace Whitfield", "Priya Shah", "Ben Carter"] },
        },
      ],
    })) as Record<string | symbol, unknown>;
    const file = result[MADE_FILE] as { path: string };
    const wb = await readXlsx(world.files[file.path]!);
    const ws = wb.getWorksheet("Clients")!;
    // rows 2-4 shaded, row 5 plain; the money format survives the fill
    expect((ws.getCell("A2").fill as ExcelJS.FillPattern)?.fgColor?.argb).toMatch(/FFF3CD$/);
    expect((ws.getCell("B3").fill as ExcelJS.FillPattern)?.fgColor?.argb).toMatch(/FFF3CD$/);
    expect(ws.getCell("B3").numFmt).toBe('"$"#,##0');
    expect(ws.getCell("A5").fill).toBeFalsy();
  });

  it("writes over the file it made before when update names it, never another copy", async () => {
    const world = worldWith({});
    const ctx = ctxOf(world);
    const first = (await fileTools.export_to_spreadsheet.run(ctx, {
      title: "Prices",
      sheets: [{ name: "Clients", rows: [{ client: "A", price: 95 }], columns: [{ key: "client", header: "Client" }, { key: "price", header: "Price" }] }],
    })) as Record<string | symbol, unknown>;
    const path = (first[MADE_FILE] as { path: string }).path;
    // the model is told the path, so it can update the file later
    expect(first.path).toBe(path);
    const before = Object.keys(world.files).length;
    const second = (await fileTools.export_to_spreadsheet.run(ctx, {
      title: "Prices",
      update: path,
      sheets: [{ name: "Clients", rows: [{ client: "A", price: 105 }], columns: [{ key: "client", header: "Client" }, { key: "price", header: "Price" }] }],
    })) as Record<string | symbol, unknown>;
    expect((second[MADE_FILE] as { path: string }).path).toBe(path);
    expect(Object.keys(world.files)).toHaveLength(before);
    const wb = await readXlsx(world.files[path]!);
    expect(wb.getWorksheet("Clients")!.getCell("B2").value).toBe(105);
    // a path outside the person's own folder is never written: a new file is made instead
    const third = (await fileTools.export_to_spreadsheet.run(ctx, {
      title: "Prices",
      update: "someone-else/ai-chat/u9/11111111-1111-4111-8111-111111111111.xlsx",
      sheets: [{ name: "Clients", rows: [{ client: "A", price: 1 }], columns: [{ key: "client", header: "Client" }] }],
    })) as Record<string | symbol, unknown>;
    const thirdPath = (third[MADE_FILE] as { path: string }).path;
    expect(thirdPath).not.toBe("someone-else/ai-chat/u9/11111111-1111-4111-8111-111111111111.xlsx");
    expect(thirdPath).toMatch(new RegExp(`^${COMPANY}/ai-chat/${USER}/`));
  });

  it("writes prices with the currency's symbol, not its code", () => {
    expect(["USD", "CAD", "GBP", "EUR", "CHF"].map(symbolOf)).toEqual(["$", "$", "£", "€", "CHF"]);
  });

  it("counts totals of money columns for the answer's words", async () => {
    const world = worldWith({});
    const result = (await fileTools.export_to_spreadsheet.run(ctxOf(world), {
      title: "Totals",
      sheets: [
        {
          name: "Clients",
          rows: [
            { client: "A", price: 95 },
            { client: "B", price: 124 },
          ],
          columns: [
            { key: "client", header: "Client" },
            { key: "price", header: "New price", format: "money_whole" },
          ],
        },
      ],
    })) as Record<string | symbol, unknown>;
    expect((result.column_totals as Record<string, number>)["Clients New price"]).toBe(219);
  });
});

describe("export_to_document", () => {
  it("makes a real Word file in the chat folder", async () => {
    const world = worldWith({});
    const result = (await fileTools.export_to_document.run(ctxOf(world), {
      title: "Letter to clients",
      sections: [{ heading: "Spring prices", paragraphs: ["Your new price is on the attached sheet."], bullets: ["Aeration", "Overseeding"] }],
    })) as Record<string | symbol, unknown>;
    const file = result[MADE_FILE] as { path: string; name: string; kind: string };
    expect(file.kind).toBe("document");
    const bytes = world.files[file.path]!;
    // a .docx is a zip
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes.byteLength).toBeGreaterThan(1000);
  });
});

describe("export_to_pdf", () => {
  it("makes a real PDF with its figures and tables", async () => {
    const world = worldWith({});
    const result = (await fileTools.export_to_pdf.run(ctxOf(world), {
      title: "Spring price increases",
      stats: [{ label: "Clients", value: "64" }, { label: "New prices total", value: "$7,480" }],
      tables: [{ title: "Biggest increases", columns: [{ label: "Client" }, { label: "Increase", num: true }], rows: [["Grace Whitfield", "+$52"]] }],
    })) as Record<string | symbol, unknown>;
    const file = result[MADE_FILE] as { path: string; kind: string };
    expect(file.kind).toBe("pdf");
    const bytes = world.files[file.path]!;
    // a PDF starts with %PDF
    expect(String.fromCharCode(...bytes.slice(0, 5))).toBe("%PDF-");
  }, 30_000);
});
