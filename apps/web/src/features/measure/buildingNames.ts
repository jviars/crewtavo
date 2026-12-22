/**
 * The names Measure gives building outlines from OpenStreetMap. They're generated, not typed: the
 * drawing keeps the English ("Building", "Building 2") as measurements always have, while the map
 * and a client page show them in the reader's language.
 */
import type { Translate } from "@crewtavo/core/i18n";
import { localizedBuildingName as buildingName } from "@crewtavo/core/measuredLabels";
import { t } from "@/lib/i18n";

export { generatedBuildingName } from "@crewtavo/core/measuredLabels";

/** A generated English building name in the reader's language. */
export const localizedBuildingName = (name: string, translate: Translate = t): string => buildingName(name, translate);

/** The label a shape is saved with: a generated building's English, typed words as typed, else its generated English name. */
export function labelForSave(typedLabel: string | undefined, generatedBuilding: string | undefined, generatedName: string | undefined): string | undefined {
  const typed = typedLabel?.trim();
  return typed ? generatedBuilding ?? typed : generatedName;
}
