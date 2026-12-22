/**
 * A spreadsheet filled from a lookup (assistant-tools/files.ts) holds every row the lookup has, not
 * its first page, and one that had to be cut says so in the file and in the answer.
 */
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { fileTools, MADE_FILE, SHEET_ROWS } from "../src/assistant-tools/files";
import type { ToolContext } from "../src/assistant-tools/tool";
import { memoryClient, memoryDb } from "./fixtures/memoryDb";

/** A lookup with `total` rows, given out a page at a time as list_clients does. */
const lookup = vi.hoisted(() => ({ total: 0, pages: [] as Array<{ limit: number; offset: number }>, stuck: false }));
vi.mock("../src/assistant-tools/index", () => {
  const page = (most: number, usual: number) => ({
    input: z.object({ limit: z.number().int().min(1).max(most).default(usual), offset: z.number().int().min(0).default(0) }),
    run: async (_ctx: unknown, a: { limit: number; offset: number }) => {
      lookup.pages.push(a);
      const things = Array.from({ length: Math.max(0, Math.min(a.limit, lookup.total - a.offset)) }, (_, i) => ({ n: a.offset + i + 1 }));
      const next = a.offset + things.length;
      return { total: lookup.total, things, next_offset: lookup.stuck ? a.offset : next < lookup.total ? next : null };
    },
  });
  return { TOOLS: { list_things: page(200, 50), list_few: page(80, 50) } };
});

const COMPANY = "11111111-1111-1111-1111-111111111111";
const world = memoryDb({ companies: [{ id: COMPANY, name: "Green Acres", currency: "USD", country: "US" }] });
const ctx = { db: memoryClient(world), env: {}, userId: "22222222-2222-2222-2222-222222222222", companyId: COMPANY, timezone: "America/Chicago", role: "owner", permissions: [], access: null, origin: "https://app.crewtavo.com" } as unknown as ToolContext;

async function made(args?: Record<string, unknown>, tool = "list_things") {
  const result = (await fileTools.export_to_spreadsheet.run(ctx, fileTools.export_to_spreadsheet.input.parse({ title: "Things", sheets: [{ name: "Things", from: { tool, args }, columns: [{ key: "n", header: "Number", format: "whole" }] }] }))) as Record<string | symbol, any>;
  const bytes = world.files[result[MADE_FILE].path]!;
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const sheet = book.getWorksheet("Things")!;
  return { sheet: result.sheets[0], written: result.rows_written, header: String(sheet.getRow(1).values), last: (row: number) => sheet.getCell(`A${row}`).value };
}

beforeEach(() => Object.assign(lookup, { total: 0, pages: [], stuck: false }));

describe("a spreadsheet from a lookup with more than one page", () => {
  it("has every row, once, and doesn't say it's cut", async () => {
    lookup.total = 730;
    const file = await made();
    expect(file.sheet).toEqual({ name: "Things", rows: 730 });
    expect(file.last(731)).toBe(730);
    expect(file.last(732)).toBeNull();
    expect(file.header).not.toContain("Cut short");
    expect(lookup.pages.map((p) => p.offset)).toEqual([0, 50, 250, 450, 650]);
  });

  it("asks a lookup for no more a page than it gives, and starts where the arguments say", async () => {
    lookup.total = 200;
    expect((await made({ offset: 20 }, "list_few")).written).toBe(180);
    expect(lookup.pages).toEqual([{ limit: 50, offset: 20 }, { limit: 80, offset: 70 }, { limit: 80, offset: 150 }]);
  });

  it("takes the most a lookup gives at once as asking for all it has, and a smaller limit as only that many", async () => {
    lookup.total = 730;
    expect((await made({ limit: 200 })).written).toBe(730);
    const ten = await made({ limit: 10 });
    expect(ten.written).toBe(10);
    expect(ten.sheet.note).toContain("720 more past the limit");
    expect(ten.header).not.toContain("Cut short");
  });

  it("stops at the most a sheet takes, and says how many are missing in the file and the answer", async () => {
    lookup.total = SHEET_ROWS + 130;
    const file = await made();
    expect(file.sheet.rows).toBe(SHEET_ROWS);
    expect(file.sheet.cut).toContain("130 more aren't here");
    expect(file.sheet.note).toContain(`offset ${SHEET_ROWS}`);
    expect(file.header).toContain("Cut short at 5,000 rows: 130 more aren't here");
    // Those are the ones a sheet from there holds.
    expect((await made({ offset: SHEET_ROWS })).written).toBe(130);
  });

  it("ends when a lookup answers the same place again", async () => {
    Object.assign(lookup, { total: 730, stuck: true });
    expect((await made()).written).toBe(50);
    expect(lookup.pages).toHaveLength(1);
  });
});
