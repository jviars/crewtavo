/**
 * Inventory: what's on each truck and in the shop (the Stock tab, StockTab.tsx), parts orders to
 * suppliers, and the suppliers, under one header (Inventory-Stock.dc.html). Stock is everyone's on
 * the team (techs move and count parts); orders and suppliers are the office's, with Job costs and
 * profit, as they carry what parts cost. On Stock the header has Count (a truck or place to count),
 * the main action (Order parts for the office, Move parts for everyone else) and the rest under More:
 * Scan, Move parts, Order what's low, Labels and Add a truck or place, each for whom it was before.
 */
import { isOpenOrder } from "@crewtavo/core/inventory";
import { useDeferredValue, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { InboxGroup, InboxList, InboxRow, ListFoot, type GroupTone } from "@/components/ui/InboxList";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { PageHeader } from "@/components/ui/PageHeader";
import { InboxPageSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState, NoAccess } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { FilterTabs, SearchField, Toolbar } from "@/components/ui/Toolbar";
import { formatDate, formatMoneyCents, todayIn } from "@/lib/format";
import { can, hasRole, isSub, useSession } from "@/lib/session";
import { useTabStrip } from "@/lib/tabStrip";
import { buysParts, inventoryOn, managesStock, useLocations, type StockLocation } from "./inventoryData";
import { LabelsDialog } from "./LabelsDialog";
import { NewOrderDialog, PlaceDialog, RestockDialog, SupplierDialog, type OrderPart } from "./OrderDialogs";
import { ORDER_TONES, orderAmount, orderStatusLabel, useOrders, useSuppliers, type Order, type Supplier } from "./ordersData";
import { FindByScan } from "./Scanner";
import { CountDialog, MoveDialog } from "./StockDialogs";
import { StockTab } from "./StockTab";
import styles from "./Inventory.module.css";
import { t } from "@/lib/i18n";

type Tab = "stock" | "orders" | "suppliers";
type MoveAsk = { from?: string; to?: string; parts?: Array<{ service_id: string; quantity?: number }> };
type OrderAsk = { location?: string; parts?: OrderPart[] };
type DialogState = null | "move" | "place" | "order" | "restock" | "scan" | "labels" | { supplier: Supplier | null } | { move: MoveAsk } | { order: OrderAsk } | { count: StockLocation };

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
  const placeList = (useLocations(session.company.id, on).data ?? []).filter((p) => p.active);
  const places = placeList.length;

  if (isSub(session)) return <NoAccess title={t("Inventory")} />;
  if (!on) return <InventoryOff />;

  const manages = managesStock(session);
  // The main button: the office orders parts; everyone else moves them (from a second place on);
  // with fewer than two places, adding one.
  const main = places < 2 ? (manages ? "place" : null) : office ? "order" : "move";
  const stockMore: MenuEntry[] = [
    { label: t("Scan"), icon: "barcode", onSelect: () => setDialog("scan") },
    { label: t("Move parts"), icon: "arrowRight", hidden: places < 2 || main === "move", onSelect: () => setDialog("move") },
    { label: t("Order parts"), icon: "plus", hidden: !office || main === "order", onSelect: () => setDialog("order") },
    { label: t("Order what's low"), icon: "package", hidden: !office, onSelect: () => setDialog("restock") },
    { separator: true, hidden: !manages },
    { label: t("Labels"), icon: "printer", description: t("Print part and shelf labels"), hidden: !manages, onSelect: () => setDialog("labels") },
    { label: t("Add a truck or place"), icon: "plus", hidden: !manages || main === "place", onSelect: () => setDialog("place") },
  ];
  const actions =
    tab === "stock" ? (
      places > 0 && (
        <>
          <Menu
            label={t("Count a truck or place")}
            title={t("Count")}
            triggerClassName="btn"
            trigger={<><Icon name="clipboard" size={16} />{t("Count")}</>}
            items={placeList.map((l) => ({ label: l.name, icon: l.equipment_id ? "truck" : "package", onSelect: () => setDialog({ count: l }) }))}
          />
          {main === "order" && <Button variant="primary" icon="plus" onClick={() => setDialog("order")}>{t("Order parts")}</Button>}
          {main === "move" && <Button variant="primary" icon="arrowRight" onClick={() => setDialog("move")}>{t("Move parts")}</Button>}
          {main === "place" && <Button variant="primary" icon="plus" onClick={() => setDialog("place")}>{t("Add a truck or place")}</Button>}
          <Menu title={t("Inventory")} items={stockMore} />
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
      {tab === "stock" && (
        <StockTab
          onAddPlace={() => setDialog("place")}
          onOrder={(order) => setDialog({ order })}
          onMove={(move) => setDialog({ move })}
          onOrders={() => setTab("orders")}
        />
      )}
      {tab === "orders" && <OrdersTab onNew={() => setDialog("order")} />}
      {tab === "suppliers" && <SuppliersTab onOpen={(supplier) => setDialog({ supplier })} />}

      {dialog === "move" && <MoveDialog onClose={() => setDialog(null)} />}
      {dialog === "scan" && <FindByScan onClose={() => setDialog(null)} />}
      {dialog === "labels" && <LabelsDialog onClose={() => setDialog(null)} />}
      {dialog === "place" && <PlaceDialog onClose={() => setDialog(null)} />}
      {dialog === "order" && <NewOrderDialog onClose={() => setDialog(null)} />}
      {dialog === "restock" && <RestockDialog onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && "supplier" in dialog && <SupplierDialog supplier={dialog.supplier} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && "move" in dialog && <MoveDialog from={dialog.move.from} to={dialog.move.to} parts={dialog.move.parts} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && "order" in dialog && <NewOrderDialog location={dialog.order.location} parts={dialog.order.parts} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && "count" in dialog && <CountDialog location={dialog.count} onClose={() => setDialog(null)} />}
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
                          { label: t("Email"), icon: "mail", hidden: !s.email, onSelect: () => window.open(`mailto:${s.email}`) },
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
