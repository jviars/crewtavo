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
import { T, t } from "@/lib/i18n";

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
  useDocumentTitle(place?.name ?? t("Inventory"));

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
    meta: { inline: true, success: t("Taken back") },
    mutationFn: async (moveId: string) => unwrap(await supabase().from("stock_moves").delete().eq("id", moveId)),
    onSuccess: () => refreshInventory(queryClient),
  });
  const setActive = useMutation({
    meta: { success: (_: unknown, active: boolean) => (active ? t("Turned back on") : t("Turned off")) },
    mutationFn: async (active: boolean) => unwrap(await supabase().from("stock_locations").update({ active }).eq("id", id)),
    onSuccess: () => refreshInventory(queryClient),
  });
  const remove = useMutation({
    meta: { success: t("Deleted") },
    mutationFn: async () => unwrap(await supabase().from("stock_locations").delete().eq("id", id)),
    onSuccess: () => {
      refreshInventory(queryClient);
      navigate("/inventory", { replace: true });
    },
  });

  if (locations.isPending) return <DetailSkeleton />;
  if (locations.error || !place) return <PageError error={locations.error ?? new Error(t("We couldn't find that. It may have been deleted."))} onRetry={() => locations.refetch()} back={<BackLink to="/inventory">{t("Inventory")}</BackLink>} />;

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
    { label: t("Add parts"), description: t("Bought at the counter, or brought back"), icon: "plus", hidden: !place.active, onSelect: () => setDialog({ change: "received" }) },
    { label: t("Take parts off"), description: t("Returned, damaged or lost"), icon: "minus", onSelect: () => setDialog({ change: "removed" }) },
    { label: t("Order what's low"), icon: "package", hidden: !office || !place.active, onSelect: () => setDialog("restock") },
    { separator: true, hidden: !canManage },
    { label: t("Edit"), icon: "edit", hidden: !canManage, onSelect: () => setDialog("edit") },
    { label: place.active ? t("Turn off") : t("Turn back on"), description: place.active ? t("Nothing can be moved onto it") : undefined, icon: place.active ? "pause" : "play", hidden: !canManage, onSelect: () => setActive.mutate(!place.active) },
    {
      label: t("Delete"),
      icon: "trash",
      danger: true,
      hidden: !canManage,
      onSelect: async () => {
        if (await confirm({ title: t("Delete {name}?", { name: place.name }), body: moves.length ? t("It has history, so it can't be deleted. Turn it off instead.") : t("This can't be undone."), confirmLabel: t("Delete"), danger: true })) remove.mutate();
      },
    },
  ];

  return (
    <>
      <DetailHeader
        crumb={{ to: "/inventory", label: t("Inventory") }}
        title={place.name}
        status={!place.active ? <StatusPill label={t("Turned off")} tone="muted" /> : low > 0 ? <StatusPill label={t("{count} low", { count: low })} tone="warning" /> : undefined}
        meta={[
          place.equipment_id ? (crew ? <span key="crew" className={styles.crew}><i aria-hidden="true" style={{ background: crew.color || "var(--fill-3)" }} />{crew.name}</span> : t("No crew")) : t("Shop and storage"),
          lastCount.data ? t("Counted {when}", { when: timeAgo(lastCount.data.counted_at) }) : lastCount.isPending ? null : t("Never counted"),
        ]}
        actions={
          <>
            <Button icon="clipboard" onClick={() => setDialog("count")}>{t("Count")}</Button>
            {place.active && <Button variant="primary" icon="arrowRight" onClick={() => setDialog({ move: null, from: id })}>{t("Move parts")}</Button>}
          </>
        }
        more={more}
      />

      <DetailColumns
        grouped
        side={
          <Section title={t("Details")} action={canManage && <button type="button" onClick={() => setDialog("edit")}>{t("Edit")}</button>}>
            <Facts>
              {place.equipment_id && <Fact label={t("Truck")}><Link to={`/equipment/${place.equipment_id}`}>{place.name}</Link></Fact>}
              {place.equipment_id && <Fact label={t("Crew")}>{crew?.name ?? t("None. Put it on a crew in Equipment so its techs take parts from it.")}</Fact>}
              <Fact label={t("Last counted")}>{lastCount.data ? `${formatDate(lastCount.data.counted_at)} · ${lastCount.data.parts_off ? t("{count} off", { count: lastCount.data.parts_off }) : t("all matched")}` : null}</Fact>
              {office && <Fact label={t("Parts at cost")}>{formatMoneyCents(value)}</Fact>}
              <Fact label={t("Notes")} wide>{place.notes && <span className="pre-wrap">{place.notes}</span>}</Fact>
            </Facts>
          </Section>
        }
      >
        <Section title={t("Parts")} count={lines?.filter((l) => l.quantity !== 0).length || undefined} action={place.active && <Button icon="plus" onClick={() => setDialog({ change: "received" })}>{t("Add parts")}</Button>}>
          {!lines ? null : lines.length === 0 ? (
            <EmptyState inline title={t("No parts here yet")}>{place.equipment_id ? t("Count what's on it, or move parts over from the shop.") : t("Count what's here, or add parts bought at the counter.")}</EmptyState>
          ) : (
            <RelatedList label={t("Parts")}>
              {lines.map((l) => (
                <RelatedRow
                  key={l.service_id}
                  title={l.name}
                  sub={[
                    l.target ? (l.target.max_quantity != null ? t("Keep {min} to {max}", { min: qty(l.target.min_quantity), max: qty(l.target.max_quantity) }) : t("Keep {min}", { min: qty(l.target.min_quantity) })) : null,
                    l.quantity < 0 ? <span key="neg" className="text-danger">{t("More used than it had: count it")}</span> : l.low ? <span key="low" className={styles.low}>{t("Low")}</span> : null,
                  ]}
                  end={<span className={styles.count} data-tone={l.quantity < 0 ? "danger" : l.low ? "warning" : undefined}>{qty(l.quantity)}<small>{l.unit}</small></span>}
                  actions={
                    <Menu
                      triggerClassName="btn btn-sm btn-ghost btn-icon"
                      label={t("Actions for {name}", { name: l.name })}
                      title={l.name}
                      items={[
                        { label: t("Move to another place"), icon: "arrowRight", hidden: l.quantity <= 0, onSelect: () => setDialog({ move: [{ service_id: l.service_id }], from: id }) },
                        { label: t("Bring more here"), icon: "arrowLeft", hidden: !place.active, onSelect: () => setDialog({ move: [{ service_id: l.service_id }], to: id }) },
                        { label: t("Restock level"), icon: "gauge", hidden: !canManage, onSelect: () => setDialog({ target: l }) },
                      ]}
                    />
                  }
                />
              ))}
            </RelatedList>
          )}
          {canManage && lines && lines.length > 0 && !lines.some((l) => l.target) && (
            <p className={styles.foot}>{t("Set a restock level on the parts it should always carry, and they show here when they run low.")}</p>
          )}
        </Section>

        {office && coming.length > 0 && (
          <Section title={t("On order")} count={coming.length}>
            <RelatedList label={t("On order")}>
              {coming.map((o) => (
                <RelatedRow key={o.id} to={`/inventory/orders/${o.id}`} title={`#${o.number} · ${o.supplier?.name ?? t("No supplier yet")}`} sub={[t.plural(o.lines.length, { one: "{count} part", other: "{count} parts" }), o.expected_on ? t("Expected {date}", { date: formatDate(o.expected_on) }) : null]} end={<StatusPill label={orderStatusLabel(o.status)} tone={ORDER_TONES[o.status]} />} />
              ))}
            </RelatedList>
          </Section>
        )}

        <Section title={t("History")} count={moves.length || undefined}>
          {history.data && moves.length === 0 && <EmptyState inline title={t("Nothing's moved yet")} />}
          {moves.length > 0 && (
            <ul className="rel" role="list">
              {shown.map((m) => {
                const into = m.to_location_id === id;
                const part = partName.get(m.service_id);
                const other = into ? m.from_location_id : m.to_location_id;
                const what =
                  m.kind === "used" ? (m.job ? <T text="Used on <job>{title}</job>" job={(s) => <Link to={`/jobs/${m.job!.id}`}>{s}</Link>} title={`${m.job.number ? `#${m.job.number} ` : ""}${m.job.title}`} /> : t("Used on a job"))
                  : m.kind === "moved" ? (into ? t("From {place}", { place: (other && names.get(other)) ?? t("another place") }) : t("To {place}", { place: (other && names.get(other)) ?? t("another place") }))
                  : m.kind === "counted" ? (into ? t("Count found more") : t("Count found fewer"))
                  : m.kind === "received" ? (m.po_line?.order ? <T text="Received on <order>order #{number}</order>" order={(s) => <Link to={`/inventory/orders/${m.po_line!.order!.id}`}>{s}</Link>} number={m.po_line.order.number} /> : t("Added"))
                  : t("Taken off");
                return (
                  <li key={m.id} className="rel-row">
                    <span className="rel-lead"><span className="rel-icon" data-tone={into ? "good" : undefined}><Icon name={MOVE_ICONS[m.kind]} size={15} /></span></span>
                    <div className="rel-body">
                      <span className="rel-head"><span className="rel-title">{part?.name ?? t("Part")}</span></span>
                      <MetaLine className="rel-sub" parts={[what, m.by, <span key="at" title={formatDateTime(m.moved_at)}>{timeAgo(m.moved_at)}</span>, m.note]} />
                    </div>
                    <span className="rel-end"><span className={styles.delta} data-dir={into ? "in" : "out"}>{into ? "+" : "−"}{qty(m.quantity)} {part?.unit ?? ""}</span></span>
                    {canManage && m.kind !== "used" && (
                      <span className="rel-actions">
                        <Menu
                          triggerClassName="btn btn-sm btn-ghost btn-icon"
                          label={t("Move actions")}
                          title={part?.name ?? t("Move")}
                          items={[
                            {
                              label: t("Take back"),
                              description: m.kind === "moved" ? t("Puts it back on both") : m.po_line_id ? t("The order goes back to waiting for it") : undefined,
                              icon: "undo",
                              onSelect: async () => (await confirm({ title: t("Take this back?"), body: t("Use this for a move made by mistake. The counts go back to what they were before it, unless the place has been counted since: what a count found stands."), confirmLabel: t("Take back") })) && takeBack.mutate(m.id),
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
              <span>{showAll ? t("All {count}", { count: moves.length }) : t("25 of {count}", { count: moves.length })}</span>
              <button type="button" className="link-btn" onClick={() => setShowAll(!showAll)}>{showAll ? t("Show less") : t("Show all {count}", { count: moves.length })}</button>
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
