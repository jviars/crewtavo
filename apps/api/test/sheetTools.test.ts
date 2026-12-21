/**
 * Tavo reading and changing the spreadsheets of its chat (assistant-tools/sheets.ts): only one the
 * server's own record says is the chat's, never a file the person sent, and never over what the person
 * typed in the grid meanwhile.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bookFromSpec, MADE_FILE } from "../src/assistant-tools/files";
import { sheetTools } from "../src/assistant-tools/sheets";
import type { ToolContext } from "../src/assistant-tools/tool";
import { editBook } from "../src/services/sheets/editBook";
import { sheetBookToXlsx, xlsxToSheetBook } from "../src/services/sheets/sheetIO";

const CO = "11111111-1111-1111-1111-111111111111";
const ME = "22222222-2222-2222-2222-222222222222";
const mine = (n: number) => `${CO}/ai-chat/${ME}/0000000${n}-0000-4000-8000-000000000000.xlsx`;

// The files as the server's own client reads and writes them; `typed` is what the person's grid saves between a read and the next.
const store = vi.hoisted(() => ({ files: {} as Record<string, Uint8Array>, typed: [] as Array<() => Promise<void>>, writes: 0 }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<object>()),
  adminClient: () => ({
    storage: {
      from: () => ({
        download: async (path: string) => {
          const data = store.files[path] ? new Blob([store.files[path] as never]) : null;
          await store.typed.shift()?.();
          return { data, error: data ? null : { message: "not found" } };
        },
        upload: async (path: string, bytes: Uint8Array) => ((store.files[path] = bytes), store.writes++, { data: { path }, error: null }),
      }),
    },
  }),
}));

type Listed = { path: string; name: string; made: boolean };
/** `elsewhere`: paths an answer in another of the person's chats made. */
function ctx(sheets: Listed[] | null, elsewhere: string[] = []): ToolContext {
  let asked = "";
  const query: Record<string, unknown> = {
    select: () => query,
    eq: () => query,
    contains: (_column: string, value: string) => ((asked = (JSON.parse(value) as Array<{ path: string }>)[0]!.path), query),
    limit: async () => ({ data: elsewhere.includes(asked) ? [{ id: "m1" }] : [], error: null }),
    then: undefined,
  };
  const companies = { select: () => ({ eq: () => ({ limit: async () => ({ data: [{ currency: "USD" }], error: null }) }) }) };
  return { db: { from: (table: string) => (table === "companies" ? companies : query) }, env: {}, companyId: CO, userId: ME, timezone: "UTC", ...(sheets ? { chatSheets: () => sheets } : {}) } as never;
}

const edit = (c: ToolContext, input: Record<string, unknown>) => sheetTools.edit_spreadsheet.run(c, sheetTools.edit_spreadsheet.input.parse(input)) as Promise<Record<string | symbol, unknown>>;
const read = (c: ToolContext, input: Record<string, unknown>) => sheetTools.read_spreadsheet.run(c, sheetTools.read_spreadsheet.input.parse(input)) as Promise<{ rows: string }>;

beforeEach(async () => {
  const rows = [{ client: "Dana Ruiz", price: 85 }, { client: "Marcus Hale", price: 110 }];
  const bytes = await sheetBookToXlsx(bookFromSpec([{ name: "Clients", columns: [{ key: "client", header: "Client" }, { key: "price", header: "Price", format: "money_whole" }], rows }], "Prices", "$"));
  store.files = { [mine(1)]: bytes, [mine(2)]: bytes };
  store.typed = [];
  store.writes = 0;
});

describe("edit_spreadsheet", () => {
  it("changes the chat's sheet in its own file, and hands back the same file for its card", async () => {
    const said = await edit(ctx([{ path: mine(1), name: "Prices.xlsx", made: true }]), { path: mine(1), set: [{ cells: "B2", value: 95, was: 85 }] });
    expect(said).toMatchObject({ file: "Prices.xlsx", path: mine(1), changed: [{ cell: "B2", before: 85, after: 95 }] });
    expect(said[MADE_FILE]).toMatchObject({ path: mine(1), name: "Prices.xlsx", kind: "spreadsheet", meta: { sheets: ["Clients"], rows: 2 } });
    expect((await read(ctx([{ path: mine(1), name: "Prices.xlsx", made: true }]), { path: "prices.xlsx" })).rows).toContain("2 | Dana Ruiz | 95");
    // The other file is as it was.
    expect((await read(ctx([{ path: mine(2), name: "Other.xlsx", made: true }]), { path: mine(2) })).rows).toContain("2 | Dana Ruiz | 85");
  });

  it("only reaches a sheet the chat has: not another path the AI names, nor one out of the person's folder", async () => {
    const chat = [{ path: mine(1), name: "Prices.xlsx", made: true }, { path: `${CO}/ai-chat/someone-else/00000009-0000-4000-8000-000000000000.xlsx`, name: "Theirs.xlsx", made: true }];
    await expect(edit(ctx(chat), { path: mine(2), set: [{ cells: "B2", value: 1 }] })).rejects.toThrow(`It has: Prices.xlsx (${mine(1)}).`);
    await expect(edit(ctx(chat), { path: "Theirs.xlsx", set: [{ cells: "B2", value: 1 }] })).rejects.toThrow("There's no spreadsheet");
    await expect(edit(ctx(null), { path: mine(1), set: [{ cells: "B2", value: 1 }] })).rejects.toThrow("Only Tavo's own chat");
    expect(store.writes).toBe(0);
  });

  it("leaves a file the person sent as it is, and changes one Tavo made in another chat", async () => {
    const open = [{ path: mine(1), name: "Prices.xlsx", made: false }];
    await expect(edit(ctx(open), { path: mine(1), set: [{ cells: "B2", value: 1 }] })).rejects.toThrow("person's own file");
    expect(store.writes).toBe(0);
    await edit(ctx(open, [mine(1)]), { path: mine(1), set: [{ cells: "B2", value: 1 }] });
    expect(store.writes).toBe(1);
  });

  it("makes its change on what the person typed while it worked, writing over none of it", async () => {
    // After its first read, the person's grid saves a new price for Marcus.
    store.typed = [
      async () => {
        const book = await xlsxToSheetBook(store.files[mine(1)]!, "Prices.xlsx");
        editBook(book, undefined, { set: [{ cells: "B3", value: 130 }] }, (f) => f);
        store.files[mine(1)] = await sheetBookToXlsx(book);
      },
    ];
    const chat = ctx([{ path: mine(1), name: "Prices.xlsx", made: true }]);
    await edit(chat, { path: mine(1), add_rows: [["Priya Shah", 150]] });
    const { rows } = await read(chat, { path: mine(1) });
    expect(rows).toContain("3 | Marcus Hale | 130\n4 | Priya Shah | 150");
    expect(rows).not.toContain("5 |");
  });

  it("changes nothing when any part can't be done, or nothing was asked", async () => {
    const chat = ctx([{ path: mine(1), name: "Prices.xlsx", made: true }]);
    await expect(edit(chat, { path: mine(1), set: [{ cells: "B2", value: 95 }, { cells: "B3", value: 1, was: 999 }] })).rejects.toThrow("B3 holds 110");
    await expect(edit(chat, { path: mine(1) })).rejects.toThrow("Say what to change");
    expect(store.writes).toBe(0);
  });
});
