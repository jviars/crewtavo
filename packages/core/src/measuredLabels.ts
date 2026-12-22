/**
 * Measurement labels the app made up ("Area 1", "Eave 2", an OpenStreetMap building's "Building")
 * in the reader's language, wherever they're read: Measure, a client's page, the send dialog and an
 * assistant's card. They are saved in English as measurements always have; words somebody typed stay
 * exactly as typed.
 */
import { english, msg, type Translate } from "./i18n";
import { LAWN_ITEMS } from "./lawn";
import { PAVING_ITEMS } from "./paving";
import { REPORT_ROOF } from "./roofing";

const GENERATED_BUILDING = /^Building(?: [1-9]\d*)?$/;
const BUILDING = msg("Building");
const BUILDING_NUMBER = msg("Building {number}");

/** The generated English building name in a saved label, or null when the words are someone's own. */
export function generatedBuildingName(label: string): string | null {
  const name = label.trim();
  return GENERATED_BUILDING.test(name) ? name : null;
}

/** A generated English building name in the reader's language. */
export function localizedBuildingName(name: string, t: Translate): string {
  const number = /^Building ([1-9]\d*)$/.exec(name)?.[1];
  return number ? t(BUILDING_NUMBER, { number: Number(number) }) : t(BUILDING);
}

const MEASURED_ITEM_WORDS: Record<string, string> = Object.fromEntries([...PAVING_ITEMS, ...LAWN_ITEMS].map((item) => [english(item.name), item.name]));

const MEASURED_WORDS: Record<string, string> = {
  ...MEASURED_ITEM_WORDS,
  Cutout: msg("Cutout"),
  Area: msg("Area", "measure"),
  Line: msg("Line", "measure"),
  Length: msg("Length", "measure"),
  Count: msg("Count", "measure"),
  Eave: msg("Eave", "measure"),
  Rake: msg("Rake", "measure"),
  Ridge: msg("Ridge", "measure"),
  Hip: msg("Hip", "measure"),
  Valley: msg("Valley", "measure"),
};

const MEASURED_LABEL = new RegExp(`^(${Object.keys(MEASURED_WORDS)
  .sort((a, b) => b.length - a.length)
  .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|")}) (\\d+)$`);

/** A measurement's made-up label in the reader's language; one somebody renamed stays as typed. */
export function localizedMeasuredLabel(label: string, t: Translate): string {
  if (label === "Roof area") return t("Roof area");
  if (label === REPORT_ROOF) return t("Roof (from a report)");
  const building = generatedBuildingName(label);
  if (building) return localizedBuildingName(building, t);
  const made = MEASURED_LABEL.exec(label);
  return made ? `${t(MEASURED_WORDS[made[1]!] ?? made[1]!)} ${made[2]}` : label;
}
