/**
 * The schedule's map view: a day's visits as numbered pins on the street map the measuring map
 * uses (MapLibre, with OpenFreeMap's streets). Each pin is a button, so it can be tabbed to, and
 * opens its visit. On a phone or tablet it can fill the screen (lib/extendMap). Loaded only when the
 * map view opens, since MapLibre is large.
 */
import "maplibre-gl/dist/maplibre-gl.css";
import maplibregl, { type Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { useExtendedMap } from "@/lib/extendMap";
import { t } from "@/lib/i18n";

export interface MapPin {
  id: string;
  lat: number;
  lng: number;
  /** The visit's place in the day: 1, 2, 3... */
  label: string;
  /** "9:00 AM · Mow the front", for the pin's tooltip and its name for screen readers. */
  title: string;
  color?: string;
}

// The same street map as MeasureMap (features/measure/MeasureMap.tsx).
const STREETS = "https://tiles.openfreemap.org/styles/liberty";

interface ScheduleMapProps {
  pins: MapPin[];
  onOpen: (id: string) => void;
  /** What the map is of, for a screen reader. Unset: the day's visits. */
  label?: string;
  /** Among words that scroll (an answer of Tavo's): one finger or the wheel scrolls past it, and two fingers, or the wheel with Ctrl or ⌘, move the map. */
  inline?: boolean;
}

export function ScheduleMap({ pins, onOpen, label, inline = false }: ScheduleMapProps) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [failed, setFailed] = useState(false);
  const extend = useExtendedMap();
  const open = useRef(onOpen);
  open.current = onOpen;

  useEffect(() => {
    if (!el.current) return;
    try {
      const first = pins[0];
      mapRef.current = new maplibregl.Map({
        container: el.current,
        style: STREETS,
        center: first ? [first.lng, first.lat] : [-98, 39],
        zoom: 11,
        attributionControl: { compact: true },
        dragRotate: false,
        pitchWithRotate: false,
        cooperativeGestures: inline,
        locale: {
          "CooperativeGesturesHandler.WindowsHelpText": t("Use Ctrl + scroll to zoom the map"),
          "CooperativeGesturesHandler.MacHelpText": t("Use ⌘ + scroll to zoom the map"),
          "CooperativeGesturesHandler.MobileHelpText": t("Use two fingers to move the map"),
        },
      });
    } catch {
      setFailed(true);
      return;
    }
    mapRef.current.touchZoomRotate.disableRotation();
    mapRef.current.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    return () => {
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // The map is made once; the pins effect below follows the day.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Filling the screen there's nothing behind it to scroll, so it moves like any other map.
  useEffect(() => {
    if (!inline) return;
    if (extend.extended) mapRef.current?.cooperativeGestures.disable();
    else mapRef.current?.cooperativeGestures.enable();
  }, [inline, extend.extended]);

  // Redrawn only when the pins themselves change, so a refresh every 20 seconds doesn't undo a pan.
  const key = JSON.stringify(pins);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const markers = pins.map((p) => {
      const pin = document.createElement("button");
      pin.type = "button";
      pin.className = "schedule-pin";
      pin.textContent = p.label;
      pin.title = p.title;
      pin.setAttribute("aria-label", `${p.label}. ${p.title}`);
      if (p.color) pin.style.setProperty("--crew", p.color);
      pin.addEventListener("click", () => open.current(p.id));
      return new maplibregl.Marker({ element: pin }).setLngLat([p.lng, p.lat]).addTo(map);
    });
    if (pins.length) {
      const bounds = new maplibregl.LngLatBounds();
      for (const p of pins) bounds.extend([p.lng, p.lat]);
      // A small map leaves room under the pins for the map's credits, two lines of them on a phone.
      map.fitBounds(bounds, { padding: inline ? { top: 40, right: 56, bottom: 84, left: 40 } : 56, maxZoom: 15, duration: 0 });
    }
    return () => markers.forEach((m) => m.remove());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (failed) return <p className="muted">{t("This browser can't show the map (WebGL is turned off or not supported). Try an up-to-date Chrome, Edge, Safari or Firefox, or turn on hardware acceleration.")}</p>;
  return (
    <div className="schedule-map-frame" data-extended={extend.extended || undefined}>
      <div ref={el} className="schedule-map" role="region" aria-label={label ?? t("Map of the day's visits")} />
      {extend.available && (
        <button type="button" className="map-extend" onClick={() => extend.setExtended(!extend.extended)} title={extend.extended ? t("Back to the page") : t("Fill the screen with the map")} aria-label={t("Full-screen map")} aria-pressed={extend.extended}>
          <Icon name={extend.extended ? "minimize" : "maximize"} size={16} />
        </button>
      )}
    </div>
  );
}
