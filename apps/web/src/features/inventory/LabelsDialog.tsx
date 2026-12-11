/**
 * Print labels (Inventory): part labels, with a QR code, the part's name and its code, for the
 * parts kept in stock, at one place or every one; and shelf labels, with a QR code and the place's
 * name, for trucks and shelves. Scanning a label with Crewtavo (or the phone's own camera) finds the
 * part or opens the place (scan.ts). The PDF is made on this device (labels.ts), for sheets of
 * address labels, and a sheet partly used before can be started further along.
 */
import { businessCountry } from "@crewtavo/core/countries";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { useSession } from "@/lib/session";
import { stockLines, useLocations, useOnHand, useParts, useTargets, type Part, type StockLocation } from "./inventoryData";
import { labelsPdf, paperFor, perSheet, type Label, type Paper } from "./labels";
import { partLink, placeLink } from "./scan";
import { t } from "@/lib/i18n";

type Kind = "parts" | "places";

export function LabelsDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const locations = useLocations(session.company.id);
  const onHand = useOnHand(session.company.id);
  const targets = useTargets(session.company.id);
  const parts = useParts(session.company.id);
  const [kind, setKind] = useState<Kind>("parts");
  // "stocked", "all", or a place's id.
  const [which, setWhich] = useState("stocked");
  const [paper, setPaper] = useState<Paper>(() => paperFor(businessCountry(session.company)));
  const [start, setStart] = useState("1");
  const [error, setError] = useState<unknown>(null);

  const ready = locations.data && onHand.data && targets.data && parts.data;
  const places = (locations.data ?? []).filter((l) => l.active);

  const chosenParts = (): Part[] => {
    if (!ready) return [];
    const byId = new Map(parts.data!.map((p) => [p.id, p]));
    // The price list as it's offered: a hidden part gets a label only where some of it is in stock.
    if (which === "all") return parts.data!.filter((p) => p.active);
    if (which === "stocked") {
      const ids = new Set([...onHand.data!.filter((r) => r.quantity !== 0).map((r) => r.service_id), ...targets.data!.map((t) => t.service_id)]);
      return parts.data!.filter((p) => ids.has(p.id));
    }
    return stockLines(which, onHand.data!, targets.data!, parts.data!).flatMap((l) => byId.get(l.service_id) ?? []);
  };
  const partLabel = (p: Part): Label => ({ qr: partLink(window.location.origin, p.id), title: p.name, lines: [p.barcode, p.category].filter((x): x is string => Boolean(x?.trim())) });
  const placeLabel = (l: StockLocation): Label => ({
    qr: placeLink(window.location.origin, l.id),
    title: l.name,
    lines: [l.equipment ? (l.equipment.crew?.name ?? t("Truck")) : (l.notes ?? ""), t("Scan to see what's here")].filter((x) => x.trim()),
  });
  const labels = kind === "parts" ? chosenParts().map(partLabel) : places.map(placeLabel);
  const skip = Math.max(0, Math.min(perSheet(paper), Number(start) || 1) - 1);
  const sheets = Math.ceil((labels.length + skip) / perSheet(paper));

  const make = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!labels.length) return setError(new Error(kind === "parts" ? t("No parts to print labels for. Pick other parts.") : t("Add a truck or place first.")));
    const pdf = labelsPdf(labels, paper, skip);
    const url = URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = kind === "parts" ? t("Part labels.pdf") : t("Shelf labels.pdf");
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
    <Dialog open onClose={onClose} title={t("Print labels")} description={t("QR code labels for sheets of address labels. Scan one in Inventory, or with the phone's camera, to find the part or open the place.")}>
      <form onSubmit={make}>
        <div className="field">
          <span id="labels-kind">{t("Labels for")}</span>
          <div className="segmented" role="group" aria-labelledby="labels-kind">
            <button type="button" aria-pressed={kind === "parts"} onClick={() => setKind("parts")}><Icon name="package" size={14} />{t("Parts")}</button>
            <button type="button" aria-pressed={kind === "places"} onClick={() => setKind("places")}><Icon name="truck" size={14} />{t("Trucks and shelves")}</button>
          </div>
        </div>
        {!ready ? <Skeleton height="var(--control)" radius={8} /> : kind === "parts" ? (
          <Field label={t("Which parts")} hint={which === "all" ? t("Everything on the price list, services too.") : undefined}>
            <Select className="select" value={which} onChange={(e) => setWhich(e.target.value)}>
              <option value="stocked">{t("Kept in stock anywhere")}</option>
              {places.map((l) => <option key={l.id} value={l.id}>{t("On {place}", { place: l.name })}</option>)}
              <option value="all">{t("Every item on the price list")}</option>
            </Select>
          </Field>
        ) : (
          <p className="muted small">{t("One for each truck and place: {places}.", { places: places.map((l) => l.name).join(", ") || t("none yet") })}</p>
        )}
        <div className="form-grid">
          <Field label={t("Label sheets")}>
            <Select className="select" value={paper} onChange={(e) => setPaper(e.target.value as Paper)}>
              <option value="letter">{t("Letter, 30 a sheet (Avery 5160)")}</option>
              <option value="a4">{t("A4, 21 a sheet (Avery L7160)")}</option>
            </Select>
          </Field>
          <Field label={t("Start at label")} hint={t("On a sheet you've used some of.")}>
            <input className="input" type="number" inputMode="numeric" min={1} max={perSheet(paper)} value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
        </div>
        <FormError error={error} />
        <div className="form-actions">
          <span className="muted small">{t.plural(labels.length, { one: "{count} label", other: "{count} labels" })}{labels.length ? `, ${t.plural(sheets, { one: "{count} sheet", other: "{count} sheets" })}` : ""}</span>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="printer" disabled={!ready}>{t("Make the PDF")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
