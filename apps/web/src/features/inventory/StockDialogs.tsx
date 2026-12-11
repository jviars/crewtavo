/**
 * Moving parts between trucks and the shop, counting what's on one, and adding or taking parts off
 * it. The field app opens these as the office does, so every word goes through t(). Parts are price
 * list items, by name and unit (material_choices): crews never see what they cost. Each can scan
 * parts with the camera (Scanner.tsx): a scan adds one of the part, or counts one.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { supabase, unwrap } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { qty, refreshInventory, stockLines, useLocations, useOnHand, useParts, useTargets, type OnHand, type Part, type StockLocation } from "./inventoryData";
import { Scanner } from "./Scanner";
import styles from "./Inventory.module.css";

type Line = { key: number; service_id: string; quantity: string };
let nextKey = 1;
const blank = (service_id = ""): Line => ({ key: nextKey++, service_id, quantity: "" });
const decimal = (value: string) => value.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1");
/** The lines filled in, as the database functions take them. */
const items = (lines: Line[]) => lines.filter((l) => l.service_id && Number(l.quantity) > 0).map((l) => ({ service_id: l.service_id, quantity: Number(l.quantity) }));

/**
 * Rows of a part and how many, with a row added as the last one is used. `first`: parts listed
 * first, under their own heading (what's on the truck the parts come from). `have`: how many of a
 * part are where they come from, said under its row.
 */
/**
 * The parts to pick from, in groups: the ones at the place first (`first`), then the ones kept in
 * stock anywhere, then the rest of the price list under its own categories, so the services on it
 * (a service call, labor) sit apart from the parts. A part hidden on the price list is offered only
 * where some of it is, to move it or use it up, never with the rest of the list.
 */
export function partGroups(parts: readonly Part[], first: { label: string; ids: readonly string[] } | undefined, stocked: readonly string[]) {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const shown = new Set<string>();
  const groups: Array<{ label: string; parts: Part[] }> = [];
  const take = (label: string, ids: readonly string[]) => {
    const picked = ids.flatMap((id) => (shown.has(id) ? [] : (byId.get(id) ?? [])));
    for (const p of picked) shown.add(p.id);
    if (picked.length) groups.push({ label, parts: picked });
  };
  if (first) take(first.label, first.ids);
  take(t("Kept in stock"), [...new Set(stocked)].sort((a, b) => byId.get(a)?.name.localeCompare(byId.get(b)?.name ?? "") ?? 0));
  const byCategory = new Map<string, Part[]>();
  for (const p of parts) {
    if (shown.has(p.id) || !p.active) continue;
    const category = p.category?.trim() || t("Other");
    byCategory.set(category, [...(byCategory.get(category) ?? []), p]);
  }
  for (const [label, list] of byCategory) groups.push({ label, parts: list });
  return groups;
}

function PartLines({ lines, onChange, parts, first, have, where, scan = true }: { lines: Line[]; onChange: (lines: Line[]) => void; parts: readonly Part[]; first?: { label: string; ids: string[] }; have?: (serviceId: string) => number; where?: string; scan?: boolean }) {
  const session = useSession();
  const [scanning, setScanning] = useState(false);
  const everywhere = useOnHand(session.company.id);
  const byId = new Map(parts.map((p) => [p.id, p]));
  const groups = partGroups(parts, first, (everywhere.data ?? []).filter((r) => r.quantity !== 0).map((r) => r.service_id));
  const set = (key: number, patch: Partial<Line>) => onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const option = (p: Part) => <option key={p.id} value={p.id}>{p.name} ({p.unit})</option>;
  // A scanned part: one more on its row, or a row of its own (the empty one, if there is one).
  const addScanned = (part: Part) => {
    const at = lines.find((l) => l.service_id === part.id);
    const count = (Number(at?.quantity) || 0) + 1;
    const empty = lines.find((l) => !l.service_id);
    onChange(
      at ? lines.map((l) => (l.key === at.key ? { ...l, quantity: String(count) } : l))
      : empty ? lines.map((l) => (l.key === empty.key ? { ...l, service_id: part.id, quantity: "1" } : l))
      : [...lines, { ...blank(part.id), quantity: "1" }],
    );
    return t("{part}: {count} {unit}", { part: part.name, count: qty(count), unit: part.unit });
  };
  return (
    <div className={styles.lines} role="group" aria-label={t("Parts")}>
      {scanning && <Scanner hint={t("Each scan adds one.")} onPart={addScanned} onStop={() => setScanning(false)} />}
      {lines.map((l, i) => {
        const part = byId.get(l.service_id);
        const there = part && have ? have(part.id) : null;
        const short = there != null && Number(l.quantity) > Math.max(there, 0);
        return (
          <div key={l.key} className={styles.line}>
            <Select className="select" value={l.service_id} onChange={(e) => set(l.key, { service_id: e.target.value })} aria-label={t("Part {number}", { number: i + 1 })} autoFocus={i === 0 && !l.service_id}>
              <option value="">{t("Pick a part")}</option>
              {groups.map((g) => (
                <optgroup key={g.label} label={g.label}>{g.parts.map(option)}</optgroup>
              ))}
              {/* A hidden part scanned here with none in stock anywhere: in no group, but this row's. */}
              {part && !groups.some((g) => g.parts.includes(part)) && option(part)}
            </Select>
            <span className="input-group">
              <DecimalInput className="input" inputMode="decimal" value={l.quantity} onChange={(e) => set(l.key, { quantity: decimal(e.target.value) })} aria-label={t("How many")} placeholder="0" />
              {part && <span className="addon addon-right addon-unit">{part.unit}</span>}
            </span>
            <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={t("Remove this part")} onClick={() => onChange(lines.length > 1 ? lines.filter((x) => x.key !== l.key) : [blank()])}>
              <Icon name="x" size={16} />
            </button>
            {there != null && where && (
              <small className={short ? styles.lineShort : styles.lineNote}>
                {short ? t("Only {count} on {place}: it shows below zero there until it's counted.", { count: qty(there), place: where }) : t("{count} on {place}", { count: qty(there), place: where })}
              </small>
            )}
          </div>
        );
      })}
      <div className={styles.lineTools}>
        <button type="button" className="link-btn" onClick={() => onChange([...lines, blank()])}>
          <Icon name="plus" size={14} /> {t("Add another part")}
        </button>
        {scan && !scanning && (
          <button type="button" className="link-btn" onClick={() => setScanning(true)}>
            <Icon name="barcode" size={14} /> {t("Scan parts")}
          </button>
        )}
      </div>
    </div>
  );
}

const onHandAt = (rows: readonly OnHand[] | undefined, locationId: string) => (serviceId: string) => rows?.find((r) => r.location_id === locationId && r.service_id === serviceId)?.quantity ?? 0;

/**
 * Parts from one place to another: a tech taking parts off another van, or restocking a truck from
 * the shop. One move, so neither count breaks: they come off one as they go on the other.
 */
export function MoveDialog({ from: initialFrom = "", to: initialTo = "", parts: initialParts, onClose }: { from?: string; to?: string; parts?: Array<{ service_id: string; quantity?: number }>; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const locations = useLocations(session.company.id);
  const parts = useParts(session.company.id);
  const onHand = useOnHand(session.company.id);
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [lines, setLines] = useState<Line[]>(() => (initialParts?.length ? initialParts.map((p) => ({ ...blank(p.service_id), quantity: p.quantity ? String(p.quantity) : "" })) : [blank()]));
  const [note, setNote] = useState("");
  const places = (locations.data ?? []).filter((l) => l.active || l.id === from);
  const fromPlace = places.find((l) => l.id === from);
  const toPlace = places.find((l) => l.id === to);
  // What's on the truck the parts come from goes first in each part's list.
  const atFrom = useMemo(() => (onHand.data ?? []).filter((r) => r.location_id === from && r.quantity > 0).map((r) => r.service_id), [onHand.data, from]);

  const save = useMutation({
    meta: { inline: true, success: (n: unknown) => t.plural(Number(n), { one: "{count} part moved", other: "{count} parts moved" }) },
    mutationFn: async () => {
      if (!from || !to) throw new Error(t("Pick where the parts come from and where they go."));
      if (from === to) throw new Error(t("Pick two different places."));
      const picked = items(lines);
      if (!picked.length) throw new Error(t("Pick a part and say how many."));
      return unwrap(await supabase().rpc("move_stock", { p_from: from, p_to: to, p_items: picked, p_note: note.trim() || undefined }));
    },
    onSuccess: () => {
      refreshInventory(queryClient);
      onClose();
    },
  });

  return (
    <Dialog open onClose={onClose} title={t("Move parts")} description={t("They come off one and go on the other in one step, so both counts stay right.")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        {locations.isPending ? <Skeleton height="var(--control)" radius={8} /> : (
          <div className={styles.fromTo}>
            <Field label={t("From")}>
              <Select className="select" value={from} onChange={(e) => setFrom(e.target.value)} required>
                <option value="">{t("Pick a truck or the shop")}</option>
                {places.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </Select>
            </Field>
            <button type="button" className={`btn btn-ghost btn-icon ${styles.swap}`} aria-label={t("Swap from and to")} title={t("Swap from and to")} onClick={() => { setFrom(to); setTo(from); }}>
              <Icon name="arrowRight" size={16} />
            </button>
            <Field label={t("To")}>
              <Select className="select" value={to} onChange={(e) => setTo(e.target.value)} required>
                <option value="">{t("Pick a truck or the shop")}</option>
                {places.filter((l) => l.active).map((l) => <option key={l.id} value={l.id} disabled={l.id === from}>{l.name}</option>)}
              </Select>
            </Field>
          </div>
        )}
        {parts.isPending ? <Skeleton height="var(--control)" radius={8} /> : (
          <PartLines lines={lines} onChange={setLines} parts={parts.data ?? []} first={fromPlace ? { label: t("On {place}", { place: fromPlace.name }), ids: atFrom } : undefined} have={from ? onHandAt(onHand.data, from) : undefined} where={fromPlace?.name} />
        )}
        <Field label={t("Note")} optional>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder={toPlace?.equipment_id && fromPlace?.equipment_id ? t("Short on the Miller job") : undefined} />
        </Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="check" loading={save.isPending}>{t("Move parts")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * A count of what's on a truck or the shelf. Each part filled in becomes what was found, and the
 * difference is kept in the history; one left empty isn't counted. What it should be isn't shown,
 * so it's what's really there that's typed.
 */
export function CountDialog({ location, onClose }: { location: Pick<StockLocation, "id" | "name">; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const parts = useParts(session.company.id);
  const onHand = useOnHand(session.company.id, location.id);
  const targets = useTargets(session.company.id, location.id);
  const [found, setFound] = useState<Record<string, string>>({});
  const [extra, setExtra] = useState<Line[]>([]);
  const [note, setNote] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState<string | null>(null);
  const ready = parts.data && onHand.data && targets.data;
  const listed = ready ? stockLines(location.id, onHand.data!, targets.data!, parts.data!) : [];
  const listedIds = new Set(listed.map((l) => l.service_id));

  // A scanned part counts one more: on its row in the list, or on a row of its own under it.
  const countScanned = (part: Part) => {
    setScanned(part.id);
    let count: number;
    if (listedIds.has(part.id)) {
      count = (Number(found[part.id]) || 0) + 1;
      setFound({ ...found, [part.id]: String(count) });
    } else {
      const at = extra.find((l) => l.service_id === part.id);
      count = (Number(at?.quantity) || 0) + 1;
      setExtra(at ? extra.map((l) => (l.key === at.key ? { ...l, quantity: String(count) } : l)) : [...extra.filter((l) => l.service_id), { ...blank(part.id), quantity: "1" }]);
    }
    return t("{part}: {count} {unit} counted", { part: part.name, count: qty(count), unit: part.unit });
  };

  const save = useMutation({
    meta: {
      inline: true,
      success: (c: unknown) => {
        const off = (c as { parts_off: number } | null)?.parts_off ?? 0;
        return off === 0 ? t("Counted: everything matched") : t.plural(off, { one: "Counted: {count} part was off", other: "Counted: {count} parts were off" });
      },
    },
    mutationFn: async () => {
      const picked = [
        ...Object.entries(found).filter(([, v]) => v.trim() !== "").map(([service_id, v]) => ({ service_id, quantity: Number(v) })),
        ...extra.filter((l) => l.service_id && l.quantity.trim() !== "" && !listedIds.has(l.service_id)).map((l) => ({ service_id: l.service_id, quantity: Number(l.quantity) })),
      ];
      if (!picked.length) throw new Error(t("Fill in how many you found of at least one part."));
      const id = unwrap(await supabase().rpc("count_stock", { p_location: location.id, p_items: picked, p_note: note.trim() || undefined })) as string;
      return unwrap(await supabase().from("stock_counts").select("parts, parts_off").eq("id", id).single());
    },
    onSuccess: () => {
      refreshInventory(queryClient);
      onClose();
    },
  });

  return (
    <Dialog open onClose={onClose} title={t("Count {place}", { place: location.name })} description={t("Type how many you find of each. Leave a part empty to skip it.")} size="lg">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        {!ready ? <Skeleton height={160} radius={8} /> : (
          <>
            {scanning ? (
              <Scanner hint={t("Each scan counts one. Type a number to change it.")} onPart={countScanned} onStop={() => setScanning(false)} />
            ) : (
              <Button icon="barcode" className={styles.scanStart} onClick={() => setScanning(true)}>{t("Scan to count")}</Button>
            )}
            {listed.length > 0 ? (
              <ul className={styles.countList} role="list">
                {listed.map((l) => (
                  <li key={l.service_id} className={scanned === l.service_id ? styles.scanned : undefined}>
                    <label htmlFor={`count-${l.service_id}`}>{l.name}</label>
                    <span className="input-group">
                      <DecimalInput id={`count-${l.service_id}`} className="input" inputMode="decimal" value={found[l.service_id] ?? ""} onChange={(e) => setFound({ ...found, [l.service_id]: decimal(e.target.value) })} placeholder="–" />
                      <span className="addon addon-right addon-unit">{l.unit}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">{t("Nothing's on {place} yet. Add each part you find.", { place: location.name })}</p>
            )}
            {extra.length > 0 || listed.length === 0 ? (
              <PartLines lines={extra.length ? extra : [blank()]} onChange={setExtra} parts={(parts.data ?? []).filter((p) => !listedIds.has(p.id))} scan={false} />
            ) : (
              <button type="button" className="link-btn" onClick={() => setExtra([blank()])}><Icon name="plus" size={14} /> {t("Add a part that's here")}</button>
            )}
          </>
        )}
        <Field label={t("Note")} optional><input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} /></Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="check" loading={save.isPending}>{t("Save count")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Parts onto a truck or the shop that didn't come on an order (bought at the counter, brought back
 * from a job), or off it for good (returned, damaged, lost).
 */
export function ChangeDialog({ location, kind, onClose }: { location: Pick<StockLocation, "id" | "name">; kind: "received" | "removed"; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const parts = useParts(session.company.id);
  const onHand = useOnHand(session.company.id, location.id);
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [note, setNote] = useState("");
  const here = useMemo(() => (onHand.data ?? []).filter((r) => r.quantity > 0).map((r) => r.service_id), [onHand.data]);
  const adding = kind === "received";

  const save = useMutation({
    meta: { inline: true, success: adding ? t("Parts added") : t("Parts taken off") },
    mutationFn: async () => {
      const picked = items(lines);
      if (!picked.length) throw new Error(t("Pick a part and say how many."));
      if (!adding && !note.trim()) throw new Error(t("Say why they came off, so the history explains it."));
      return unwrap(await supabase().rpc("change_stock", { p_location: location.id, p_kind: kind, p_items: picked, p_note: note.trim() || undefined }));
    },
    onSuccess: () => {
      refreshInventory(queryClient);
      onClose();
    },
  });

  return (
    <Dialog open onClose={onClose} title={adding ? t("Add parts to {place}", { place: location.name }) : t("Take parts off {place}", { place: location.name })} description={adding ? t("Parts that didn't come on an order: bought at the counter, or brought back from a job.") : t("Parts gone for good: returned to the supplier, damaged or lost. To use them on a job, log them on the visit.")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        {parts.isPending ? <Skeleton height="var(--control)" radius={8} /> : (
          <PartLines lines={lines} onChange={setLines} parts={parts.data ?? []} first={!adding ? { label: t("On {place}", { place: location.name }), ids: here } : undefined} have={!adding ? onHandAt(onHand.data, location.id) : undefined} where={location.name} />
        )}
        <Field label={adding ? t("Where they came from") : t("Why")} optional={adding}>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder={adding ? t("Bought at the supply house counter") : t("Returned to the supplier")} required={!adding} />
        </Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant={adding ? "primary" : "danger"} icon={adding ? "plus" : "minus"} loading={save.isPending}>{adding ? t("Add parts") : t("Take them off")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
