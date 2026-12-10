/**
 * One parts order: its lines (changed while it's a draft or on its way), sending it to the
 * supplier with its PDF, receiving what came onto the truck or shelf it went to, and the
 * supplier's bill. The office's, with Job costs and profit.
 */
import { orderTotal, stillToCome } from "@crewtavo/core/inventory";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { DetailColumns, DetailHeader } from "@/components/ui/DetailPage";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { BackLink, useDocumentTitle } from "@/components/ui/PageHeader";
import { Fact, Facts, RelatedList, RelatedRow, Section } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { DetailSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, NoAccess, PageError } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { api, supabase, unwrap } from "@/lib/api";
import { downloadBlob } from "@/lib/csv";
import { everyRow } from "@/lib/paging";
import { currencySymbol, formatDate, formatDateTime, formatMoneyCents } from "@/lib/format";
import { useSession } from "@/lib/session";
import { buysParts, qty, refreshInventory, useLocations } from "./inventoryData";
import { BillDialog, ReceiveDialog } from "./OrderDialogs";
import { ORDER_TONES, orderStatusLabel, useOrder, useSuppliers, type Order, type OrderLine } from "./ordersData";
import styles from "./Inventory.module.css";

type Dialog = null | "send" | "receive" | "bill" | "details" | { line: OrderLine | null };

const decimal = (value: string) => value.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1");

export function OrderPage() {
  const { id = "" } = useParams();
  const session = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const data = useOrder(session.company.id, id);
  const locations = useLocations(session.company.id);
  const [dialog, setDialog] = useState<Dialog>(null);
  const o = data.data?.order;
  useDocumentTitle(o ? `Order #${o.number}` : "Parts order");

  const setStatus = useMutation({
    meta: { success: (_: unknown, status: string) => (status === "cancelled" ? "Order cancelled" : status === "sent" ? "Marked as sent" : "Back to a draft") },
    mutationFn: async (status: "sent" | "cancelled" | "draft") => unwrap(await supabase().from("purchase_orders").update({ status }).eq("id", id)),
    onSuccess: () => refreshInventory(queryClient),
  });
  const removeLine = useMutation({
    meta: { inline: true, success: "Part removed" },
    mutationFn: async (lineId: string) => unwrap(await supabase().from("purchase_order_lines").delete().eq("id", lineId)),
    onSuccess: () => refreshInventory(queryClient),
  });
  const remove = useMutation({
    meta: { success: "Order deleted" },
    mutationFn: async () => unwrap(await supabase().from("purchase_orders").delete().eq("id", id)),
    onSuccess: () => {
      refreshInventory(queryClient);
      navigate("/inventory?tab=orders", { replace: true });
    },
  });
  const pdf = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      const blob = await api.blob(`/purchase-orders/${id}/pdf`);
      if (!blob) throw new Error("The PDF didn't come through. Try again.");
      downloadBlob(`Order ${o?.number ?? ""}.pdf`, blob);
    },
  });

  if (!buysParts(session)) return <NoAccess title="Parts orders" />;
  if (data.isPending) return <DetailSkeleton />;
  if (data.error || !o) return <PageError error={data.error} onRetry={() => data.refetch()} back={<BackLink to="/inventory?tab=orders">Orders</BackLink>} />;

  const { lines, receipts, bills } = data.data!;
  const total = orderTotal(lines);
  const editable = o.status !== "received" && o.status !== "cancelled";
  const anyIn = lines.some((l) => l.received > 0);
  const waiting = lines.filter((l) => stillToCome(l.quantity, l.received) > 0);
  const toCome = waiting.length;
  const billed = bills.reduce((s, b) => s + b.amount, 0);
  const placeName = new Map((locations.data ?? []).map((l) => [l.id, l.name]));
  const lineName = new Map(lines.map((l) => [l.id, l]));

  const more: MenuEntry[] = [
    { label: "Mark as sent", description: "Sent another way, like by phone", icon: "check", hidden: o.status !== "draft" || !lines.length, onSelect: () => setStatus.mutate("sent") },
    { label: o.status === "draft" ? "Send to supplier" : "Send again", icon: "send", hidden: !editable || o.status === "draft" || !lines.length, onSelect: () => setDialog("send") },
    { label: "Record the bill", icon: "receipt", hidden: o.status === "draft" || o.status === "cancelled", onSelect: () => setDialog("bill") },
    { separator: true },
    { label: "Edit details", icon: "edit", hidden: o.status === "received", onSelect: () => setDialog("details") },
    { label: "Make a draft again", icon: "undo", hidden: o.status !== "cancelled" || anyIn, onSelect: () => setStatus.mutate("draft") },
    {
      label: "Cancel order",
      icon: "x",
      danger: true,
      hidden: !editable,
      onSelect: async () => (await confirm({ title: `Cancel order #${o.number}?`, body: anyIn ? "What came in stays where it went. Nothing more is expected." : "It stays in the list as cancelled.", confirmLabel: "Cancel order", cancelLabel: "Keep it", danger: true })) && setStatus.mutate("cancelled"),
    },
    {
      label: "Delete",
      icon: "trash",
      danger: true,
      hidden: o.status !== "draft",
      onSelect: async () => (await confirm({ title: `Delete order #${o.number}?`, body: "This can't be undone.", confirmLabel: "Delete", danger: true })) && remove.mutate(),
    },
  ];

  const primary =
    o.status === "draft" ? <Button variant="primary" icon="send" disabled={!lines.length} onClick={() => setDialog("send")}>Send to supplier</Button>
    : o.status === "sent" || o.status === "partial" ? <Button variant="primary" icon="check" onClick={() => setDialog("receive")}>Receive</Button>
    : o.status === "received" && !bills.length ? <Button icon="receipt" onClick={() => setDialog("bill")}>Record the bill</Button>
    : null;

  return (
    <>
      <DetailHeader
        crumb={{ to: "/inventory?tab=orders", label: "Orders" }}
        title={`Order #${o.number}`}
        status={<StatusPill label={orderStatusLabel(o.status)} tone={ORDER_TONES[o.status]} />}
        meta={[
          o.supplier?.name ?? "No supplier yet",
          o.location ? `To ${o.location.name}` : null,
          o.job ? <Link key="job" to={`/jobs/${o.job.id}`}>For {o.job.number ? `#${o.job.number} ` : ""}{o.job.title}</Link> : null,
        ]}
        actions={
          <>
            <Button icon="download" loading={pdf.isPending} onClick={() => pdf.mutate()}>PDF</Button>
            {primary}
          </>
        }
        more={more}
      />
      <FormError error={pdf.error ?? setStatus.error} />

      <DetailColumns
        grouped
        side={
          <>
            <Section title="Details" action={o.status !== "received" && <button type="button" onClick={() => setDialog("details")}>Edit</button>}>
              <Facts>
                <Fact label="Supplier">{o.supplier?.name}</Fact>
                <Fact label="Deliver to">{o.location && <Link to={`/inventory/locations/${o.location.id}`}>{o.location.name}</Link>}</Fact>
                <Fact label="Job">{o.job && <Link to={`/jobs/${o.job.id}`}>{o.job.number ? `#${o.job.number} ` : ""}{o.job.title}</Link>}</Fact>
                <Fact label="Expected">{o.expected_on ? formatDate(o.expected_on) : null}</Fact>
                <Fact label="Sent">{o.sent_at ? `${formatDateTime(o.sent_at)}${o.sent_to ? ` to ${o.sent_to}` : ""}` : null}</Fact>
                <Fact label="Received">{o.received_at ? formatDateTime(o.received_at) : null}</Fact>
                <Fact label="Notes" wide>{o.notes && <span className="pre-wrap">{o.notes}</span>}</Fact>
              </Facts>
            </Section>
            {(bills.length > 0 || o.status === "received" || o.status === "partial") && (
              <Section title="Bill" action={o.status !== "cancelled" && <button type="button" onClick={() => setDialog("bill")}>{bills.length ? "Add" : "Record"}</button>}>
                {bills.length === 0 ? (
                  <EmptyState inline title="No bill recorded yet">Record the supplier's bill when it comes, and it goes in Finance as a parts expense.</EmptyState>
                ) : (
                  <RelatedList label="Bills">
                    {bills.map((b) => <RelatedRow key={b.id} title={b.invoice_number ? `Invoice ${b.invoice_number}` : b.vendor ?? "Bill"} sub={formatDate(b.incurred_on)} end={<b className="tabular">{formatMoneyCents(b.amount)}</b>} />)}
                  </RelatedList>
                )}
                {bills.length > 0 && Math.abs(billed - total) >= 0.01 && <p className={styles.foot}>{billed > total ? `${formatMoneyCents(billed - total)} more than the order` : `${formatMoneyCents(total - billed)} less than the order`}, with tax and freight or a price change.</p>}
              </Section>
            )}
          </>
        }
      >
        <Section title="Parts" count={lines.length || undefined} action={editable && <Button icon="plus" onClick={() => setDialog({ line: null })}>Add a part</Button>}>
          {lines.length === 0 ? (
            <EmptyState inline title="No parts on it yet">Add the parts to order from your price list.</EmptyState>
          ) : (
            <table className={styles.orderLines}>
              <thead>
                <tr>
                  <th scope="col">Part</th>
                  <th scope="col">Ordered</th>
                  {o.status !== "draft" && <th scope="col">Came</th>}
                  <th scope="col" className={styles.hideNarrow}>Each</th>
                  <th scope="col">Total</th>
                  {editable && <th scope="col"><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.id}>
                    <td className={styles.partCell}>{l.name}{l.part_number && <small>{l.part_number}</small>}</td>
                    <td>{qty(l.quantity)} {l.unit}</td>
                    {o.status !== "draft" && <td className={l.received >= l.quantity ? "text-good" : undefined}>{qty(l.received)}</td>}
                    <td className={styles.hideNarrow}>{l.unit_cost == null ? "–" : formatMoneyCents(l.unit_cost)}</td>
                    <td>{formatMoneyCents(l.quantity * (l.unit_cost ?? 0))}</td>
                    {editable && (
                      <td>
                        <Menu
                          triggerClassName="btn btn-sm btn-ghost btn-icon"
                          label={`${l.name} actions`}
                          title={l.name}
                          items={[
                            { label: "Edit", icon: "edit", onSelect: () => setDialog({ line: l }) },
                            { label: "Remove", icon: "trash", danger: true, hidden: l.received > 0, onSelect: () => removeLine.mutate(l.id) },
                          ]}
                        />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td />
                  {o.status !== "draft" && <td />}
                  <td className={styles.hideNarrow} />
                  <td>{formatMoneyCents(total)}</td>
                  {editable && <td />}
                </tr>
              </tfoot>
            </table>
          )}
          {(o.status === "sent" || o.status === "partial") && toCome > 0 && (
            <div className={styles.foot}>
              <span>Still to come: {waiting.slice(0, 3).map((l) => `${qty(stillToCome(l.quantity, l.received))} ${l.unit} ${l.name}`).join(", ")}{waiting.length > 3 ? `, and ${waiting.length - 3} more` : ""}</span>
              <button type="button" className="link-btn" onClick={() => setDialog("receive")}>Receive</button>
            </div>
          )}
          <FormError error={removeLine.error} />
        </Section>

        {receipts.length > 0 && (
          <Section title="Received" count={receipts.length}>
            <RelatedList label="Received">
              {receipts.map((r) => {
                const line = lineName.get(r.po_line_id!);
                return <RelatedRow key={r.id} title={line?.name ?? "Part"} sub={[formatDateTime(r.moved_at), r.to_location_id ? `onto ${placeName.get(r.to_location_id) ?? "a truck"}` : null, r.note]} end={<b className="tabular">+{qty(r.quantity)} {line?.unit ?? ""}</b>} />;
              })}
            </RelatedList>
          </Section>
        )}
      </DetailColumns>

      {dialog === "send" && <SendDialog order={o} onClose={() => setDialog(null)} />}
      {dialog === "receive" && <ReceiveDialog order={o} lines={lines} onClose={() => setDialog(null)} />}
      {dialog === "bill" && <BillDialog order={o} total={total} onClose={() => setDialog(null)} />}
      {dialog === "details" && <DetailsDialog order={o} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === "object" && <LineDialog order={o} line={dialog.line} sort={lines.length} onClose={() => setDialog(null)} />}
    </>
  );
}

/** Email the order to the supplier with its PDF, from the business's email. */
function SendDialog({ order, onClose }: { order: Order; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [to, setTo] = useState(order.supplier?.email ?? "");
  const [message, setMessage] = useState("");
  const send = useMutation({
    meta: { inline: true, success: (res: unknown) => `Order #${order.number} sent to ${(res as { sent_to?: string }).sent_to ?? to}` },
    mutationFn: async () => api.post<{ sent_to: string }>(`/purchase-orders/${order.id}/send`, { to: to.trim() || null, message: message.trim() || null }),
    onSuccess: () => {
      refreshInventory(queryClient);
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={`Send order #${order.number}`} description="By email from your business, with the order as a PDF.">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); send.mutate(); }}>
        <Field label="To" hint={order.supplier && !order.supplier.email ? "Add an email to the supplier to fill this in next time." : undefined}>
          <input className="input" type="email" value={to} onChange={(e) => setTo(e.target.value)} required maxLength={200} autoFocus={!to} />
        </Field>
        <Field label="Message" optional>
          <textarea className="textarea" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} maxLength={2000} placeholder="Please confirm and let us know when it ships." />
        </Field>
        <FormError error={send.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" icon="send" loading={send.isPending}>Send</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The office's price list with costs, for adding parts to an order. */
function usePriceList(companyId: string) {
  return useQuery({
    queryKey: ["inventory", companyId, "price-list"],
    staleTime: 5 * 60_000,
    queryFn: async () => everyRow(() => supabase().from("services").select("id, name, unit, unit_cost").eq("company_id", companyId), { order: "name" }),
  });
}

/** A part on the order: which one, the supplier's part number, how many and what each costs. */
function LineDialog({ order, line, sort, onClose }: { order: Order; line: OrderLine | null; sort: number; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const prices = usePriceList(session.company.id);
  const [serviceId, setServiceId] = useState(line?.service_id ?? "");
  const [partNumber, setPartNumber] = useState(line?.part_number ?? "");
  const [quantity, setQuantity] = useState(line ? String(line.quantity) : "");
  const [cost, setCost] = useState(line?.unit_cost != null ? line.unit_cost.toFixed(2) : "");
  const part = prices.data?.find((p) => p.id === serviceId);
  const pick = (id: string) => {
    setServiceId(id);
    const p = prices.data?.find((x) => x.id === id);
    if (p && !cost && p.unit_cost != null) setCost(Number(p.unit_cost).toFixed(2));
  };
  const save = useMutation({
    meta: { inline: true, success: line ? "Saved" : "Part added" },
    mutationFn: async () => {
      const n = Number(quantity);
      if (!(n > 0)) throw new Error("Enter how many to order.");
      const row = { part_number: partNumber.trim() || null, quantity: n, unit_cost: cost.trim() === "" ? null : Math.round(Number(cost) * 100) / 100 };
      if (line) return unwrap(await supabase().from("purchase_order_lines").update(row).eq("id", line.id));
      if (!part) throw new Error("Pick the part from your price list.");
      unwrap(await supabase().from("purchase_order_lines").insert({ ...row, company_id: session.company.id, order_id: order.id, service_id: part.id, name: part.name, unit: part.unit, sort: sort + 1 }));
    },
    onSuccess: () => {
      refreshInventory(queryClient);
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={line ? line.name : "Add a part"} description={line ? undefined : "Parts are price list items, so what's received goes onto the right shelf."}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        {!line && (
          <Field label="Part">
            <Select className="select" value={serviceId} onChange={(e) => pick(e.target.value)} required autoFocus>
              <option value="">Pick a part</option>
              {(prices.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.unit})</option>)}
            </Select>
          </Field>
        )}
        <div className="form-grid">
          <Field label="How many">
            <span className="input-group"><DecimalInput className="input" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(decimal(e.target.value))} required autoFocus={Boolean(line)} /><span className="addon addon-right addon-unit">{line?.unit ?? part?.unit ?? "ea"}</span></span>
          </Field>
          <Field label="Cost each" optional>
            <span className="input-group"><span className="addon">{currencySymbol()}</span><DecimalInput className="input" inputMode="decimal" value={cost} onChange={(e) => setCost(decimal(e.target.value))} /></span>
          </Field>
          <Field label="Supplier's part number" optional><input className="input" value={partNumber} onChange={(e) => setPartNumber(e.target.value)} maxLength={60} /></Field>
        </div>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{line ? "Save" : "Add"}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Who it's from, where it goes, the job, when it's expected, and notes for the supplier. */
function DetailsDialog({ order, onClose }: { order: Order; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const suppliers = useSuppliers(session.company.id);
  const locations = useLocations(session.company.id);
  const [f, setF] = useState({ supplier_id: order.supplier_id ?? "", location_id: order.location_id ?? "", expected_on: order.expected_on ?? "", notes: order.notes ?? "" });
  const save = useMutation({
    meta: { inline: true, success: "Saved" },
    mutationFn: async () =>
      unwrap(await supabase().from("purchase_orders").update({ supplier_id: f.supplier_id || null, location_id: f.location_id || null, expected_on: f.expected_on || null, notes: f.notes.trim() || null }).eq("id", order.id)),
    onSuccess: () => {
      refreshInventory(queryClient);
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={`Order #${order.number}`}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <div className="form-grid">
          <Field label="Supplier" optional>
            <Select className="select" value={f.supplier_id} onChange={(e) => setF({ ...f, supplier_id: e.target.value })}>
              <option value="">None yet</option>
              {(suppliers.data ?? []).filter((s) => s.active || s.id === f.supplier_id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
          <Field label="Deliver to">
            <Select className="select" value={f.location_id} onChange={(e) => setF({ ...f, location_id: e.target.value })} required>
              <option value="">Pick a truck or the shop</option>
              {(locations.data ?? []).filter((l) => l.active || l.id === f.location_id).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </Select>
          </Field>
          <Field label="Expected" optional><input className="input" type="date" value={f.expected_on} onChange={(e) => setF({ ...f, expected_on: e.target.value })} /></Field>
        </div>
        <Field label="Notes for the supplier" optional hint="On the PDF and the email."><textarea className="textarea" rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} maxLength={2000} placeholder="Deliver to the back door, call ahead" /></Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}
