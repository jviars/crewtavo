/**
 * Measurement labels the app made up ("Area 1", "Eave 2", an OpenStreetMap building's "Building")
 * in the reader's language. They are saved in English as measurements always have; words somebody
 * typed stay exactly as typed.
 */
import { LAWN_ITEMS } from "@crewtavo/core/lawn";
import { REPORT_ROOF } from "@crewtavo/core/roofing";
import { PAVING_ITEMS } from "@crewtavo/core/paving";
import { english, msg, t } from "@/lib/i18n";
import { generatedBuildingName, localizedBuildingName } from "./buildingNames";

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
export function localizedMeasuredLabel(label: string): string {
  if (label === "Roof area") return t("Roof area");
  if (label === REPORT_ROOF) return t("Roof (from a report)");
  const building = generatedBuildingName(label);
  if (building) return localizedBuildingName(building);
  const made = MEASURED_LABEL.exec(label);
  return made ? `${t(MEASURED_WORDS[made[1]!] ?? made[1]!)} ${made[2]}` : label;
}
