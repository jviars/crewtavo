/**
 * A takeoff as a flat sketch (LotSketch.tsx): its shapes as Measure saved them (measurements.geojson),
 * turned from longitude and latitude into feet on a local flat map and fitted into a picture. The
 * lot list's thumbnails and a project's side picture draw from it, so a takeoff without a saved
 * picture still shows the lot as drawn.
 */
import { STALL_LINE_FT, stallsAlong } from "@crewtavo/core/paving";

type Position = [number, number];
interface Geometry { type: string; coordinates: unknown }
export interface SketchFeature { id?: string | number; geometry: Geometry | null; properties?: { item?: string | null } | null }

/** A shape fitted into the picture: its item, and its points in the picture's own units. */
export type SketchShape =
  | { kind: "area"; item: string | null; rings: Position[][]; cut: boolean; sqft: number }
  | { kind: "line"; item: string | null; points: Position[]; ft: number }
  | { kind: "point"; item: string | null; at: Position };

const FT_PER_DEG_LAT = 110540 * 3.28084;
const isPosition = (p: unknown): p is Position => Array.isArray(p) && typeof p[0] === "number" && typeof p[1] === "number" && Number.isFinite(p[0]) && Number.isFinite(p[1]);
const ring = (r: unknown): Position[] => (Array.isArray(r) ? r.filter(isPosition) : []);

/** The features of a saved takeoff's geojson, whatever shape it came back in. */
export function featuresOf(geojson: unknown): SketchFeature[] {
  const list = (geojson as { features?: unknown } | null)?.features;
  return Array.isArray(list) ? (list.filter((f) => f && typeof f === "object" && (f as SketchFeature).geometry) as SketchFeature[]) : [];
}

const polygonArea = (pts: Position[]) => Math.abs(pts.reduce((t, p, i) => { const q = pts[(i + 1) % pts.length]!; return t + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
const pathLength = (pts: Position[]) => pts.slice(1).reduce((t, p, i) => t + Math.hypot(p[0] - pts[i]![0], p[1] - pts[i]![1]), 0);

/**
 * The shapes in feet on a flat map around their middle (x east, y south), then scaled into a
 * `w`×`h` picture with `pad` around them. `cuts`: the feature ids Measure saved as cutouts. Null
 * when there's nothing to draw.
 */
export function fitSketch(features: readonly SketchFeature[], w: number, h: number, { pad = 0.1, cuts = new Set<string>() }: { pad?: number; cuts?: ReadonlySet<string> } = {}): { shapes: SketchShape[]; scale: number } | null {
  const all: Position[] = [];
  for (const f of features) {
    const c = f.geometry?.coordinates;
    if (f.geometry?.type === "Point" && isPosition(c)) all.push(c);
    else if (f.geometry?.type === "LineString") all.push(...ring(c));
    else if (f.geometry?.type === "Polygon" && Array.isArray(c)) c.forEach((r) => all.push(...ring(r)));
    else if (f.geometry?.type === "MultiPolygon" && Array.isArray(c)) c.forEach((p) => Array.isArray(p) && p.forEach((r) => all.push(...ring(r))));
  }
  if (!all.length) return null;
  const lon0 = (Math.min(...all.map((p) => p[0])) + Math.max(...all.map((p) => p[0]))) / 2;
  const lat0 = (Math.min(...all.map((p) => p[1])) + Math.max(...all.map((p) => p[1]))) / 2;
  const ftPerLon = Math.cos((lat0 * Math.PI) / 180) * FT_PER_DEG_LAT * (111320 / 110540);
  const toFt = ([lon, lat]: Position): Position => [(lon - lon0) * ftPerLon, -(lat - lat0) * FT_PER_DEG_LAT];
  const feet = all.map(toFt);
  const spanX = Math.max(...feet.map((p) => p[0])) - Math.min(...feet.map((p) => p[0]));
  const spanY = Math.max(...feet.map((p) => p[1])) - Math.min(...feet.map((p) => p[1]));
  const room = 1 - pad * 2;
  // A single point or a straight line has no span one way: it sits in the middle at a lot's scale.
  const scale = Math.min(spanX > 0 ? (w * room) / spanX : Infinity, spanY > 0 ? (h * room) / spanY : Infinity, (Math.min(w, h) * room) / 60);
  const midX = (Math.max(...feet.map((p) => p[0])) + Math.min(...feet.map((p) => p[0]))) / 2;
  const midY = (Math.max(...feet.map((p) => p[1])) + Math.min(...feet.map((p) => p[1]))) / 2;
  const place = (p: Position): Position => { const [x, y] = toFt(p); return [round1(w / 2 + (x - midX) * scale), round1(h / 2 + (y - midY) * scale)]; };
  const shapes: SketchShape[] = [];
  for (const f of features) {
    const item = f.properties?.item ?? null;
    const c = f.geometry?.coordinates;
    const type = f.geometry?.type;
    if (type === "Point" && isPosition(c)) shapes.push({ kind: "point", item, at: place(c) });
    else if (type === "LineString") {
      const pts = ring(c);
      if (pts.length > 1) shapes.push({ kind: "line", item, points: pts.map(place), ft: pathLength(pts.map(toFt)) });
    } else if (type === "Polygon" || type === "MultiPolygon") {
      const polys = (type === "Polygon" ? [c] : Array.isArray(c) ? c : []) as unknown[];
      for (const poly of polys) {
        const rings = (Array.isArray(poly) ? poly : []).map(ring).filter((r) => r.length > 2);
        if (rings.length) shapes.push({ kind: "area", item, rings: rings.map((r) => r.map(place)), cut: cuts.has(String(f.id ?? "")), sqft: polygonArea(rings[0]!.map(toFt)) });
      }
    }
  }
  // Areas under lines, lines under points; cutouts over the areas they cut.
  const order = (s: SketchShape) => (s.kind === "area" ? (s.cut ? 1 : 0) : s.kind === "line" ? 2 : 3);
  return { shapes: shapes.sort((a, b) => order(a) - order(b)), scale };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** An SVG path through the points, closed for an area's ring. */
export const pathOf = (pts: readonly Position[], close = false) => pts.map((p, i) => `${i ? "L" : "M"}${p[0]} ${p[1]}`).join("") + (close ? "Z" : "");

/** Whether a point is inside a ring (even-odd). */
export function inside([x, y]: Position, pts: readonly Position[]): boolean {
  let hit = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]!;
    const [xj, yj] = pts[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/**
 * A stall row's painted lines, as Measure counts them: one per stall along the row (core stallsAlong), each
 * STALL_LINE_FT long, square to it on the side the lot is (`areas`), else the left. In picture units.
 */
export function stallTicks(points: readonly Position[], feet: number, scale: number, areas: ReadonlyArray<readonly Position[]>): Array<[Position, Position]> {
  const stalls = stallsAlong(feet);
  if (!stalls || points.length < 2) return [];
  const length = pathLength(points as Position[]);
  const ticks: Array<[Position, Position]> = [];
  const along = (d: number): { at: Position; dir: Position } => {
    let left = d;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      const seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (left <= seg || i === points.length - 1) {
        const t = seg ? Math.min(left / seg, 1) : 0;
        return { at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], dir: seg ? [(b[0] - a[0]) / seg, (b[1] - a[1]) / seg] : [1, 0] };
      }
      left -= seg;
    }
    return { at: points[0] as Position, dir: [1, 0] };
  };
  const reach = STALL_LINE_FT * scale;
  const mid = along(length / 2);
  const probe: Position = [mid.at[0] - mid.dir[1] * reach * 0.5, mid.at[1] + mid.dir[0] * reach * 0.5];
  const side = areas.some((r) => inside(probe, r)) ? 1 : -1;
  for (let n = 0; n <= stalls; n++) {
    const { at, dir } = along((length * n) / stalls);
    const normal: Position = [-dir[1] * side, dir[0] * side];
    ticks.push([at, [round1(at[0] + normal[0] * reach), round1(at[1] + normal[1] * reach)]]);
  }
  return ticks;
}

