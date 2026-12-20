/**
 * Measuring a roof, step by step, in the Measure panel for roofers and roofing projects. On top, the
 * roofing squares with the edges' totals under them; then the steps: outline the roof (from the
 * building's outline, or drawn), set its pitch (each section's on its own row), mark its edges by
 * drawing them as eaves, rakes, ridges, hips or valleys (also from the tool dock), then the waste,
 * and save and go price it.
 */
import { ROOF_EDGES, type RoofEdge } from "@crewtavo/core/geo";
import { ROOF_EDGE_COLORS, suggestedWaste } from "@crewtavo/core/roofing";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Icon } from "@/components/ui/Icon";
import { formatNumber } from "@/lib/format";
import { msg, t } from "@/lib/i18n";

export const EDGE_HINTS: Record<RoofEdge, string> = {
  eave: msg("the bottom edges, where the gutters go", "roof-edge-hint"),
  rake: msg("the sloped ends of a gable", "roof-edge-hint"),
  ridge: msg("the level peaks at the top", "roof-edge-hint"),
  hip: msg("the sloped corners where two slopes meet going up", "roof-edge-hint"),
  valley: msg("where two slopes meet going down", "roof-edge-hint"),
};
const EDGE_NAMES: Record<RoofEdge, string> = { eave: msg("Eaves", "measure"), rake: msg("Rakes", "measure"), ridge: msg("Ridges", "measure"), hip: msg("Hips", "measure"), valley: msg("Valleys", "measure") };
const EDGE_NAMES_IN_SENTENCE: Record<RoofEdge, string> = { eave: msg("eaves", "measure-in-sentence"), rake: msg("rakes", "measure-in-sentence"), ridge: msg("ridges", "measure-in-sentence"), hip: msg("hips", "measure-in-sentence"), valley: msg("valleys", "measure-in-sentence") };

export interface RoofSection { id: string; label: string; pitch: string; squares: number | null }

export function RoofSteps({
  sections, planArea, roofArea, pitch, pitchInSentence, squares, waste, edges, activeEdge, outlining, ready, finish, onOutline, onDraw, onPitch, onSectionPitch, onEdge, onWaste,
}: {
  /** Each roof section drawn, at its pitch ("6/12", "Flat", or blank before it's set). */
  sections: RoofSection[];
  /** Square feet seen from above, and of roof once the pitch stretches them. */
  planArea: number;
  roofArea: number | null;
  /** "6/12", "Flat" or "Mixed pitches", or blank before it's set. */
  pitch: string;
  /** The same pitch as it reads mid-sentence ("6/12", "flat", "mixed pitches"). */
  pitchInSentence: string;
  squares: number | null;
  waste: string;
  edges: Record<RoofEdge, number>;
  activeEdge: RoofEdge | null;
  outlining: boolean;
  ready: boolean;
  /** The last step's button: save, or on to the estimate. */
  finish: ReactNode;
  onOutline: () => void;
  onDraw: () => void;
  onPitch: () => void;
  onSectionPitch: (id: string) => void;
  onEdge: (edge: RoofEdge | null) => void;
  onWaste: (waste: string) => void;
}) {
  const areas = sections.length;
  const marked = ROOF_EDGES.some((e) => edges[e] > 0);
  const suggested = suggestedWaste(edges);
  // The step it's at shows its number in ink; done ones a green check; the rest stay quiet.
  const done = [areas > 0, Boolean(pitch), marked, false];
  const at = done.indexOf(false);
  const step = (i: number) => ({ "data-state": done[i] ? "done" : at === i ? "current" : undefined, "aria-current": at === i ? ("step" as const) : undefined });
  return (
    <>
      <section className="roof-hero" aria-label={t("Roof totals")}>
        <span className="measure-fig-label">{t("Squares, with {waste}% waste", { waste: waste || 0 })}</span>
        <span className="roof-hero-value num">{squares !== null ? formatNumber(squares, 1) : "—"}</span>
        <span className="measure-fig-note num">
          {areas === 0
            ? t("Outline the roof to start.")
            : roofArea !== null
              ? pitch
                ? t("{roofArea} sq ft of roof · {planArea} sq ft from above · {pitch}", { roofArea: formatNumber(roofArea), planArea: formatNumber(planArea), pitch: pitchInSentence })
                : t("{roofArea} sq ft of roof · {planArea} sq ft from above", { roofArea: formatNumber(roofArea), planArea: formatNumber(planArea) })
              : t("{planArea} sq ft from above. Set the pitch for the squares.", { planArea: formatNumber(planArea) })}
        </span>
        {marked && (
          <div className="measure-sum roof-hero-edges">
            <Fig label={t("Drip edge")} value={edges.eave + edges.rake} />
            <Fig label={t("Ridge cap")} value={edges.ridge + edges.hip} />
            <Fig label={t(EDGE_NAMES.valley)} value={edges.valley} />
          </div>
        )}
      </section>
      <ol className="roof-step-list" aria-label={t("Steps")}>
        <li {...step(0)}>
          <Dot n={1} done={done[0]} current={at === 0} />
          <div className="roof-step-body">
            <div className="roof-step-head">
              <strong>{t("Outline the roof")}</strong>
              {areas > 0 && <button type="button" className="link-btn small" disabled={!ready || outlining} onClick={onOutline}>{outlining ? t("Outlining…") : t("Outline the building")}</button>}
            </div>
            <span className="roof-step-note">{areas > 0 ? t.plural(areas, { one: "{count} section · {planArea} sq ft from above. Drag the corners out to the drip edge.", other: "{count} sections · {planArea} sq ft from above. Drag the corners out to the drip edge." }, { count: areas, planArea: formatNumber(planArea) }) : t("Start from the building's outline, then drag its corners out to the eaves. Draw porches or dormers at another pitch as their own areas.")}</span>
            {areas === 0 && (
              <div className="roof-step-actions">
                <Button size="sm" icon="home" loading={outlining} disabled={!ready || outlining} onClick={onOutline}>{t("Outline the building")}</Button>
                <Button size="sm" variant="ghost" icon="area" disabled={!ready} onClick={onDraw}>{t("Draw it")}</Button>
              </div>
            )}
          </div>
        </li>
        <li {...step(1)}>
          <Dot n={2} done={done[1]} current={at === 1} />
          <div className="roof-step-body">
            <div className="roof-step-head">
              <strong>{t("Set the pitch")}</strong>
              {areas > 0 && <button type="button" className="link-btn small" onClick={onPitch}>{pitch ? t("Change") : t("Set the pitch")}</button>}
            </div>
            {areas > 1 && pitch ? (
              <div className="roof-sections">
                {sections.map((s) => (
                  <button key={s.id} type="button" className="roof-section" onClick={() => onSectionPitch(s.id)} aria-label={t("Pitch for {name}: {pitch}. Change it", { name: s.label, pitch: s.pitch || t("not set") })}>
                    <span className="grow">{s.label}</span>
                    <strong className="num">{s.pitch || t("Not set")}</strong>
                    <span className="roof-section-squares num">{s.squares !== null ? t("{amount} sq", { amount: formatNumber(s.squares, 1) }) : ""}</span>
                  </button>
                ))}
              </div>
            ) : (
              <span className="roof-step-note">{pitch ? t("{pitch}. A porch or dormer at another pitch can have its own: pick it on the map.", { pitch }) : t("Pick it, read it free from lidar where the US has flown it, or measure it with a phone.")}</span>
            )}
          </div>
        </li>
        <li {...step(2)}>
          <Dot n={3} done={done[2]} current={at === 2} />
          <div className="roof-step-body">
            <strong>{t("Mark the edges")}</strong>
            <span className="roof-step-note">{activeEdge ? t("Draw along {hint}. Double-click, or press Finish, to end each one.", { hint: t(EDGE_HINTS[activeEdge]) }) : t("Pick one, then draw along each of those edges. Rakes, hips and valleys are stretched by the pitch.")}</span>
            <div className="roof-edges" role="group" aria-label={t("Draw roof edges")}>
              {ROOF_EDGES.map((e) => (
                <button key={e} type="button" className="roof-edge" aria-pressed={activeEdge === e} disabled={!ready} onClick={() => onEdge(activeEdge === e ? null : e)} title={t("Draw {edges}: {hint}", { edges: t(EDGE_NAMES_IN_SENTENCE[e]), hint: t(EDGE_HINTS[e]) })}>
                  <span className="paving-swatch" data-geometry="line" style={{ "--swatch": ROOF_EDGE_COLORS[e] } as React.CSSProperties} aria-hidden="true" />
                  <span className="grow">{activeEdge === e ? t("{name} · drawing", { name: t(EDGE_NAMES[e]) }) : t(EDGE_NAMES[e])}</span>
                  <span className="num roof-edge-length">{edges[e] > 0 ? t("{amount} ft", { amount: formatNumber(edges[e]) }) : t("None", { context: "roof-edge-total" })}</span>
                </button>
              ))}
            </div>
          </div>
        </li>
        <li {...step(3)}>
          <Dot n={4} done={false} current={at === 3} />
          <div className="roof-step-body">
            <strong>{t("Waste and save")}</strong>
            <div className="roof-waste">
              <label>
                <span>{t("Waste")}</span>
                <DecimalInput className="input input-sm" inputMode="decimal" value={waste} onChange={(e) => onWaste(e.target.value.replace(/[^0-9.]/g, ""))} aria-label={t("Waste %")} />
                <span>%</span>
              </label>
              {Number(waste || 0) !== suggested && (
                <button type="button" className="link-btn small" onClick={() => onWaste(String(suggested))}>{suggested > 10 ? t("Use {waste}% (hips or valleys)", { waste: suggested }) : t("Use {waste}%", { waste: suggested })}</button>
              )}
              <span className="roof-waste-finish">{finish}</span>
            </div>
          </div>
        </li>
      </ol>
    </>
  );
}

function Fig({ label, value }: { label: string; value: number }) {
  return (
    <div className="measure-fig">
      <span className="measure-fig-label">{label}</span>
      <span className="measure-fig-value measure-fig-small">{formatNumber(value)}<small>{t("ft")}</small></span>
    </div>
  );
}

function Dot({ n, done, current }: { n: number; done: boolean; current: boolean }) {
  return <span className="roof-step-dot" data-done={done || undefined} data-current={(current && !done) || undefined} aria-hidden="true">{done ? <Icon name="check" size={12} bold /> : n}</span>;
}
