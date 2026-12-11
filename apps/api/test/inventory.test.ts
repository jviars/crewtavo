/**
 * Inventory on the server: installing it (routes/inventory.ts), a purchase order's PDF and sending
 * it to the supplier with the PDF attached (services/purchaseOrders.ts), the paper it's drawn as
 * (pdf/document.ts), a file attached to an email (lib/smtp.ts), and the assistant's inventory tools
 * (assistant-tools/inventory.ts). Making the PDF, sending the email, the database and the sign-in
 * are stand-ins; supabase/tests/inventory_test.sql holds the database to its rules.
 */
import { LEVEL_PERMISSIONS, type Permission } from "@crewtavo/core";
import { templateSettings } from "@crewtavo/core/documents";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEnv, Env } from "../src/env";
import { memoryClient, memoryDb, type MemoryDb } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({
  db: null as unknown as MemoryDb,
  company: "00000000-0000-4000-8000-000000000001",
  role: "owner",
  permissions: [] as string[],
  emailReady: true,
  mail: [] as Array<Record<string, any>>,
  mailResult: { sent: true } as { sent: boolean; reason?: string; status?: number },
  pdfs: [] as Array<Record<string, any>>,
}));
vi.mock("../src/lib/supabase", async (original) => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return { ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => memoryClient(() => world.db) };
});
vi.mock("../src/lib/auth", async (original) => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return {
    ...(await original<typeof import("../src/lib/auth")>()),
    requireUser: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
      c.set("userId", "00000000-0000-4000-8000-0000000000a1");
      await next();
    },
    // As requireCompany does: the levels and area a route takes, the business on screen, and the person's own client.
    requireCompany:
      (roles: readonly string[], permission?: string) =>
      async (c: { set: (k: string, v: unknown) => void; json: (b: unknown, s: number) => Response }, next: () => Promise<void>) => {
        if ((world.role !== "owner" && !roles.includes(world.role)) || (permission && !world.permissions.includes(permission))) {
          return c.json({ error: "You don't have permission to do that. Ask an admin if you need it." }, 403);
        }
        c.set("companyId", world.company);
        c.set("role", world.role);
        c.set("permissions", world.permissions);
        c.set("db", memoryClient(() => world.db));
        await next();
      },
  };
});
vi.mock("../src/services/documentPdf", () => ({
  documentPdf: async (_env: unknown, input: Record<string, any>) => (world.pdfs.push(input), Buffer.from("%PDF-1.7 order")),
}));
vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  emailReady: async () => world.emailReady,
  sendEmail: async (_env: unknown, message: Record<string, any>) => (world.mail.push(message), world.mailResult),
}));

const { inventory } = await import("../src/routes/inventory");
const { purchaseOrderDocument, PURCHASE_ORDER_PAPER } = await import("../src/services/purchaseOrders");
const { documentView } = await import("../src/pdf/document");
const { buildMime } = await import("../src/lib/smtp");
const { inventoryTools, pick } = await import("../src/assistant-tools/inventory");
const { CATALOG } = await import("../src/integrations/registry");

const app = new Hono<AppEnv>().route("/api", inventory);
app.onError((error, c) => (error instanceof HTTPException ? c.json({ error: error.message }, error.status) : c.json({ error: String(error) }, 500)));
const env = { APP_URL: "https://ops.example.com" } as Env;
const send = (path: string, body?: unknown) =>
  app.request(`/api${path}`, { method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, env);

const ORDER = "00000000-0000-4000-8000-0000000000c1";
const VAN = "00000000-0000-4000-8000-0000000000d1";
const SHOP = "00000000-0000-4000-8000-0000000000d2";
const ELBOW = "00000000-0000-4000-8000-0000000000e1";
const VALVE = "00000000-0000-4000-8000-0000000000e2";

function order(extra: Record<string, unknown> = {}) {
  return {
    id: ORDER,
    company_id: world.company,
    number: 1001,
    status: "draft",
    expected_on: "2026-12-14",
    notes: "Leave at the back door.",
    sent_at: null,
    sent_to: null,
    received_at: null,
    // 03:30 UTC on the 11th is still the 10th in New York.
    created_at: "2026-12-11T03:30:00Z",
    location_id: VAN,
    supplier: { id: "s1", name: "Ferguson Plumbing Supply", email: "orders@ferguson.example", phone: "555-0100", contact_name: "Dana Ruiz", account_number: "FX-2231" },
    location: { name: "Van 2" },
    job: { id: "j1", number: 1042, title: "Water heater swap" },
    lines: [
      { id: "l2", name: "Ball valve 3/4\"", part_number: null, quantity: 2, unit: "ea", unit_cost: null, service_id: VALVE, sort: 2 },
      { id: "l1", name: "Copper elbow 3/4\"", part_number: "CE-34", quantity: 10, unit: "ea", unit_cost: 1.25, service_id: ELBOW, sort: 1 },
    ],
    ...extra,
  };
}

beforeEach(() => {
  world.db = memoryDb({
    companies: [{ id: world.company, name: "Rivera Plumbing", phone: "555-0199", email: "office@rivera.example", website: null, address: { line1: "12 Main St", city: "Dayton", region: "OH" }, country: "US", currency: "USD", timezone: "America/New_York", trade_preset: "plumbing", settings: {} }],
    document_templates: [],
    purchase_orders: [order()],
  });
  world.role = "owner";
  world.permissions = [...LEVEL_PERMISSIONS.owner];
  world.emailReady = true;
  world.mail = [];
  world.mailResult = { sent: true };
  world.pdfs = [];
});

describe("Inventory on the Apps page", () => {
  it("is a built-in app", () => {
    expect(CATALOG.find((a) => a.id === "inventory")).toMatchObject({ name: "Inventory - Crewtavo", category: "Team", auth: "builtin" });
  });

  it("installs and uninstalls through the database, for owners and admins", async () => {
    world.db.rpc.trade_app_set_enabled = () => true;
    const res = await send("/inventory/enabled", { enabled: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enabled: true });
    expect(world.db.rpcs).toEqual([{ fn: "trade_app_set_enabled", args: { p_company: world.company, p_app: "inventory", p_enabled: true } }]);
    world.role = "office";
    expect((await send("/inventory/enabled", { enabled: false })).status).toBe(403);
  });
});

describe("a purchase order's paper", () => {
  it("is the supplier's: their name where a client's would be, each part with its part number, what it's for and by when", () => {
    const doc = purchaseOrderDocument(order() as never, { country: "US", timezone: "America/New_York" });
    expect(doc).toMatchObject({
      kind: "invoice",
      number: 1001,
      date: "2026-12-10",
      client: { name: "Ferguson Plumbing Supply", lines: ["Attn: Dana Ruiz", "orders@ferguson.example", "555-0100"] },
      facts: ["For Van 2", "Job #1042", "Needed by December 14, 2026", "Our account FX-2231"],
      notes: "Leave at the back door.",
      subtotal: 12.5,
      total: 12.5,
    });
    expect(doc.lines).toEqual([
      { name: "Ball valve 3/4\"", description: null, quantity: 2, unit: "ea", unit_price: 0, total: 0 },
      { name: "Copper elbow 3/4\"", description: "Part no. CE-34", quantity: 10, unit: "ea", unit_price: 1.25, total: 12.5 },
    ]);
  });

  it("is headed Purchase order, to the supplier, without the business's terms with its clients", () => {
    const template = templateSettings({ terms: "Payment due on completion." });
    const data = purchaseOrderDocument(order() as never, { country: "GB", timezone: "Europe/London" });
    const company = { name: "Rivera Plumbing", phone: null, email: null, website: null, address: [], logo: null };
    const view = documentView({ template, company, data, pictures: new Map(), currency: "GBP", country: "GB", paper: PURCHASE_ORDER_PAPER });
    expect(view.title).toBe("Purchase order 1001");
    expect(view.running).toBe("Rivera Plumbing · Purchase order No. 1001");
    expect(view.parties).toMatchObject({ eyebrow: "Order from", client: "Ferguson Plumbing Supply", heading: "Purchase order" });
    expect(view.strip?.facts).toContain("Needed by 14 December 2026");
    expect(view.terms).toEqual([]);
    expect(view.signatures).toBeNull();
    // An invoice still has them.
    expect(documentView({ template, company, data, pictures: new Map(), currency: "GBP" }).terms).not.toEqual([]);
  });

  it("is a PDF for the office with Job costs and profit, named for its number", async () => {
    const res = await send(`/purchase-orders/${ORDER}/pdf`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toBe('inline; filename="Purchase order 1001.pdf"');
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(new TextDecoder().decode(await res.arrayBuffer())).toBe("%PDF-1.7 order");
    expect(world.pdfs[0]).toMatchObject({ companyId: world.company, currency: "USD", paper: { kind: "Purchase order", eyebrow: "Order from" }, company: { name: "Rivera Plumbing", address: ["12 Main St", "Dayton, OH"], paper: "letter" } });
    expect(world.pdfs[0]!.data.lines.map((l: { name: string }) => l.name)).toEqual(["Copper elbow 3/4\"", "Ball valve 3/4\""]);

    world.role = "office";
    world.permissions = ["sales"];
    expect((await send(`/purchase-orders/${ORDER}/pdf`)).status).toBe(403);
    world.role = "crew_lead";
    world.permissions = ["job_costs"];
    expect((await send(`/purchase-orders/${ORDER}/pdf`)).status).toBe(403);
    world.role = "owner";
    world.permissions = [...LEVEL_PERMISSIONS.owner];
    expect((await send("/purchase-orders/00000000-0000-4000-8000-0000000000ff/pdf")).status).toBe(404);
    expect((await send("/purchase-orders/not-an-id/pdf")).status).toBe(404);
  });
});

describe("sending a purchase order", () => {
  it("emails the supplier from the business, with the PDF attached and the parts listed, and a draft becomes sent", async () => {
    const res = await send(`/purchase-orders/${ORDER}/send`, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent_to: "orders@ferguson.example", status: "sent" });
    const [mail] = world.mail;
    expect(mail).toMatchObject({ to: "orders@ferguson.example", subject: "Purchase order #1001 from Rivera Plumbing", replyTo: "office@rivera.example", fromName: "Rivera Plumbing" });
    expect(mail!.attachments).toHaveLength(1);
    expect(mail!.attachments[0]).toMatchObject({ filename: "Purchase order 1001.pdf", contentType: "application/pdf" });
    expect(new TextDecoder().decode(mail!.attachments[0].content)).toBe("%PDF-1.7 order");
    expect(mail!.text).toContain("Hi Dana,");
    expect(mail!.text).toContain("- 10 ea · Copper elbow 3/4\" (part no. CE-34)");
    expect(mail!.text).toContain("Total: $12.50");
    expect(mail!.text).toContain("Needed by December 14, 2026");
    expect(world.db.tables.purchase_orders![0]).toMatchObject({ status: "sent", sent_to: "orders@ferguson.example" });
  });

  it("goes to another address when asked, with the office's own words, and an order sent already stays as it is", async () => {
    world.db.tables.purchase_orders = [order({ status: "partial" })];
    const res = await send(`/purchase-orders/${ORDER}/send`, { to: " counter@ferguson.example ", message: "Resending: the valves are still to come." });
    expect(await res.json()).toEqual({ sent_to: "counter@ferguson.example", status: "partial" });
    expect(world.mail[0]!.text).toContain("Resending: the valves are still to come.");
    expect(world.db.tables.purchase_orders![0]).toMatchObject({ status: "partial", sent_to: "counter@ferguson.example" });
  });

  it("says what's in the way, and sends nothing", async () => {
    const refused = async (row: Record<string, unknown>, body: Record<string, unknown> = {}) => {
      world.db.tables.purchase_orders = [order(row)];
      const res = await send(`/purchase-orders/${ORDER}/send`, body);
      return { status: res.status, error: ((await res.json()) as { error: string }).error };
    };
    expect(await refused({ status: "cancelled" })).toEqual({ status: 400, error: "Order #1001 was cancelled. Make it a draft again to send it." });
    expect(await refused({ lines: [] })).toEqual({ status: 400, error: "Add the parts to order first." });
    expect(await refused({ supplier: { name: "Ferguson", email: null } })).toEqual({ status: 400, error: "Add Ferguson's email address first, or say where to send it." });
    expect(await refused({ supplier: null })).toEqual({ status: 400, error: "Pick the supplier first, or say where to send it." });
    expect(await refused({}, { to: "not an address" })).toEqual({ status: 400, error: "not an address isn't a valid email address." });
    world.emailReady = false;
    expect((await refused({})).error).toMatch(/^Email isn't set up yet/);
    expect(world.mail).toEqual([]);
    expect(world.pdfs).toEqual([]);
    expect(world.db.tables.purchase_orders![0]!.status).toBe("draft");
  });

  it("says why the email didn't go, and leaves the order a draft", async () => {
    world.mailResult = { sent: false, reason: "Couldn't reach Resend. Try again." };
    const res = await send(`/purchase-orders/${ORDER}/send`, {});
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toBe("Couldn't reach Resend. Try again.");
    expect(world.db.tables.purchase_orders![0]).toMatchObject({ status: "draft", sent_to: null });
  });
});

describe("an email's attached file", () => {
  it("goes after the words, in base64, with a name that can't break its headers", () => {
    const content = new Uint8Array([37, 80, 68, 70, 0, 255]);
    const { mime } = buildMime({ from: { name: "Rivera", email: "office@rivera.example" }, to: "orders@ferguson.example", subject: "PO", text: "Attached.", html: "<p>Attached.</p>", attachments: [{ filename: 'Order "1001"\r\n.pdf', contentType: "application/pdf", content }] });
    const mixed = mime.match(/Content-Type: multipart\/mixed; boundary="([^"]+)"/)![1]!;
    const parts = mime.split(`--${mixed}`);
    expect(parts).toHaveLength(4); // headers, the words, the file, and the end
    expect(parts[1]).toContain("Content-Type: multipart/alternative");
    expect(parts[2]).toContain('Content-Type: application/pdf; name="Order _1001___.pdf"');
    expect(parts[2]).toContain('Content-Disposition: attachment; filename="Order _1001___.pdf"');
    const b64 = parts[2]!.split("\r\n\r\n")[1]!.replace(/\r\n/g, "");
    expect([...Buffer.from(b64, "base64")]).toEqual([...content]);
    // Without a file, as before.
    expect(buildMime({ from: { email: "office@rivera.example" }, to: "a@b.example", subject: "Hi", text: "Hello" }).mime).not.toContain("multipart/mixed");
  });
});

describe("the assistant's inventory tools", () => {
  const ctx = (role = "owner", permissions: readonly Permission[] = LEVEL_PERMISSIONS.owner) =>
    ({ db: memoryClient(() => world.db), companyId: world.company, role, permissions: [...permissions], access: null }) as never;

  beforeEach(() => {
    world.db.tables.stock_locations = [
      { id: VAN, company_id: world.company, name: "Van 2", active: true },
      { id: SHOP, company_id: world.company, name: "Shop", active: true },
    ];
    world.db.rpc.material_choices = () => [
      { id: ELBOW, name: "Copper elbow 3/4\"", unit: "ea", category: "Parts" },
      { id: VALVE, name: "Ball valve 3/4\"", unit: "ea", category: "Parts" },
    ];
    world.db.rpc.my_stock_location = () => VAN;
  });

  it("find a part or a place by its id, its name in any case, or the only one with those words", () => {
    const list = [{ id: ELBOW, name: "Copper elbow 3/4\"" }, { id: VALVE, name: "Ball valve 3/4\"" }, { id: "x", name: "Copper pipe" }];
    expect(pick(list, ELBOW.toUpperCase(), "part", "").id).toBe(ELBOW);
    expect(pick(list, "ball VALVE 3/4\"", "part", "").id).toBe(VALVE);
    expect(pick(list, "elbow", "part", "").id).toBe(ELBOW);
    expect(() => pick(list, "copper", "part", "")).toThrow('"copper" could be Copper elbow 3/4", Copper pipe. Say which, or give its id.');
    expect(() => pick(list, "flux", "part", "Add it first.")).toThrow('There\'s no part called "flux". Add it first.');
  });

  it("list what's on each truck, what's low, and which is this person's", async () => {
    world.db.tables.stock_on_hand = [
      { company_id: world.company, location_id: VAN, service_id: ELBOW, quantity: 3 },
      { company_id: world.company, location_id: SHOP, service_id: ELBOW, quantity: 40 },
      { company_id: world.company, location_id: SHOP, service_id: VALVE, quantity: 0 },
    ];
    world.db.tables.stock_targets = [{ company_id: world.company, location_id: VAN, service_id: VALVE, min_quantity: 2, max_quantity: 4 }];
    const out = (await inventoryTools.list_stock.run(ctx("field_crew", []), { location: "van 2" })) as { places: Array<Record<string, any>> };
    expect(out.places).toEqual([
      {
        location_id: VAN, name: "Van 2", active: true, my_truck: true,
        parts: [
          { service_id: VALVE, name: "Ball valve 3/4\"", unit: "ea", quantity: 0, min: 2, max: 4, low: true },
          { service_id: ELBOW, name: "Copper elbow 3/4\"", unit: "ea", quantity: 3, min: null, max: null, low: false },
        ],
      },
    ]);
    const shop = (await inventoryTools.list_stock.run(ctx(), { location: "Shop" })) as { places: Array<{ parts: unknown[] }> };
    // A part with none and no restock level isn't listed.
    expect(shop.places[0]!.parts).toHaveLength(1);
  });

  it("name, move and count a part hidden on the price list that a truck still has", async () => {
    const GASKET = "00000000-0000-4000-8000-0000000000f9";
    const listed = [{ id: ELBOW, name: "Copper elbow 3/4\"", unit: "ea", category: "Parts", active: true }];
    // As the database answers: the hidden ones come only when what's in stock is asked for.
    world.db.rpc.material_choices = (args) => (args.p_stocked ? [...listed, { id: GASKET, name: "Old gasket", unit: "ea", category: "Parts", active: false }] : listed);
    world.db.tables.stock_on_hand = [{ company_id: world.company, location_id: VAN, service_id: GASKET, quantity: 6 }];
    world.db.tables.stock_targets = [];
    const out = (await inventoryTools.list_stock.run(ctx("field_crew", []), { location: "Van 2" })) as { places: Array<{ parts: unknown[] }> };
    expect(out.places[0]!.parts).toEqual([{ service_id: GASKET, name: "Old gasket", unit: "ea", quantity: 6, min: null, max: null, low: false }]);
    world.db.rpc.move_stock = () => 1;
    await inventoryTools.move_stock.run(ctx("field_crew", []), { from: "Van 2", to: "Shop", parts: [{ part: "old gasket", quantity: 6 }] });
    expect(world.db.rpcs.at(-1)!.args.p_items).toEqual([{ service_id: GASKET, quantity: 6 }]);
    world.db.rpc.count_stock = (_args, db) => (db.tables.stock_counts = [{ id: "count-2", company_id: world.company, parts: 1, parts_off: 1 }], "count-2");
    await inventoryTools.count_stock.run(ctx("field_crew", []), { location: "Van 2", parts: [{ part: "gasket", quantity: 0 }] });
    expect(world.db.rpcs.at(-1)!.args.p_items).toEqual([{ service_id: GASKET, quantity: 0 }]);
  });

  it("move parts between trucks by their names, through the database's function", async () => {
    world.db.rpc.move_stock = () => 2;
    const out = await inventoryTools.move_stock.run(ctx("field_crew", []), { from: "shop", to: "Van 2", parts: [{ part: "elbow", quantity: 4 }, { part: VALVE, quantity: 1.0004 }], note: "for the Ruiz job" });
    expect(out).toEqual({ moved: 2, from: "Shop", to: "Van 2", parts: [{ name: "Copper elbow 3/4\"", quantity: 4, unit: "ea" }, { name: "Ball valve 3/4\"", quantity: 1, unit: "ea" }] });
    expect(world.db.rpcs.at(-1)).toEqual({ fn: "move_stock", args: { p_from: SHOP, p_to: VAN, p_items: [{ service_id: ELBOW, quantity: 4 }, { service_id: VALVE, quantity: 1 }], p_note: "for the Ruiz job" } });
    await expect(inventoryTools.move_stock.run(ctx(), { from: "Van 9", to: "Van 2", parts: [{ part: "elbow", quantity: 1 }] })).rejects.toThrow('There\'s no truck or shop called "Van 9".');
  });

  it("count a truck, and say how many parts were off", async () => {
    world.db.rpc.count_stock = (_args, db) => (db.tables.stock_counts = [{ id: "count-1", company_id: world.company, parts: 2, parts_off: 1 }], "count-1");
    const out = await inventoryTools.count_stock.run(ctx("field_crew", []), { location: "Van 2", parts: [{ part: "elbow", quantity: 5 }, { part: "valve", quantity: 0 }] });
    expect(out).toEqual({ count_id: "count-1", location: "Van 2", parts_counted: 2, parts_off: 1 });
    expect(world.db.rpcs.at(-1)!.args.p_items).toEqual([{ service_id: ELBOW, quantity: 5 }, { service_id: VALVE, quantity: 0 }]);
  });

  it("receive all that's still to come on an order, into its truck", async () => {
    world.db.tables.purchase_orders = [order({ status: "partial" })];
    world.db.tables.stock_moves = [{ company_id: world.company, po_line_id: "l1", quantity: 6 }];
    world.db.rpc.receive_purchase_order = () => "received";
    const out = await inventoryTools.receive_purchase_order.run(ctx(), { order_number: 1001, all: true });
    expect(out).toEqual({ order_id: ORDER, number: 1001, status: "received", into: "Van 2", received: [{ name: "Copper elbow 3/4\"", quantity: 4, unit: "ea" }, { name: "Ball valve 3/4\"", quantity: 2, unit: "ea" }] });
    expect(world.db.rpcs.at(-1)).toEqual({ fn: "receive_purchase_order", args: { p_order: ORDER, p_items: [{ line_id: "l1", quantity: 4 }, { line_id: "l2", quantity: 2 }] } });
    // Parts by name, into the shop.
    await inventoryTools.receive_purchase_order.run(ctx(), { order_id: ORDER, parts: [{ part: "valve", quantity: 1 }], location: "shop" });
    expect(world.db.rpcs.at(-1)!.args.p_items).toEqual([{ line_id: "l2", quantity: 1, location_id: SHOP }]);
    // Orders are the office's with Job costs and profit.
    await expect(inventoryTools.receive_purchase_order.run(ctx("crew_lead", ["job_costs"]), { order_id: ORDER, all: true })).rejects.toThrow(/Your role in Crewtavo doesn't allow that/);
  });

  it("start a restock order for what's low, and say when nothing is", async () => {
    world.db.rpc.restock_order = () => null;
    expect(await inventoryTools.restock_order.run(ctx(), { location: "Van 2" })).toEqual({ order: null, note: "Nothing at Van 2 is below its restock level, counting what's on order." });
    world.db.rpc.restock_order = () => ORDER;
    const made = (await inventoryTools.restock_order.run(ctx(), { location: "Van 2" })) as { number: number; status: string; total: number; lines: Array<{ still_to_come: number }> };
    expect(made).toMatchObject({ number: 1001, status: "draft", total: 12.5 });
    expect(made.lines.map((l) => l.still_to_come)).toEqual([10, 2]);
  });

  it("start a draft order at the price list's cost unless one is given", async () => {
    world.db.tables.purchase_orders = [];
    world.db.tables.suppliers = [{ id: "s1", company_id: world.company, name: "Ferguson Plumbing Supply" }];
    world.db.tables.services = [
      { id: ELBOW, company_id: world.company, name: "Copper elbow 3/4\"", unit: "ea", unit_cost: 1.1, active: true },
      { id: VALVE, company_id: world.company, name: "Ball valve 3/4\"", unit: "ea", unit_cost: 9, active: true },
    ];
    // The database numbers it, and the read after joins its supplier and truck.
    const db = memoryClient(() => world.db);
    const numbered = {
      ...db,
      from: (table: string) => {
        const q = db.from(table);
        const add = q.insert;
        if (table === "purchase_orders") q.insert = (row: Record<string, unknown>) => add({ ...row, id: ORDER, number: 1001, status: "draft", supplier: { id: "s1", name: "Ferguson Plumbing Supply" }, location: { name: "Van 2" }, job: null, lines: [] });
        return q;
      },
    };
    const out = await inventoryTools.create_purchase_order.run({ ...(ctx() as object), db: numbered } as never, {
      supplier: "ferguson",
      deliver_to: "Van 2",
      parts: [{ part: "elbow", quantity: 10 }, { part: "valve", quantity: 2, unit_cost: 8.5, part_number: "BV-34" }],
    });
    expect(world.db.tables.purchase_order_lines).toEqual([
      { company_id: world.company, order_id: ORDER, service_id: ELBOW, name: "Copper elbow 3/4\"", part_number: null, quantity: 10, unit: "ea", unit_cost: 1.1, sort: 1 },
      { company_id: world.company, order_id: ORDER, service_id: VALVE, name: "Ball valve 3/4\"", part_number: "BV-34", quantity: 2, unit: "ea", unit_cost: 8.5, sort: 2 },
    ]);
    expect(world.db.tables.purchase_orders![0]).toMatchObject({ supplier_id: "s1", location_id: VAN, job_id: null });
    expect(out).toMatchObject({ order_id: ORDER, number: 1001, status: "draft", supplier: "Ferguson Plumbing Supply", deliver_to: "Van 2" });
  });
});
