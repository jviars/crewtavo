/**
 * The assistant's sales and setup tools held to what their screens allow: a booking form keeps what
 * a change to it leaves out, an approved quote keeps its price, a quote is only marked the ways its
 * page offers, a client with work on record is archived rather than deleted, and what a merge would
 * move can be read before it's made. A crew's full day and an item's usual depth are read and set.
 */
import { describe, expect, it } from "vitest";
import { bookingTools } from "../src/assistant-tools/booking";
import { clientTools } from "../src/assistant-tools/clients";
import { companyTools } from "../src/assistant-tools/company";
import { crewTools } from "../src/assistant-tools/crews";
import { priceTools } from "../src/assistant-tools/prices";
import { quoteTools } from "../src/assistant-tools/quotes";
import type { AnyTool, ToolContext } from "../src/assistant-tools/tool";
import { memoryClient, memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const company_id = "company-1";

/** `onRead` runs as each read or write of a table starts, for what changes while a tool works; `asked` keeps the columns each was asked for, which the memory database doesn't narrow by. */
function world(tables: Record<string, Row[]>, onRead?: (table: string) => void) {
  const db = memoryDb({ companies: [{ id: company_id, slug: "kilo" }], ...tables });
  const client = memoryClient(db);
  const asked: string[] = [];
  const from = (table: string) => {
    onRead?.(table);
    const query = client.from(table);
    const select = query.select as () => Row;
    query.select = (columns: string) => (asked.push(`${table}: ${columns}`), select());
    return query;
  };
  const ctx = { db: { ...client, from }, companyId: company_id, timezone: "America/New_York", role: "owner", permissions: [], access: null, origin: "https://ops.example.com", env: {} } as unknown as ToolContext;
  return { db, ctx, asked };
}
/** Runs a tool the way it's called: its input read by its own schema first. */
const run = (tool: unknown, ctx: ToolContext, args: Row): Promise<any> => (tool as AnyTool).run(ctx, (tool as AnyTool).input.parse(args));
const pin = (tool: unknown, ctx: ToolContext, args: Row) => (tool as AnyTool).pin!(ctx, (tool as AnyTool).input.parse(args));

describe("changing a booking form", () => {
  const form = (extra: Row = {}): Row => ({ id: ID, company_id, slug: "book", name: "Book a mow", kind: "booking", active: true, pick_time: true, offers_services: true, questions: [], service_area_zips: ["24141", "24073"], ...extra });
  const save = (db: MemoryDb, ctx: ToolContext, args: Row) => run(bookingTools.save_booking_form, ctx, { form_id: ID, name: "Book a mow", questions: [], ...args }).then(() => db.tables.intake_forms![0]!);

  it("by its name alone keeps its kind, its service area and its times", async () => {
    const { db, ctx } = world({ intake_forms: [form()] });
    expect(await save(db, ctx, { name: "Book a cut" })).toEqual(form({ name: "Book a cut" }));
  });

  it("changes them when they're given, and an empty service area opens it to everyone", async () => {
    const { db, ctx } = world({ intake_forms: [form()] });
    expect(await save(db, ctx, { service_area_zips: ["m5v"] })).toMatchObject({ service_area_zips: ["M5V"], kind: "booking" });
    expect(await save(db, ctx, { service_area_zips: [] })).toMatchObject({ service_area_zips: [] });
  });

  it("to a request form stops offering times, and to an estimate form stops selling services, as its page saves them", async () => {
    const { db, ctx } = world({ intake_forms: [form()] });
    expect(await save(db, ctx, { kind: "assessment" })).toMatchObject({ kind: "assessment", pick_time: true, offers_services: false });
    expect(await save(db, ctx, { kind: "request" })).toMatchObject({ kind: "request", pick_time: false });
  });

  it("isn't what a new one is: a request form that takes any area unless it says otherwise", async () => {
    const { db, ctx } = world({ intake_forms: [] });
    await run(bookingTools.save_booking_form, ctx, { name: "Get a quote", questions: [] });
    expect(db.tables.intake_forms).toEqual([expect.objectContaining({ name: "Get a quote", slug: "get-a-quote", kind: "request", service_area_zips: [], company_id })]);
  });

  it("starts from a list that says whether clients pick a time", async () => {
    const { ctx, asked } = world({ intake_forms: [form()] });
    expect(await run(bookingTools.list_booking_forms, ctx, {})).toMatchObject([{ pick_time: true, link: "https://ops.example.com/book/kilo/book" }]);
    expect(asked.find((q) => q.startsWith("intake_forms"))).toContain("pick_time");
  });
});

const quote = (extra: Row = {}): Row => ({
  id: ID, company_id, number: 1042, title: "Spring cleanup", message: null, status: "sent", subtotal: 1000, discount_amount: 0, tax_rate: 0, tax_amount: 0, total: 1000, deposit_amount: 0, deposit_percent: null,
  option_id: null, promo: null, lost_reason: null, approved_at: null, approval: null, custom_fields: {}, options: [],
  lines: [{ option_id: null, quantity: 1, unit_price: 1000, taxable: true, optional: false, selected: true }], ...extra,
});
const line = { id: "line-1", company_id, quote_id: ID, name: "Cleanup", quantity: 1, unit_price: 1000 };

describe("changing a quote", () => {
  const PERMIT = { key: "permit", label: "Permit", type: "text", choices: [], archived_at: null, company_id, record_type: "quote" };

  it.each(["draft", "sent", "changes_requested"])("that's %s works as before", async (status) => {
    const { db, ctx } = world({ quotes: [quote({ status })], quote_line_items: [line] });
    await run(quoteTools.update_quote, ctx, { quote_id: ID, discount_amount: 50, lines: [{ name: "Mulch", unit_price: 80, quantity: 2 }] });
    expect(db.tables.quotes![0]).toMatchObject({ discount_amount: 50 });
    expect(db.tables.quote_line_items).toMatchObject([{ name: "Mulch", unit_price: 80, quantity: 2 }]);
  });

  it.each([
    ["approved", /^This quote is approved, so its price, lines and words stay as the client agreed to them/],
    ["converted", /^This quote is approved/],
    ["lost", /^This quote is marked lost, so it isn't open to change\. Mark it back to draft first/],
    ["archived", /^This quote is archived, so it isn't open to change/],
  ])("that's %s is refused, whatever it would change, with nothing saved", async (status, why) => {
    for (const change of [{ discount_amount: 200 }, { sales_tax_percent: 0 }, { deposit_amount: 1 }, { deposit_percent: 10 }, { title: "Other" }, { message: "Hi" }, { valid_until: "2027-01-31" }, { lines: [{ name: "Mulch", unit_price: 1 }] }, { discount_amount: 200, custom_fields: { permit: "P-1" } }]) {
      const { db, ctx } = world({ quotes: [quote({ status })], quote_line_items: [line], custom_field_definitions: [PERMIT] });
      await expect(run(quoteTools.update_quote, ctx, { quote_id: ID, ...change }), JSON.stringify(change)).rejects.toThrow(why);
      expect(db.tables.quotes).toEqual([quote({ status })]);
      expect(db.tables.quote_line_items).toEqual([line]);
    }
  });

  it("that's approved still takes its custom fields, as its page does", async () => {
    const { db, ctx } = world({ quotes: [quote({ status: "approved" })], custom_field_definitions: [PERMIT] });
    expect(await run(quoteTools.update_quote, ctx, { quote_id: ID, custom_fields: { permit: "P-1" } })).toMatchObject({ status: "approved", total: 1000 });
    expect(db.tables.quotes).toEqual([quote({ status: "approved", custom_fields: { permit: "P-1" } })]);
  });

  it("keeps the price of one the client approves while it's being changed", async () => {
    let reads = 0;
    const { db, ctx } = world({ quotes: [quote()] }, (table) => {
      // Read as sent; signed before the change is saved.
      if (table === "quotes" && ++reads === 2) db.tables.quotes![0]!.status = "approved";
    });
    await expect(run(quoteTools.update_quote, ctx, { quote_id: ID, discount_amount: 200 })).rejects.toThrow("this quote changed meanwhile");
    expect(db.tables.quotes![0]).toMatchObject({ status: "approved", discount_amount: 0 });
  });

  it("saves nothing when one of its new lines won't do", async () => {
    const { db, ctx } = world({ quotes: [quote()], quote_line_items: [line], services: [] });
    await expect(run(quoteTools.update_quote, ctx, { quote_id: ID, discount_amount: 200, lines: [{ service_id: OTHER }] })).rejects.toThrow("Line 1: that price list item isn't in this company's price list.");
    expect(db.tables.quotes).toEqual([quote()]);
    expect(db.tables.quote_line_items).toEqual([line]);
  });
});

describe("marking a quote", () => {
  const SIGNED = { name: "Dana Whitfield", signature: "data:image/png;base64,AAAA" };
  const APPROVED_AT = "2026-12-02T02:30:00Z";
  const mark = (row: Row, args: Row) => {
    const { db, ctx } = world({ quotes: [row] });
    return { db, done: run(quoteTools.mark_quote, ctx, { quote_id: ID, ...args }) };
  };

  it.each(["draft", "sent", "changes_requested"])("lost keeps the reason, from %s", async (status) => {
    const { db, done } = mark(quote({ status }), { status: "lost", lost_reason: "Price" });
    expect(await done).toEqual({ saved: true });
    expect(db.tables.quotes![0]).toMatchObject({ status: "lost", lost_reason: "Price" });
  });

  it.each(["lost", "archived"])("back to draft from %s clears why it was lost", async (status) => {
    const { db, done } = mark(quote({ status, lost_reason: "Price" }), { status: "draft" });
    expect(await done).toEqual({ saved: true });
    expect(db.tables.quotes![0]).toMatchObject({ status: "draft", lost_reason: null });
  });

  it("archived leaves the reason, and says when the client had approved it", async () => {
    const lost = mark(quote({ status: "lost", lost_reason: "Price" }), { status: "archived" });
    expect(await lost.done).toEqual({ saved: true });
    expect(lost.db.tables.quotes![0]).toMatchObject({ status: "archived", lost_reason: "Price" });

    // The day where the business is: that evening, not the next day.
    const approved = mark(quote({ status: "approved", approved_at: APPROVED_AT, approval: SIGNED }), { status: "archived" });
    expect((await approved.done).note).toMatch(/^It was approved on 2026-12-01\. Archived, it's no longer waiting to become a job\./);
    expect(approved.db.tables.quotes![0]).toMatchObject({ status: "archived", approval: SIGNED });
  });

  it("back to draft says when it had been approved, which its card shows before the OK", async () => {
    const row = quote({ status: "archived", approved_at: APPROVED_AT, approval: { name: "Pat", method: "manual" } });
    const { ctx } = world({ quotes: [row] });
    expect(await pin(quoteTools.mark_quote, ctx, { quote_id: ID, status: "draft" })).toEqual({ approved_on: "2026-12-01" });
    expect((await run(quoteTools.mark_quote, ctx, { quote_id: ID, status: "draft" })).note).toMatch(/^It was approved on 2026-12-01\. As a draft it isn't approved anymore/);
  });

  it.each([
    ["a sent quote back to draft", quote(), "draft", "This quote is still open, so it can be changed as it is"],
    ["an approved quote back to draft", quote({ status: "approved", approval: { name: "Pat", method: "manual" } }), "draft", "archive it first"],
    ["an approved quote lost", quote({ status: "approved", approval: SIGNED }), "lost", "it can't be marked lost"],
    ["an archived quote lost", quote({ status: "archived" }), "lost", "mark it back to draft first"],
    ["one the client signed back to draft", quote({ status: "archived", approval: SIGNED }), "draft", "The client signed this quote, so it stays as they signed it. Copy it as a new draft"],
    ["one they signed online by name back to draft", quote({ status: "archived", approval: { name: "Dana Whitfield" } }), "draft", "The client signed this quote"],
    ["a job's quote lost", quote({ status: "converted" }), "lost", "This quote is a job already"],
    ["a job's quote back to draft", quote({ status: "converted" }), "draft", "This quote is a job already"],
    ["a job's quote archived", quote({ status: "converted" }), "archived", "This quote is a job already"],
    ["an archived quote archived", quote({ status: "archived" }), "archived", "This quote is archived already."],
  ])("refuses %s, before any card, and changes nothing", async (_what, row, status, why) => {
    const { db, ctx } = world({ quotes: [{ ...row }] });
    await expect(pin(quoteTools.mark_quote, ctx, { quote_id: ID, status })).rejects.toThrow(why);
    await expect(run(quoteTools.mark_quote, ctx, { quote_id: ID, status })).rejects.toThrow(why);
    expect(db.tables.quotes).toEqual([row]);
  });

  it("doesn't undo an approval that comes in meanwhile", async () => {
    let reads = 0;
    const { db, ctx } = world({ quotes: [quote()] }, (table) => {
      if (table === "quotes" && ++reads === 2) db.tables.quotes![0]!.status = "approved";
    });
    await expect(run(quoteTools.mark_quote, ctx, { quote_id: ID, status: "lost" })).rejects.toThrow("this quote changed meanwhile");
    expect(db.tables.quotes![0]!.status).toBe("approved");
  });
});

describe("deleting a client", () => {
  const client = { id: ID, company_id, display_name: "Grace Lee" };

  it.each(["quotes", "jobs", "invoices"])("with %s is refused, before any card, and says to archive them", async (table) => {
    const { db, ctx } = world({ clients: [client], [table]: [{ id: "r-1", company_id, client_id: ID }] });
    const why = `This client has ${table}, and deleting them would erase that history. Archive them instead (set_client_status with archived)`;
    await expect(pin(clientTools.delete_client, ctx, { client_id: ID })).rejects.toThrow(why);
    await expect(run(clientTools.delete_client, ctx, { client_id: ID })).rejects.toThrow(why);
    expect(db.tables.clients).toEqual([client]);
  });

  it("with none of those works, another client's work aside", async () => {
    const { db, ctx } = world({ clients: [client], quotes: [{ id: "r-1", company_id, client_id: OTHER }], requests: [{ id: "r-2", company_id, client_id: ID }] });
    expect(await pin(clientTools.delete_client, ctx, { client_id: ID })).toEqual({});
    expect(await run(clientTools.delete_client, ctx, { client_id: ID })).toEqual({ deleted: true });
    expect(db.tables.clients).toEqual([]);
  });
});

describe("two clients who are the same person", () => {
  const preview = { moves: { quotes: 2, invoices: 1 }, fills: ["phone"], fields: [], tags: ["vip"], autopay_off: true };

  it("say what merging them would move without merging them", async () => {
    const { db, ctx } = world({});
    db.rpc.client_merge_preview = () => preview;
    expect(await run(clientTools.list_duplicate_clients, ctx, { keep_id: ID, merge_id: OTHER })).toEqual(preview);
    expect(db.rpcs).toEqual([{ fn: "client_merge_preview", args: { p_company: company_id, p_keep: ID, p_merge: OTHER } }]);
    await expect(run(clientTools.list_duplicate_clients, ctx, { keep_id: ID })).rejects.toThrow("give both keep_id and merge_id");
    // It only reads, so the chat never asks for an OK to look.
    expect(clientTools.list_duplicate_clients).not.toHaveProperty("area");
    expect(clientTools.merge_clients.description).toContain("list_duplicate_clients");
  });

  it("are still listed as pairs without them", async () => {
    const { db, ctx } = world({});
    db.rpc.client_duplicates = () => [{ client_id: ID, other_id: OTHER, reasons: [], clients: [{ id: ID }, { id: OTHER }] }];
    expect(await run(clientTools.list_duplicate_clients, ctx, {})).toEqual({ pairs: [{ clients: [{ id: ID }, { id: OTHER }], reasons: [] }] });
  });
});

describe("a crew's full day", () => {
  const crew = { id: ID, company_id, name: "North", color: "#3b7d23", active: true, capacity_hours: 9, capacity_visits: null };

  it("is set, cleared, and kept by a change that leaves it out", async () => {
    const { db, ctx } = world({ crews: [{ ...crew }] });
    await run(crewTools.save_crew, ctx, { crew_id: ID, capacity_visits: 15 });
    await run(crewTools.save_crew, ctx, { crew_id: ID, name: "North side" });
    expect(db.tables.crews).toEqual([{ ...crew, name: "North side", capacity_visits: 15 }]);
    await run(crewTools.save_crew, ctx, { crew_id: ID, capacity_hours: null });
    expect(db.tables.crews).toEqual([{ ...crew, name: "North side", capacity_hours: null, capacity_visits: 15 }]);
    for (const bad of [{ capacity_hours: 25 }, { capacity_hours: 0 }, { capacity_visits: 0 }, { capacity_visits: 1.5 }]) expect(crewTools.save_crew.input.safeParse({ crew_id: ID, ...bad }).success, JSON.stringify(bad)).toBe(false);
  });

  it("goes on a new crew too, which still gets a color and is in use", async () => {
    const { db, ctx } = world({ crews: [{ ...crew }] });
    await run(crewTools.save_crew, ctx, { name: "South", capacity_hours: 8 });
    expect(db.tables.crews![1]).toEqual({ company_id, name: "South", color: "#3474d4", active: true, capacity_hours: 8 });
  });

  it("is on the list of crews", async () => {
    const { ctx, asked } = world({ crews: [{ ...crew, crew_members: [] }] });
    expect(await run(crewTools.list_crews, ctx, {})).toMatchObject([{ name: "North", capacity_hours: 9, capacity_visits: null, members: [] }]);
    expect(asked.find((q) => q.startsWith("crews"))).toContain("capacity_hours, capacity_visits");
  });
});

it("a price list item's usual depth can be changed after it's made", async () => {
  const { db, ctx } = world({ services: [{ id: ID, company_id, name: "Mulch", default_depth_in: null }] });
  await run(priceTools.update_service, ctx, { service_id: ID, default_depth_in: 3 });
  expect(db.tables.services![0]).toMatchObject({ name: "Mulch", default_depth_in: 3 });
});

it("the company's settings say there are others, and where to read about them", () => {
  expect(companyTools.get_company_settings.description).toContain("look in read_crewtavo_docs before saying one doesn't exist");
});
