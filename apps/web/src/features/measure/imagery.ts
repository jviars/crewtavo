/**
 * Imagery for the measuring map: which picture is under the drawing, how MapLibre loads it, and
 * how we tell "this spot has no picture" from "the picture server is down". The free list itself
 * (NAIP and the states) lives in @crewtavo/core/imagery.
 *
 * Auto (the default) isn't imagery of its own: it picks the sharpest source for wherever the map is
 * (autoOrder): Google satellite when the company added its own Google key, else the sharpest free
 * one. It moves down the list when one isn't answering. The source it picked is always named and
 * credited, on the map and on saved drawings.
 *
 * Terrain, slope and contours come from the USGS 3D Elevation Program (3DEP, lidar, about 1 m in
 * most of the US, public domain), drawn by USGS on request: Terrain is a map type, slope and
 * contours lie on top of any of them.
 */
import {
  esriImageryInfo,
  esriImageryTiles,
  GOOGLE_SESSION_URL,
  googleSatelliteTiles,
  googleViewportUrl,
  stateImagery,
  stateImageryAt,
  stateTileUrl,
  type GoogleViewport,
  type MapKeys,
  type MapSettings,
  type StateImagery,
} from "@crewtavo/core/imagery";
import { DEP_SERVICE, STEEP_GRADE, US_BOX } from "@crewtavo/core/elevation";
import type { RasterSourceSpecification } from "maplibre-gl";
import { flatPicture, tilePixels } from "./tileCheck";
import { msg, t } from "@/lib/i18n";
import type { Translate } from "@crewtavo/core/i18n";

/** "naip", "usgs-naip", "usgs", "terrain", "esri", "google", "street", or "state:VA". */
export type ImageryId = "naip" | "usgs-naip" | "usgs" | "terrain" | "esri" | "google" | "street" | `state:${string}`;
/** What someone picked: a source, or Auto (the Crewtavo map). */
export type ImageryChoice = ImageryId | "auto";
export const AUTO_NAME = msg("Auto");

export interface ImageryInfo {
  id: ImageryId;
  name: string;
  /** One line under the name: how sharp, when, where. */
  detail: string;
  /** Needs a key the business adds in Settings > Maps. */
  needs?: "esri" | "google";
}

export const stateId = (s: StateImagery): ImageryId => `state:${s.state}`;

/** A state's name, detail and flight note as Spanish reads them; the data itself stays in English (core imagery.ts). */
const STATE_NAMES: Record<string, string> = {
  AR: msg("Arkansas", "us-state"), CT: msg("Connecticut", "us-state"), DC: msg("Washington, DC", "us-state"), DE: msg("Delaware", "us-state"), IN: msg("Indiana", "us-state"), KY: msg("Kentucky", "us-state"),
  MA: msg("Massachusetts", "us-state"), MD: msg("Maryland", "us-state"), NC: msg("North Carolina", "us-state"), ND: msg("North Dakota", "us-state"), NJ: msg("New Jersey", "us-state"), NY: msg("New York", "us-state"),
  OH: msg("Ohio", "us-state"), OR: msg("Oregon", "us-state"), RI: msg("Rhode Island", "us-state"), TN: msg("Tennessee", "us-state"), VA: msg("Virginia", "us-state"), VT: msg("Vermont", "us-state"),
};
const STATE_DETAILS: Record<string, string> = {
  "1 ft": msg("1 ft", "state-imagery-detail"),
  "1 ft (sharper in some towns)": msg("1 ft (sharper in some towns)", "state-imagery-detail"),
  "3 in": msg("3 in", "state-imagery-detail"),
  "3–9 in": msg("3–9 in", "state-imagery-detail"),
  "6 in": msg("6 in", "state-imagery-detail"),
  "6 in–1 ft": msg("6 in–1 ft", "state-imagery-detail"),
  "under 1 m": msg("under 1 m", "state-imagery-detail"),
};
const STATE_FLOWN: Record<string, string> = {
  "2020, leaf-off": msg("2020, leaf-off", "state-imagery-flown"),
  "2021–2025": msg("2021–2025", "state-imagery-flown"),
  "2022–2024": msg("2022–2024", "state-imagery-flown"),
  "2022–2025": msg("2022–2025", "state-imagery-flown"),
  "2022–2025, leaf-off": msg("2022–2025, leaf-off", "state-imagery-flown"),
  "2023 and later": msg("2023 and later", "state-imagery-flown"),
  "2023–2025, leaf-off": msg("2023–2025, leaf-off", "state-imagery-flown"),
  "2024": msg("2024", "state-imagery-flown"),
  "2024, leaf-off": msg("2024, leaf-off", "state-imagery-flown"),
  "2025": msg("2025", "state-imagery-flown"),
  "NDDOT flights": msg("NDDOT flights", "state-imagery-flown"),
  "TDOT flights": msg("TDOT flights", "state-imagery-flown"),
  "newest state flights": msg("newest state flights", "state-imagery-flown"),
  "newest statewide flights": msg("newest statewide flights", "state-imagery-flown"),
  "spring 2021": msg("spring 2021", "state-imagery-flown"),
  "spring 2023": msg("spring 2023", "state-imagery-flown"),
  "spring 2025": msg("spring 2025", "state-imagery-flown"),
};
/** The state's own imagery metadata in the screen's language. */
export function stateImageryText(state: StateImagery): { name: string; detail: string; flown: string } {
  return {
    name: t(STATE_NAMES[state.state] ?? state.name),
    detail: t(STATE_DETAILS[state.detail] ?? state.detail),
    flown: t(STATE_FLOWN[state.flown] ?? state.flown),
  };
}
const stateOf = (id: ImageryId) => (id.startsWith("state:") ? stateImagery(id.slice(6)) : null);

export function imageryInfo(id: ImageryId): ImageryInfo {
  const state = stateOf(id);
  if (state) {
    const text = stateImageryText(state);
    return { id, name: t("{state} imagery", { state: text.name }), detail: t("{detail} · {flown} · free from the state", { detail: text.detail, flown: text.flown }) };
  }
  switch (id) {
    case "esri":
      return { id, name: t("Esri World Imagery"), detail: t("Sharp almost everywhere on Earth · needs a free Esri key"), needs: "esri" };
    case "google":
      return { id, name: t("Google satellite"), detail: t("Worldwide · needs a Google Maps key"), needs: "google" };
    case "street":
      return { id, name: t("Street map"), detail: t("Streets and building outlines, worldwide · free") };
    case "usgs-naip":
      return { id, name: t("US aerial (NAIP) from USGS"), detail: t("The same photos, from USGS's own server · free") };
    case "usgs":
      return { id, name: t("USGS imagery"), detail: t("Nationwide, less detail up close · free") };
    case "terrain":
      return { id, name: t("Terrain"), detail: t("Shaded hills and hollows from USGS lidar · US · free") };
    default:
      return { id: "naip", name: t("US aerial (NAIP)"), detail: t("All lower 48 states · about 2 ft · free") };
  }
}

const currentT = t;

/**
 * The credit for a source, as shown on the map and under a saved drawing. Public-domain sources
 * don't legally need one, but their publishers ask for it; DC's (CC BY), OpenStreetMap's (ODbL),
 * Esri's and Google's terms require it. Google's is this only until Google says what to show for
 * what's on screen (googleViewportCredit), and when it can't be asked.
 */
export function imageryCredit(id: ImageryId, t: Translate = currentT): string {
  const state = stateOf(id);
  if (state) return state.state === "VA" ? t("Imagery courtesy of the Commonwealth of Virginia (VGIN)") : t("Imagery: {attribution}", { attribution: state.attribution });
  switch (id) {
    case "esri":
      return t("Powered by Esri · Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community");
    case "google":
      return t("Imagery ©Google");
    case "street":
      return t("Map data © OpenStreetMap contributors · © OpenMapTiles · OpenFreeMap");
    case "usgs-naip":
      return t("Imagery: USDA NAIP (public domain), courtesy of the U.S. Geological Survey");
    case "usgs":
      return t("Imagery courtesy of the U.S. Geological Survey (The National Map)");
    case "terrain":
      return t(ELEVATION_CREDIT);
    default:
      return t("Imagery: USDA NAIP (public domain), via Microsoft Planetary Computer");
  }
}

/** The keys Measure can use. `google_own`: the Google key is the company's own, from Settings > Maps. */
export interface UsableKeys extends MapKeys {
  google_own?: boolean;
}

/**
 * Where Auto looks, best first. With the company's own Google key, Google satellite at every zoom
 * (the picture saved with a drawing is still taken on free imagery: Google's terms don't allow
 * keeping one). Then, zoomed out, the USGS basemap (fast, nationwide). Zoomed in: the state's own
 * imagery, NAIP, the same NAIP photos from USGS's server (Microsoft's copy is a preview service with
 * no uptime promise), the USGS basemap, then, outside the US, Esri when there's a key, and the street
 * map, which loads anywhere. A Google key the deployment set for every company is a choice only:
 * Auto doesn't spend it.
 */
export function autoOrder(lng: number, lat: number, zoom: number, keys: UsableKeys): ImageryId[] {
  const google: ImageryId[] = googleFirst(keys) ? ["google"] : [];
  if (zoom < 11) return [...google, "usgs", "street"];
  return [...google, ...stateImageryAt(lng, lat).map(stateId), "naip", "usgs-naip", "usgs", ...(keys.esri_key ? (["esri"] as const) : []), "street"];
}

/** Auto starts on Google: the company added its own key. */
export const googleFirst = (keys: UsableKeys) => Boolean(keys.google_key && keys.google_own);

/**
 * The first source in autoOrder that has a picture here, skipping ones that aren't answering.
 * `probe` answers "ok", "empty" or "down" (the page caches it).
 */
export async function resolveAuto(
  lng: number, lat: number, zoom: number, keys: UsableKeys,
  probe: (id: ImageryId) => Promise<"ok" | "empty" | "down">,
  skip: (id: ImageryId) => boolean = () => false,
): Promise<{ id: ImageryId; passed: Array<{ id: ImageryId; why: "empty" | "down" }> }> {
  const passed: Array<{ id: ImageryId; why: "empty" | "down" }> = [];
  for (const id of autoOrder(lng, lat, zoom, keys)) {
    if (id === "street") return { id, passed };
    if (skip(id)) {
      passed.push({ id, why: "down" });
      continue;
    }
    // Zoomed out there's nothing to check: the USGS basemap covers the country, and Google the world.
    const result = zoom < 11 ? "ok" : await probe(id);
    if (result === "ok") return { id, passed };
    passed.push({ id, why: result });
  }
  return { id: "street", passed };
}

/** Keys from Settings > Maps, with the deployment's Google key as a fallback. */
export function mapKeys(settings: Record<string, unknown>, deploymentGoogleKey: string | null): UsableKeys {
  const maps = (settings.maps ?? {}) as MapKeys;
  const own = maps.google_key?.trim() || null;
  return { esri_key: maps.esri_key?.trim() || null, google_key: own || deploymentGoogleKey || null, google_own: Boolean(own) };
}

export const isImageryId = (value: unknown): value is ImageryId =>
  typeof value === "string" && (["naip", "usgs-naip", "usgs", "terrain", "esri", "google", "street"].includes(value) || (value.startsWith("state:") && Boolean(stateImagery(value.slice(6)))));

/** Esri and Google need their key; everything else is free. */
export const imageryUsable = (id: ImageryId, keys: MapKeys) => (id === "esri" ? Boolean(keys.esri_key) : id === "google" ? Boolean(keys.google_key) : true);

// ---------------------------------------------------------------------------------------------
// What Measure opens on: this person's pick (saved on this device), else the team's (Settings >
// Maps), else Auto. A default whose key was removed is passed over. State imagery isn't offered:
// Auto already uses it wherever there is some.
// ---------------------------------------------------------------------------------------------

export const DEFAULT_CHOICES: ImageryChoice[] = ["auto", "naip", "usgs", "terrain", "street", "esri", "google"];
const MY_DEFAULT_KEY = "crewtavo.measureImagery";

export const choiceName = (choice: ImageryChoice) => (choice === "auto" ? t(AUTO_NAME) : imageryInfo(choice).name);

function asDefault(value: unknown, keys: MapKeys): ImageryChoice | null {
  if (value === "auto") return "auto";
  return isImageryId(value) && DEFAULT_CHOICES.includes(value) && imageryUsable(value, keys) ? value : null;
}

/** The team's default from Settings > Maps, when it's still usable. */
export function teamDefault(settings: Record<string, unknown>, keys: MapKeys): ImageryChoice | null {
  return asDefault(((settings.maps ?? {}) as MapSettings).default_imagery, keys);
}

/** This person's own default on this device, when it's still usable. */
export function myDefault(keys: MapKeys): ImageryChoice | null {
  try {
    return asDefault(localStorage.getItem(MY_DEFAULT_KEY), keys);
  } catch {
    return null;
  }
}

/** Remember (or with null, go back to the team's) what Measure opens on, on this device. */
export function setMyDefault(choice: ImageryChoice | null) {
  try {
    if (choice) localStorage.setItem(MY_DEFAULT_KEY, choice);
    else localStorage.removeItem(MY_DEFAULT_KEY);
  } catch {
    // private mode: the team's default each time
  }
}

export function openingImagery(settings: Record<string, unknown>, keys: MapKeys): ImageryChoice {
  return myDefault(keys) ?? teamDefault(settings, keys) ?? "auto";
}

// ---------------------------------------------------------------------------------------------
// NAIP through Microsoft's Planetary Computer: a saved search over the NAIP collection, newest
// flight on top. Registering the same search always gives the same id, so the id below works even
// when registering can't be reached; registering again keeps it alive on their side.
// ---------------------------------------------------------------------------------------------

const PC = "https://planetarycomputer.microsoft.com/api/data/v1";
const NAIP_SEARCH = { collections: ["naip"], "filter-lang": "cql2-json", filter: { op: "=", args: [{ property: "collection" }, "naip"] }, sortby: [{ field: "datetime", direction: "desc" }] };
const KNOWN_NAIP_SEARCH = "a4af8950beff7827a890bb61534fc469";
let naipSearch: Promise<string> | null = null;

function naipSearchId(): Promise<string> {
  naipSearch ??= fetch(`${PC}/mosaic/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(NAIP_SEARCH), signal: AbortSignal.timeout(8000) })
    .then((r) => (r.ok ? r.json() : null))
    .then((body: { searchid?: string } | null) => body?.searchid || KNOWN_NAIP_SEARCH)
    .catch(() => KNOWN_NAIP_SEARCH);
  return naipSearch;
}

const naipTiles = (search: string) => `${PC}/mosaic/${search}/tiles/WebMercatorQuad/{z}/{x}/{y}@1x?collection=naip&assets=image&asset_bidx=image%7C1%2C2%2C3`;

// ---------------------------------------------------------------------------------------------
// Google: tiles need a session from the same key, good for about two weeks.
// ---------------------------------------------------------------------------------------------

const GOOGLE_SESSION_KEY = "crewtavo.googleTiles";

export class KeyError extends Error {
  constructor(message: string, readonly provider: "esri" | "google") {
    super(message);
  }
}

async function googleSession(key: string): Promise<string> {
  try {
    const saved = JSON.parse(sessionStorage.getItem(GOOGLE_SESSION_KEY) ?? "null") as { key: string; session: string; expiry: number } | null;
    if (saved && saved.key === key && saved.expiry * 1000 > Date.now() + 3600_000) return saved.session;
  } catch {
    /* storage blocked: ask Google again */
  }
  const res = await fetch(GOOGLE_SESSION_URL(key), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mapType: "satellite", language: navigator.language || "en-US", region: "US" }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!res) throw new KeyError(t("Couldn't reach Google. Check your internet connection."), "google");
  const body = (await res.json().catch(() => ({}))) as { session?: string; expiry?: string; error?: { message?: string; status?: string } };
  if (!res.ok || !body.session) throw new KeyError(googleKeyProblem(res.status, body.error), "google");
  try {
    sessionStorage.setItem(GOOGLE_SESSION_KEY, JSON.stringify({ key, session: body.session, expiry: Number(body.expiry) }));
  } catch {
    /* fine without it */
  }
  return body.session;
}

/**
 * What the map shows, as Google's viewport request takes it. The map counts zoom in 512-pixel
 * tiles and Google's tiles are 256, so the tiles in view are one level further in; the edges are
 * kept on the globe (Google takes each strictly inside its range), and a view wider than the world
 * asks about all of it.
 */
export function googleViewport(bounds: { north: number; south: number; east: number; west: number }, mapZoom: number): GoogleViewport {
  const inside = (value: number, limit: number) => Math.round(Math.min(limit, Math.max(-limit, value)) * 1e6) / 1e6;
  // 190 is the same meridian as -170.
  const wrap = (lng: number) => ((((lng + 180) % 360) + 360) % 360) - 180;
  const world = bounds.east - bounds.west >= 360;
  return {
    zoom: Math.min(22, Math.max(0, Math.floor(mapZoom) + 1)),
    north: inside(bounds.north, 89.999999),
    south: inside(bounds.south, 89.999999),
    east: world ? 179.999999 : inside(wrap(bounds.east), 179.999999),
    west: world ? -179.999999 : inside(wrap(bounds.west), 179.999999),
  };
}

/**
 * The data credit Google asks to be shown with its tiles for what's on screen (the viewport
 * request's `copyright`), asked with the session the tiles use. Null when Google can't be asked or
 * doesn't say: the map keeps the plain credit then.
 */
export async function googleViewportCredit(key: string, view: GoogleViewport): Promise<string | null> {
  let session: string;
  try {
    session = await googleSession(key);
  } catch {
    return null;
  }
  const res = await fetch(googleViewportUrl(key, session, view), { signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!res?.ok) return null;
  const body = (await res.json().catch(() => null)) as { copyright?: unknown } | null;
  return typeof body?.copyright === "string" && body.copyright.trim() ? body.copyright.trim() : null;
}

function googleKeyProblem(status: number, error?: { message?: string; status?: string }): string {
  const text = `${error?.status ?? ""} ${error?.message ?? ""}`;
  if (/not valid|API_KEY_INVALID/i.test(text)) return t("Google didn't accept this key. Check that you copied all of it.");
  if (/has not been used|disabled|SERVICE_DISABLED/i.test(text)) return t("This key can't load map tiles yet. In Google Cloud, turn on the Map Tiles API for the project this key belongs to.");
  if (/referer|referrer/i.test(text)) return t("This key is limited to other websites. In Google Cloud, add {origin} to the key's website restrictions.", { origin: location.origin });
  if (/billing/i.test(text)) return t("Google needs a billing account on this key's project before it serves map tiles.");
  if (status === 403) return t("Google refused this key for map tiles. Check that the Map Tiles API is allowed for it.");
  return t("Google's map tiles aren't working with this key right now.");
}

// ---------------------------------------------------------------------------------------------
// Checking keys (Settings > Maps). Each answers with a sentence to show, or null when it works.
// ---------------------------------------------------------------------------------------------

export async function checkEsriKey(key: string): Promise<string | null> {
  const res = await fetch(esriImageryInfo(key), { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!res) return t("Couldn't reach Esri to check the key. Check your internet connection and try again.");
  const body = (await res.json().catch(() => ({}))) as { error?: { code?: number; message?: string } };
  if (res.ok && !body.error) return null;
  const code = body.error?.code ?? res.status;
  const message = body.error?.message ?? "";
  if (code === 498 || code === 499 || /invalid token/i.test(message)) return t("Esri didn't accept this key. Check that you copied all of it (it starts with AAPT or AAPK).");
  if (/referer|referrer/i.test(message)) return t("This key is limited to other websites. In your Esri key's settings, add {origin} as a referrer.", { origin: location.origin });
  if (code === 403 || /privilege|permission/i.test(message)) return t("This key isn't allowed to load basemaps. In Esri, edit the key and tick Basemaps under Location services.");
  return t("Esri said: {message}", { message: message || t("error {code}", { code }) });
}

export async function checkGoogleKey(key: string): Promise<string | null> {
  try {
    sessionStorage.removeItem(GOOGLE_SESSION_KEY);
  } catch {
    /* nothing saved */
  }
  try {
    await googleSession(key);
    return null;
  } catch (error) {
    return error instanceof KeyError ? error.message : t("Couldn't check the key. Try again.");
  }
}

// ---------------------------------------------------------------------------------------------
// MapLibre sources
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// Elevation (USGS 3DEP): terrain, slope and contours, drawn by USGS for each tile.
// ---------------------------------------------------------------------------------------------

export const ELEVATION_CREDIT = msg("Elevation courtesy of the U.S. Geological Survey (3D Elevation Program)");
const DEP = `${DEP_SERVICE}/exportImage`;
// 512px tiles: USGS draws each one on its own, so bigger tiles mean fewer seams between them.
const depTiles = (rule: object, format: "jpg" | "png") =>
  `${DEP}?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&format=${format}&transparent=true&renderingRule=${encodeURIComponent(JSON.stringify(rule))}&f=image`;
const depSource = (tiles: string, attribution: string): RasterSourceSpecification =>
  // Drawn on request from about 1 m elevation, so it stays sharp up close.
  ({ type: "raster", tiles: [tiles], tileSize: 512, minzoom: 10, maxzoom: 20, bounds: US_BOX, attribution });

/** Slope classes, by grade (rise over run), with the colors the map and its legend use. */
export const SLOPE_CLASSES = [
  { upTo: 2, color: "#60a5fa", label: msg("Flat, under 2%"), note: msg("water can sit") },
  { upTo: 5, color: "#4ade80", label: "2–5%", note: msg("gentle") },
  { upTo: 10, color: "#facc15", label: "5–10%", note: msg("noticeable") },
  { upTo: STEEP_GRADE, color: "#fb923c", label: "10–33%", note: msg("hilly") },
  { upTo: Infinity, color: "#ef4444", label: msg("Over 33%"), note: msg("steeper than 3:1, hard to mow") },
] as const;

function slopeRule() {
  const degrees = (grade: number) => (grade === Infinity ? 90 : (Math.atan(grade / 100) * 180) / Math.PI);
  const ranges = SLOPE_CLASSES.flatMap((c, i) => [i ? degrees(SLOPE_CLASSES[i - 1].upTo) : 0, degrees(c.upTo)]);
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return {
    rasterFunction: "Colormap",
    rasterFunctionArguments: {
      Colormap: SLOPE_CLASSES.map((c, i) => [i + 1, ...rgb(c.color)]),
      Raster: {
        rasterFunction: "Remap",
        rasterFunctionArguments: { InputRanges: ranges, OutputValues: SLOPE_CLASSES.map((_, i) => i + 1), Raster: { rasterFunction: "Slope", rasterFunctionArguments: { ZFactor: 1, SlopeType: 1 } } },
        variableName: "Raster",
      },
    },
    variableName: "Raster",
  };
}

export type OverlayId = "slope" | "contours";
export const OVERLAYS: Record<OverlayId, { name: string; detail: string; opacity: number }> = {
  slope: { name: msg("Slope"), detail: msg("How steep the ground is, by color · US"), opacity: 0.5 },
  contours: { name: msg("Contour lines"), detail: msg("Every 2 ft of rise · US"), opacity: 0.9 },
};
export function overlaySource(id: OverlayId): RasterSourceSpecification {
  const tiles = id === "slope" ? depTiles(slopeRule(), "png") : depTiles({ rasterFunction: "Preset 2ft Contour Interval" }, "png"); // i18n-ignore: USGS's own raster-function name.
  return depSource(tiles, t(ELEVATION_CREDIT));
}

const USGS = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}";
const USGS_NAIP = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=256,256&format=jpg&f=image";

export async function rasterSource(id: ImageryId, keys: MapKeys): Promise<RasterSourceSpecification | null> {
  const attribution = imageryCredit(id);
  const state = stateOf(id);
  if (state) return { type: "raster", tiles: [stateTileUrl(state)], tileSize: 256, maxzoom: state.maxZoom, bounds: state.bounds, attribution };
  switch (id) {
    case "esri":
      if (!keys.esri_key) throw new KeyError(t("Esri imagery needs a key. An admin can add one in Settings > Maps."), "esri");
      return { type: "raster", tiles: [esriImageryTiles(keys.esri_key)], tileSize: 512, maxzoom: 19, attribution };
    case "google":
      if (!keys.google_key) throw new KeyError(t("Google satellite needs a key. An admin can add one in Settings > Maps."), "google");
      // No attribution here: the map shows Google's logo and its credit for what's on screen itself,
      // where it can't be folded away (googleAttribution.ts).
      return { type: "raster", tiles: [googleSatelliteTiles(keys.google_key, await googleSession(keys.google_key))], tileSize: 256, maxzoom: 21 };
    case "street":
      return null; // drawn from the street map's own layers
    case "usgs":
      // USGS's cache stops at zoom 16; the map stretches it past that.
      return { type: "raster", tiles: [USGS], tileSize: 256, maxzoom: 16, attribution };
    case "usgs-naip":
      return { type: "raster", tiles: [USGS_NAIP], tileSize: 256, maxzoom: 18, attribution };
    case "terrain":
      return { ...depSource(depTiles({ rasterFunction: "Hillshade Multidirectional" }, "jpg"), attribution), minzoom: 0 };
    default:
      // NAIP's pixels are about 2 ft, so past zoom 18 the map stretches what it has.
      return { type: "raster", tiles: [naipTiles(await naipSearchId())], tileSize: 256, maxzoom: 18, attribution };
  }
}

/**
 * Whether the picture under a point has anything in it: "ok", "empty" (outside what the source
 * covers: no tile, a blank one, or a picture that's one colour all over) or "down" (the server
 * didn't answer). Looks at one tile, so it's cheap to ask after a pan.
 */
export async function probeImagery(id: ImageryId, keys: MapKeys, lng: number, lat: number, zoom = 17): Promise<"ok" | "empty" | "down"> {
  if (id === "street") return "ok";
  let source: RasterSourceSpecification | null;
  try {
    source = await rasterSource(id, keys);
  } catch {
    return "down";
  }
  if (!source?.tiles?.[0]) return "ok";
  const z = Math.min(zoom, source.maxzoom ?? zoom);
  const n = 2 ** z;
  const x = Math.floor(((lng + 180) / 360) * n);
  const s = Math.sin((lat * Math.PI) / 180);
  const y = Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n);
  const size = (2 * 20037508.342789244) / n;
  const bbox = [x * size - 20037508.342789244, 20037508.342789244 - (y + 1) * size, (x + 1) * size - 20037508.342789244, 20037508.342789244 - y * size].join(",");
  const url = source.tiles[0].replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y)).replace("{bbox-epsg-3857}", bbox);
  const res = await fetch(url, { signal: AbortSignal.timeout(12_000) }).catch(() => null);
  if (!res) return "down";
  if (res.status === 204 || res.status === 404) return "empty";
  if (!res.ok) return res.status >= 500 ? "down" : "empty";
  const body = await res.arrayBuffer().catch(() => new ArrayBuffer(0));
  // A blank tile is a few hundred bytes; a picture is thousands.
  if (body.byteLength <= 1200) return "empty";
  // Big enough to be a picture, but a server that draws on request can send a whole one of nothing
  // (Maryland's: 1,686 bytes of black for a house in Virginia). Looked at where the browser can
  // decode it (tileCheck.ts); where it can't, its size has to do.
  const pixels = await tilePixels(new Blob([body], { type: res.headers.get("content-type") ?? "" }));
  return pixels && flatPicture(pixels) ? "empty" : "ok";
}
