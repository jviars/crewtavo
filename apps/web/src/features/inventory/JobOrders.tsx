/**
 * On a job's page, for the office with Job costs and profit: the parts orders put toward it, and
 * where each stands. Nothing until the job has one.
 */
import { formatDate, formatMoneyCents } from "@/lib/format";
import { RelatedList, RelatedRow, Section } from "@/components/ui/Section";
import { StatusPill } from "@/components/ui/StatusPill";
import { useSession } from "@/lib/session";
import { buysParts, inventoryOn } from "./inventoryData";
import { ORDER_TONES, orderAmount, orderStatusLabel, useOrders } from "./ordersData";

export function JobOrders({ jobId }: { jobId: string }) {
  const session = useSession();
  const on = inventoryOn(session) && buysParts(session);
  const orders = useOrders(session.company.id, { jobId }, on);
  const rows = orders.data ?? [];
  if (!on || rows.length === 0) return null;
  return (
    <Section title="Parts orders" count={rows.length}>
      <RelatedList label="Parts orders">
        {rows.map((o) => (
          <RelatedRow
            key={o.id}
            to={`/inventory/orders/${o.id}`}
            title={`#${o.number} · ${o.supplier?.name ?? "No supplier yet"}`}
            sub={[formatMoneyCents(orderAmount(o)), o.location ? `To ${o.location.name}` : null, o.expected_on && o.status !== "received" && o.status !== "cancelled" ? `Expected ${formatDate(o.expected_on)}` : null]}
            end={<StatusPill label={orderStatusLabel(o.status)} tone={ORDER_TONES[o.status]} />}
          />
        ))}
      </RelatedList>
    </Section>
  );
}
