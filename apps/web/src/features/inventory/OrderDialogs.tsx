/**
 * The office's dialogs in Inventory: a truck or place to keep parts, a restock level, a supplier, a
 * new parts order or one for what's low, receiving what came, and the supplier's bill. A new order
 * can come with its parts already on it (Stock's "Order 120" on a part running low).
 */
import { stillToCome } from "@crewtavo/core/inventory";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import { toast } from "@/lib/toast";
import { supabase, unwrap } from "@/lib/api";
import { uploadFile } from "@/lib/files";
import { currencySymbol, todayIn } from "@/lib/format";
import { useSession } from "@/lib/session";
import { qty, refreshInventory, useLocations, type StockLocation, type Target } from "./inventoryData";
import { useSuppliers, type Order, type OrderLine, type Supplier } from "./ordersData";
import styles from "./Inventory.module.css";
import { t } from "@/lib/i18n";

const decimal = (value: string) => value.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1");
const toNumber = (value: string) => (value.trim() === "" ? null : Number(value));

/** Trucks and trailers that don't keep parts yet, to add as a place. */
function useUnplacedTrucks(companyId: string, taken: readonly StockLocation[]) {
  return useQuery({
    queryKey: ["equipment", companyId, "trucks-for-stock"],
    queryFn: async () => unwrap(await supabase().from("equipment").select("id, name, kind, crew:crews(name)").eq("company_id", companyId).in("kind", ["truck", "trailer"]).neq("status", "retired").order("name")),
    select: (rows) => rows.filter((e) => !taken.some((l) => l.equipment_id === e.id)),
  });
}

/** A truck from Equipment, or somewhere else parts are kept (the shop, a warehouse, a storage unit). */
export function PlaceDialog({ place, onClose }: { place?: StockLocation | null; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const locations = useLocations(session.company.id);
  const trucks = useUnplacedTrucks(session.company.id, locations.data ?? []);
  const [equipmentId, setEquipmentId] = useState<string>(place ? place.equipment_id ?? "" : "");
  const [name, setName] = useState(place?.equipment_id ? "" : place?.name ?? "");
  const [notes, setNotes] = useState(place?.notes ?? "");
  const choices = trucks.data ?? [];
  // A new one starts on the first truck that has no parts yet, if there is one.
  const [picked, setPicked] = useState(false);
  const truck = place ? equipmentId : picked ? equipmentId : choices[0]?.id ?? "";

  const save = useMutation({
    meta: { inline: true, success: place ? t("Saved") : t("Added") },
    mutationFn: async () => {
      const chosen = choices.find((e) => e.id === truck);
      if (!truck && !name.trim()) throw new Error(t("Name the place, like Shop or Warehouse."));
      const row = { equipment_id: truck || null, name: chosen?.name ?? (truck ? place?.name ?? "" : name.trim()), notes: notes.trim() || null };
      if (place) {
        unwrap(await supabase().from("stock_locations").update(place.equipment_id ? { notes: row.notes } : row).eq("id", place.id));
        return place.id;
      }
      return unwrap(await supabase().from("stock_locations").insert({ ...row, company_id: session.company.id }).select("id").single()).id;
    },
    onSuccess: (id) => {
      refreshInventory(queryClient);
      onClose();
      if (!place) navigate(`/inventory/locations/${id}`);
    },
  });

  return (
    <Dialog open onClose={onClose} title={place ? t("Edit {name}", { name: place.name }) : t("Add a truck or place")} description={place ? undefined : t("Each truck from Equipment keeps its own parts, and so can the shop or a warehouse.")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        {!place && (
          <Field label={t("Where the parts are")}>
            <Select className="select" value={truck} onChange={(e) => { setPicked(true); setEquipmentId(e.target.value); }}>
              {choices.length > 0 && (
                <optgroup label={t("Trucks and trailers")}>
                  {choices.map((e) => <option key={e.id} value={e.id}>{e.name}{e.crew ? ` (${(e.crew as { name: string }).name})` : ""}</option>)}
                </optgroup>
              )}
              <option value="">{t("Somewhere else: the shop, a warehouse")}</option>
            </Select>
          </Field>
        )}
        {!truck && !place?.equipment_id && (
          <Field label={t("Name")}><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required placeholder={t("Shop")} autoFocus /></Field>
        )}
        {(truck || place?.equipment_id) && <p className="muted">{t("Its name follows the truck's in Equipment, and its crew's techs take parts from it.")}</p>}
        <Field label={t("Notes")} optional><textarea className="textarea" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} /></Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{place ? t("Save") : t("Add")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** How many of a part a place keeps: it's low below the least, and restocked up to the most. */
export function TargetDialog({ location, part, target, onClose }: { location: Pick<StockLocation, "id" | "name">; part: { service_id: string; name: string; unit: string }; target: Target | null; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const [min, setMin] = useState(target ? String(target.min_quantity) : "");
  const [max, setMax] = useState(target?.max_quantity != null ? String(target.max_quantity) : "");
  const save = useMutation({
    meta: { inline: true, success: t("Restock level saved") },
    mutationFn: async () => {
      const least = toNumber(min);
      const most = toNumber(max);
      if (least == null || least < 0) throw new Error(t("Enter the fewest to keep on hand."));
      if (most != null && most < least) throw new Error(t("Restock up to at least the fewest to keep."));
      unwrap(await supabase().from("stock_targets").upsert({ company_id: session.company.id, location_id: location.id, service_id: part.service_id, min_quantity: least, max_quantity: most }, { onConflict: "location_id,service_id" }));
    },
    onSuccess: () => {
      refreshInventory(queryClient);
      onClose();
    },
  });
  const remove = useMutation({
    meta: { inline: true, success: t("Restock level removed") },
    mutationFn: async () => unwrap(await supabase().from("stock_targets").delete().eq("location_id", location.id).eq("service_id", part.service_id)),
    onSuccess: () => {
      refreshInventory(queryClient);
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={t("Restock level")} description={t("{part} on {place}", { part: part.name, place: location.name })} size="sm">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <div className="form-grid">
          <Field label={t("Keep at least")} hint={t("It shows as low below this.")}>
            <span className="input-group"><DecimalInput className="input" inputMode="decimal" value={min} onChange={(e) => setMin(decimal(e.target.value))} required autoFocus /><span className="addon addon-right addon-unit">{part.unit}</span></span>
          </Field>
          <Field label={t("Restock up to")} optional hint={t("Order what's low fills it to this.")}>
            <span className="input-group"><DecimalInput className="input" inputMode="decimal" value={max} onChange={(e) => setMax(decimal(e.target.value))} /><span className="addon addon-right addon-unit">{part.unit}</span></span>
          </Field>
        </div>
        <FormError error={save.error ?? remove.error} />
        <div className="form-actions">
          {target && <Button variant="ghost" onClick={() => remove.mutate()} loading={remove.isPending}>{t("Remove level")}</Button>}
          {target && <span className="spacer" />}
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{t("Save")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A supplier: who to order from, how to reach them, and the business's account number with them. */
export function SupplierDialog({ supplier, onClose, onSaved }: { supplier?: Supplier | null; onClose: () => void; onSaved?: (id: string) => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const [f, setF] = useState({
    name: supplier?.name ?? "",
    contact_name: supplier?.contact_name ?? "",
    email: supplier?.email ?? "",
    phone: supplier?.phone ?? "",
    account_number: supplier?.account_number ?? "",
    notes: supplier?.notes ?? "",
  });
  const save = useMutation({
    meta: { inline: true, success: supplier ? t("Saved") : t("Supplier added") },
    mutationFn: async () => {
      const row = {
        name: f.name.trim(),
        contact_name: f.contact_name.trim() || null,
        email: f.email.trim() || null,
        phone: f.phone.trim() || null,
        account_number: f.account_number.trim() || null,
        notes: f.notes.trim() || null,
      };
      if (supplier) {
        unwrap(await supabase().from("suppliers").update(row).eq("id", supplier.id));
        return supplier.id;
      }
      return unwrap(await supabase().from("suppliers").insert({ ...row, company_id: session.company.id }).select("id").single()).id;
    },
    onSuccess: (id) => {
      refreshInventory(queryClient);
      onSaved?.(id);
      onClose();
    },
  });
  const setActive = useMutation({
    meta: { inline: true, success: supplier?.active ? t("Supplier turned off") : t("Supplier turned back on") },
    mutationFn: async () => unwrap(await supabase().from("suppliers").update({ active: !supplier!.active }).eq("id", supplier!.id)),
    onSuccess: () => {
      refreshInventory(queryClient);
      onClose();
    },
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Dialog open onClose={onClose} title={supplier ? supplier.name : t("Add a supplier")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t("Name")}><input className="input" value={f.name} onChange={set("name")} maxLength={120} required placeholder={t("Ferguson, Johnstone Supply")} autoFocus={!supplier} /></Field>
        <div className="form-grid">
          <Field label={t("Contact")} optional><input className="input" value={f.contact_name} onChange={set("contact_name")} maxLength={120} /></Field>
          <Field label={t("Account number")} optional><input className="input" value={f.account_number} onChange={set("account_number")} maxLength={60} /></Field>
          <Field label={t("Email")} optional hint={t("Orders are sent here.")}><input className="input" type="email" value={f.email} onChange={set("email")} maxLength={200} /></Field>
          <Field label={t("Phone")} optional><input className="input" type="tel" value={f.phone} onChange={set("phone")} maxLength={40} /></Field>
        </div>
        <Field label={t("Notes")} optional><textarea className="textarea" rows={2} value={f.notes} onChange={set("notes")} maxLength={2000} placeholder={t("Branch on Route 9, will-call opens at 6:30")} /></Field>
        <FormError error={save.error ?? setActive.error} />
        <div className="form-actions">
          {supplier && <Button variant="ghost" onClick={() => setActive.mutate()} loading={setActive.isPending}>{supplier.active ? t("Turn off") : t("Turn back on")}</Button>}
          {supplier && <span className="spacer" />}
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{supplier ? t("Save") : t("Add supplier")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Active jobs to put an order toward, newest first. */
function useActiveJobs(companyId: string) {
  return useQuery({
    queryKey: ["jobs", companyId, "active-for-orders"],
    staleTime: 60_000,
    queryFn: async () => unwrap(await supabase().from("jobs").select("id, number, title, client:clients(display_name)").eq("company_id", companyId).eq("status", "active").order("created_at", { ascending: false }).limit(300)),
  });
}

/** A new draft order: who it's from, where it's going, and the job it's for if any. Its lines are added on its page. */
/** A part to put on a new order as it's started, at its cost on the price list. */
export interface OrderPart {
  service_id: string;
  name: string;
  unit: string;
  quantity: number;
  unit_cost: number | null;
}

export function NewOrderDialog({ location, jobId, parts, onClose }: { location?: string; jobId?: string; parts?: OrderPart[]; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const suppliers = useSuppliers(session.company.id);
  const locations = useLocations(session.company.id);
  const jobs = useActiveJobs(session.company.id);
  const [supplierId, setSupplierId] = useState("");
  const [locationId, setLocationId] = useState(location ?? "");
  const [job, setJob] = useState(jobId ?? "");
  const [expected, setExpected] = useState("");
  const [adding, setAdding] = useState(false);
  const shop = (locations.data ?? []).find((l) => l.active && !l.equipment_id);
  const to = locationId || shop?.id || "";

  const save = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      if (!to) throw new Error(t("Pick where the parts go: a truck or the shop."));
      const id = unwrap(await supabase().from("purchase_orders").insert({ company_id: session.company.id, supplier_id: supplierId || null, location_id: to, job_id: job || null, expected_on: expected || null }).select("id").single()).id;
      if (parts?.length) {
        unwrap(
          await supabase()
            .from("purchase_order_lines")
            .insert(parts.map((p, i) => ({ company_id: session.company.id, order_id: id, service_id: p.service_id, name: p.name, unit: p.unit, quantity: p.quantity, unit_cost: p.unit_cost, sort: i + 1 }))),
        );
      }
      return id;
    },
    onSuccess: (id) => {
      refreshInventory(queryClient);
      onClose();
      navigate(`/inventory/orders/${id}`);
    },
  });

  return (
    <>
      <Dialog
        open={!adding}
        onClose={onClose}
        title={t("New parts order")}
        description={parts?.length ? t("Pick the supplier and start it; send it from its page, where you can change the parts.") : t("Start it here, then add the parts on its page.")}
      >
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
          {parts?.length ? (
            <ul className={styles.orderParts}>
              {parts.map((p) => <li key={p.service_id}><b>{qty(p.quantity)}</b> {p.name} <span>{p.unit}</span></li>)}
            </ul>
          ) : null}
          <Field label={t("Supplier")} optional>
            <span className={styles.withAction}>
              <Select className="select" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                <option value="">{t("Pick later")}</option>
                {(suppliers.data ?? []).filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
              <Button icon="plus" onClick={() => setAdding(true)}>{t("New")}</Button>
            </span>
          </Field>
          <Field label={t("Deliver to")}>
            <Select className="select" value={to} onChange={(e) => setLocationId(e.target.value)} required>
              <option value="">{t("Pick a truck or the shop")}</option>
              {(locations.data ?? []).filter((l) => l.active).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </Select>
          </Field>
          <div className="form-grid">
            <Field label={t("For a job")} optional hint={t("Parts still go onto the truck or the shop; they count on the job as they're used.")}>
              <Select className="select" value={job} onChange={(e) => setJob(e.target.value)}>
                <option value="">{t("Stock, no job")}</option>
                {(jobs.data ?? []).map((j) => <option key={j.id} value={j.id}>{j.number ? `#${j.number} ` : ""}{j.title}{j.client ? ` · ${(j.client as { display_name: string }).display_name}` : ""}</option>)}
              </Select>
            </Field>
            <Field label={t("Expected")} optional><input className="input" type="date" value={expected} onChange={(e) => setExpected(e.target.value)} /></Field>
          </div>
          <FormError error={save.error} />
          <div className="form-actions">
            <FormChecks />
            <Button onClick={onClose}>{t("Cancel")}</Button>
            <Button type="submit" variant="primary" loading={save.isPending}>{t("Start order")}</Button>
          </div>
        </form>
      </Dialog>
      {adding && <SupplierDialog onClose={() => setAdding(false)} onSaved={(id) => setSupplierId(id)} />}
    </>
  );
}

/** A draft order for everything low on a truck or the shop, filled up to its restock levels. */
export function RestockDialog({ location: initial, onClose }: { location?: string; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const suppliers = useSuppliers(session.company.id);
  const locations = useLocations(session.company.id);
  const [locationId, setLocationId] = useState(initial ?? "");
  const [supplierId, setSupplierId] = useState("");
  const place = (locations.data ?? []).find((l) => l.id === locationId);

  const save = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      if (!locationId) throw new Error(t("Pick the truck or place to restock."));
      return unwrap(await supabase().rpc("restock_order", { p_location: locationId, p_supplier: supplierId || undefined })) as string | null;
    },
    onSuccess: (id) => {
      refreshInventory(queryClient);
      if (!id) {
        toast.info(place?.name ? t("Nothing's low on {place}", { place: place.name }) : t("Nothing's low on it"), { description: t("Every part with a restock level has enough, counting what's on order.") });
        return;
      }
      onClose();
      navigate(`/inventory/orders/${id}`);
    },
  });

  return (
    <Dialog open onClose={onClose} title={t("Order what's low")} description={t("A draft order for every part below its restock level, enough to fill it back up, less what's already on order. Check it, then send it.")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t("Restock")}>
          <Select className="select" value={locationId} onChange={(e) => setLocationId(e.target.value)} required>
            <option value="">{t("Pick a truck or the shop")}</option>
            {(locations.data ?? []).filter((l) => l.active).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </Select>
        </Field>
        <Field label={t("From")} optional hint={t("Part numbers come from the last order to this supplier.")}>
          <Select className="select" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">{t("Pick later")}</option>
            {(suppliers.data ?? []).filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="package" loading={save.isPending}>{t("Make the order")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** What came of an order: how many of each line, and where each went (the order's place unless changed). */
export function ReceiveDialog({ order, lines, onClose }: { order: Order; lines: OrderLine[]; onClose: () => void }) {
  const queryClient = useQueryClient();
  const session = useSession();
  const locations = useLocations(session.company.id);
  const open = lines.filter((l) => stillToCome(l.quantity, l.received) > 0);
  const shown = open.length ? open : lines;
  const [came, setCame] = useState<Record<string, string>>(() => Object.fromEntries(open.map((l) => [l.id, String(stillToCome(l.quantity, l.received))])));
  const [where, setWhere] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");

  const save = useMutation({
    meta: { inline: true, success: (status: unknown) => (status === "received" ? t("Order #{number} received", { number: order.number }) : t("Order #{number} partly received", { number: order.number })) },
    mutationFn: async () => {
      const items = shown.flatMap((l) => {
        const n = toNumber(came[l.id] ?? "");
        return n && n > 0 ? [{ line_id: l.id, quantity: n, ...(where[l.id] ? { location_id: where[l.id] } : {}) }] : [];
      });
      if (!items.length) throw new Error(t("Enter how many came of at least one part."));
      if (!order.location_id && shown.some((l) => toNumber(came[l.id] ?? "") && !where[l.id])) throw new Error(t("Pick where each part went."));
      return unwrap(await supabase().rpc("receive_purchase_order", { p_order: order.id, p_items: items, p_note: note.trim() || undefined }));
    },
    onSuccess: () => {
      refreshInventory(queryClient);
      onClose();
    },
  });

  const places = (locations.data ?? []).filter((l) => l.active);
  return (
    <Dialog open onClose={onClose} title={t("Receive order #{number}", { number: order.number })} description={order.location ? t("What came in, onto {place} unless you say otherwise. Leave a part at 0 if it didn't come.", { place: order.location.name }) : t("What came in. Leave a part at 0 if it didn't come.")} size="lg">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <ul className={styles.receive} role="list">
          {shown.map((l) => (
            <li key={l.id}>
              <span>
                {l.name}
                <small>{l.received > 0 ? t("{received} of {ordered} {unit} came already", { received: qty(l.received), ordered: qty(l.quantity), unit: l.unit }) : t("{ordered} {unit} ordered", { ordered: qty(l.quantity), unit: l.unit })}{l.part_number ? ` · ${l.part_number}` : ""}</small>
              </span>
              <span className="input-group">
                <DecimalInput className="input" inputMode="decimal" value={came[l.id] ?? ""} onChange={(e) => setCame({ ...came, [l.id]: decimal(e.target.value) })} aria-label={t("How many {name} came", { name: l.name })} />
                <span className="addon addon-right addon-unit">{l.unit}</span>
              </span>
              <Select className="select" value={where[l.id] ?? order.location_id ?? ""} onChange={(e) => setWhere({ ...where, [l.id]: e.target.value })} aria-label={t("Where the {name} went", { name: l.name })}>
                {!order.location_id && <option value="">{t("Pick where")}</option>}
                {places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </li>
          ))}
        </ul>
        <Field label={t("Note")} optional><input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder={t("Packing slip 44812, one box short")} /></Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="check" loading={save.isPending}>{t("Receive")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * The supplier's bill for an order, as an expense in Finance tied to the order. Not on a job: the
 * parts go onto a truck or the shop, and each job counts them as they're used.
 */
export function BillDialog({ order, total, onClose }: { order: Order; total: number; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState(total > 0 ? total.toFixed(2) : "");
  const [invoice, setInvoice] = useState("");
  const [date, setDate] = useState(todayIn(session.company.timezone));
  const [file, setFile] = useState<File | null>(null);
  const save = useMutation({
    meta: { inline: true, success: t("Bill recorded") },
    mutationFn: async () => {
      const n = toNumber(amount);
      if (!n || n <= 0) throw new Error(t("Enter the bill's total."));
      const receipt_path = file ? await uploadFile(session.company.id, "receipts", file) : null;
      unwrap(
        await supabase().from("expenses").insert({
          company_id: session.company.id,
          purchase_order_id: order.id,
          vendor: order.supplier?.name ?? null,
          category: "Materials",
          // i18n-ignore: written to the expense in canonical English; the finance display translates the shape
          description: `Parts order #${order.number}`,
          amount: Math.round(n * 100) / 100,
          incurred_on: date,
          invoice_number: invoice.trim() || null,
          receipt_path,
        }),
      );
    },
    onSuccess: () => {
      refreshInventory(queryClient);
      queryClient.invalidateQueries({ queryKey: ["finance"] });
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={t("Record the supplier's bill")} description={t("It goes in Finance as a parts expense, tied to order #{number}. Jobs count the parts as they're used, so it isn't put on a job.", { number: order.number })}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <div className="form-grid">
          <Field label={t("Total")}>
            <span className="input-group"><span className="addon">{currencySymbol()}</span><DecimalInput className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(decimal(e.target.value))} required autoFocus /></span>
          </Field>
          <Field label={t("Date")}><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
          <Field label={t("Invoice number")} optional><input className="input" value={invoice} onChange={(e) => setInvoice(e.target.value)} maxLength={60} /></Field>
        </div>
        <label className={cx("dropzone")}>
          <Icon name={file ? "file" : "upload"} size={20} />
          <span>{file ? file.name : t("Add the bill (a photo or PDF)")}</span>
          <input type="file" accept="image/*,application/pdf" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending} slowHint={file ? false : undefined}>{t("Record bill")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
