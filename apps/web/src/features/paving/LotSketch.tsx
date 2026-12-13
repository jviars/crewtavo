/**
 * The lot as drawn on the aerial, as a flat sketch on grass (Trade-Paving boards): its asphalt and
 * other areas, the stall rows with a line per stall, cracks in orange, ADA stalls in blue and the
 * rest in their item's color from Measure. Drawn from the takeoff's own shapes (sketch.ts), so it
 * shows even when no picture of the takeoff was saved. `caption` is written over the biggest area.
 */
import { pavingItem } from "@crewtavo/core/paving";
import { useMemo } from "react";
import { fitSketch, featuresOf, pathOf, stallTicks, type SketchShape } from "./sketch";
import styles from "./sketch.module.css";

/** What an area is filled with: paving in asphalt grey, concrete and gravel in their own. */
const AREA_FILL: Record<string, string> = { concrete: "var(--sk-concrete)", gravel: "var(--sk-gravel)" };

export function LotSketch({ geojson, cuts, w = 320, h = 220, caption, label, detail = true, className }: {
  geojson: unknown;
  /** The feature ids Measure saved as cutouts (an island, a building). */
  cuts?: ReadonlySet<string>;
  w?: number;
  h?: number;
  caption?: string | null;
  /** What it shows, for a screen reader; leave it out for a thumbnail beside its own words. */
  label?: string;
  /** Stall lines and trees: off for a small thumbnail. */
  detail?: boolean;
  className?: string;
}) {
  const fitted = useMemo(() => fitSketch(featuresOf(geojson), w, h, { pad: detail ? 0.12 : 0.1, cuts }), [geojson, w, h, detail, cuts]);
  if (!fitted) return null;
  const { shapes, scale } = fitted;
  const areas = shapes.filter((s): s is Extract<SketchShape, { kind: "area" }> => s.kind === "area");
  const solid = areas.filter((a) => !a.cut);
  const biggest = solid.reduce<(typeof solid)[number] | null>((b, a) => (!b || a.sqft > b.sqft ? a : b), null);
  const middle = biggest ? biggest.rings[0]!.reduce((t, p) => [t[0] + p[0] / biggest.rings[0]!.length, t[1] + p[1] / biggest.rings[0]!.length], [0, 0]) : null;
  const stroke = Math.max(1, Math.min(2.2, scale * 0.6));
  const ground = Math.min(w, h);
  return (
    <svg className={className ?? styles.sketch} viewBox={`0 0 ${w} ${h}`} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} preserveAspectRatio="xMidYMid slice">
      <rect width={w} height={h} fill="var(--sk-grass)" />
      {/* The ground around the lot: a few soft shapes at the edges, as the boards draw it. */}
      {(detail ? [[0.07, 0.18, 0.07], [0.9, 0.14, 0.08], [0.88, 0.86, 0.07], [0.12, 0.85, 0.06]] : [[0.1, 0.2, 0.16], [0.9, 0.85, 0.2]]).map(([x, y, r], i) => (
        <circle key={i} cx={x! * w} cy={y! * h} r={r! * ground} fill="var(--sk-grass-2)" />
      ))}
      {shapes.map((s, i) => {
        const item = pavingItem(s.item);
        if (s.kind === "area") {
          return (
            <path
              key={i}
              d={s.rings.map((r) => pathOf(r, true)).join("")}
              fillRule="evenodd"
              fill={s.cut ? "var(--sk-grass)" : (s.item && AREA_FILL[s.item]) ?? "var(--sk-asphalt)"}
              stroke={s.cut ? "none" : "var(--sk-edge)"}
              strokeWidth={stroke}
              strokeLinejoin="round"
            />
          );
        }
        if (s.kind === "line") {
          if (s.item === "stall_row") {
            const ticks = detail ? stallTicks(s.points, s.ft, scale, solid.map((a) => a.rings[0]!)) : [];
            return (
              <g key={i} stroke="var(--sk-paint)" strokeWidth={Math.max(0.8, scale * 0.45)} opacity={0.92}>
                <path d={pathOf(s.points)} fill="none" />
                {ticks.length > 0 && <path d={ticks.map(([a, b]) => `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`).join("")} />}
              </g>
            );
          }
          const crack = s.item === "crack";
          return (
            <path
              key={i}
              d={pathOf(s.points)}
              fill="none"
              stroke={crack ? "var(--sk-crack)" : item?.color ?? "var(--sk-paint)"}
              strokeWidth={crack ? Math.max(1.6, scale * 1.1) : Math.max(1, scale * 0.5)}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray={crack ? `${Math.max(3, scale * 3)} ${Math.max(2, scale * 1.6)}` : undefined}
            />
          );
        }
        const r = Math.max(detail ? 3.2 : 2.4, scale * 4.5);
        return s.item === "ada_stall" ? (
          <rect key={i} x={s.at[0] - r} y={s.at[1] - r} width={r * 2} height={r * 2} rx={1.5} fill="var(--sk-ada)" />
        ) : (
          <circle key={i} cx={s.at[0]} cy={s.at[1]} r={r * 0.8} fill={item?.color ?? "var(--sk-paint)"} stroke="var(--sk-asphalt)" strokeWidth={0.6} />
        );
      })}
      {caption && middle && detail && (
        <text x={middle[0]} y={middle[1] + 4} textAnchor="middle" className={styles.caption} fontSize={Math.max(10, Math.min(13, w / 26))}>
          {caption}
        </text>
      )}
    </svg>
  );
}
