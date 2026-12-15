/**
 * The measured roof, short: the picture, and beside it hairline rows of its squares and pitch, the
 * roof area, what to order with waste, the steep part, and each edge with its color from the map. A
 * roof typed in from a report (RoofReport.tsx) says so in place of the word "Measured" and has no
 * picture. The step's heading has the way back: "Measure again", or "Change the numbers".
 */
import { edgeLengths, ROOF_EDGES, type RoofEdge } from "@crewtavo/core/geo";
import { isReportRoof, ROOF_EDGE_COLORS, savedRoofingQuantities, STEEP_RISE } from "@crewtavo/core/roofing";
import type { CSSProperties } from "react";
import { Icon } from "@/components/ui/Icon";
import { formatNumber } from "@/lib/format";
import { localizedMeasurementTitle } from "../../measure/measurementTitle";
import { sectionsOf, type TakeoffRow } from "../../paving/data";
import { pitchIsFlat, pitchWords } from "./page";
import styles from "./flow.module.css";
import { msg, T, t } from "@/lib/i18n";

const EDGE_NAMES: Record<RoofEdge, string> = { eave: msg("Eaves"), rake: msg("Rakes"), ridge: msg("Ridges"), hip: msg("Hips"), valley: msg("Valleys") };

export function RoofCard({ takeoff, picture }: { takeoff: TakeoffRow; picture?: string }) {
  const fromReport = isReportRoof(takeoff);
  const sections = sectionsOf(takeoff);
  const edges = edgeLengths({ sections });
  const values = savedRoofingQuantities(sections, takeoff.roof_pitch, Number(takeoff.waste_pct));
  const pitched = takeoff.roofing_squares != null && values.roof_squares != null;
  const pitch = pitchWords(takeoff);
  const flat = pitchIsFlat(takeoff);
  const marked = ROOF_EDGES.filter((e) => edges[e] > 0);
  const steep = values.steep_squares ?? 0;

  return (
    <div className={styles.roof} data-picture={picture ? "" : undefined}>
      {picture && (
        <a href={picture} target="_blank" rel="noreferrer" className={styles.roofPicture} aria-label={t("Open the roof report picture")}>
          <img src={picture} alt={t("The roof drawn on the aerial photo, {title}", { title: localizedMeasurementTitle(takeoff.title) })} />
        </a>
      )}
      <div className={styles.roofInfo}>
        {pitched ? (
          <dl className={styles.quantities} aria-label={t("The measured roof")}>
            <div>
              <dt>{fromReport ? t("From a report") : t("Measured")}</dt>
              <dd>
                {pitch
                  ? flat
                    ? t("{squares} squares, flat", { squares: formatNumber(values.roof_squares!, 1) })
                    : t("{squares} squares at {pitch}", { squares: formatNumber(values.roof_squares!, 1), pitch })
                  : t("{squares} squares", { squares: formatNumber(values.roof_squares!, 1) })}
              </dd>
            </div>
            <div>
              <dt>{t("Roof area")}</dt>
              <dd>{t("{amount} sq ft", { amount: formatNumber(values.roof_sqft ?? 0) })}</dd>
            </div>
            <div>
              <dt>{t("To order")}</dt>
              <dd>
                <T text="{squares} squares <quiet>with {waste}% waste</quiet>" squares={formatNumber(values.squares ?? 0, 1)} waste={formatNumber(Number(takeoff.waste_pct))} quiet={(inner) => <span className={styles.quiet}>{inner}</span>} />
              </dd>
            </div>
            {steep > 0 && (
              <div>
                <dt>{t("Steep ({rise}/12 and up)", { rise: STEEP_RISE })}</dt>
                <dd>{t("{amount} squares", { amount: formatNumber(steep, 1) })}</dd>
              </div>
            )}
            {marked.map((e) => (
              <div key={e} style={{ "--edge": ROOF_EDGE_COLORS[e] } as CSSProperties}>
                <dt><i className={styles.edge} aria-hidden="true" />{t(EDGE_NAMES[e])}</dt>
                <dd>{t("{amount} ft", { amount: formatNumber(edges[e]) })}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <div className="callout callout-warning" role="note">
            <Icon name="alert" size={16} />
            <div className="grow">
              <div>{t("Measured from above: {amount} sq ft", { amount: formatNumber(Number(takeoff.total_area_sqft)) })}</div>
              {t("The roof has no pitch yet, so it can't be priced by the square. Set its pitch on the map (flat counts).")}
            </div>
          </div>
        )}
        {pitched && !marked.length && (
          <p className={styles.roofNote}>
            {fromReport
              ? t("No edges entered. Add the report's eaves, rakes, ridges, hips and valleys to price drip edge, ridge cap and flashing.")
              : t("No edges marked. Mark the eaves, rakes, ridges, hips and valleys on the map to price drip edge, ridge cap and flashing.")}
          </p>
        )}
        {!picture && <p className={styles.roofNote}>{fromReport ? t("Entered from a report, so there's no picture of it on the map.") : t("No picture yet. Save the roof on the map to make the report.")}</p>}
      </div>
    </div>
  );
}
