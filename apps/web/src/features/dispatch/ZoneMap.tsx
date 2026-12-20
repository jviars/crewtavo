/**
 * Drawing a zone on the map (Settings → Zones and skills): the street map the schedule and Measure use
 * (MapLibre with OpenFreeMap's streets: free, no key), the business's other zones faint behind it,
 * and Terra Draw's polygon tool. Several shapes make one zone; each can be dragged or reshaped once
 * drawn. Loaded only when the dialog opens, since MapLibre is large.
 */
import "maplibre-gl/dist/maplibre-gl.css";
import type { ZoneArea } from "@crewtavo/core/dispatch";
import type { MultiPolygon, Polygon } from "geojson";
import maplibregl, { type Map as MapLibreMap } from "maplibre-gl";
import { TerraDraw, TerraDrawPolygonMode, TerraDrawSelectMode, type GeoJSONStoreFeatures } from "terra-draw";
import { TerraDrawMapLibreGLAdapter } from "terra-draw-maplibre-gl-adapter";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import styles from "./dispatch.module.css";
import { t } from "@/lib/i18n";

const STREETS = "https://tiles.openfreemap.org/styles/liberty";
const round = (n: number) => Math.round(n * 1e6) / 1e6;
const MAP_FONT = "Noto Sans Regular"; // i18n-ignore

/** The shapes drawn, as one Polygon or a MultiPolygon; null when there are none. */
function areaOf(features: GeoJSONStoreFeatures[]): ZoneArea | null {
  const polygons = features.filter((f) => f.geometry.type === "Polygon").map((f) => (f.geometry.coordinates as number[][][]).map((ring) => ring.map(([x, y]) => [round(x!), round(y!)])));
  if (!polygons.length) return null;
  return polygons.length === 1 ? { type: "Polygon", coordinates: polygons[0]! } : { type: "MultiPolygon", coordinates: polygons };
}

const polygonsOf = (area: ZoneArea | null): number[][][][] => (!area ? [] : area.type === "MultiPolygon" ? (area.coordinates as number[][][][]) : [area.coordinates as number[][][]]);

function boundsOf(areas: Array<ZoneArea | null>): maplibregl.LngLatBounds | null {
  const bounds = new maplibregl.LngLatBounds();
  let any = false;
  for (const area of areas) for (const polygon of polygonsOf(area)) for (const [x, y] of polygon[0] ?? []) { bounds.extend([x!, y!]); any = true; }
  return any ? bounds : null;
}

export default function ZoneMap({ area, color, others, center, onChange }: {
  area: ZoneArea | null;
  color: string;
  /** The business's other zones, faint, to draw beside. */
  others: Array<{ name: string; color: string | null; area: ZoneArea | null }>;
  /** Where to start with nothing drawn: the shop. */
  center: { lat: number; lng: number } | null;
  onChange: (area: ZoneArea | null) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const drawRef = useRef<TerraDraw | null>(null);
  const [failed, setFailed] = useState(false);
  const [mode, setMode] = useState<"polygon" | "select">(area ? "select" : "polygon");
  const [count, setCount] = useState(polygonsOf(area).length);
  const live = useRef(onChange);
  live.current = onChange;

  useEffect(() => {
    if (!el.current) return;
    let map: MapLibreMap;
    try {
      map = new maplibregl.Map({ container: el.current, style: STREETS, center: center ? [center.lng, center.lat] : [-98, 39], zoom: center ? 10 : 3, attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false });
    } catch {
      setFailed(true);
      return;
    }
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    const fit = boundsOf([area, ...others.map((o) => o.area)]);
    if (fit) map.fitBounds(fit, { padding: 40, maxZoom: 13, duration: 0 });
    void map.once("load", () => {
      map.addSource("other-zones", {
        type: "geojson",
        data: { type: "FeatureCollection", features: others.filter((o) => o.area).map((o) => ({ type: "Feature", properties: { name: o.name, color: o.color ?? "#57534e" }, geometry: o.area as Polygon | MultiPolygon })) },
      });
      map.addLayer({ id: "other-zones-fill", type: "fill", source: "other-zones", paint: { "fill-color": ["get", "color"], "fill-opacity": 0.1 } });
      map.addLayer({ id: "other-zones-line", type: "line", source: "other-zones", paint: { "line-color": ["get", "color"], "line-width": 1.5, "line-dasharray": [2, 2] } });
      map.addLayer({ id: "other-zones-name", type: "symbol", source: "other-zones", layout: { "text-field": ["get", "name"], "text-size": 12, "text-font": [MAP_FONT] }, paint: { "text-color": "#3f3f46", "text-halo-color": "#ffffff", "text-halo-width": 1.5 } });
      const editable = { feature: { draggable: true, coordinates: { midpoints: true, draggable: true, deletable: true } } };
      const draw = new TerraDraw({
        adapter: new TerraDrawMapLibreGLAdapter({ map, coordinatePrecision: 9 }),
        modes: [
          new TerraDrawPolygonMode({ snapping: { toCoordinate: true }, styles: { fillColor: color as `#${string}`, fillOpacity: 0.25, outlineColor: color as `#${string}`, outlineWidth: 3, closingPointColor: "#ffffff", closingPointWidth: 6, closingPointOutlineColor: "#0f2a35", closingPointOutlineWidth: 2 } }),
          new TerraDrawSelectMode({ flags: { polygon: editable }, styles: { selectionPointColor: "#ffffff", selectionPointOutlineColor: "#0f2a35", selectionPointWidth: 6, selectionPointOutlineWidth: 2, midPointColor: "#0f2a35", midPointOutlineColor: "#ffffff", midPointWidth: 4 } }),
        ],
      });
      draw.start();
      const rows = polygonsOf(area).map((coordinates) => ({ type: "Feature", id: String(draw.getFeatureId()), geometry: { type: "Polygon", coordinates }, properties: { mode: "polygon" } }) as GeoJSONStoreFeatures);
      if (rows.length) draw.addFeatures(rows);
      draw.setMode(rows.length ? "select" : "polygon");
      const report = () => {
        const shapes = draw.getSnapshot().filter((f) => f.geometry.type === "Polygon" && f.properties?.mode === "polygon");
        setCount(shapes.length);
        live.current(areaOf(shapes));
      };
      // A shape finished, or one moved or reshaped (nothing is half-drawn then).
      draw.on("finish", report);
      let frame = 0;
      draw.on("change", () => {
        if (draw.getMode() !== "select") return;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(report);
      });
      drawRef.current = draw;
    });
    return () => {
      drawRef.current?.stop();
      drawRef.current = null;
      map.remove();
    };
    // Made once: the dialog keeps what's drawn in the map itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = (next: "polygon" | "select") => {
    setMode(next);
    drawRef.current?.setMode(next);
  };
  const clear = () => {
    drawRef.current?.clear();
    drawRef.current?.setMode("polygon");
    setMode("polygon");
    setCount(0);
    live.current(null);
  };

  if (failed) return <p className="muted">{t("This browser can't show the map (WebGL is turned off or not supported). List the zone's zip codes instead.")}</p>;
  return (
    <div className={styles.mapWrap}>
      <div className={styles.mapTools}>
        <div className="segmented" role="group" aria-label={t("Map tool")}>
          <button type="button" aria-pressed={mode === "polygon"} onClick={() => pick("polygon")}>{t("Draw")}</button>
          <button type="button" aria-pressed={mode === "select"} onClick={() => pick("select")} disabled={!count}>{t("Move or reshape")}</button>
        </div>
        <span className="muted small">{mode === "polygon" ? t("Click around the area, and click the first point again to close it.") : t("Drag a shape or its corners.")}</span>
        {count > 0 && <Button size="sm" variant="ghost" icon="trash" onClick={clear}>{t("Clear")}</Button>}
      </div>
      <div ref={el} className={styles.map} role="region" aria-label={t("Map to draw the zone on")} />
    </div>
  );
}
