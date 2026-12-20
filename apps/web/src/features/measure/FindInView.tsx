/**
 * Finding paving or a lawn on the aerial, two ways. The free one is the Find tool in the map's dock
 * (TapOutline.tsx): put a box round a lot or a yard, press Outline, and SAM 2.1 in the browser
 * outlines it. This is the panel's row for **Find everything in view**, the upgrade: with Meta's
 * SAM 3 on the business's own fal.ai account (Apps → fal.ai; routes/paving.ts on the server), it
 * outlines all the asphalt and concrete and counts the stalls, or outlines the lawn and marks its
 * trees and play sets, which the free model can't pick out by name. Without fal.ai installed, its
 * dialog says how to get it. What either finds lands on the map as ordinary shapes with their
 * takeoff item, to check before pricing.
 */
import { lineLengthM, polygonAreaM2, SQFT_PER_SQM, type Position } from "@crewtavo/core/geo";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { useMutation } from "@tanstack/react-query";
import { useState, type RefObject } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import { buildingsIn, lotAt } from "./buildings";
import { anyOf, centers, findSummary, GRID, maskGrid, outlines } from "./detect";
import type { ImageryId } from "./imagery";
import type { MeasureMapHandle } from "./MeasureMap";
import { areasAndCutouts, LAWN_TAP, lawnShape } from "./TapOutline";
import { msg, t, T } from "@/lib/i18n";

/** What the server asks SAM 3 for (DETECT_TARGETS in integrations/fal.ts). */
type Ask = "asphalt" | "concrete" | "stalls" | "lawn" | "trees" | "trampolines" | "playsets";
interface Result { target: Ask; masks: string[]; scores: number[] }
/** Something fal.ai didn't answer for, with the server's reason (`failed` in routes/paving.ts). */
interface Unread { target: Ask; error: string }
/** Each thing asked for, as the toast names one fal didn't answer for. */
const ASKED: Record<Ask, string> = { asphalt: msg("asphalt", "find"), concrete: msg("concrete", "find"), stalls: msg("stalls", "find"), lawn: msg("the lawn", "find"), trees: msg("trees", "find"), trampolines: msg("trampolines", "find"), playsets: msg("play sets", "find") };
/** A choice in the dialog: what it asks for, and how what comes back lands on the map. */
interface Target { id: string; label: string; detail: string; ask: Ask[]; item: string; as: "area" | "points"; word: [string, string] }

const PAVING_TARGETS: Target[] = [
  { id: "asphalt", label: msg("Asphalt"), detail: msg("Lots, drives and lanes, with islands and buildings cut out"), ask: ["asphalt"], item: "asphalt", as: "area", word: [msg("asphalt area", "find-count"), msg("asphalt areas", "find-count")] },
  { id: "concrete", label: msg("Concrete"), detail: msg("Sidewalks, pads and aprons"), ask: ["concrete"], item: "concrete", as: "area", word: [msg("concrete area", "find-count"), msg("concrete areas", "find-count")] },
  { id: "stalls", label: msg("Stalls"), detail: msg("Counts the striped spaces it can see, up to 32 a run. Best on sharp state imagery."), ask: ["stalls"], item: "stall", as: "points", word: [msg("stall", "find-count"), msg("stalls", "find-count")] },
];
const LAWN_TARGETS: Target[] = [
  { id: "lawn", label: msg("Lawn"), detail: msg("The grass, with the buildings cut out and the shade under trees kept in"), ask: ["lawn"], item: LAWN_TAP, as: "area", word: [msg("lawn", "find-count"), msg("lawns", "find-count")] },
  { id: "trees", label: msg("Trees"), detail: msg("Marks each tree on the lawn to trim around, up to 32 a run"), ask: ["trees"], item: "tree", as: "points", word: [msg("tree", "find-count"), msg("trees", "find-count")] },
  { id: "play", label: msg("Trampolines and play sets"), detail: msg("Marked as obstacles to trim around"), ask: ["trampolines", "playsets"], item: "obstacle", as: "points", word: [msg("obstacle", "find-count"), msg("obstacles", "find-count")] },
];
/** The picture sent to fal: the middle square of the map, this many pixels across. */
const SIZE = 1024;
/** Too small to be worth a shape, in square feet (bits of curb, shadows, a strip by the road). */
const MIN_AREA_SQFT: Record<string, number> = { asphalt: 250, concrete: 60, lawn: 150 };
/** Holes smaller than this are a parked car, not an island. */
const MIN_HOLE_SQFT = 250;
/** Points closer than this, in feet, are one thing found twice. */
const SAME_SPOT_FT: Record<string, number> = { stall: 4, tree: 6, obstacle: 4 };
/** Masks SAM 3 isn't at least this sure of are left out. */
const MIN_SCORE = 0.3;

export function FindInView({
  map,
  ready,
  connected,
  isAdmin,
  imagery,
  pictureImagery,
  zoom,
  paving,
  lawn,
  lawns,
  onFound,
}: {
  map: RefObject<MeasureMapHandle | null>;
  ready: boolean;
  /** The business has fal.ai installed. */
  connected: boolean;
  isAdmin: boolean;
  imagery: ImageryId | null;
  /** The free imagery to look at when the map shows Google's, which can't be sent on. */
  pictureImagery: () => Promise<ImageryId>;
  zoom: number;
  /** Offer paving (asphalt, concrete, stalls). */
  paving: boolean;
  /** Offer a lawn, its trees and its play sets. */
  lawn: boolean;
  /** The lawns already drawn: trees and play sets are only marked on a lawn. */
  lawns: Position[][][];
  onFound: (ids: string[], item: string, osm?: boolean) => void;
}) {
  const offered = [...(paving ? PAVING_TARGETS : []), ...(lawn ? LAWN_TARGETS : [])];
  const [open, setOpen] = useState(false);
  // What's turned off, so a choice offered later (the lawn turned on) starts ticked. Stalls cost the most and need sharp imagery.
  const [off, setOff] = useState<string[]>(["stalls"]);
  const targets = offered.filter((t) => !off.includes(t.id));
  const notAerial = imagery === "street" || imagery === "terrain";
  const tooFar = zoom < 16;
  const place = paving && !lawn ? t("lot", { context: "measure-place" }) : lawn && !paving ? t("yard", { context: "measure-place" }) : t("property", { context: "measure-place" });

  const run = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      const handle = map.current;
      if (!handle) throw new Error(t("The map isn't ready yet."));
      const view = await handle.viewImage(SIZE, imagery === "google" ? { imagery: await pictureImagery() } : {});
      if (!view) throw new Error(t("Couldn't take a picture of the map. Try again."));
      const image = view.canvas.toDataURL("image/jpeg", 0.9);
      const wantsLawn = targets.some((t) => t.id === "lawn");
      // The buildings in view come out of a lawn, asked while fal looks.
      const [w, n] = view.at(0, 0);
      const [e, s] = view.at(SIZE, SIZE);
      const buildings = wantsLawn ? buildingsIn([w, s, e, n]).catch(() => []) : Promise.resolve([]);
      // The server keeps what answered when fal turns one target down: `failed` says which and why.
      const { results, failed = [] } = await api.post<{ results: Result[]; failed?: Unread[] }>("/paving/detect", { image, targets: targets.flatMap((t) => t.ask) });
      // How many feet a picture pixel is, for leaving out specks and car-sized holes.
      const ftPerPx = (lineLengthM([view.at(0, SIZE / 2), view.at(SIZE, SIZE / 2)]) * 3.280_84) / SIZE;
      const cellSqft = ((ftPerPx * SIZE) / GRID) ** 2;
      const toMap = (ring: number[][]) => ring.map(([x, y]) => view.at(x, y));
      const sqft = (ring: number[][]) => polygonAreaM2([ring]) * SQFT_PER_SQM;
      const found: Array<{ target: Target; count: number }> = [];
      /** Lawns found now, or else the ones drawn: where trees and play sets count. */
      let onLawn = lawns;
      // A lawn first, so the trees and play sets can be kept to it.
      for (const target of [...targets].sort((a, b) => Number(b.id === "lawn") - Number(a.id === "lawn"))) {
        const grids = await Promise.all(
          results.filter((r) => target.ask.includes(r.target)).flatMap((r) => r.masks.filter((_, i) => (r.scores[i] ?? 1) >= MIN_SCORE)).map((m) => maskGrid(m)),
        );
        if (!grids.length) continue;
        if (target.as === "points") {
          const spots = dedupe(centers(grids, SIZE).map(([x, y]) => view.at(x, y)), SAME_SPOT_FT[target.item] ?? 4);
          const kept = target.item === "stall" || !onLawn.length ? spots : spots.filter((p) => lotAt(onLawn, p));
          const ids = handle.addPoints(kept);
          if (ids.length) {
            onFound(ids, target.item);
            found.push({ target, count: ids.length });
          }
          continue;
        }
        const min = MIN_AREA_SQFT[target.id] ?? 100;
        const { areas, cutouts } = outlines(anyOf(grids), SIZE, { minCells: Math.max(4, min / cellSqft), minHoleCells: Math.max(4, MIN_HOLE_SQFT / cellSqft) });
        const shapes = areas.map(toMap).filter((ring) => sqft(ring) >= min);
        if (target.id === "lawn") {
          const lawnFound = lawnShape(shapes.map((ring) => [ring]), await buildings);
          // A house inside the lawn leaves a hole in it, and the map takes no shape with a hole: the
          // lawn goes on as its outline and the house as a cutout, as the free Find does it.
          const lawnShapes = areasAndCutouts(lawnFound.polygons);
          const ids = handle.add(lawnShapes.areas, "Area");
          if (ids.length) {
            onFound(ids, target.item, lawnFound.osm);
            handle.add(lawnShapes.cutouts, "Cutout");
            found.push({ target, count: ids.length });
            onLawn = lawnFound.polygons;
          }
          continue;
        }
        const ids = handle.add(shapes.map((ring) => [ring]), "Area");
        if (ids.length) {
          onFound(ids, target.item);
          found.push({ target, count: ids.length });
        }
        // Islands and buildings in the asphalt come out of it.
        if (target.id === "asphalt") handle.add(cutouts.map(toMap).filter((ring) => sqft(ring) >= MIN_HOLE_SQFT).map((ring) => [ring]), "Cutout");
      }
      return { found, failed };
    },
    onSuccess: ({ found, failed }) => {
      setOpen(false);
      const words = found.map(({ target, count }) => t("{count} {word}", { count, word: t(target.word[count === 1 ? 0 : 1]) }));
      const { kind, title, description } = findSummary(words, failed.map((f) => ({ what: ASKED[f.target] ? t(ASKED[f.target]) : f.target, error: translateError(t.locale, f.error) })), place);
      // One that names what wasn't looked for stays up long enough to read.
      toast[kind](title, description ? { description, duration: 12_000 } : {});
    },
  });

  const toggle = (id: string, on: boolean) => setOff((t) => (on ? t.filter((x) => x !== id) : [...t, id]));
  const blocked = notAerial ? t("Switch to aerial imagery first: this needs a photo of the {place}.", { place }) : tooFar ? t("Zoom in closer to the {place} first.", { place }) : null;
  const description = paving && lawn
    ? t("With fal.ai, on the aerial at once: all the asphalt and concrete, and the stalls counted; or the lawn, with its trees and play sets marked.")
    : paving
      ? t("With fal.ai, on the aerial at once: all the asphalt and concrete, and the stalls counted.")
      : t("With fal.ai, on the aerial at once: the lawn, with its trees and play sets marked.");

  return (
    <>
      <div className="measure-row">
        <Icon name="sparkle" size={17} />
        <span className="grow">{t("Find everything in view")} <span className="measure-row-meta">· fal.ai</span>{/* i18n-ignore: fal.ai is a product name. */}</span>
        <button type="button" className="link-btn" disabled={!ready} onClick={() => setOpen(true)}>{t("Open")}</button>
      </div>
      {open && (
        <Dialog open onClose={() => !run.isPending && setOpen(false)} title={t("Find everything in view")} description={description} size="md">
          <form
            className="dialog-body stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (!blocked && connected) run.mutate();
            }}
          >
            {connected ? (
              <>
                <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
                  <legend className="small strong" style={{ marginBottom: 6 }}>{t("What to find")}</legend>
                  {offered.map((target) => (
                    <label key={target.id} className="check-row">
                      <input type="checkbox" checked={!off.includes(target.id)} onChange={(e) => toggle(target.id, e.target.checked)} disabled={run.isPending} />
                      <span className="grow" style={{ display: "grid", gap: 1 }}>
                        <strong>{t(target.label)}</strong>
                        <span className="muted small">{t(target.detail)}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
                <div className="callout" role="note">
                  <Icon name="info" size={16} />
                  <span className="small" style={{ fontWeight: 400 }}>
                    {t("It looks at the map as it is now, so zoom until the {place} fills it.", { place })}{" "}
                    {targets.length
                      ? t("Each thing it looks for costs about half a cent on your fal.ai account: {cost} for this.", { cost: cents(targets.flatMap((target) => target.ask).length) })
                      : t("Each thing it looks for costs about half a cent on your fal.ai account.")}
                    {imagery === "google" && <>{" "}{t("Google's imagery can't be sent on, so it looks at the free imagery here instead.")}</>}
                  </span>
                </div>
              </>
            ) : (
              <p className="muted small" style={{ margin: 0 }}>
                <T
                  text="It uses Meta's Segment Anything model (SAM 3) through <strong>fal.ai</strong>, on your own fal.ai account: about half a cent for each thing it looks for."
                  strong={(inner) => <strong>{inner}</strong>}
                />{" "}
                <T
                  text={lawn
                    ? "The free way (<strong>{find}</strong> in the dock: a box round the {place}, then <strong>{outline}</strong>) needs none of this, but it outlines one surface at a time and can't pick out trees or play sets."
                    : "The free way (<strong>{find}</strong> in the dock: a box round the {place}, then <strong>{outline}</strong>) needs none of this, but it outlines one surface at a time."}
                  strong={(inner) => <strong>{inner}</strong>}
                  find={t("Find")}
                  outline={t("Outline")}
                  place={place}
                />{" "}
                {isAdmin ? t("Installing fal.ai takes about two minutes: make an account, add a few dollars of credit and paste your key.") : t("Ask an owner or admin to install fal.ai on the Apps page. It takes about two minutes.")}
              </p>
            )}
            {connected && blocked && <div className="field-error" role="alert">{blocked}</div>}
            {run.isPending && <span className="muted small row" style={{ gap: 8 }} role="status"><span className="spinner" style={{ width: 14, height: 14 }} />{" "}{t("Looking at the aerial. This takes about 10 to 30 seconds.")}</span>}
            <FormError error={run.error} />
            <div className="form-actions">
              <Button onClick={() => setOpen(false)} disabled={run.isPending}>{connected ? t("Cancel") : t("Not now")}</Button>
              {connected ? (
                <Button type="submit" variant="primary" icon="sparkle" loading={run.isPending} disabled={!targets.length || Boolean(blocked)}>{t("Find")}</Button>
              ) : (
                isAdmin && <Link className="btn btn-primary" to="/apps/fal">{t("Set up fal.ai")}</Link>
              )}
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

/** Points closer than `feet` to one already kept are the same thing found twice. */
function dedupe(points: Array<[number, number]>, feet: number): Array<[number, number]> {
  const kept: Array<[number, number]> = [];
  for (const p of points) if (!kept.some((k) => lineLengthM([k, p]) * 3.280_84 < feet)) kept.push(p);
  return kept;
}

/** What this many requests cost at fal's half a cent each, in words. */
const cents = (requests: number) => (requests % 2 ? `${(requests / 2).toFixed(1)}¢` : `${requests / 2}¢`);
