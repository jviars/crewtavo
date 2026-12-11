/**
 * Inventory's data (supabase/migrations/20261210100000_inventory.sql): where parts are kept, what's
 * on each (stock_on_hand, the sum of its moves), restock levels, and the parts themselves, which are
 * price list items. Crews can't read the price list, so parts come by name and unit from
 * material_choices; the office's costs come from the price list on their own.
 */
import { isLow, restockNeed } from "@crewtavo/core/inventory";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { featureOn } from "@/components/shell/nav";
import { supabase, unwrap } from "@/lib/api";
import { everyRow } from "@/lib/paging";
import { intlLocale } from "@/lib/i18n";
import { can, hasRole, type Session } from "@/lib/session";

type Who = Pick<Session, "role" | "permissions">;

/** Inventory is installed (Apps → Inventory). */
export const inventoryOn = (session: { company: { settings?: Record<string, unknown> | null } }) => featureOn(session.company.settings, "inventory_app");
/** Adds locations and restock levels, and takes back a move made by mistake: the Equipment area, as for trucks. */
export const managesStock = (session: Who) => hasRole(session, "admin", "office", "estimator", "crew_lead") && can(session, "equipment");
/** Suppliers, orders and what parts cost: the office with Job costs and profit. */
export const buysParts = (session: Who) => hasRole(session, "admin", "office") && can(session, "job_costs");

export interface StockLocation {
  id: string;
  name: string;
  equipment_id: string | null;
  active: boolean;
  notes: string | null;
  equipment: { id: string; kind: string; crew_id: string | null; crew: { id: string; name: string; color: string | null } | null } | null;
}
export interface OnHand {
  location_id: string;
  service_id: string;
  quantity: number;
  last_moved_at: string;
}
export interface Target {
  location_id: string;
  service_id: string;
  min_quantity: number;
  max_quantity: number | null;
}
export interface Part {
  id: string;
  name: string;
  unit: string;
  category: string | null;
  /** Its barcode or QR code, as scanned (scan.ts). */
  barcode: string | null;
  /** False once it's hidden on the price list: still here while some is in stock, so it can be moved, counted and used up. */
  active: boolean;
}
export interface StockMove {
  id: string;
  kind: "received" | "used" | "moved" | "counted" | "removed";
  service_id: string;
  quantity: number;
  from_location_id: string | null;
  to_location_id: string | null;
  job_id: string | null;
  po_line_id: string | null;
  count_id: string | null;
  note: string | null;
  moved_by: string | null;
  moved_at: string;
}

export const inventoryKey = (companyId: string) => ["inventory", companyId];

/** After any change to stock: every inventory list, and the materials on jobs that follow it. */
export function refreshInventory(queryClient: QueryClient) {
  queryClient.invalidateQueries({ queryKey: ["inventory"] });
  queryClient.invalidateQueries({ queryKey: ["truck-stock"] });
}

const LOCATION_FIELDS = "id, name, equipment_id, active, notes, equipment:equipment(id, kind, crew_id, crew:crews(id, name, color))";

export function useLocations(companyId: string, enabled = true) {
  return useQuery({
    queryKey: [...inventoryKey(companyId), "locations"],
    enabled,
    staleTime: 60_000,
    queryFn: async () => unwrap(await supabase().from("stock_locations").select(LOCATION_FIELDS).eq("company_id", companyId).order("name").limit(500)) as unknown as StockLocation[],
  });
}

export function useOnHand(companyId: string, locationId?: string, enabled = true) {
  return useQuery({
    queryKey: [...inventoryKey(companyId), "on-hand", locationId ?? "all"],
    enabled,
    queryFn: async () => {
      const rows = await everyRow(() => {
        const q = supabase().from("stock_on_hand").select("location_id, service_id, quantity, last_moved_at").eq("company_id", companyId);
        return locationId ? q.eq("location_id", locationId) : q;
      }, { key: ["location_id", "service_id"] });
      return (rows as unknown as OnHand[]).map((r) => ({ ...r, quantity: Number(r.quantity) }));
    },
  });
}

export function useTargets(companyId: string, locationId?: string, enabled = true) {
  return useQuery({
    queryKey: [...inventoryKey(companyId), "targets", locationId ?? "all"],
    enabled,
    queryFn: async () => {
      const rows = await everyRow(() => {
        const q = supabase().from("stock_targets").select("location_id, service_id, min_quantity, max_quantity").eq("company_id", companyId);
        return locationId ? q.eq("location_id", locationId) : q;
      }, { key: ["location_id", "service_id"] });
      return (rows as unknown as Target[]).map((r) => ({ ...r, min_quantity: Number(r.min_quantity), max_quantity: r.max_quantity == null ? null : Number(r.max_quantity) }));
    },
  });
}

/** Under the list materials are logged from, so a change to the price list refreshes both, and the phone keeps both for no signal. */
export const partsKey = (companyId: string) => ["material-choices", companyId, "stocked"];

/**
 * Every part by name, unit and code, no prices: the list materials are logged from, and with it the
 * parts hidden on the price list that still have stock or a restock level, so what's left of them
 * can be named, moved, counted and scanned.
 */
export function useParts(companyId: string) {
  return useQuery({
    queryKey: partsKey(companyId),
    staleTime: 5 * 60_000,
    queryFn: async () => unwrap(await supabase().rpc("material_choices", { p_company: companyId, p_stocked: true })) as Part[],
  });
}

/** What each part costs on the price list, for the office that sees it. */
export function usePartCosts(companyId: string, enabled: boolean) {
  return useQuery({
    queryKey: [...inventoryKey(companyId), "costs"],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => new Map((await everyRow(() => supabase().from("services").select("id, unit_cost").eq("company_id", companyId))).map((s) => [s.id, s.unit_cost == null ? null : Number(s.unit_cost)])),
  });
}

/** The truck whose crew this person is on, if any (public.my_stock_location). */
export function useMyLocation(companyId: string, enabled = true) {
  return useQuery({
    queryKey: [...inventoryKey(companyId), "mine"],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => (unwrap(await supabase().rpc("my_stock_location", { p_company: companyId })) as string | null) ?? null,
  });
}

/** A query as a save can wait on it: what it has, whether it's on its way, and the way to wait for it. */
interface Arriving<T> {
  data: T | undefined;
  isFetching: boolean;
  refetch: (options: { cancelRefetch: boolean }) => Promise<{ data: T | undefined }>;
}
/** What a query has, waiting for it when it's on its way. Not when it's stopped for no signal: that would wait forever. */
const arrived = async <T>(query: Arriving<T>) => (query.data === undefined && query.isFetching ? (await query.refetch({ cancelRefetch: false })).data : query.data);

/**
 * The truck or shelf a part logged on a job comes off: the one picked ("" for not from stock), else
 * the person's own truck. Saved while the trucks are still loading (a slow connection), it waits
 * for them: logged as from nowhere, the part would stay on the truck's count. Null when it comes
 * off none.
 */
export async function materialSource(picked: string | null, places: Arriving<readonly unknown[]>, mine: Arriving<string | null>): Promise<string | null> {
  const [all, own] = await Promise.all([arrived(places), arrived(mine)]);
  if (!all?.length) return null;
  return (picked ?? own ?? "") || null;
}

/** The last count of each location. */
export function useLastCounts(companyId: string) {
  return useQuery({
    queryKey: [...inventoryKey(companyId), "last-counts"],
    queryFn: async () => {
      const rows = unwrap(await supabase().from("stock_counts").select("location_id, counted_at, parts_off").eq("company_id", companyId).order("counted_at", { ascending: false }).limit(1000));
      const last = new Map<string, { counted_at: string; parts_off: number }>();
      for (const r of rows) if (!last.has(r.location_id)) last.set(r.location_id, { counted_at: r.counted_at, parts_off: r.parts_off });
      return last;
    },
  });
}

/** One location's parts with what's on hand and its restock level, low ones first, then by name. */
export interface StockLine {
  service_id: string;
  name: string;
  unit: string;
  quantity: number;
  target: Target | null;
  low: boolean;
  need: number;
}
export function stockLines(locationId: string, onHand: readonly OnHand[], targets: readonly Target[], parts: readonly Part[]): StockLine[] {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const ids = new Set([...onHand.filter((r) => r.location_id === locationId).map((r) => r.service_id), ...targets.filter((t) => t.location_id === locationId).map((t) => t.service_id)]);
  return [...ids]
    .map((id) => {
      const quantity = onHand.find((r) => r.location_id === locationId && r.service_id === id)?.quantity ?? 0;
      const target = targets.find((t) => t.location_id === locationId && t.service_id === id) ?? null;
      const part = byId.get(id);
      return { service_id: id, name: part?.name ?? "–", unit: part?.unit ?? "ea", quantity, target, low: isLow(target, quantity), need: target ? restockNeed(target, quantity) : 0 };
    })
    // A part that's neither here nor kept here (all used, no level) has nothing to say.
    .filter((l) => l.quantity !== 0 || l.target)
    .sort((a, b) => Number(b.quantity < 0) - Number(a.quantity < 0) || Number(b.low) - Number(a.low) || a.name.localeCompare(b.name));
}

/** A quantity as people say it: 4, 2.5, −1. */
export const qty = (n: number) => new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 3 }).format(n);
