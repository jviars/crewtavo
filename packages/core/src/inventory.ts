/**
 * Inventory: parts on trucks and in the shop, and parts ordered from suppliers
 * (supabase/migrations/20261210100000_inventory.sql). What a location has is the sum of its moves
 * (public.stock_on_hand), so these only read and word what the database keeps.
 */

import { msg } from "./i18n";

/** A move in the ledger (stock_moves.kind). */
export const STOCK_MOVE_KINDS = ["received", "used", "moved", "counted", "removed"] as const;
export type StockMoveKind = (typeof STOCK_MOVE_KINDS)[number];

/** An order's state (purchase_orders.status). partial and received are set only by receiving. */
export const ORDER_STATUSES = ["draft", "sent", "partial", "received", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  draft: msg("Draft"),
  sent: msg("Sent"),
  partial: msg("Partly received"),
  received: msg("Received"),
  cancelled: msg("Cancelled"),
};

/** Orders still to come in: sent, or some of them come. */
export const isOpenOrder = (status: string) => status === "sent" || status === "partial";

/** Rounded as the database keeps quantities (three places), so 0.1 + 0.2 is 0.3. */
export const roundQuantity = (n: number) => Math.round(n * 1000) / 1000;

/** A restock level (stock_targets): low below min, restocked up to max (min when there's none). */
export interface StockTarget {
  min_quantity: number;
  max_quantity: number | null;
}

/**
 * How many to bring a location's part back up to its level: what it should hold, less what it has
 * and what's on its way there. Nothing unless it's low (below its minimum, counting what's coming),
 * as public.restock_order works it out.
 */
export function restockNeed(target: StockTarget, onHand: number, onOrder = 0): number {
  const have = roundQuantity(onHand + onOrder);
  if (have >= target.min_quantity) return 0;
  return Math.max(roundQuantity((target.max_quantity ?? target.min_quantity) - have), 0);
}

/** Whether a part is low at a location: below its minimum, not counting what's on order. */
export const isLow = (target: StockTarget | null | undefined, onHand: number) => Boolean(target) && onHand < target!.min_quantity;

/** What an order comes to: each line's quantity at its cost (a line with no cost counts none). */
export function orderTotal(lines: ReadonlyArray<{ quantity: number; unit_cost: number | null }>): number {
  return Math.round(lines.reduce((sum, l) => sum + Number(l.quantity) * Number(l.unit_cost ?? 0), 0) * 100) / 100;
}

/** How much of each line is still to come (never less than none: a supplier may send extra). */
export function stillToCome(ordered: number, received: number): number {
  return Math.max(roundQuantity(ordered - received), 0);
}

/**
 * A move as one line in a location's history, from that location's side: "+4 received",
 * "−1 used on job #1042", "−2 moved to Van 3". Words only; the screens add who and when.
 */
export function moveSign(move: { from_location_id: string | null; to_location_id: string | null }, locationId: string): 1 | -1 {
  return move.to_location_id === locationId ? 1 : -1;
}
