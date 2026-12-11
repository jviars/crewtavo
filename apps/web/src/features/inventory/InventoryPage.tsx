/**
 * Inventory: what's on each truck and in the shop, parts orders to suppliers, and the suppliers.
 * Stock is everyone's on the team (techs move and count parts); orders and suppliers are the
 * office's, with Job costs and profit, as they carry what parts cost.
 */
import { isOpenOrder } from "@crewtavo/core/inventory";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { InboxGroup, InboxList, InboxRow, ListFoot, type GroupTone } from "@/components/ui/InboxList";
import { Menu } from "@/components/ui/Menu";
import { PageHeader } from "@/components/ui/PageHeader";
import { InboxPageSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState, NoAccess } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { FilterTabs, SearchField, Toolbar } from "@/components/ui/Toolbar";
import { formatDate, formatMoneyCents, timeAgo, todayIn } from "@/lib/format";
import { can, hasRole, isSub, useSession } from "@/lib/session";
import { useTabStrip } from "@/lib/tabStrip";
import { buysParts, inventoryOn, managesStock, qty, stockLines, useLastCounts, useLocations, useOnHand, usePartCosts, useParts, useTargets, type StockLocation } from "./inventoryData";
import { LabelsDialog } from "./LabelsDialog";
import { NewOrderDialog, PlaceDialog, RestockDialog, SupplierDialog } from "./OrderDialogs";
import { ORDER_TONES, orderAmount, orderStatusLabel, useOrders, useSuppliers, type Order, type Supplier } from "./ordersData";
import { FindByScan } from "./Scanner";
import { MoveDialog } from "./StockDialogs";
import styles from "./Inventory.module.css";
import { t } from "@/lib/i18n";

type Tab = "stock" | "orders" | "suppliers";
type DialogState = null | "move" | "place" | "order" | "restock" | "scan" | "labels" | { supplier: Supplier | null };

export function InventoryPage() {
  const session = useSession();
  const [params, setParams] = useSearchParams();
  const office = buysParts(session);
  const asked = params.get("tab") as Tab | null;
  const tab: Tab = office && (asked === "orders" || asked === "suppliers") ? asked : "stock";
  const setTab = (t: Tab) => setParams(t === "stock" ? {} : { tab: t }, { replace: true });
  const tabs = useTabStrip<HTMLDivElement>(tab);
  const [dialog, setDialog] = useState<DialogState>(null);
  const on = !isSub(session) && inventoryOn(session);
  // Parts move between two places, so Move parts waits for the second; before the first, the
  // empty list has the one button.
  const places = (useLocations(session.company.id, on).data ?? []).filter((p) => p.active).length;

  if (isSub(session)) return <NoAccess title={t("Inventory")} />;
  if (!on) return <InventoryOff />;

  const actions =
    tab === "stock" ? (
      places > 0 && (
        <>
          <Button icon="barcode" onClick={() => setDialog("scan")}>{t("Scan")}</Button>
          {managesStock(session) && <Button icon="printer" title={t("Print part and shelf labels")} onClick={() => setDialog("labels")}>{t("Labels")}</Button>}
          {managesStock(session) && <Button variant={places < 2 ? "primary" : undefined} icon="plus" onClick={() => setDialog("place")}>{t("Add a truck or place")}</Button>}
          {places >= 2 && <Button variant="primary" icon="arrowRight" onClick={() => setDialog("move")}>{t("Move parts")}</Button>}
        </>
      )
    ) : tab === "orders" ? (
      <>
        <Button icon="package" onClick={() => setDialog("restock")}>{t("Order what's low")}</Button>
        <Button variant="primary" icon="plus" onClick={() => setDialog("order")}>{t("New order")}</Button>
      </>
    ) : (
      <Button variant="primary" icon="plus" onClick={() => setDialog({ supplier: null })}>{t("Add supplier")}</Button>
    );

  return (
    <>
      <PageHeader title={t("Inventory")} actions={actions} />
      {office && (
        <div ref={tabs} className="underline-tabs underline-tabs-compact" role="tablist" aria-label={t("Inventory sections")}>
          <button type="button" role="tab" aria-selected={tab === "stock"} onClick={() => setTab("stock")}>{t("Stock")}</button>
          <button type="button" role="tab" aria-selected={tab === "orders"} onClick={() => setTab("orders")}>{t("Orders")}</button>
          <button type="button" role="tab" aria-selected={tab === "suppliers"} onClick={() => setTab("suppliers")}>{t("Suppliers")}</button>
        </div>
      )}
      {tab === "stock" && <StockTab onAddPlace={() => setDialog("place")} />}
      {tab === "orders" && <OrdersTab onNew={() => setDialog("order")} />}
      {tab === "suppliers" && <SuppliersTab onOpen={(supplier) => setDialog({ supplier })} />}

      {dialog === "move" && <MoveDialog onClose={() => setDialog(null)} />}
      {dialog === "scan" && <FindByScan onClose={() => setDialog(null)} />}
      {dialog === "labels" && <LabelsDialog onClose={() => setDialog(null)} />}
      {dialog === "place" && <PlaceDialog onClose={() => setDialog(null)} />}
      {dialog === "order" && <NewOrderDialog onClose={() => setDialog(null)} />}
      {dialog === "restock" && <RestockDialog onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && <SupplierDialog supplier={dialog.supplier} onClose={() => setDialog(null)} />}
    </>
  );
}

/** Inventory isn't installed: what it does, and where to install it for those who can. */
function InventoryOff() {
  const session = useSession();
  const canTurnOn = hasRole(session, "admin") && can(session, "apps");
  return (
    <>
      <PageHeader title={t("Inventory")} />
      <EmptyState icon="package" title={t("Inventory is off")} action={canTurnOn && <Link className="btn btn-primary" to="/apps/inventory">{t("Install Inventory")}</Link>}>
        {canTurnOn
          ? t("Keep count of the parts on each truck and in the shop, move them between trucks, take them off as they're used on jobs, and order more from your suppliers.")
          : t("Ask an owner or admin to install Inventory from Apps.")}
      </EmptyState>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Stock
// ---------------------------------------------------------------------------------------------

type PlaceGroup = { key: string; label: string; tone?: GroupTone; icon?: IconName; rows: StockLocation[] };

function StockTab({ onAddPlace }: { onAddPlace: () => void }) {
  const session = useSession();
  const office = buysParts(session);
  const locations = useLocations(session.company.id);
  const onHand = useOnHand(session.company.id);
  const targets = useTargets(session.company.id);
  const parts = useParts(session.company.id);
  const counts = useLastCounts(session.company.id);
  const costs = usePartCosts(session.company.id, office);
  const [search, setSearch] = useState("");
  const term = useDeferredValue(search.trim().toLowerCase());
  // A part's label scanned with the phone's own camera opens Inventory finding the part (scan.ts).
  const [params, setParams] = useSearchParams();
  const askedPart = params.get("part");
  useEffect(() => {
    if (!askedPart || !parts.data) return;
    const part = parts.data.find((p) => p.id === askedPart);
    if (part) setSearch(part.name);
    setParams((now) => {
      now.delete("part");
      return now;
    }, { replace: true });
  }, [askedPart, parts.data, setParams]);

  // Each place's parts, what's low and below zero, and what it's worth at cost (the office's).
  const summary = useMemo(() => {
    const map = new Map<string, { parts: number; low: number; negative: number; value: number }>();
    if (!locations.data || !onHand.data || !targets.data || !parts.data) return map;
    for (const l of locations.data) {
      const lines = stockLines(l.id, onHand.data, targets.data, parts.data);
      map.set(l.id, {
        parts: lines.filter((x) => x.quantity > 0).length,
        low: lines.filter((x) => x.low && x.quantity >= 0).length,
        negative: lines.filter((x) => x.quantity < 0).length,
        value: lines.reduce((sum, x) => sum + Math.max(x.quantity, 0) * (costs.data?.get(x.service_id) ?? 0), 0),
      });
    }
    return map;
  }, [locations.data, onHand.data, targets.data, parts.data, costs.data]);

  if (locations.isPending || onHand.isPending || targets.isPending || parts.isPending) return <InboxPageSkeleton groups={2} />;
  if (locations.error) return <ErrorState error={locations.error} onRetry={() => locations.refetch()} />;

  const all = locations.data ?? [];
  if (all.length === 0) {
    return (
      <EmptyState icon="package" title={t("Set up your trucks and shop")} action={managesStock(session) && <Button variant="primary" icon="plus" onClick={onAddPlace}>{t("Add a truck or place")}</Button>}>
        {t("Add each truck from Equipment and the shop, then count what's on them. Parts a tech logs on a visit come off their truck, and a part taken from another van moves in one step, so both counts stay right.")}
      </EmptyState>
    );
  }

  // A search finds parts first: where each one is, and how many.
  if (term) {
    const byPart = new Map<string, Array<{ location: StockLocation; quantity: number }>>();
    for (const r of onHand.data ?? []) {
      if (r.quantity === 0) continue;
      const location = all.find((l) => l.id === r.location_id);
      if (location) byPart.set(r.service_id, [...(byPart.get(r.service_id) ?? []), { location, quantity: r.quantity }]);
    }
    const found = (parts.data ?? []).filter((p) => p.name.toLowerCase().includes(term) && byPart.has(p.id));
    const places = all.filter((l) => l.name.toLowerCase().includes(term));
    return (
      <>
        <Toolbar search={<SearchField value={search} onChange={setSearch} placeholder={t("Find a part or a truck")} label={t("Find a part or a truck")} />} />
        {found.length === 0 && places.length === 0 ? (
          <EmptyState icon="search" title={t("Nothing matches")} action={<Button onClick={() => setSearch("")}>{t("Clear search")}</Button>}>{t("A part shows here once it's on a truck or in the shop.")}</EmptyState>
        ) : (
          <InboxList label={t("Search results")}>
            {found.length > 0 && (
              <InboxGroup label={t("Parts")} count={found.length}>
                {found.map((p) => {
                  const where = byPart.get(p.id)!.sort((a, b) => b.quantity - a.quantity);
                  const total = where.reduce((s, w) => s + w.quantity, 0);
                  return (
                    <InboxRow
                      key={p.id}
                      to={`/inventory/locations/${where[0]!.location.id}`}
                      title={p.name}
                      avatar={<Icon name="package" size={16} />}
                      square
                      subject={<span className={styles.places}>{where.map((w) => <span key={w.location.id} className={w.quantity < 0 ? "text-danger" : undefined}>{w.location.name}: {qty(w.quantity)}</span>)}</span>}
                      aside={<span className={styles.count}>{qty(total)}<small>{p.unit}</small></span>}
                    />
                  );
                })}
              </InboxGroup>
            )}
            {places.length > 0 && <InboxGroup label={t("Trucks and places")} count={places.length}>{places.map((l) => <PlaceRow key={l.id} place={l} summary={summary.get(l.id)} counted={counts.data?.get(l.id)?.counted_at} office={office} />)}</InboxGroup>}
          </InboxList>
        )}
      </>
    );
  }

  const short = (l: StockLocation) => l.active && ((summary.get(l.id)?.low ?? 0) > 0 || (summary.get(l.id)?.negative ?? 0) > 0);
  const groups: PlaceGroup[] = [
    { key: "low", label: t("Needs restocking"), tone: "warning", icon: "alert", rows: all.filter(short) },
    { key: "trucks", label: t("Trucks"), rows: all.filter((l) => l.active && l.equipment_id && !short(l)) },
    { key: "places", label: t("Shop and storage"), rows: all.filter((l) => l.active && !l.equipment_id && !short(l)) },
    { key: "off", label: t("Turned off"), rows: all.filter((l) => !l.active) },
  ];
  const totalValue = office ? [...summary.values()].reduce((s, x) => s + x.value, 0) : 0;

  return (
    <>
      <Toolbar search={<SearchField value={search} onChange={setSearch} placeholder={t("Find a part or a truck")} label={t("Find a part or a truck")} />} />
      <InboxList label={t("Trucks and places")} foot={<ListFoot>{t.plural(all.length, { one: "{count} place", other: "{count} places" })}{office && totalValue > 0 ? ` · ${t("{amount} in parts at cost", { amount: formatMoneyCents(totalValue) })}` : ""}</ListFoot>}>
        {groups.filter((g) => g.rows.length).map((g) => (
          <InboxGroup key={g.key} label={g.label} count={g.rows.length} tone={g.tone} icon={g.icon}>
            {g.rows.map((l) => <PlaceRow key={l.id} place={l} summary={summary.get(l.id)} counted={counts.data?.get(l.id)?.counted_at} office={office} />)}
          </InboxGroup>
        ))}
      </InboxList>
    </>
  );
}

function PlaceRow({ place, summary, counted, office }: { place: StockLocation; summary?: { parts: number; low: number; negative: number; value: number }; counted?: string; office: boolean }) {
  const crew = place.equipment?.crew;
  return (
    <InboxRow
      to={`/inventory/locations/${place.id}`}
      title={place.name}
      avatar={<Icon name={place.equipment_id ? "truck" : "package"} size={16} />}
      square
      subject={place.equipment_id ? (crew ? <span className={styles.crew}><i aria-hidden="true" style={{ background: crew.color || "var(--fill-3)" }} />{crew.name}</span> : t("No crew")) : place.notes || undefined}
      meta={[
        summary ? t.plural(summary.parts, { one: "{count} part", other: "{count} parts" }) : null,
        summary?.negative ? <span key="neg" className="text-danger">{t("{count} below zero", { count: summary.negative })}</span> : null,
        summary?.low ? <span key="low" className={styles.low}>{t("{count} low", { count: summary.low })}</span> : null,
        counted ? t("Counted {when}", { when: timeAgo(counted) }) : t("Never counted"),
      ]}
      aside={office && summary && summary.value > 0 ? <span className="tabular">{formatMoneyCents(summary.value)}</span> : undefined}
    />
  );
}

// ---------------------------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------------------------

const ORDER_FILTERS = ["open", "done", "cancelled"] as const;
type OrderFilter = (typeof ORDER_FILTERS)[number];
/** Open, received and cancelled as orders are (not visits or invoices, which other languages word differently). */
const filterLabel = (filter: OrderFilter) => (filter === "open" ? t("Open", { context: "orders" }) : filter === "done" ? t("Received", { context: "orders" }) : t("Cancelled", { context: "orders" }));

function OrdersTab({ onNew }: { onNew: () => void }) {
  const session = useSession();
  const orders = useOrders(session.company.id);
  const [filter, setFilter] = useState<OrderFilter>("open");
  const [search, setSearch] = useState("");
  const term = useDeferredValue(search.trim().toLowerCase());
  const today = todayIn(session.company.timezone);

  if (orders.isPending) return <InboxPageSkeleton tabs={3} groups={2} />;
  if (orders.error) return <ErrorState error={orders.error} onRetry={() => orders.refetch()} />;
  const all = orders.data ?? [];
  if (all.length === 0) {
    return (
      <EmptyState icon="package" title={t("No parts orders yet")} action={<Button variant="primary" icon="plus" onClick={onNew}>{t("New order")}</Button>}>
        {t("Order parts from a supplier for the shop, a truck or a job. Send it by email, and when it comes in, receive it onto the truck or shelf it went to. Set restock levels on a truck and Order what's low fills it back up.")}
      </EmptyState>
    );
  }
  const inFilter = (o: Order) => (filter === "open" ? o.status === "draft" || isOpenOrder(o.status) : filter === "done" ? o.status === "received" : o.status === "cancelled");
  const matches = (o: Order) => !term || [`#${o.number}`, String(o.number), o.supplier?.name, o.location?.name, o.job?.title, o.notes].some((x) => x?.toLowerCase().includes(term));
  const rows = all.filter((o) => inFilter(o) && matches(o));
  const count = (f: OrderFilter) => all.filter((o) => (f === "open" ? o.status === "draft" || isOpenOrder(o.status) : f === "done" ? o.status === "received" : o.status === "cancelled")).length;
  const late = (o: Order) => isOpenOrder(o.status) && o.expected_on != null && o.expected_on < today;
  const groups: Array<{ key: string; label: string; tone?: GroupTone; icon?: IconName; rows: Order[] }> =
    filter === "open"
      ? [
          { key: "late", label: t("Late", { context: "orders" }), tone: "danger", icon: "alert", rows: rows.filter(late) },
          { key: "coming", label: t("To receive"), rows: rows.filter((o) => isOpenOrder(o.status) && !late(o)) },
          { key: "draft", label: t("Drafts"), rows: rows.filter((o) => o.status === "draft") },
        ]
      : [{ key: filter, label: filterLabel(filter), rows }];

  return (
    <>
      <Toolbar
        filters={<FilterTabs label={t("Filter orders")} value={filter} onChange={setFilter} options={ORDER_FILTERS.map((value) => ({ value, label: filterLabel(value), count: value === "open" ? count(value) : null }))} />}
        search={<SearchField value={search} onChange={setSearch} placeholder={t("Search orders")} label={t("Search orders")} />}
      />
      {rows.length === 0 ? (
        term ? <EmptyState icon="search" title={t("Nothing matches")} action={<Button onClick={() => setSearch("")}>{t("Clear search")}</Button>} /> : <EmptyState icon="check" title={filter === "open" ? t("Nothing on order") : filter === "done" ? t("Nothing received yet") : t("Nothing cancelled")} />
      ) : (
        <InboxList label={t("Parts orders")} foot={<ListFoot>{t.plural(rows.length, { one: "{count} order", other: "{count} orders" })}</ListFoot>}>
          {groups.filter((g) => g.rows.length).map((g) => (
            <InboxGroup key={g.key} label={g.label} count={g.rows.length} tone={g.tone} icon={g.icon}>
              {g.rows.map((o) => (
                <InboxRow
                  key={o.id}
                  to={`/inventory/orders/${o.id}`}
                  title={o.supplier?.name ?? t("No supplier yet")}
                  number={o.number}
                  avatar={<Icon name="package" size={16} />}
                  square
                  subject={[o.location ? t("To {place}", { place: o.location.name }) : null, o.job ? t("For {job}", { job: `${o.job.number ? `#${o.job.number} ` : ""}${o.job.title}` }) : null].filter(Boolean).join(" · ") || undefined}
                  meta={[
                    t.plural(o.lines.length, { one: "{count} part", other: "{count} parts" }),
                    o.expected_on && o.status !== "received" && o.status !== "cancelled" ? <span key="exp" className={late(o) ? "text-danger" : undefined}>{t("Expected {date}", { date: formatDate(o.expected_on) })}</span> : null,
                    o.status === "received" && o.received_at ? t("Received {date}", { date: formatDate(o.received_at) }) : o.sent_at ? t("Sent {date}", { date: formatDate(o.sent_at) }) : null,
                  ]}
                  aside={
                    <span className={cx(styles.orderAside)}>
                      <span className="tabular">{formatMoneyCents(orderAmount(o))}</span>
                      <StatusPill label={orderStatusLabel(o.status)} tone={ORDER_TONES[o.status]} />
                    </span>
                  }
                />
              ))}
            </InboxGroup>
          ))}
        </InboxList>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------------------------

function SuppliersTab({ onOpen }: { onOpen: (supplier: Supplier | null) => void }) {
  const session = useSession();
  const suppliers = useSuppliers(session.company.id);
  const orders = useOrders(session.company.id);
  const [search, setSearch] = useState("");
  const term = useDeferredValue(search.trim().toLowerCase());

  if (suppliers.isPending) return <InboxPageSkeleton groups={1} />;
  if (suppliers.error) return <ErrorState error={suppliers.error} onRetry={() => suppliers.refetch()} />;
  const all = suppliers.data ?? [];
  if (all.length === 0) {
    return (
      <EmptyState icon="users" title={t("No suppliers yet")} action={<Button variant="primary" icon="plus" onClick={() => onOpen(null)}>{t("Add supplier")}</Button>}>
        {t("The supply houses you buy parts from, with the email orders go to and your account number with them.")}
      </EmptyState>
    );
  }
  const rows = all.filter((s) => !term || [s.name, s.contact_name, s.email, s.phone, s.account_number].some((x) => x?.toLowerCase().includes(term)));
  const open = (id: string) => (orders.data ?? []).filter((o) => o.supplier_id === id && isOpenOrder(o.status)).length;
  const groups = [
    { key: "active", label: undefined as string | undefined, rows: rows.filter((s) => s.active) },
    { key: "off", label: t("Turned off"), rows: rows.filter((s) => !s.active) },
  ];
  return (
    <>
      <Toolbar search={<SearchField value={search} onChange={setSearch} placeholder={t("Search suppliers")} label={t("Search suppliers")} />} />
      {rows.length === 0 ? (
        <EmptyState icon="search" title={t("Nothing matches")} action={<Button onClick={() => setSearch("")}>{t("Clear search")}</Button>} />
      ) : (
        <InboxList label={t("Suppliers")} foot={<ListFoot>{t.plural(rows.length, { one: "{count} supplier", other: "{count} suppliers" })}</ListFoot>}>
          {groups.filter((g) => g.rows.length).map((g) => (
            <InboxGroup key={g.key} label={g.label} count={g.label ? g.rows.length : undefined}>
              {g.rows.map((s) => {
                const n = open(s.id);
                return (
                  <InboxRow
                    key={s.id}
                    onClick={() => onOpen(s)}
                    title={s.name}
                    avatar={s.name}
                    subject={s.contact_name ?? undefined}
                    meta={[s.phone, s.email, s.account_number ? t("Account {number}", { number: s.account_number }) : null]}
                    aside={n ? <span className="muted">{t("{count} on order", { count: n })}</span> : undefined}
                    actions={
                      <Menu
                        triggerClassName="btn btn-sm btn-ghost btn-icon"
                        label={t("Actions for {name}", { name: s.name })}
                        title={s.name}
                        items={[
                          { label: t("Edit"), icon: "edit", onSelect: () => onOpen(s) },
                          { label: "Email", icon: "mail", hidden: !s.email, onSelect: () => window.open(`mailto:${s.email}`) },
                          { label: t("Call"), icon: "phone", hidden: !s.phone, onSelect: () => window.open(`tel:${s.phone}`) },
                        ]}
                      />
                    }
                  />
                );
              })}
            </InboxGroup>
          ))}
        </InboxList>
      )}
    </>
  );
}
