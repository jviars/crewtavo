/**
 * What Inventory's Stock tab works out from the counts: each part's count in each place against
 * its restock level, the one thing to do about a part that's low (order it, move some from a place
 * that has more than it keeps, or wait for what's on order), and what was used each week by what
 * the parts are for. No queries here, so each can be tested on its own (test/stockFigures.test.ts).
 */
import { restockNeed, roundQuantity } from "@crewtavo/core/inventory";
import type { OnHand, Part, StockLocation, Target } from "./inventoryData";

/** A part in one place: its count, and its restock level when it has one. */
export interface StockCell {
  have: number;
  min: number | null;
  max: number | null;
  /** out: none left (or below zero) where it's kept; low: below its level; ok; none: no level kept here. */
  state: "out" | "low" | "ok" | "none";
}

/** What to do about a part that's low: one thing. */
export type RestockAction =
  /** Order this many, to `to`, on top of `coming` already on order; `first` moves some from there to a place that's short before it comes. */
  | { kind: "order"; quantity: number; to: string; coming: number; first: { quantity: number; to: string } | null }
  /** Another place has more than it keeps: move some from there. */
  | { kind: "move"; quantity: number; from: string; to: string }
  /** Enough is already on order. */
  | { kind: "onOrder"; quantity: number; arrives: string | null }
  /** For someone who doesn't order: how many short in all. */
  | { kind: "short"; quantity: number };

export interface StockRow {
  part: Part;
  cells: Map<string, StockCell>;
  /** Used in the last four weeks, everywhere. */
  used: number;
  /** Below its level, or out, somewhere. */
  low: boolean;
  /** Used in the weeks before, but not in the last four: it can wait. */
  quiet: boolean;
  action: RestockAction | null;
}

export const cellState = (have: number, min: number | null): StockCell["state"] =>
  min == null ? "none" : have < min ? (have <= 0 ? "out" : "low") : "ok";

/** On order of a part: still to come, and the latest any of it is expected. */
export interface PartOnOrder {
  quantity: number;
  arrives: string | null;
}

/**
 * The one thing to do about a part, from its cells: nothing when no place is below its level; wait
 * when what's on order brings every place back up to its level; move some when another place has
 * more than it keeps (above its top level) and that's enough to do the same; otherwise order what
 * fills every place to its top level, less what's on order and what's spare, to `orderTo` (the
 * shop), first moving what the shop has to the place that's shortest; and for someone who doesn't
 * order, how many short of the levels.
 */
export function restockPlan(cells: ReadonlyMap<string, StockCell>, onOrder: PartOnOrder | undefined, canOrder: boolean, orderTo: string | null): RestockAction | null {
  const short: Array<{ id: string; need: number; below: number }> = [];
  const spare: Array<{ id: string; spare: number }> = [];
  for (const [id, c] of cells) {
    if (c.min == null) continue;
    const need = restockNeed({ min_quantity: c.min, max_quantity: c.max }, c.have);
    if (need > 0) short.push({ id, need, below: roundQuantity(Math.max(0, c.min - c.have)) });
    const keep = c.max ?? c.min;
    if (c.have > keep) spare.push({ id, spare: roundQuantity(c.have - keep) });
  }
  if (!short.length) return null;
  // Short of the levels (what makes a place low), and short of the top levels (what an order fills).
  const below = roundQuantity(short.reduce((s, x) => s + x.below, 0));
  const toTop = roundQuantity(short.reduce((s, x) => s + x.need, 0));
  const coming = onOrder?.quantity ?? 0;
  if (coming > 0 && coming >= below) return { kind: "onOrder", quantity: coming, arrives: onOrder?.arrives ?? null };
  const spareAll = roundQuantity(spare.reduce((s, x) => s + x.spare, 0));
  short.sort((a, b) => b.below - a.below || b.need - a.need);
  spare.sort((a, b) => b.spare - a.spare);
  if (spare.length && spareAll >= roundQuantity(below - coming)) {
    const to = short[0]!, from = spare[0]!;
    return { kind: "move", quantity: roundQuantity(Math.min(to.need, from.spare)), from: from.id, to: to.id };
  }
  if (!canOrder) return { kind: "short", quantity: roundQuantity(below - coming) };
  const dest = orderTo ?? short[0]!.id;
  const quantity = Math.max(1, Math.ceil(roundQuantity(toTop - coming - spareAll)));
  // What the shop has can go to the place that's shortest now; the order fills the shop.
  const destHave = cells.get(dest)?.have ?? 0;
  const truck = short.find((s) => s.id !== dest);
  const first = truck && destHave > 0 ? { quantity: roundQuantity(Math.min(destHave, truck.below)), to: truck.id } : null;
  return { kind: "order", quantity, to: dest, coming, first };
}

/**
 * Every part with a restock level somewhere in use, with its count in each place (the places in
 * use with a level for it, or some of it), what was used in the last four weeks, whether it's low
 * and what to do. Low ones first, the quiet ones (not used lately) after them, by most used.
 */
export function stockRows({
  parts,
  locations,
  onHand,
  targets,
  used,
  usedBefore,
  onOrder,
  canOrder,
}: {
  parts: readonly Part[];
  locations: readonly StockLocation[];
  onHand: readonly OnHand[];
  targets: readonly Target[];
  /** Used in the last four weeks, by part. */
  used: ReadonlyMap<string, number>;
  /** Used in the weeks before those four (to tell a part that can wait from one never used yet). */
  usedBefore: ReadonlyMap<string, number>;
  onOrder: ReadonlyMap<string, PartOnOrder>;
  canOrder: boolean;
}): StockRow[] {
  const inUse = new Set(locations.filter((l) => l.active).map((l) => l.id));
  const orderTo = shopOf(locations);
  const have = new Map<string, number>();
  for (const r of onHand) if (inUse.has(r.location_id)) have.set(`${r.location_id}|${r.service_id}`, Number(r.quantity));
  const byPart = new Map<string, Target[]>();
  for (const t of targets) if (inUse.has(t.location_id)) byPart.set(t.service_id, [...(byPart.get(t.service_id) ?? []), t]);
  const rows: StockRow[] = [];
  for (const part of parts) {
    const kept = byPart.get(part.id);
    if (!kept?.length) continue;
    const cells = new Map<string, StockCell>();
    for (const t of kept) {
      const n = have.get(`${t.location_id}|${part.id}`) ?? 0;
      cells.set(t.location_id, { have: n, min: t.min_quantity, max: t.max_quantity, state: cellState(n, t.min_quantity) });
    }
    // Places with some of it but no level for it.
    for (const id of inUse) {
      const n = have.get(`${id}|${part.id}`);
      if (!cells.has(id) && n) cells.set(id, { have: n, min: null, max: null, state: "none" });
    }
    const low = [...cells.values()].some((c) => c.state === "out" || c.state === "low");
    const u = used.get(part.id) ?? 0;
    const quiet = low && u === 0 && (usedBefore.get(part.id) ?? 0) > 0;
    rows.push({ part, cells, used: u, low, quiet, action: low && !quiet ? restockPlan(cells, onOrder.get(part.id), canOrder, orderTo) : null });
  }
  return rows.sort((a, b) => Number(b.low) - Number(a.low) || Number(a.quiet) - Number(b.quiet) || b.used - a.used || a.part.name.localeCompare(b.part.name));
}

/** Where orders go unless told otherwise: the first shop or storage place in use (not a truck). */
export const shopOf = (locations: readonly StockLocation[]) => locations.find((l) => l.active && !l.equipment_id)?.id ?? null;

/** The places a set of rows shows a column for: shop and storage first, then trucks, each by name. */
export function columnsFor(rows: readonly StockRow[], locations: readonly StockLocation[]): StockLocation[] {
  const used = new Set(rows.flatMap((r) => [...r.cells.keys()]));
  return locations
    .filter((l) => l.active && used.has(l.id))
    .sort((a, b) => Number(Boolean(a.equipment_id)) - Number(Boolean(b.equipment_id)) || a.name.localeCompare(b.name));
}

/** A use of a part on a job (stock_moves kind used). */
export interface UsedMove {
  service_id: string;
  quantity: number;
  /** The day it was used (YYYY-MM-DD, the company's). */
  on: string;
}

/** How much of each part was used from `from` to `to` (inclusive). */
export function usedBetween(moves: readonly UsedMove[], from: string, to: string): Map<string, number> {
  const map = new Map<string, number>();
  for (const m of moves) if (m.on >= from && m.on <= to) map.set(m.service_id, roundQuantity((map.get(m.service_id) ?? 0) + m.quantity));
  return map;
}

/** The weeks' uses at cost, stacked by what the parts are for: the biggest `top` and the rest together. */
export interface UsedWeeks {
  /** The categories, biggest first; "" is everything else together. */
  categories: string[];
  weeks: Array<{ start: string; values: number[]; total: number }>;
  /** Uses of parts with no cost on the price list: not in the money. */
  uncosted: number;
}

/**
 * What was used each week (each starting on a day in `weekStarts`), at each part's cost on the
 * price list now, by the part's category (none is "" with the rest). The `top` biggest categories
 * over all the weeks keep their own color; the others go together.
 */
export function usedByWeek(moves: readonly UsedMove[], weekStarts: readonly string[], parts: ReadonlyMap<string, Pick<Part, "category">>, costs: ReadonlyMap<string, number | null>, top = 4): UsedWeeks {
  const weekOf = (day: string) => {
    for (let i = weekStarts.length - 1; i >= 0; i--) if (day >= weekStarts[i]!) return i;
    return -1;
  };
  const end = weekStarts.length ? addWeek(weekStarts[weekStarts.length - 1]!) : "";
  const sums = new Map<string, number[]>();
  const byCategory = new Map<string, number>();
  let uncosted = 0;
  for (const m of moves) {
    const i = weekOf(m.on);
    if (i < 0 || m.on >= end) continue;
    const cost = costs.get(m.service_id);
    if (cost == null) {
      uncosted++;
      continue;
    }
    const cat = parts.get(m.service_id)?.category?.trim() || "";
    const row = sums.get(cat) ?? weekStarts.map(() => 0);
    row[i]! += m.quantity * cost;
    sums.set(cat, row);
    byCategory.set(cat, (byCategory.get(cat) ?? 0) + m.quantity * cost);
  }
  const named = [...byCategory.entries()].filter(([c, v]) => c && v > 0).sort((a, b) => b[1] - a[1]);
  const kept = named.slice(0, top).map(([c]) => c);
  const rest = [...sums.keys()].filter((c) => !kept.includes(c));
  const categories = rest.some((c) => (byCategory.get(c) ?? 0) > 0) ? [...kept, ""] : kept;
  const weeks = weekStarts.map((start, i) => {
    const values = categories.map((c) => (c ? sums.get(c)![i]! : rest.reduce((s, r) => s + (sums.get(r)?.[i] ?? 0), 0)));
    return { start, values: values.map((v) => Math.round(v * 100) / 100), total: Math.round(values.reduce((s, v) => s + v, 0) * 100) / 100 };
  });
  return { categories, weeks, uncosted };
}

const addWeek = (day: string) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 7);
  return d.toISOString().slice(0, 10);
};
