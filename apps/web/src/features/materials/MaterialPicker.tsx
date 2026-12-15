/**
 * Adding a material to a service, from the supplier's catalog: search, pick the item, then say how
 * many go into one unit of the service ("3 bundles per square", "1 roll per 10 squares"). The guess
 * comes from how ABC describes the item, and the dialog shows what this estimate would order.
 */
import { describePerUnit, orderQuantity, suggestPerUnit } from "@crewtavo/core/materials";
import { lineTotal } from "@crewtavo/core/money";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { api } from "@/lib/api";
import { formatMoney, formatMoneyCents, formatNumber } from "@/lib/format";
import { useSession } from "@/lib/session";
import { AbcPicture } from "./AbcPicture";
import { materialNoteText, searchFor, supplierUnitAmount, supplierUnitLabel, supplierUnitName, type CatalogItem, type CatalogUom } from "./data";
import { MaterialSearch } from "./MaterialSearch";
import { Select } from "@/components/ui/Select";
import { t } from "@/lib/i18n";

export interface PickerService { id: string; name: string; unit: string }

export function MaterialPicker({ service, lineQuantity, onClose, onAdded }: { service: PickerService; lineQuantity: number | null; onClose: () => void; onAdded: () => void }) {
  const [item, setItem] = useState<CatalogItem | null>(null);
  return (
    <Dialog open onClose={onClose} size="lg" title={t("Materials for {name}", { name: service.name })} description={item ? t("Check how many it takes, then add it.") : t("Pick what goes into it from ABC Supply's catalog, at your prices at your branch.")}>
      {item ? (
        <AddMaterial service={service} item={item} lineQuantity={lineQuantity} onBack={() => setItem(null)} onAdded={() => { onAdded(); onClose(); }} />
      ) : (
        <div className="dialog-body stack">
          <MaterialSearch initial={searchFor(service.name)} onPick={setItem} autoFocus />
        </div>
      )}
    </Dialog>
  );
}

export function AddMaterial({ service, item, lineQuantity, onBack, onAdded }: { service: PickerService; item: CatalogItem; lineQuantity: number | null; onBack: () => void; onAdded: () => void }) {
  const { company } = useSession();
  const [uom, setUom] = useState(item.uom);
  const [length, setLength] = useState<number | null>(null);
  const units = item.uoms.length ? item.uoms : [{ code: item.uom, name: item.uom, role: null }];
  const unit = units.find((u) => u.code === uom) ?? units[0]!;
  const [perUnit, setPerUnit] = useState(() => suggestPerUnit(`${item.name} ${item.family ?? ""}`, uom, service.unit).per_unit);
  // The item again for another unit or length: its lengths, and its price that way.
  const detail = useQuery({
    queryKey: ["material-item", company.id, item.item_number, uom, length],
    enabled: item.dimensional || uom !== item.uom,
    queryFn: () => api.get<{ item: CatalogItem & { lengths: number[] }; length_ft: number | null; unit_price: number | null; note: string | null }>(`/materials/items/${encodeURIComponent(item.item_number)}?${new URLSearchParams({ uom, ...(length ? { length_ft: String(length) } : {}) })}`),
  });
  const lengths = detail.data?.item.lengths ?? [];
  const chosenLength = item.dimensional ? (length ?? detail.data?.length_ft ?? null) : null;
  const price = item.dimensional || uom !== item.uom ? (detail.data?.unit_price ?? null) : item.unit_price;
  const note = item.dimensional || uom !== item.uom ? detail.data?.note : item.note;

  const add = useMutation({
    meta: { inline: true, success: t("{name} added to {service}", { name: item.name, service: service.name }) },
    mutationFn: () => api.post(`/services/${service.id}/materials`, { item_number: item.item_number, uom, per_unit: perUnit, length_ft: chosenLength }),
    onSuccess: onAdded,
  });
  const order = lineQuantity !== null ? orderQuantity(lineQuantity, perUnit) : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (perUnit > 0 && !(item.dimensional && !chosenLength)) add.mutate();
  };
  return (
    <form onSubmit={submit}>
      <div className="material-picked">
        <AbcPicture item={item} />
        <span className="grow">
          <strong>{item.name}</strong>
          <span className="muted">{[item.item_number, item.color, price !== null ? t("{price} / {unit}", { price: formatMoneyCents(price), unit: supplierUnitName(unit.name) }) : (materialNoteText(note) ?? (detail.isPending ? t("Getting the price…") : null))].filter(Boolean).join(" · ")}</span>
        </span>
      </div>
      <div className="row wrap" style={{ gap: 12, alignItems: "flex-end" }}>
        {units.length > 1 && (
          <Field label={t("Priced by the")}>
            <Select className="select" value={uom} onChange={(e) => { setUom(e.target.value); setPerUnit(suggestPerUnit(`${item.name} ${item.family ?? ""}`, e.target.value, service.unit).per_unit); }}>
              {units.map((u) => <option key={u.code} value={u.code}>{u.role === "stocking" ? t("{unit} (how it's ordered)", { unit: supplierUnitLabel(u.name) }) : supplierUnitLabel(u.name)}</option>)}
            </Select>
          </Field>
        )}
        {item.dimensional && (
          <Field label={t("Length")}>
            <Select className="select" required value={chosenLength ?? ""} onChange={(e) => setLength(Number(e.target.value) || null)} disabled={!lengths.length}>
              {!lengths.length && <option value="">{detail.isPending ? t("Loading lengths…") : t("No lengths listed")}</option>}
              {lengths.map((l) => <option key={l} value={l}>{t("{amount} ft", { amount: formatNumber(l, 2) })}</option>)}
            </Select>
          </Field>
        )}
      </div>
      <HowMany perUnit={perUnit} onChange={setPerUnit} uom={unit} serviceUnit={service.unit} />
      {order !== null && order > 0 && (
        <div className="callout" role="status">
          <Icon name="calculator" size={16} />
          <span className="grow">
            <span style={{ fontWeight: 400 }}>{t("For this estimate:")} <strong>{`${formatNumber(order)} ${supplierUnitAmount(unit.name, order)}`}</strong>
            {price !== null ? <> × {formatMoneyCents(price)} = <strong className="tabular">{formatMoney(lineTotal(order, price))}</strong></> : null}</span>
            <span className="muted small" style={{ display: "block" }}>{t("{quantity} {unit} × {perUnit}, rounded up to whole ones.", { quantity: formatNumber(lineQuantity!, 1), unit: service.unit, perUnit: describePerUnit(perUnit, unit.name, service.unit, t) })}</span>
          </span>
        </div>
      )}
      <FormError error={add.error} />
      <div className="form-actions">
        <FormChecks />
        <Button onClick={onBack}>{t("Back")}</Button>
        <Button type="submit" variant="primary" icon="plus" loading={add.isPending}>{t("Add to {service}", { service: service.name })}</Button>
      </div>
    </form>
  );
}

/** A number above 0, as typed: "3", "0.5", ".25". The field says so under it when it isn't. */
const ABOVE_ZERO = String.raw`0*[1-9]\d*(\.\d*)?|0*\.\d*[1-9]\d*`;

/**
 * How many of an item go into one unit of a service: "3 bundles per square", or for something that
 * covers more than a unit, "1 roll covers 10 squares". Either way it's kept as how many per unit.
 */
export function HowMany({ perUnit, onChange, uom, serviceUnit }: { perUnit: number; onChange: (perUnit: number) => void; uom: CatalogUom | { code: string; name: string }; serviceUnit: string }) {
  const [covers, setCovers] = useState(perUnit > 0 && perUnit < 1);
  const [draft, setDraft] = useState(() => String(round(covers ? 1 / perUnit : perUnit)));
  const name = supplierUnitName(uom.name);
  const names = supplierUnitAmount(uom.name, 2);
  const set = (text: string, coverMode = covers) => {
    setDraft(text);
    const n = Number(text);
    onChange(n > 0 ? (coverMode ? 1 / n : n) : 0);
  };
  const switchMode = (next: boolean) => {
    setCovers(next);
    const n = Number(draft);
    if (n > 0) set(String(round(1 / n)), next);
  };
  return (
    <Field className="material-howmany" label={t("How many?")} requiredMessage={t("Type how many.")} hint={perUnit > 0 ? t("Kept as {perUnit}.", { perUnit: describePerUnit(perUnit, uom.name, serviceUnit, t) }) : t("Type how many.")}>
      <div className="row wrap" style={{ gap: 8 }}>
        <div className="segmented" role="group" aria-label={t("How to say it")}>
          <button type="button" aria-pressed={!covers} onClick={() => switchMode(false)}>{t("Per {unit}", { unit: serviceUnit })}</button>
          <button type="button" aria-pressed={covers} onClick={() => switchMode(true)}>{t("One covers")}</button>
        </div>
        {covers ? (
          <span className="row" style={{ gap: 8 }}>
            {t("One {name} covers", { name })}
            <input className="input" style={{ width: 90 }} inputMode="decimal" required pattern={ABOVE_ZERO} title={t("Enter a number above 0.")} value={draft} onChange={(e) => set(e.target.value.replace(/[^0-9.]/g, ""))} aria-label={t("How many {unit} one {name} covers", { unit: serviceUnit, name })} />
            {serviceUnit}
          </span>
        ) : (
          <span className="row" style={{ gap: 8 }}>
            <input className="input" style={{ width: 90 }} inputMode="decimal" required pattern={ABOVE_ZERO} title={t("Enter a number above 0.")} value={draft} onChange={(e) => set(e.target.value.replace(/[^0-9.]/g, ""))} aria-label={t("How many {name}s per {unit}", { name: t.locale === "en" ? name : names, unit: serviceUnit })} />
            {t("{name}s per {unit}", { name: t.locale === "en" ? name : names, unit: serviceUnit })}
          </span>
        )}
      </div>
    </Field>
  );
}

const round = (n: number) => Math.round(n * 1000) / 1000;
