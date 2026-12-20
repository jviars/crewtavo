/**
 * The estimate's materials, priced at the business's own ABC Supply account (Apps → ABC Supply):
 * for each line, what goes into it from ABC's catalog, how many to order for this roof (whole
 * bundles, rolls and pieces) and what that comes to, with the labor and the rest beside it.
 *
 * Materials belong to the price list's services, so picking them once prices every roof after.
 * The estimate is priced again by itself whenever its lines, quantities or materials change
 * (useMaterialReprice), and keeps the prices it was priced with (quote_line_items.materials) until then.
 * On an estimate with options, the card shows the option being looked at and the shared lines.
 */
import { describePerUnit, orderQuantity, type PricedMaterial } from "@crewtavo/core/materials";
import { countsOn, lineTotal, optionLabels, toCents } from "@crewtavo/core/money";
import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { AnimatedNumber, MONEY } from "@/components/ui/AnimatedNumber";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { SaveStatus, useSaveStatus } from "@/components/ui/SaveStatus";
import { api } from "@/lib/api";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { formatMoney, formatMoneyCents, formatNumber, timeAgo } from "@/lib/format";
import { errorMessage } from "@/lib/errors";
import { can, hasRole, useSession } from "@/lib/session";
import { quantityUnit } from "@/lib/units";
import { materialNoteText, supplierUnitAmount, type ServiceMaterial } from "../materials/data";
import { HowMany, MaterialPicker } from "../materials/MaterialPicker";
import { useMaterialReprice, type PricedLine, type PricedQuote } from "./estimate/useMaterialReprice";
import { getLocale, t } from "@/lib/i18n";

/** A material on a line as shown: what to order, at the price the estimate has (or the last one). */
interface Row extends PricedMaterial { link: ServiceMaterial | null }

export function RoofMaterials({ quote, editable, live = editable, onChanged, optionId = null }: {
  quote: PricedQuote;
  editable: boolean;
  /**
   * Priced again by itself as it changes, at today's prices: until the homeowner has a firm price.
   * After that its materials keep the prices it was quoted at, and "Update prices" is the way to today's.
   */
  live?: boolean;
  onChanged: () => void;
  /** The option looked at, on an estimate with options: its lines and the shared ones show. */
  optionId?: string | null;
}) {
  const session = useSession();
  const canSetUp = hasRole(session, "admin") && can(session, "apps");
  const canEdit = editable && hasRole(session, "admin", "office", "estimator") && can(session, "settings");
  const lines = quote.lines.filter((l) => l.service_id && (l.option_id === null || l.option_id === optionId));
  // Prices the lines again by itself whenever they change, and onChanged refreshes the page (not
  // while − and + are still saving: the estimate's editor refreshes it once they have).
  const { supplier, connected, linksOf, serviceOf, refreshMaterials, price } = useMaterialReprice(quote, live, onChanged);

  const [picking, setPicking] = useState<PricedLine | null>(null);
  const [editing, setEditing] = useState<{ link: ServiceMaterial; unit: string } | null>(null);
  const remove = useMutation({
    meta: { success: (_: unknown, link: ServiceMaterial) => t("{name} taken out", { name: link.name }) },
    mutationFn: (link: ServiceMaterial) => api.delete(`/services/${link.service_id}/materials/${link.id}`),
    onSettled: refreshMaterials,
  });
  // Labor saves as it's left, and says so beside the field.
  const laborSave = useSaveStatus();
  const labor = useMutation({
    meta: { inline: true },
    mutationFn: ({ serviceId, value }: { serviceId: string; value: number }) => api.put(`/services/${serviceId}/labor`, { labor_cost: value }),
    onSettled: refreshMaterials,
  });

  if (supplier.isPending || !lines.length) return null;
  const anyPriced = lines.some((l) => l.materials);
  const anyLinks = lines.some((l) => linksOf(l.service_id).length);

  // Not connected and nothing priced yet: what ABC Supply would do here.
  if (!supplier.data && !anyPriced) {
    return (
      <div className="callout" role="note">
        <Icon name="truck" size={16} />
        <div className="grow">
          <div>{t("See exactly what this roof's materials cost.")}</div>
          {canSetUp
            ? t("Connect your ABC Supply account and every bundle, roll and piece is priced at your branch, at your prices.")
            : t("Connect your ABC Supply account and every bundle, roll and piece is priced at your branch, at your prices. An owner or admin can install ABC Supply in Apps.")}
        </div>
        {canSetUp && <Link className="btn btn-sm" to="/apps/abc_supply">{t("Set up ABC Supply")}</Link>}
      </div>
    );
  }

  // An estimate with options names its options Good, Better and Best, not its lines.
  const choices = optionId ? new Map<string, string>() : optionLabels(quote.lines, t);
  /** What's on a line: from its materials as they are now while it can change, or as it was priced once it can't (or the price is firm). */
  const rowsOf = (line: PricedLine): Row[] => {
    const priced = line.materials?.items ?? [];
    if (!live) return priced.map((item) => ({ ...item, link: null }));
    return linksOf(line.service_id).map((link) => {
      const quantity = orderQuantity(line.quantity, link.per_unit);
      const was = priced.find((p) => p.item_number === link.item_number && p.uom === link.uom);
      const unitPrice = was ? was.unit_price : link.unit_price !== null && Number(link.unit_price) > 0 ? Number(link.unit_price) : null;
      return {
        item_number: link.item_number,
        name: link.name,
        uom: link.uom,
        uom_name: link.uom_name,
        per_unit: Number(link.per_unit),
        length_ft: link.length_ft,
        quantity,
        unit_price: unitPrice,
        total: unitPrice === null ? null : lineTotal(quantity, unitPrice),
        note: unitPrice === null ? (was?.note ?? link.price_note ?? t("No price yet")) : null,
        link,
      };
    });
  };
  const counts = (l: PricedLine) => countsOn(l, optionId);
  const lineCost = (rows: Row[]) => rows.reduce((t, r) => t + toCents(r.total ?? 0), 0) / 100;
  const shown = lines.map((line) => ({ line, rows: rowsOf(line) }));
  const total = shown.reduce((t, s) => t + (counts(s.line) ? toCents(lineCost(s.rows)) : 0), 0) / 100;
  const unpriced = shown.some((s) => counts(s.line) && s.rows.some((r) => r.total === null && r.quantity > 0));
  const pricedAt = lines.map((l) => l.materials?.priced_at).filter((d): d is string => Boolean(d)).sort().at(-1);
  // Branch names already say ABC Supply ("ABC Supply - Lexington, KY").
  const branch = supplier.data ? (/abc/i.test(supplier.data.branch_name) ? supplier.data.branch_name : t("ABC Supply, {branch}", { branch: supplier.data.branch_name })) : null;
  const where = branch && supplier.data?.environment === "sandbox" ? t("{branch} (ABC's sandbox test prices)", { branch }) : branch;

  return (
    <section className="material-card" aria-labelledby="roof-materials">
      <div className="material-summary">
        <span className="grow">
          <strong id="roof-materials">{t("Materials for this roof")}</strong>
          <span className="muted small">
            {where ?? t("ABC Supply isn't connected, so these are the last prices")}
            {price.isPending ? t(" · getting today's prices…") : pricedAt ? t(" · priced {when}", { when: timeAgo(pricedAt) }) : ""}
            {editable && !live && anyPriced && !price.isPending ? t(" · kept at the prices it was quoted at") : ""}
            {editable && connected && anyLinks && !price.isPending && <> · <button type="button" className="link-btn small" onClick={() => price.mutate()}>{t("Update prices")}</button></>}
          </span>
        </span>
        <strong className="num material-total"><AnimatedNumber value={total} format={MONEY} />{unpriced ? "+" : ""}</strong>
      </div>
      {supplier.data?.status === "error" && (
        <span className="field-error" role="alert">
          {supplier.data.last_error ? translateError(getLocale(), supplier.data.last_error) : t("ABC Supply needs attention.")} {canSetUp && <Link to="/apps/abc_supply">{t("Open ABC Supply")}</Link>}
        </span>
      )}
      {price.error && <span className="field-error" role="alert">{errorMessage(price.error)}</span>}
      {!anyLinks && editable && (
        <span className="muted small">{t("Add what goes into each line from ABC's catalog: the shingles, underlayment and starter for the roof, the drip edge for the edges. You pick them once; every roof after is priced the same way.")}</span>
      )}

      <div className="material-lines">
        {shown.map(({ line, rows }) => {
          const service = serviceOf(line.service_id);
          const unit = service?.unit ?? line.unit;
          const choice = choices.get(line.id);
          const own = linksOf(line.service_id);
          return (
            <div key={line.id} className="material-line" data-optional={!counts(line) || undefined}>
              <div className="material-line-head">
                <strong className="grow">{line.name}{choice && <span className="tag material-choice">{choice}</span>}</strong>
                <span className="muted small nowrap">{formatNumber(Number(line.quantity), Number(line.quantity) < 100 ? 1 : 0)} {quantityUnit(line.unit, Number(line.quantity))}</span>
                <strong className="num">{rows.length ? formatMoney(lineCost(rows)) : null}</strong>
              </div>
              {rows.length > 0 && (
                <ul className="material-items">
                  {rows.map((row) => (
                    <li key={`${row.item_number}:${row.uom}:${row.link?.id ?? ""}`}>
                      <span className="grow">
                        <span>{row.name}</span>
                        <span className="muted small">{row.length_ft ? t("{number} · {length} ft · {perUnit}", { number: row.item_number, length: formatNumber(row.length_ft, 2), perUnit: describePerUnit(row.per_unit, row.uom_name ?? row.uom, unit, t) }) : t("{number} · {perUnit}", { number: row.item_number, perUnit: describePerUnit(row.per_unit, row.uom_name ?? row.uom, unit, t) })}</span>
                      </span>
                      <span className="num nowrap small">
                        {t("{count} {unit} ×", { count: formatNumber(row.quantity), unit: supplierUnitAmount(row.uom_name ?? row.uom, row.quantity) })} {row.unit_price === null ? <span className="muted" title={materialNoteText(row.note) ?? undefined}>{t("call for price")}</span> : formatMoneyCents(row.unit_price)}
                      </span>
                      <strong className="num">{row.total === null ? null : formatMoney(row.total)}</strong>
                      {canEdit && row.link && (
                        <span className="material-actions">
                          <button type="button" className="icon-btn" aria-label={t("Change how many {name} per {unit}", { name: row.name, unit })} onClick={() => setEditing({ link: row.link!, unit })}><Icon name="edit" size={14} /></button>
                          <button type="button" className="icon-btn" aria-label={t("Take {name} out of {line}", { name: row.name, line: line.name })} disabled={remove.isPending} onClick={() => remove.mutate(row.link!)}><Icon name="x" size={14} /></button>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {canEdit && connected && service && (
                <div className="row wrap material-line-foot">
                  <button type="button" className="link-btn small" onClick={() => setPicking(line)}><Icon name="plus" size={14} /> {own.length ? t("Add another material") : t("Add materials from ABC")}</button>
                  {own.length > 0 && (
                    <span className="row small" style={{ gap: 8 }}>
                      <span className="muted">{t("Labor and the rest")}</span>
                      <MoneyInput value={Number(service.labor_cost ?? 0)} width={110} label={t("Labor and the rest per {unit} for {line}", { unit, line: line.name })} onSave={(value) => void laborSave.track(labor.mutateAsync({ serviceId: service.id, value }))} />
                      <span className="muted">{t("per {unit}", { unit })}</span>
                      <SaveStatus status={laborSave.status} />
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {unpriced && <span className="muted small">{t("The branch hasn't priced everything yet (\"call for price\"), so the materials total is at least this much. Call the branch, or pick another item.")}</span>}

      {picking && serviceOf(picking.service_id) && (
        <MaterialPicker
          service={{ id: picking.service_id!, name: serviceOf(picking.service_id)!.name, unit: serviceOf(picking.service_id)!.unit }}
          lineQuantity={Number(picking.quantity)}
          onClose={() => setPicking(null)}
          onAdded={refreshMaterials}
        />
      )}
      {editing && <PerUnitDialog link={editing.link} unit={editing.unit} onClose={() => setEditing(null)} onSaved={refreshMaterials} />}
    </section>
  );
}

/** How many of a material go into a unit, changed. */
function PerUnitDialog({ link, unit, onClose, onSaved }: { link: ServiceMaterial; unit: string; onClose: () => void; onSaved: () => void }) {
  const [perUnit, setPerUnit] = useState(Number(link.per_unit));
  const save = useMutation({
    meta: { inline: true, success: t("{name} changed", { name: link.name }) },
    mutationFn: () => api.patch(`/services/${link.service_id}/materials/${link.id}`, { per_unit: perUnit }),
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={link.name} description={t("{number} · how many go into each {unit}", { number: link.item_number, unit })}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (perUnit > 0) save.mutate(); }}>
        <HowMany perUnit={perUnit} onChange={setPerUnit} uom={{ code: link.uom, name: link.uom_name ?? link.uom }} serviceUnit={unit} />
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{t("Save")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
