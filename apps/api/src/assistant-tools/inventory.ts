/**
 * Inventory (Apps → Inventory): the parts on each truck and in the shop, moved between them, added,
 * taken off and counted, and parts ordered from suppliers and received into stock. What a place has
 * is the sum of its moves (stock_on_hand); each change goes through the database's own function for
 * it (supabase/migrations/20261210100000_inventory.sql), which holds it to its rules.
 *
 * The whole team moves, adds and counts parts (Truck stock); suppliers and orders carry costs, so
 * they're the office's with Job costs and profit (Suppliers and parts orders). A part is named as
 * the price list names it, or by its id; a truck or the shop by its name or id.
 */
import { OFFICE, ORDER_STATUSES, orderTotal, roundQuantity, stillToCome } from "@crewtavo/core";
import { z } from "zod";
import { noteFailedWrite } from "../lib/dbWrite";
import { companyArg, friendly, one, requireRole, rows, tool, type ToolContext } from "./tool";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const quantity = z.number().positive().max(1_000_000);

/**
 * The one in `list` that `ref` names: by id, by its whole name (any case), or by part of its name
 * when only one has it. Says which it could be when more than one does.
 */
export function pick<T extends { id: string; name: string }>(list: readonly T[], ref: string, what: string, where: string): T {
  const wanted = ref.trim();
  if (UUID.test(wanted)) {
    const found = list.find((x) => x.id.toLowerCase() === wanted.toLowerCase());
    if (found) return found;
    throw new Error(`That ${what} isn't here. ${where}`);
  }
  const key = wanted.toLowerCase();
  const exact = list.filter((x) => x.name.trim().toLowerCase() === key);
  if (exact.length === 1) return exact[0]!;
  const near = exact.length ? exact : list.filter((x) => x.name.toLowerCase().includes(key));
  if (near.length === 1) return near[0]!;
  if (near.length > 1) throw new Error(`"${wanted}" could be ${near.slice(0, 6).map((x) => x.name).join(", ")}. Say which, or give its id.`);
  throw new Error(`There's no ${what} called "${wanted}". ${where}`);
}

type Place = { id: string; name: string; active: boolean };
type Part = { id: string; name: string; unit: string };

/** The business's trucks and shop, by name. */
const places = (ctx: ToolContext) => rows<Place>(ctx.db.from("stock_locations").select("id, name, active").eq("company_id", ctx.companyId).order("name"));

/**
 * The price list's parts, as anyone on the team may see them (names and units, no prices), and the
 * ones hidden there that a truck still has, so what's left of them can be named, moved and counted.
 */
async function parts(ctx: ToolContext): Promise<Part[]> {
  const { data, error } = await ctx.db.rpc("material_choices", { p_company: ctx.companyId, p_stocked: true });
  if (error) throw new Error(friendly(error.message));
  return ((data ?? []) as Part[]).map((p) => ({ id: p.id, name: p.name, unit: p.unit }));
}

const PLACES = "See them with list_stock.";
const PARTS = "Parts come from the price list: add it there first.";

/** The parts named, each as the database function takes them ({service_id, quantity}). */
async function items(ctx: ToolContext, wanted: ReadonlyArray<{ part: string; quantity: number }>) {
  const list = await parts(ctx);
  return wanted.map((w) => ({ part: pick(list, w.part, "part on the price list", PARTS), quantity: roundQuantity(w.quantity) }));
}

/** What a database function answered (each called by name, so apps/api/test/assistants.test.ts finds it). */
async function answer<T>(call: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await call;
  if (error) throw new Error(friendly(error.message));
  return data as T;
}

const partsArg = (what: string) =>
  z
    .array(z.object({ part: z.string().min(1).max(200).describe("The part's name on the price list, or its id."), quantity }))
    .min(1)
    .max(200)
    .describe(what);
const placeArg = (what: string) => z.string().min(1).max(200).describe(`${what}: a truck's or the shop's name, or its id (list_stock).`);
const note = z.string().max(500).optional().describe("Why, for the history (\"returned to the supplier\", \"broken on the job\").");

type Line = { id: string; name: string; part_number: string | null; quantity: number; unit: string; unit_cost: number | null; service_id: string; sort: number };
type Order = {
  id: string;
  number: number;
  status: string;
  expected_on: string | null;
  notes: string | null;
  sent_at: string | null;
  sent_to: string | null;
  received_at: string | null;
  location_id: string | null;
  supplier: { id: string; name: string } | null;
  location: { name: string } | null;
  job: { id: string; number: number | null } | null;
  lines: Line[];
};
const ORDER = "id, number, status, expected_on, notes, sent_at, sent_to, received_at, location_id, supplier:suppliers(id, name), location:stock_locations(name), job:jobs(id, number), lines:purchase_order_lines(id, name, part_number, quantity, unit, unit_cost, service_id, sort)";

/** How much of each line has come in so far, by line. */
async function receivedOf(ctx: ToolContext, lineIds: string[]): Promise<Map<string, number>> {
  const got = new Map<string, number>();
  if (!lineIds.length) return got;
  const moves = await rows(ctx.db.from("stock_moves").select("po_line_id, quantity").eq("company_id", ctx.companyId).in("po_line_id", lineIds));
  for (const m of moves) if (m.po_line_id) got.set(m.po_line_id, roundQuantity((got.get(m.po_line_id) ?? 0) + Number(m.quantity)));
  return got;
}

/** An order as the tools show it: its parts, what each cost, how many came and how many are still to come. */
function orderView(o: Order, got: Map<string, number>) {
  const lines = [...o.lines].sort((a, b) => a.sort - b.sort);
  return {
    order_id: o.id,
    number: o.number,
    status: o.status,
    supplier: o.supplier?.name ?? null,
    deliver_to: o.location?.name ?? null,
    job_number: o.job?.number ?? null,
    expected_on: o.expected_on,
    notes: o.notes,
    sent_at: o.sent_at,
    sent_to: o.sent_to,
    received_at: o.received_at,
    total: orderTotal(lines),
    lines: lines.map((l) => ({
      line_id: l.id,
      name: l.name,
      part_number: l.part_number,
      quantity: Number(l.quantity),
      unit: l.unit,
      unit_cost: l.unit_cost === null ? null : Number(l.unit_cost),
      received: got.get(l.id) ?? 0,
      still_to_come: o.status === "cancelled" ? 0 : stillToCome(Number(l.quantity), got.get(l.id) ?? 0),
    })),
  };
}

async function orderById(ctx: ToolContext, id: string) {
  const o = await one(ctx.db.from("purchase_orders").select(ORDER).eq("company_id", ctx.companyId).eq("id", id).maybeSingle(), "That order") as unknown as Order;
  return { order: o, got: await receivedOf(ctx, o.lines.map((l) => l.id)) };
}

/** The order an assistant names by its id or its number. */
async function findOrder(ctx: ToolContext, a: { order_id?: string; order_number?: number }) {
  if (a.order_id) return orderById(ctx, a.order_id);
  if (a.order_number === undefined) throw new Error("Say which order: its order_id or its number (list_purchase_orders).");
  const found = await one(ctx.db.from("purchase_orders").select("id").eq("company_id", ctx.companyId).eq("number", a.order_number).maybeSingle(), `Order #${a.order_number}`);
  return orderById(ctx, found.id);
}

export const inventoryTools = {
  list_stock: tool({
    description:
      "The parts on each truck and in the shop (Inventory): how many of each, each one's restock level (min, and max to fill up to) and whether it's low, below its min. A count below zero means more was used than the moves say was there: a count (count_stock) puts it right. my_truck: the truck of the crew this person is on. Places are added in Inventory, from the business's trucks in Equipment and its shop.",
    input: z.object({
      location: z.string().max(200).optional().describe("Only this truck or the shop: its name or id. Left out, every place."),
      part: z.string().max(200).optional().describe("Only parts whose name has these words."),
      low_only: z.boolean().optional().describe("Only parts below their restock level."),
      ...companyArg,
    }),
    run: async (ctx, a) => {
      const [all, list, mine] = await Promise.all([places(ctx), parts(ctx), answer<string | null>(ctx.db.rpc("my_stock_location", { p_company: ctx.companyId }))]);
      const chosen = a.location ? [pick(all, a.location, "truck or shop", PLACES)] : all;
      const ids = chosen.map((p) => p.id);
      if (!ids.length) return { places: [], note: "There are no trucks or shop yet. Turn a truck into one in Inventory, or add the shop." };
      const [onHand, targets] = await Promise.all([
        rows(ctx.db.from("stock_on_hand").select("location_id, service_id, quantity").eq("company_id", ctx.companyId).in("location_id", ids)),
        rows<{ location_id: string; service_id: string; min_quantity: number; max_quantity: number | null }>(ctx.db.from("stock_targets").select("location_id, service_id, min_quantity, max_quantity").eq("company_id", ctx.companyId).in("location_id", ids)),
      ]);
      const named = new Map(list.map((p) => [p.id, p]));
      const words = a.part?.trim().toLowerCase();
      return {
        places: chosen.map((place) => {
          const here = new Map<string, { quantity: number; min: number | null; max: number | null }>();
          for (const h of onHand) if (h.location_id === place.id && h.service_id) here.set(h.service_id, { quantity: Number(h.quantity ?? 0), min: null, max: null });
          for (const t of targets) {
            if (t.location_id !== place.id) continue;
            const was = here.get(t.service_id) ?? { quantity: 0, min: null, max: null };
            here.set(t.service_id, { ...was, min: Number(t.min_quantity), max: t.max_quantity === null ? null : Number(t.max_quantity) });
          }
          const stock = [...here.entries()]
            .map(([id, s]) => ({ service_id: id, name: named.get(id)?.name ?? "A part no longer on the price list", unit: named.get(id)?.unit ?? "", ...s, low: s.min !== null && s.quantity < s.min }))
            .filter((s) => (s.quantity !== 0 || s.min !== null) && (!a.low_only || s.low) && (!words || s.name.toLowerCase().includes(words)))
            .sort((x, y) => x.name.localeCompare(y.name));
          return { location_id: place.id, name: place.name, active: place.active, my_truck: place.id === mine, parts: stock };
        }),
      };
    },
  }),

  move_stock: tool({
    description:
      "Move parts from one truck (or the shop) to another: a tech taking parts from another van, or restocking a truck from the shop. One move for each part, so both places' counts stay right. A place may go below zero (the parts were there, the counts were off): say so, and suggest a count.",
    input: z.object({ from: placeArg("Where the parts come from"), to: placeArg("Where they go"), parts: partsArg("The parts and how many of each."), note, ...companyArg }),
    area: "stock",
    run: async (ctx, a) => {
      const all = await places(ctx);
      const from = pick(all, a.from, "truck or shop", PLACES);
      const to = pick(all, a.to, "truck or shop", PLACES);
      const moving = await items(ctx, a.parts);
      const count = await answer<number>(ctx.db.rpc("move_stock", { p_from: from.id, p_to: to.id, p_items: moving.map((m) => ({ service_id: m.part.id, quantity: m.quantity })), p_note: a.note }));
      return { moved: count, from: from.name, to: to.name, parts: moving.map((m) => ({ name: m.part.name, quantity: m.quantity, unit: m.part.unit })) };
    },
  }),

  change_stock: tool({
    description:
      "Add parts to a truck or the shop that didn't come on a parts order (received: bought at the counter, brought back from a job), or take them off for good (removed: returned to the supplier, damaged, lost). Parts used on a job come off by themselves when they're logged on the job from that truck; parts from an order come in with receive_purchase_order.",
    input: z.object({ location: placeArg("The truck or shop"), kind: z.enum(["received", "removed"]), parts: partsArg("The parts and how many of each."), note, ...companyArg }),
    area: "stock",
    run: async (ctx, a) => {
      const place = pick(await places(ctx), a.location, "truck or shop", PLACES);
      const changing = await items(ctx, a.parts);
      const count = await answer<number>(ctx.db.rpc("change_stock", { p_location: place.id, p_kind: a.kind, p_items: changing.map((m) => ({ service_id: m.part.id, quantity: m.quantity })), p_note: a.note }));
      return { [a.kind === "received" ? "added" : "removed"]: count, location: place.name, parts: changing.map((m) => ({ name: m.part.name, quantity: m.quantity, unit: m.part.unit })) };
    },
  }),

  count_stock: tool({
    description:
      "Record a count of a truck or the shop: how many of each part were found. Each part counted becomes what was found, and the difference stays in its history; parts not in the count are left as they were. 0 for a part that wasn't there.",
    input: z.object({
      location: placeArg("The truck or shop counted"),
      parts: z
        .array(z.object({ part: z.string().min(1).max(200).describe("The part's name on the price list, or its id."), quantity: z.number().min(0).max(1_000_000) }))
        .min(1)
        .max(500)
        .describe("Each part counted and how many were found."),
      note,
      ...companyArg,
    }),
    area: "stock",
    run: async (ctx, a) => {
      const place = pick(await places(ctx), a.location, "truck or shop", PLACES);
      const list = await parts(ctx);
      const counted = a.parts.map((p) => ({ part: pick(list, p.part, "part on the price list", PARTS), quantity: roundQuantity(p.quantity) }));
      const id = await answer<string>(ctx.db.rpc("count_stock", { p_location: place.id, p_items: counted.map((m) => ({ service_id: m.part.id, quantity: m.quantity })), p_note: a.note }));
      const made = await one(ctx.db.from("stock_counts").select("parts, parts_off").eq("company_id", ctx.companyId).eq("id", id).maybeSingle(), "The count");
      return { count_id: id, location: place.name, parts_counted: made.parts, parts_off: made.parts_off };
    },
  }),

  list_purchase_orders: tool({
    description:
      "Parts orders to suppliers (Inventory), newest first, each with its parts, what each costs, how many came in and how many are still to come. Statuses: draft (being written), sent, partial (some has come), received, cancelled. Only for the office with Job costs and profit.",
    input: z.object({
      status: z.enum(ORDER_STATUSES).optional(),
      open_only: z.boolean().optional().describe("Only orders still to come in: sent or partial."),
      supplier: z.string().max(200).optional().describe("Only this supplier's: its name or id."),
      limit: z.number().int().min(1).max(100).default(25),
      ...companyArg,
    }),
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "job_costs");
      let query = ctx.db.from("purchase_orders").select(ORDER).eq("company_id", ctx.companyId).order("number", { ascending: false }).limit(a.limit);
      if (a.status) query = query.eq("status", a.status);
      else if (a.open_only) query = query.in("status", ["sent", "partial"]);
      if (a.supplier) {
        const suppliers = await rows<{ id: string; name: string }>(ctx.db.from("suppliers").select("id, name").eq("company_id", ctx.companyId));
        query = query.eq("supplier_id", pick(suppliers, a.supplier, "supplier", "See them in Inventory → Suppliers.").id);
      }
      const orders = (await rows(query)) as unknown as Order[];
      const got = await receivedOf(ctx, orders.flatMap((o) => o.lines.map((l) => l.id)));
      return orders.map((o) => orderView(o, got));
    },
  }),

  create_purchase_order: tool({
    description:
      "Start a parts order to a supplier, as a draft for the office to check and send from Inventory. Each part from the price list, at its cost there unless unit_cost is given. deliver_to: the truck or shop the parts go to when they come in. For what's low at a place, restock_order works out the parts and how many.",
    input: z.object({
      supplier: z.string().max(200).optional().describe("The supplier: its name or id. Left out, the office picks one before sending."),
      deliver_to: z.string().max(200).optional().describe("The truck or shop it's for: its name or id."),
      job_id: z.uuid().optional().describe("A job the parts are for (a special-order part)."),
      expected_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("When it's needed by, YYYY-MM-DD."),
      notes: z.string().max(2000).optional().describe("For the supplier, printed on the order."),
      parts: z
        .array(
          z.object({
            part: z.string().min(1).max(200).describe("The part's name on the price list, or its id."),
            quantity,
            unit_cost: z.number().min(0).max(10_000_000).optional().describe("What each costs from this supplier, when not the price list's cost."),
            part_number: z.string().max(60).optional().describe("The supplier's part number."),
          }),
        )
        .min(1)
        .max(200),
      ...companyArg,
    }),
    area: "orders",
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "job_costs");
      const [suppliers, all, priced] = await Promise.all([
        a.supplier ? rows<{ id: string; name: string }>(ctx.db.from("suppliers").select("id, name").eq("company_id", ctx.companyId)) : Promise.resolve([]),
        a.deliver_to ? places(ctx) : Promise.resolve([]),
        rows<Part & { unit_cost: number | null }>(ctx.db.from("services").select("id, name, unit, unit_cost").eq("company_id", ctx.companyId).eq("active", true)),
      ]);
      const supplier = a.supplier ? pick(suppliers, a.supplier, "supplier", "Add it in Inventory → Suppliers first.") : null;
      const place = a.deliver_to ? pick(all, a.deliver_to, "truck or shop", PLACES) : null;
      const lines = a.parts.map((p) => ({ ...p, service: pick(priced, p.part, "part on the price list", PARTS) }));
      const draft = { company_id: ctx.companyId, supplier_id: supplier?.id ?? null, location_id: place?.id ?? null, job_id: a.job_id ?? null, expected_on: a.expected_on ?? null, notes: a.notes?.trim() || null };
      // Its number is the database's (assign_number).
      const order = await one(ctx.db.from("purchase_orders").insert(draft).select("id, number").single(), "The order");
      const { error } = await ctx.db.from("purchase_order_lines").insert(
        lines.map((l, i) => ({
          company_id: ctx.companyId,
          order_id: order.id,
          service_id: l.service.id,
          name: l.service.name,
          part_number: l.part_number?.trim() || null,
          quantity: roundQuantity(l.quantity),
          unit: l.service.unit || "ea",
          unit_cost: l.unit_cost ?? l.service.unit_cost,
          sort: i + 1,
        })),
      );
      if (error) {
        // An order without its parts is no use: it goes again, when it may.
        await noteFailedWrite(ctx.db.from("purchase_orders").delete().eq("company_id", ctx.companyId).eq("id", order.id), "remove an order whose parts weren't saved", { company_id: ctx.companyId, order_id: order.id });
        throw new Error(friendly(error.message));
      }
      const { order: made, got } = await orderById(ctx, order.id);
      return orderView(made, got);
    },
  }),

  restock_order: tool({
    description:
      "Start a draft parts order for what's low at a truck or the shop: each part below its restock level, enough to fill it back up, less what's already on its way there on other orders. At the price list's cost, with the supplier's part number from the last order to them. Says so when nothing's low.",
    input: z.object({ location: placeArg("The truck or shop to restock"), supplier: z.string().max(200).optional().describe("Who it's ordered from: the supplier's name or id."), ...companyArg }),
    area: "orders",
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "job_costs");
      const place = pick(await places(ctx), a.location, "truck or shop", PLACES);
      const supplier = a.supplier
        ? pick(await rows<{ id: string; name: string }>(ctx.db.from("suppliers").select("id, name").eq("company_id", ctx.companyId)), a.supplier, "supplier", "Add it in Inventory → Suppliers first.")
        : null;
      const id = await answer<string | null>(ctx.db.rpc("restock_order", { p_location: place.id, p_supplier: supplier?.id }));
      if (!id) return { order: null, note: `Nothing at ${place.name} is below its restock level, counting what's on order.` };
      const { order, got } = await orderById(ctx, id);
      return orderView(order, got);
    },
  }),

  receive_purchase_order: tool({
    description:
      "Parts on an order came in: they go into stock at the order's truck or shop (or `location`), and the order becomes partly received or received. all: everything still to come on it, as ordered. Otherwise say which parts and how many came; more than was ordered is fine (the supplier sent extra).",
    input: z.object({
      order_id: z.uuid().optional(),
      order_number: z.number().int().positive().optional().describe("The order's number, when not its id."),
      all: z.boolean().optional().describe("Everything still to come on it came, as ordered."),
      parts: z
        .array(
          z.object({
            line_id: z.uuid().optional().describe("The order's line (list_purchase_orders), or name the part."),
            part: z.string().max(200).optional().describe("The part's name on the order."),
            quantity: z.number().min(0).max(1_000_000),
          }),
        )
        .max(500)
        .optional(),
      location: z.string().max(200).optional().describe("Where the parts went, when not where the order says: a truck's or the shop's name or id."),
      note,
      ...companyArg,
    }),
    area: "orders",
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "job_costs");
      const { order } = await findOrder(ctx, a);
      const got = await receivedOf(ctx, order.lines.map((l) => l.id));
      const place = a.location ? pick(await places(ctx), a.location, "truck or shop", PLACES) : null;
      if (!place && !order.location_id) throw new Error(`Order #${order.number} doesn't say where its parts go: say which truck or the shop (location).`);
      const lines = [...order.lines].sort((x, y) => x.sort - y.sort);
      let came: Array<{ line: Line; quantity: number }>;
      if (a.all) came = lines.map((line) => ({ line, quantity: stillToCome(Number(line.quantity), got.get(line.id) ?? 0) })).filter((c) => c.quantity > 0);
      else if (a.parts?.length)
        came = a.parts.map((p) => {
          const line = p.line_id ? lines.find((l) => l.id === p.line_id) : p.part ? pick(lines, p.part, "part", `It isn't on order #${order.number}.`) : undefined;
          if (!line) throw new Error(`That part isn't on order #${order.number}. Name it, or give its line_id (list_purchase_orders).`);
          return { line, quantity: roundQuantity(p.quantity) };
        });
      else throw new Error("Say what came: all, or the parts and how many of each.");
      if (!came.some((c) => c.quantity > 0)) return { order_id: order.id, number: order.number, status: order.status, note: `Nothing more is still to come on order #${order.number}.` };
      const status = await answer<string>(
        ctx.db.rpc("receive_purchase_order", {
          p_order: order.id,
          p_items: came.map((c) => ({ line_id: c.line.id, quantity: c.quantity, ...(place && { location_id: place.id }) })),
          p_note: a.note,
        }),
      );
      return {
        order_id: order.id,
        number: order.number,
        status,
        into: place?.name ?? order.location?.name ?? null,
        received: came.filter((c) => c.quantity > 0).map((c) => ({ name: c.line.name, quantity: c.quantity, unit: c.line.unit })),
      };
    },
  }),
};
