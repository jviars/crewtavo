/**
 * "From lidar": the pitch of each drawn roof section from free USGS lidar (lidar.ts does the work).
 * It starts as soon as it opens, says which survey and year it used, and offers each section's pitch
 * on its own or all of them at once.
 */
import type { RoofOutline } from "@crewtavo/core/roofPlanes";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { formatNumber } from "@/lib/format";
import { LIDAR_CREDIT, LidarError, roofFromLidar, type LidarResult, type LidarStep } from "./lidar";
import { pitchLabel, RoofGlyph, riseOf } from "./RoofPitch";
import { msg, t } from "@/lib/i18n";

export interface NamedRoof extends RoofOutline {
  name: string;
}

const COMPASS = [msg("north", "compass"), msg("north-east", "compass"), msg("east", "compass"), msg("south-east", "compass"), msg("south", "compass"), msg("south-west", "compass"), msg("west", "compass"), msg("north-west", "compass")];
const facingWord = (degrees: number) => COMPASS[Math.round(degrees / 45) % 8];
/** Under this many roof points per square meter, small parts of the roof get only a handful. */
const SPARSE = 2;

export function LidarPitch({
  roofs, onUse, onUseSection, onClose,
}: {
  roofs: NamedRoof[];
  /** The whole roof's pitch (the biggest section's). */
  onUse: (pitch: string) => void;
  /** One section's own pitch; with more than one section drawn. */
  onUseSection?: (id: string, pitch: string) => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<{ step: LidarStep; detail?: string }>({ step: "survey" });
  const [result, setResult] = useState<LidarResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(roofs.map((r) => r.ring));

  useEffect(() => {
    const abort = new AbortController();
    setResult(null);
    setError(null);
    roofFromLidar(roofs, (s, detail) => !abort.signal.aborted && setStep({ step: s, detail }), abort.signal)
      .then((r) => !abort.signal.aborted && setResult(r))
      .catch((e) => {
        if (abort.signal.aborted) return;
        if (!(e instanceof LidarError)) console.error("Lidar pitch failed", e);
        setError(e instanceof LidarError ? e.message : t("Couldn't read the lidar here. Check your connection and try again."));
      });
    return () => abort.abort();
    // The outlines, not the array they came in, decide when to look again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const reading = result?.reading;
  const name = (id: string) => roofs.find((r) => r.id === id)?.name ?? t("Roof");
  // The biggest section with a pitch sets the roof's; others that differ get their own.
  const found = (reading?.sections ?? []).filter((s) => s.pitch);
  const main = [...found].sort((a, b) => b.points - a.points)[0];
  const several = roofs.length > 1 && Boolean(onUseSection);
  const useAll = () => {
    if (!main?.pitch) return;
    onUse(main.pitch);
    if (several) for (const s of found) onUseSection!(s.id, s.pitch === main.pitch ? "" : s.pitch!);
    onClose();
  };

  return (
    <Dialog open onClose={onClose} title={t("Roof pitch from lidar")} description={t("USGS has flown lidar over most of the US. This reads your roof's slope from it: free, and nothing to set up.")} size="md">
      <div className="dialog-body stack">
        {error ? (
          <div className="callout callout-info"><Icon name="info" size={16} /><span className="grow">{error}</span></div>
        ) : !reading ? (
          <div className="lidar-progress" role="status" aria-live="polite">
            <span className="spinner" style={{ width: 18, height: 18 }} />
            <span>
              {step.step === "survey" ? t("Finding a lidar survey for this spot…") : step.step === "download" ? t("Downloading the lidar over your roof (flown {year}, a few MB)…", { year: step.detail ?? t("undated") }) : t("Finding the roof's planes…")}
            </span>
          </div>
        ) : (
          <>
            <div className="lidar-sections">
              {reading.sections.map((s) => (
                <div key={s.id} className="lidar-section">
                  <span className="lidar-glyph" data-missing={!s.pitch || undefined}>{s.pitch ? <RoofGlyph rise={riseOf(s.pitch) ?? 0} size={32} /> : <Icon name="alert" size={16} />}</span>
                  <div className="lidar-section-body">
                    <strong>{s.pitch ? t("{name}: {pitch}", { name: roofs.length > 1 ? name(s.id) : t("Your roof"), pitch: pitchLabel(s.pitch) }) : roofs.length > 1 ? name(s.id) : t("Your roof")}</strong>
                    <span className="lidar-note">
                      {s.pitch
                        ? t.plural(s.points ?? 0, { one: "Measured {rise}/12 from {points} points.", other: "Measured {rise}/12 from {points} points." }, { rise: formatNumber(s.rise!, 1), points: formatNumber(s.points) })
                        : t("Too little of it showed up in the lidar (trees, or built since the survey).")}
                    </span>
                    {s.alsoPitch && <span className="lidar-also">{t("Part of it reads {pitch}, maybe a porch or dormer. Draw that part as its own area to give it its own pitch.", { pitch: pitchLabel(s.alsoPitch) })}</span>}
                  </div>
                  {several && s.pitch && <Button size="sm" onClick={() => onUseSection!(s.id, s.pitch!)}>{t("Use")}</Button>}
                </div>
              ))}
            </div>
            {reading.density < SPARSE && <div className="callout callout-warning"><Icon name="alert" size={16} /><span className="grow">{t("The lidar is thin here ({density} points per square meter), so check the pitch on site before you order.", { density: formatNumber(reading.density, 1) })}</span></div>}
            {reading.planes.length > 0 && (
              <details className="lidar-found">
                <summary>{t.plural(reading.planes.length, { one: "What it found ({count} roof plane)", other: "What it found ({count} roof planes)" }, { count: reading.planes.length })}</summary>
                <ul className="lidar-planes">
                  {reading.planes.map((p, i) => (
                    <li key={i}>{t("{rise}/12 facing {facing}, about {area} sq ft from above", { rise: formatNumber(p.rise, 1), facing: t(facingWord(p.facing)), area: formatNumber(Math.round(p.planSqft / 10) * 10) })}</li>
                  ))}
                </ul>
              </details>
            )}
            <p className="lidar-note">
              {t("From USGS lidar flown in {year} ({survey}). If the roof was replaced or added onto since, check it on site. {credit}.", { year: result!.survey.year ?? t("an unknown year"), survey: result!.survey.name.replace(/_/g, " "), credit: t(LIDAR_CREDIT) })}
            </p>
          </>
        )}
        <div className="form-actions">
          <Button variant="ghost" onClick={onClose}>{reading || error ? t("Close") : t("Cancel")}</Button>
          {main?.pitch && <Button variant="primary" onClick={useAll}>{several && found.some((s) => s.pitch !== main.pitch) ? t("Use these pitches") : t("Use {pitch}", { pitch: pitchLabel(main.pitch) })}</Button>}
        </div>
      </div>
    </Dialog>
  );
}
