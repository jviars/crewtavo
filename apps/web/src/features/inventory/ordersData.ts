/**
 * Suppliers and parts orders (purchase_orders): the office's, with Job costs and profit, as they
 * carry what parts cost. An order's lines are price list items; what's come of each is the sum of
 * the stock moves received against it.
 */
import { ORDER_STATUS_LABELS, orderTotal, type OrderStatus } from "@crewtavo/core/inventory";
import { useQuery } from "@tanstack/react-query";
import type { Tone } from "@/components/ui/StatusPill";
import { supabase, unwrap } from "@/lib/api";
import { t } from "@/lib/i18n";
import { inventoryKey } from "./inventoryData";

export interface Supplier {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  contact_name: string | null;
  account_number: string | null;
  notes: string | null;
  active: boolean;
}
export interface Order {
  id: string;
  number: number;
  status: OrderStatus;
  supplier_id: string | null;
  location_id: string | null;
  job_id: string | null;
  expected_on: string | null;
  notes: string | null;
  sent_at: string | null;
  sent_to: string | null;
  received_at: string | null;
  created_at: string;
  supplier: { id: string; name: string; email: string | null } | null;
  location: { id: string; name: string } | null;
  job: { id: string; number: number | null; title: string } | null;
  lines: Array<{ quantity: number; unit_cost: number | null }>;
}
export interface OrderLine {
  id: string;
  service_id: string;
  name: string;
  part_number: string | null;
  quantity: number;
  unit: string;
  unit_cost: number | null;
  sort: number;
  /** How many have come in so far. */
  received: number;
}

export const ORDER_TONES: Record<OrderStatus, Tone> = { draft: "muted", sent: "info", partial: "pending", received: "good", cancelled: "muted" };
export const orderStatusLabel = (status: OrderStatus) => t(ORDER_STATUS_LABELS[status]);

const ORDER_FIELDS =
  "id, number, status, supplier_id, location_id, job_id, expected_on, notes, sent_at, sent_to, received_at, created_at, supplier:suppliers(id, name, email), location:stock_locations(id, name), job:jobs(id, number, title), lines:purchase_order_lines(quantity, unit_cost)";

const numbers = (o: Order): Order => ({ ...o, lines: o.lines.map((l) => ({ quantity: Number(l.quantity), unit_cost: l.unit_cost == null ? null : Number(l.unit_cost) })) });
/** What an order comes to at its lines' costs. */
export const orderAmount = (o: Pick<Order, "lines">) => orderTotal(o.lines);

export function useSuppliers(companyId: string, enabled = true) {
  return useQuery({
    queryKey: [...inventoryKey(companyId), "suppliers"],
    enabled,
    queryFn: async () => unwrap(await supabase().from("suppliers").select("id, name, email, phone, contact_name, account_number, notes, active").eq("company_id", companyId).order("name").limit(1000)) as Supplier[],
  });
}

export function useOrders(companyId: string, filter: { jobId?: string } = {}, enabled = true) {
  return useQuery({
    queryKey: [...inventoryKey(companyId), "orders", filter.jobId ?? "all"],
    enabled,
    queryFn: async () => {
      let q = supabase().from("purchase_orders").select(ORDER_FIELDS).eq("company_id", companyId);
      if (filter.jobId) q = q.eq("job_id", filter.jobId);
      return (unwrap(await q.order("created_at", { ascending: false }).limit(300)) as unknown as Order[]).map(numbers);
    },
  });
}

export function useOrder(companyId: string, id: string) {
  return useQuery({
    queryKey: [...inventoryKey(companyId), "order", id],
    queryFn: async () => {
      const order = numbers(unwrap(await supabase().from("purchase_orders").select(ORDER_FIELDS).eq("id", id).single()) as unknown as Order);
      const lines = unwrap(await supabase().from("purchase_order_lines").select("id, service_id, name, part_number, quantity, unit, unit_cost, sort").eq("order_id", id).order("sort").order("created_at"));
      const moves = lines.length ? unwrap(await supabase().from("stock_moves").select("id, po_line_id, quantity, to_location_id, moved_at, moved_by, note").in("po_line_id", lines.map((l) => l.id)).order("moved_at", { ascending: false })) : [];
      const received = new Map<string, number>();
      for (const m of moves) received.set(m.po_line_id!, (received.get(m.po_line_id!) ?? 0) + Number(m.quantity));
      const bills = unwrap(await supabase().from("expenses").select("id, amount, vendor, incurred_on, invoice_number, receipt_path").eq("purchase_order_id", id).order("incurred_on", { ascending: false }));
      return {
        order,
        lines: lines.map((l) => ({ ...l, quantity: Number(l.quantity), unit_cost: l.unit_cost == null ? null : Number(l.unit_cost), received: received.get(l.id) ?? 0 })) as OrderLine[],
        receipts: moves.map((m) => ({ ...m, quantity: Number(m.quantity) })),
        bills: bills.map((b) => ({ ...b, amount: Number(b.amount) })),
      };
    },
  });
}
