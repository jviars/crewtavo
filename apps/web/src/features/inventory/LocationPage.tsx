/**
 * One truck or place: the parts on it (low and below zero first), their restock levels, and every
 * move on and off it, with who made it. Techs move and count parts here as the office does.
 */
import { isOpenOrder } from "@crewtavo/core/inventory";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { DetailColumns, DetailHeader } from "@/components/ui/DetailPage";
import { Icon, type IconName } from "@/components/ui/Icon";
import { MetaLine } from "@/components/ui/InboxList";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { BackLink, useDocumentTitle } from "@/components/ui/PageHeader";
import { Fact, Facts, RelatedList, RelatedRow, Section } from "@/components/ui/Section";
import { DetailSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, PageError } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { supabase, unwrap } from "@/lib/api";
import { formatDate, formatDateTime, formatMoneyCents, timeAgo } from "@/lib/format";
import { useSession } from "@/lib/session";
import { buysParts, managesStock, qty, refreshInventory, stockLines, useLocations, useOnHand, usePartCosts, useParts, useTargets, type StockLine, type StockMove } from "./inventoryData";
import { PlaceDialog, RestockDialog, TargetDialog } from "./OrderDialogs";
import { ORDER_TONES, orderStatusLabel, useOrders } from "./ordersData";
import { ChangeDialog, CountDialog, MoveDialog } from "./StockDialogs";
import styles from "./Inventory.module.css";

type Dialog = null | "count" | "edit" | "restock" | { move: { service_id: string }[] | null; from?: string; to?: string } | { change: "received" | "removed" } | { target: StockLine };
type Logged = StockMove & { job: { id: string; number: number | null; title: string } | null; po_line: { order: { id: string; number: number } | null } | null };

const MOVE_ICONS: Record<StockMove["kind"], IconName> = { received: "download", used: "wrench", moved: "arrowRight", counted: "clipboard", removed: "minus" };

export function LocationPage() {
  const { id = "" } = useParams();
  const session = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const office = buysParts(session);
  const canManage = managesStock(session);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [showAll, setShowAll] = useState(false);
  const locations = useLocations(session.company.id);
  const onHand = useOnHand(session.company.id, id);
  const targets = useTargets(session.company.id, id);
  const parts = useParts(session.company.id);
  const costs = usePartCosts(session.company.id, office);
  const orders = useOrders(session.company.id, {}, office);
  const place = locations.data?.find((l) => l.id === id);
  useDocumentTitle(place?.name ?? "Inventory");

  const history = useQuery({
    queryKey: ["inventory", session.company.id, "moves", id],
    queryFn: async () => {
      const rows = unwrap(
        await supabase()
          .from("stock_moves")
          .select("id, kind, service_id, quantity, from_location_id, to_location_id, job_id, po_line_id, count_id, note, moved_by, moved_at, job:jobs(id, number, title), po_line:purchase_order_lines(order:purchase_orders(id, number))")
          .or(`from_location_id.eq.${id},to_location_id.eq.${id}`)
          .order("moved_at", { ascending: false })
          .limit(300),
      ) as unknown as Logged[];
      const ids = [...new Set(rows.flatMap((r) => (r.moved_by ? [r.moved_by] : [])))];
      const people = ids.length ? unwrap(await supabase().from("profiles").select("user_id, full_name").in("user_id", ids)) : [];
      const names = new Map(people.map((p) => [p.user_id, p.full_name]));
      return rows.map((r) => ({ ...r, quantity: Number(r.quantity), by: r.moved_by ? names.get(r.moved_by) ?? null : null }));
    },
  });
  const lastCount = useQuery({
    queryKey: ["inventory", session.company.id, "count", id],
    queryFn: async () => unwrap(await supabase().from("stock_counts").select("counted_at, counted_by, parts, parts_off").eq("location_id", id).order("counted_at", { ascending: false }).limit(1).maybeSingle()),
  });

  const takeBack = useMutation({
    meta: { inline: true, success: "Taken back" },
    mutationFn: async (moveId: string) => unwrap(await supabase().from("stock_moves").delete().eq("id", moveId)),
    onSuccess: () => refreshInventory(queryClient),
  });
  const setActive = useMutation({
    meta: { success: (_: unknown, active: boolean) => (active ? "Turned back on" : "Turned off") },
    mutationFn: async (active: boolean) => unwrap(await supabase().from("stock_locations").update({ active }).eq("id", id)),
    onSuccess: () => refreshInventory(queryClient),
  });
  const remove = useMutation({
    meta: { success: "Deleted" },
    mutationFn: async () => unwrap(await supabase().from("stock_locations").delete().eq("id", id)),
    onSuccess: () => {
      refreshInventory(queryClient);
      navigate("/inventory", { replace: true });
    },
  });

  if (locations.isPending) return <DetailSkeleton />;
  if (locations.error || !place) return <PageError error={locations.error ?? new Error("We couldn't find that. It may have been deleted.")} onRetry={() => locations.refetch()} back={<BackLink to="/inventory">Inventory</BackLink>} />;

  const lines = onHand.data && targets.data && parts.data ? stockLines(id, onHand.data, targets.data, parts.data) : null;
  const names = new Map((locations.data ?? []).map((l) => [l.id, l.name]));
  const partName = new Map((parts.data ?? []).map((p) => [p.id, p]));
  const value = office && lines ? lines.reduce((s, l) => s + Math.max(l.quantity, 0) * (costs.data?.get(l.service_id) ?? 0), 0) : 0;
  const low = lines?.filter((l) => l.low || l.quantity < 0).length ?? 0;
  const coming = (orders.data ?? []).filter((o) => o.location_id === id && (o.status === "draft" || isOpenOrder(o.status)));
  const moves = history.data ?? [];
  const shown = showAll ? moves : moves.slice(0, 25);
  const crew = place.equipment?.crew;

  const more: MenuEntry[] = [
    { label: "Add parts", description: "Bought at the counter, or brought back", icon: "plus", hidden: !place.active, onSelect: () => setDialog({ change: "received" }) },
    { label: "Take parts off", description: "Returned, damaged or lost", icon: "minus", onSelect: () => setDialog({ change: "removed" }) },
    { label: "Order what's low", icon: "package", hidden: !office || !place.active, onSelect: () => setDialog("restock") },
    { separator: true, hidden: !canManage },
    { label: "Edit", icon: "edit", hidden: !canManage, onSelect: () => setDialog("edit") },
    { label: place.active ? "Turn off" : "Turn back on", description: place.active ? "Nothing can be moved onto it" : undefined, icon: place.active ? "pause" : "play", hidden: !canManage, onSelect: () => setActive.mutate(!place.active) },
    {
      label: "Delete",
      icon: "trash",
      danger: true,
      hidden: !canManage,
      onSelect: async () => {
        if (await confirm({ title: `Delete ${place.name}?`, body: moves.length ? "It has history, so it can't be deleted. Turn it off instead." : "This can't be undone.", confirmLabel: "Delete", danger: true })) remove.mutate();
      },
    },
  ];

  return (
    <>
      <DetailHeader
        crumb={{ to: "/inventory", label: "Inventory" }}
        title={place.name}
        status={!place.active ? <StatusPill label="Turned off" tone="muted" /> : low > 0 ? <StatusPill label={`${low} low`} tone="warning" /> : undefined}
        meta={[
          place.equipment_id ? (crew ? <span key="crew" className={styles.crew}><i aria-hidden="true" style={{ background: crew.color || "var(--fill-3)" }} />{crew.name}</span> : "No crew") : "Shop and storage",
          lastCount.data ? `Counted ${timeAgo(lastCount.data.counted_at)}` : lastCount.isPending ? null : "Never counted",
        ]}
        actions={
          <>
            <Button icon="clipboard" onClick={() => setDialog("count")}>Count</Button>
            {place.active && <Button variant="primary" icon="arrowRight" onClick={() => setDialog({ move: null, from: id })}>Move parts</Button>}
          </>
        }
        more={more}
      />

      <DetailColumns
        grouped
        side={
          <Section title="Details" action={canManage && <button type="button" onClick={() => setDialog("edit")}>Edit</button>}>
            <Facts>
              {place.equipment_id && <Fact label="Truck"><Link to={`/equipment/${place.equipment_id}`}>{place.name}</Link></Fact>}
              {place.equipment_id && <Fact label="Crew">{crew?.name ?? "None. Put it on a crew in Equipment so its techs take parts from it."}</Fact>}
              <Fact label="Last counted">{lastCount.data ? `${formatDate(lastCount.data.counted_at)}${lastCount.data.parts_off ? ` · ${lastCount.data.parts_off} off` : " · all matched"}` : null}</Fact>
              {office && <Fact label="Parts at cost">{formatMoneyCents(value)}</Fact>}
              <Fact label="Notes" wide>{place.notes && <span className="pre-wrap">{place.notes}</span>}</Fact>
            </Facts>
          </Section>
        }
      >
        <Section title="Parts" count={lines?.filter((l) => l.quantity !== 0).length || undefined} action={place.active && <Button icon="plus" onClick={() => setDialog({ change: "received" })}>Add parts</Button>}>
          {!lines ? null : lines.length === 0 ? (
            <EmptyState inline title="No parts here yet">{place.equipment_id ? "Count what's on it, or move parts over from the shop." : "Count what's here, or add parts bought at the counter."}</EmptyState>
          ) : (
            <RelatedList label="Parts">
              {lines.map((l) => (
                <RelatedRow
                  key={l.service_id}
                  title={l.name}
                  sub={[
                    l.target ? `Keep ${qty(l.target.min_quantity)}${l.target.max_quantity != null ? ` to ${qty(l.target.max_quantity)}` : ""}` : null,
                    l.quantity < 0 ? <span key="neg" className="text-danger">More used than it had: count it</span> : l.low ? <span key="low" className={styles.low}>Low</span> : null,
                  ]}
                  end={<span className={styles.count} data-tone={l.quantity < 0 ? "danger" : l.low ? "warning" : undefined}>{qty(l.quantity)}<small>{l.unit}</small></span>}
                  actions={
                    <Menu
                      triggerClassName="btn btn-sm btn-ghost btn-icon"
                      label={`${l.name} actions`}
                      title={l.name}
                      items={[
                        { label: "Move to another place", icon: "arrowRight", hidden: l.quantity <= 0, onSelect: () => setDialog({ move: [{ service_id: l.service_id }], from: id }) },
                        { label: "Bring more here", icon: "arrowLeft", hidden: !place.active, onSelect: () => setDialog({ move: [{ service_id: l.service_id }], to: id }) },
                        { label: "Restock level", icon: "gauge", hidden: !canManage, onSelect: () => setDialog({ target: l }) },
                      ]}
                    />
                  }
                />
              ))}
            </RelatedList>
          )}
          {canManage && lines && lines.length > 0 && !lines.some((l) => l.target) && (
            <p className={styles.foot}>Set a restock level on the parts it should always carry, and they show here when they run low.</p>
          )}
        </Section>

        {office && coming.length > 0 && (
          <Section title="On order" count={coming.length}>
            <RelatedList label="On order">
              {coming.map((o) => (
                <RelatedRow key={o.id} to={`/inventory/orders/${o.id}`} title={`#${o.number} · ${o.supplier?.name ?? "No supplier yet"}`} sub={[`${o.lines.length} ${o.lines.length === 1 ? "part" : "parts"}`, o.expected_on ? `Expected ${formatDate(o.expected_on)}` : null]} end={<StatusPill label={orderStatusLabel(o.status)} tone={ORDER_TONES[o.status]} />} />
              ))}
            </RelatedList>
          </Section>
        )}

        <Section title="History" count={moves.length || undefined}>
          {history.data && moves.length === 0 && <EmptyState inline title="Nothing's moved yet" />}
          {moves.length > 0 && (
            <ul className="rel" role="list">
              {shown.map((m) => {
                const into = m.to_location_id === id;
                const part = partName.get(m.service_id);
                const other = into ? m.from_location_id : m.to_location_id;
                const what =
                  m.kind === "used" ? (m.job ? <>Used on <Link to={`/jobs/${m.job.id}`}>{m.job.number ? `#${m.job.number} ` : ""}{m.job.title}</Link></> : "Used on a job")
                  : m.kind === "moved" ? `${into ? "From" : "To"} ${(other && names.get(other)) ?? "another place"}`
                  : m.kind === "counted" ? (into ? "Count found more" : "Count found fewer")
                  : m.kind === "received" ? (m.po_line?.order ? <>Received on <Link to={`/inventory/orders/${m.po_line.order.id}`}>order #{m.po_line.order.number}</Link></> : "Added")
                  : "Taken off";
                return (
                  <li key={m.id} className="rel-row">
                    <span className="rel-lead"><span className="rel-icon" data-tone={into ? "good" : undefined}><Icon name={MOVE_ICONS[m.kind]} size={15} /></span></span>
                    <div className="rel-body">
                      <span className="rel-head"><span className="rel-title">{part?.name ?? "Part"}</span></span>
                      <MetaLine className="rel-sub" parts={[what, m.by, <span key="at" title={formatDateTime(m.moved_at)}>{timeAgo(m.moved_at)}</span>, m.note]} />
                    </div>
                    <span className="rel-end"><span className={styles.delta} data-dir={into ? "in" : "out"}>{into ? "+" : "−"}{qty(m.quantity)} {part?.unit ?? ""}</span></span>
                    {canManage && m.kind !== "used" && (
                      <span className="rel-actions">
                        <Menu
                          triggerClassName="btn btn-sm btn-ghost btn-icon"
                          label="Move actions"
                          title={part?.name ?? "Move"}
                          items={[
                            {
                              label: "Take back",
                              description: m.kind === "moved" ? "Puts it back on both" : m.po_line_id ? "The order goes back to waiting for it" : undefined,
                              icon: "undo",
                              onSelect: async () => (await confirm({ title: "Take this back?", body: "Use this for a move made by mistake. The counts go back to what they were before it.", confirmLabel: "Take back" })) && takeBack.mutate(m.id),
                            },
                          ]}
                        />
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {moves.length > 25 && (
            <div className={styles.foot}>
              <span>{showAll ? `All ${moves.length}` : `25 of ${moves.length}`}</span>
              <button type="button" className="link-btn" onClick={() => setShowAll(!showAll)}>{showAll ? "Show less" : `Show all ${moves.length}`}</button>
            </div>
          )}
        </Section>
      </DetailColumns>

      {dialog === "count" && <CountDialog location={place} onClose={() => setDialog(null)} />}
      {dialog === "edit" && <PlaceDialog place={place} onClose={() => setDialog(null)} />}
      {dialog === "restock" && <RestockDialog location={id} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && "move" in dialog && <MoveDialog from={dialog.from} to={dialog.to} parts={dialog.move ?? undefined} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && "change" in dialog && <ChangeDialog location={place} kind={dialog.change} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && "target" in dialog && <TargetDialog location={place} part={dialog.target} target={dialog.target.target} onClose={() => setDialog(null)} />}
    </>
  );
}
