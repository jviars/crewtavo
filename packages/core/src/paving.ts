/**
 * Paving takeoff items: what a shape on the measuring map is (asphalt, a striped line, an ADA stall),
 * so a paving takeoff can price each kind of work on its own line. A shape carries its item in its
 * GeoJSON properties (`item`); the totals per item are the formula values below, used by quote
 * formulas like any other measurement value (FORMULA_VARIABLES).
 *
 * Stall rows save clicking every stall: a line drawn along the front of a row of stalls counts one
 * stall per STALL_WIDTH_FT and the painted lines between them, STALL_LINE_FT each.
 */
import { msg } from "./i18n";
import type { Section } from "./geo";
import { lawnItem } from "./lawn";

/** "cutout": drawn with Cut out, so it comes out of the areas under it (a lawn's beds, lawn.ts). */
export type PavingGeometry = "area" | "line" | "count" | "cutout";

/** A takeoff item: paving's, or a lawn's (lawn.ts). */
export interface PavingItem {
  id: string;
  name: string;
  group: string;
  geometry: PavingGeometry;
  /** On the map, in the legend and on the takeoff sheet. Bright enough to read on asphalt. */
  color: string;
  /** One line on how to draw it. */
  hint: string;
}

export const PAVING_GROUPS = [msg("Pavement"), msg("Sealcoat and repair"), msg("Striping"), msg("Curb and site")] as const;
export type PavingGroup = (typeof PAVING_GROUPS)[number];

/** Standard stall: 9 ft wide, with an 18 ft line between neighbors. */
export const STALL_WIDTH_FT = 9;
export const STALL_LINE_FT = 18;

export const PAVING_ITEMS: readonly PavingItem[] = [
  { id: "asphalt", name: msg("Asphalt"), group: msg("Pavement"), geometry: "area", color: "#3b82f6", hint: msg("Outline the asphalt. Cut out islands and buildings.") },
  { id: "concrete", name: msg("Concrete"), group: msg("Pavement"), geometry: "area", color: "#f472b6", hint: msg("Sidewalks, pads and aprons.") },
  { id: "gravel", name: msg("Gravel"), group: msg("Pavement"), geometry: "area", color: "#d97706", hint: msg("Gravel or stone surfaces.") },
  { id: "sealcoat", name: msg("Sealcoat area"), group: msg("Sealcoat and repair"), geometry: "area", color: "#8b5cf6", hint: msg("Only when part of the asphalt gets sealed; otherwise all of it does.") },
  { id: "patch", name: msg("Patch"), group: msg("Sealcoat and repair"), geometry: "area", color: "#f97316", hint: msg("Potholes and failed spots to cut out and patch.") },
  { id: "overlay", name: msg("Mill and overlay"), group: msg("Sealcoat and repair"), geometry: "area", color: "#14b8a6", hint: msg("Areas to mill and pave over.") },
  { id: "crack", name: msg("Crack seal"), group: msg("Sealcoat and repair"), geometry: "line", color: "#fb923c", hint: msg("Trace the cracks to fill.") },
  { id: "stall_row", name: msg("Stall row"), group: msg("Striping"), geometry: "line", color: "#ffffff", hint: msg("Draw along the front of a row: one stall every 9 ft, with its 18 ft lines.") },
  { id: "stall", name: msg("Stall"), group: msg("Striping"), geometry: "count", color: "#e2e8f0", hint: msg("Tap single stalls that aren't in a row.") },
  { id: "ada_stall", name: msg("ADA stall"), group: msg("Striping"), geometry: "count", color: "#60a5fa", hint: msg("Tap each accessible stall.") },
  { id: "stripe_white", name: msg("White line"), group: msg("Striping"), geometry: "line", color: "#f8fafc", hint: msg("Lane lines and other white striping.") },
  { id: "stripe_yellow", name: msg("Yellow line"), group: msg("Striping"), geometry: "line", color: "#facc15", hint: msg("Yellow striping and curb paint.") },
  { id: "stripe_blue", name: msg("Blue line"), group: msg("Striping"), geometry: "line", color: "#2563eb", hint: msg("ADA aisle and access striping.") },
  { id: "stripe_red", name: msg("Red line"), group: msg("Striping"), geometry: "line", color: "#dc2626", hint: msg("Fire lanes.") },
  { id: "crosswalk", name: msg("Crosswalk"), group: msg("Striping"), geometry: "line", color: "#5eead4", hint: msg("Draw across the crosswalk: its length.") },
  { id: "stop_bar", name: msg("Stop bar"), group: msg("Striping"), geometry: "line", color: "#fca5a5", hint: msg("Draw along each stop bar.") },
  { id: "arrow", name: msg("Arrow"), group: msg("Striping"), geometry: "count", color: "#fde047", hint: msg("Tap each arrow.") },
  { id: "symbol", name: msg("Stencil or symbol"), group: msg("Striping"), geometry: "count", color: "#c084fc", hint: msg("ADA symbols, FIRE LANE, STOP and other stencils.") },
  { id: "curb", name: msg("Curb"), group: msg("Curb and site"), geometry: "line", color: "#a3e635", hint: msg("Curb and gutter, along its face.") },
  { id: "wheel_stop", name: msg("Wheel stop"), group: msg("Curb and site"), geometry: "count", color: "#f59e0b", hint: msg("Tap each wheel stop.") },
  { id: "bollard", name: msg("Bollard"), group: msg("Curb and site"), geometry: "count", color: "#eab308", hint: msg("Tap each bollard.") },
  { id: "speed_bump", name: msg("Speed bump"), group: msg("Curb and site"), geometry: "count", color: "#fb7185", hint: msg("Tap each speed bump.") },
  { id: "drain", name: msg("Drain"), group: msg("Curb and site"), geometry: "count", color: "#22d3ee", hint: msg("Catch basins and drains.") },
];

const BY_ID = new Map(PAVING_ITEMS.map((item) => [item.id, item]));
export const pavingItem = (id: unknown): PavingItem | null => (typeof id === "string" ? BY_ID.get(id) ?? null : null);
/** A paving or lawn item, by its id. */
export const takeoffItem = (id: unknown): PavingItem | null => pavingItem(id) ?? lawnItem(id);

/** Whether an item can be drawn as this kind of shape (an area item on an area, and so on). */
export function itemFits(id: unknown, kind: Section["kind"]): boolean {
  const item = takeoffItem(id);
  if (!item) return false;
  return item.geometry === "area" ? kind === "Area" : item.geometry === "cutout" ? kind === "Cutout" : item.geometry === "line" ? kind === "Length" : kind === "Count";
}

/** Stalls along a stall row of this length: one per 9 ft, rounded. */
export const stallsAlong = (lengthFt: number) => Math.max(0, Math.round(lengthFt / STALL_WIDTH_FT));
/** Painted feet in a stall row: the line on each side of every stall. */
export const stallRowStripeFt = (lengthFt: number) => {
  const stalls = stallsAlong(lengthFt);
  return stalls ? (stalls + 1) * STALL_LINE_FT : 0;
};

/**
 * Values a paving takeoff gives formulas, with what each one means for the Price list's help and
 * assistants. Square feet are after cutouts; lines are feet along the map.
 */
export const PAVING_VARIABLES = {
  asphalt_sqft: msg("Asphalt, sq ft (every area, when a drawing marks none as an item)"),
  asphalt_sqyd: msg("Asphalt, sq yd"),
  concrete_sqft: msg("Concrete, sq ft"),
  gravel_sqft: msg("Gravel, sq ft"),
  sealcoat_sqft: msg("Sealcoat areas, sq ft (all the asphalt when none are drawn)"),
  patch_sqft: msg("Patch areas, sq ft"),
  overlay_sqft: msg("Mill and overlay areas, sq ft"),
  crack_ft: msg("Crack seal, ft"),
  curb_ft: msg("Curb, ft"),
  stripe_ft: msg("All painted lines, ft (white, yellow, blue and red lines, and the lines in stall rows)"),
  stripe_white_ft: msg("White lines, ft, with stall rows"),
  stripe_yellow_ft: msg("Yellow lines, ft"),
  stripe_blue_ft: msg("Blue lines, ft"),
  stripe_red_ft: msg("Red lines, ft"),
  crosswalk_ft: msg("Crosswalks, ft"),
  stop_bar_ft: msg("Stop bars, ft"),
  stalls: msg("Stalls, ADA stalls included (single stalls and stall rows)"),
  ada_stalls: msg("ADA stalls"),
  arrows: msg("Arrows"),
  symbols: msg("Stencils and symbols"),
  wheel_stops: msg("Wheel stops"),
  bollards: msg("Bollards"),
  speed_bumps: msg("Speed bumps"),
  drains: msg("Drains"),
} as const;
export type PavingVariable = keyof typeof PAVING_VARIABLES;
export const PAVING_VARIABLE_NAMES = Object.keys(PAVING_VARIABLES) as PavingVariable[];

/** Made-up values for checking a formula that uses paving values (Settings → Price list). */
export const PAVING_SAMPLE: Record<PavingVariable, number> = {
  asphalt_sqft: 20_000, asphalt_sqyd: 2222.2, concrete_sqft: 1200, gravel_sqft: 300, sealcoat_sqft: 20_000, patch_sqft: 150, overlay_sqft: 2500,
  crack_ft: 600, curb_ft: 400, stripe_ft: 1500, stripe_white_ft: 1300, stripe_yellow_ft: 150, stripe_blue_ft: 50, stripe_red_ft: 0,
  crosswalk_ft: 60, stop_bar_ft: 24, stalls: 64, ada_stalls: 3, arrows: 6, symbols: 4, wheel_stops: 10, bollards: 2, speed_bumps: 1, drains: 2,
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Each paving value for a saved or live drawing (its sections, as summarizeFeatureCollection makes them). */
export function pavingQuantities(sections: readonly Section[]): Record<PavingVariable, number> {
  const sum = (item: string) => sections.reduce((total, s) => (s.item === item ? total + Number(s.value) : total), 0);
  const count = (item: string) => sections.reduce((total, s) => (s.item === item && s.kind === "Count" ? total + Number(s.value) : total), 0);
  const rows = sections.filter((s) => s.item === "stall_row");
  const rowStalls = rows.reduce((total, s) => total + stallsAlong(Number(s.value)), 0);
  const rowLines = rows.reduce((total, s) => total + stallRowStripeFt(Number(s.value)), 0);
  const areas = sections.filter((s) => s.kind === "Area");
  // An older drawing (or one drawn without items) still prices: every area counts as asphalt.
  const asphalt = areas.some((s) => pavingItem(s.item)) ? sum("asphalt") : areas.reduce((t, s) => t + Number(s.value), 0);
  const sealcoat = sum("sealcoat");
  const lines = { white: sum("stripe_white") + rowLines, yellow: sum("stripe_yellow"), blue: sum("stripe_blue"), red: sum("stripe_red") };
  const adaStalls = count("ada_stall");
  return {
    asphalt_sqft: round2(asphalt),
    asphalt_sqyd: round2(asphalt / 9),
    concrete_sqft: round2(sum("concrete")),
    gravel_sqft: round2(sum("gravel")),
    sealcoat_sqft: round2(sealcoat > 0 ? sealcoat : asphalt),
    patch_sqft: round2(sum("patch")),
    overlay_sqft: round2(sum("overlay")),
    crack_ft: round2(sum("crack")),
    curb_ft: round2(sum("curb")),
    stripe_ft: round2(lines.white + lines.yellow + lines.blue + lines.red),
    stripe_white_ft: round2(lines.white),
    stripe_yellow_ft: round2(lines.yellow),
    stripe_blue_ft: round2(lines.blue),
    stripe_red_ft: round2(lines.red),
    crosswalk_ft: round2(sum("crosswalk")),
    stop_bar_ft: round2(sum("stop_bar")),
    stalls: count("stall") + adaStalls + rowStalls,
    ada_stalls: adaStalls,
    arrows: count("arrow"),
    symbols: count("symbol"),
    wheel_stops: count("wheel_stop"),
    bollards: count("bollard"),
    speed_bumps: count("speed_bump"),
    drains: count("drain"),
  };
}

/** One item's total, the way the takeoff shows it: sq ft, feet, or a count (stall rows count stalls). */
export function itemTotal(sections: readonly Section[], id: string): { value: number; unit: "sq ft" | "ft" | "ea" } {
  const item = takeoffItem(id);
  const mine = sections.filter((s) => s.item === id);
  if (id === "stall_row") return { value: mine.reduce((t, s) => t + stallsAlong(Number(s.value)), 0), unit: "ea" };
  // A cutout item (a lawn's bed) counts whole, not only the part it took out of the lawn.
  const value = round2(mine.reduce((t, s) => t + Number(item?.geometry === "cutout" ? s.uncut_value ?? s.value : s.value), 0));
  return { value, unit: item?.geometry === "area" || item?.geometry === "cutout" ? "sq ft" : item?.geometry === "line" ? "ft" : "ea" };
}

/** Whether a drawing is a paving takeoff: any shape marked as a paving item. */
export const isPavingTakeoff = (sections: readonly Pick<Section, "item">[]) => sections.some((s) => pavingItem(s.item));

// ---------------------------------------------------------------------------------------------
// The paving calculator's Spanish starter content
// ---------------------------------------------------------------------------------------------

/**
 * The standard calculator setup written in Spanish, and the fixed words its scope sentence is built
 * with. This is starter business data (like presetsEs.ts), not screen copy, so it is written out
 * here rather than read from the catalog; es/lines.ts uses the same table for canonical English
 * scopes saved before the calculator had Spanish.
 */
export const PAVING_CALCULATOR_ES = {
  words: { paving: "Pavimentación", takeoff: "Medición de pavimento", item: "Artículo", other: "Otro", materials: "Materiales", job: "Trabajo" },
  items: {
    "Top coat asphalt": "Asfalto de capa de rodadura",
    "Intermediate asphalt": "Asfalto intermedio",
    "Base asphalt": "Asfalto de base",
    "Crusher run base stone (21A)": "Base de piedra triturada (21A)",
    "Chip stone, 3/8 inch (#8), top layer": "Piedra triturada de 3/8 de pulgada (#8), capa superior",
    "Chip stone, 3/4 inch (#68), prime coat": "Piedra triturada de 3/4 de pulgada (#68), capa de imprimación",
    "Liquid asphalt emulsion (CRS-2)": "Emulsión asfáltica líquida (CRS-2)",
    Milling: "Fresado",
    Fabric: "Geotela",
    "Saw cutting": "Corte con sierra",
    "Full crew": "Cuadrilla completa",
    "Half crew": "Media cuadrilla",
    "Truck hire": "Camión contratado",
    Trucking: "Acarreo",
    Mobilization: "Movilización",
  },
  sections: {
    Asphalt: "Asfalto",
    "Stone and tar": "Piedra y brea",
    "Milling and prep": "Fresado y preparación",
    "Crew and trucks": "Cuadrilla y camiones",
  },
  choices: {
    "Tack coat": "Capa de adherencia",
    "Over existing tar": "Sobre asfalto existente",
    "New tar": "Asfalto nuevo",
  },
  jobs: {
    "Mill and overlay": "Fresado y sobrecapa",
    "New asphalt paving": "Pavimento asfáltico nuevo",
    "Tar and chip": "Riego asfáltico con grava",
    Gravel: "Grava",
  },
  units: { ton: ["tonelada", "toneladas"], gal: ["galón", "galones"], ft: ["pie", "pies"], ea: ["", ""] },
  scopeDepth: (value: string) => `, ${value} pulg de espesor`,
  scopeLead: (sqft: string, sqyd: string) => `${sqft} pies² (${sqyd} yardas²)`,
  titleAt: (job: string, street: string) => `${job} en ${street}`,
} as const;

// ---------------------------------------------------------------------------------------------
// Kinds of work on a job priced with the paving calculator
// ---------------------------------------------------------------------------------------------

/**
 * A job priced with the paving calculator has one line with no price list item behind it, so a
 * weather rule or a checklist for "Hot-mix asphalt surface" would never find it. Each calculator
 * item says which of these kinds of work it is (Paving → Calculator → Set up), the line keeps the
 * kinds it has (quote_line_items.parts, job_line_items.parts), and a weather rule or a checklist can
 * be for a kind. The database knows the same list (private.paving_work_label).
 */
export const PAVING_WORK = {
  // i18n-ignore: canonical weather-rule identity, translated where shown
  asphalt: msg("Hot-mix asphalt"),
  tar_chip: msg("Tar and chip"),
  sealcoat: msg("Sealcoat"),
  striping: msg("Striping"),
  stone: msg("Stone base and gravel"),
  milling: msg("Milling"),
} as const;
export type PavingWork = keyof typeof PAVING_WORK;
export const PAVING_WORK_IDS = Object.keys(PAVING_WORK) as PavingWork[];
export const isPavingWork = (value: unknown): value is PavingWork => typeof value === "string" && Object.hasOwn(PAVING_WORK, value);
/** What a weather rule for a kind of calculator work is called: "Hot-mix asphalt (paving calculator)". */
const PAVING_WORK_LABELS = {
  asphalt: msg("Hot-mix asphalt (paving calculator)"),
  tar_chip: msg("Tar and chip (paving calculator)"),
  sealcoat: msg("Sealcoat (paving calculator)"),
  striping: msg("Striping (paving calculator)"),
  stone: msg("Stone base and gravel (paving calculator)"),
  milling: msg("Milling (paving calculator)"),
} as const;
export const pavingWorkLabel = (work: PavingWork) => PAVING_WORK_LABELS[work];

/**
 * One of the calculator's items on a quote or job line, as the line keeps it (`parts`): how much of
 * it the bid has and what one costs. Weather rules and checklists go by `work`; job costs compare
 * logged materials with the ones marked `material`.
 */
export interface LinePart {
  id: string;
  name: string;
  unit: string;
  quantity: number;
  unit_cost: number;
  /** Bought by the ton or gallon, so load tickets can be checked against it. */
  material?: boolean;
  work?: PavingWork;
}

/** A line's parts as saved, with anything that isn't one dropped: they're JSON the office can write. */
export function lineParts(raw: unknown): LinePart[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((p): LinePart[] => {
    if (!p || typeof p !== "object") return [];
    const { id, name, unit, quantity, unit_cost, material, work } = p as Record<string, unknown>;
    if (typeof name !== "string" || !name.trim() || typeof unit !== "string") return [];
    const amount = Number(quantity);
    const cost = Number(unit_cost);
    if (!Number.isFinite(amount) || amount < 0 || !Number.isFinite(cost) || cost < 0) return [];
    return [{ id: typeof id === "string" ? id : name.trim(), name: name.trim(), unit, quantity: amount, unit_cost: cost, ...(material === true ? { material: true } : {}), ...(isPavingWork(work) ? { work } : {}) }];
  });
}

/** The kinds of calculator work on a job's or quote's lines. */
export function pavingWorkOn(lines: ReadonlyArray<{ parts?: unknown }>): PavingWork[] {
  return [...new Set(lines.flatMap((l) => lineParts(l.parts).flatMap((p) => (p.work && p.quantity > 0 ? [p.work] : []))))];
}
