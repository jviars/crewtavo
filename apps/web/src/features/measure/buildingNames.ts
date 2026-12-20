/**
 * The names Measure gives building outlines from OpenStreetMap. They're generated, not typed: the
 * drawing keeps the English ("Building", "Building 2") as measurements always have, while the map
 * and a client page show them in the reader's language.
 */
import type { Translate } from "@crewtavo/core/i18n";
import { msg, t } from "@/lib/i18n";

const GENERATED_BUILDING = /^Building(?: [1-9]\d*)?$/;
const BUILDING = msg("Building");
const BUILDING_NUMBER = msg("Building {number}");

/** The generated English building name in a saved label, or null when the words are someone's own. */
export function generatedBuildingName(label: string): string | null {
  const name = label.trim();
  return GENERATED_BUILDING.test(name) ? name : null;
}

/** A generated English building name in the reader's language. */
export function localizedBuildingName(name: string, translate: Translate = t): string {
  const number = /^Building ([1-9]\d*)$/.exec(name)?.[1];
  return number ? translate(BUILDING_NUMBER, { number: Number(number) }) : translate(BUILDING);
}

/** The label a shape is saved with: a generated building's English, typed words as typed, else its generated English name. */
export function labelForSave(typedLabel: string | undefined, generatedBuilding: string | undefined, generatedName: string | undefined): string | undefined {
  const typed = typedLabel?.trim();
  return typed ? generatedBuilding ?? typed : generatedName;
}
