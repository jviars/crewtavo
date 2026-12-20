/**
 * The title Measure gives a drawing nobody has named. It's generated, not typed: the drawing keeps
 * the English ("Measurement") as measurements always have, while a screen in Spanish shows it
 * translated. An address or name it picks up (a street, a client) is content, and saves as it is.
 */
import type { Translate } from "@crewtavo/core/i18n";
import { REPORT_TITLE } from "@crewtavo/core/roofing";
import { msg, t } from "@/lib/i18n";

export const GENERATED_MEASUREMENT_TITLE = msg("Measurement");
const GENERATED_REPORT_TITLE = msg("Roof measurements from a report");

/** Whether a saved title is Measure's generated one. */
export const isGeneratedMeasurementTitle = (title: string) => title.trim() === GENERATED_MEASUREMENT_TITLE;

/** A generated measurement title in the reader's language; a named measurement stays as typed. */
export function localizedMeasurementTitle(title: string, translate: Translate = t): string {
  if (title.trim() === REPORT_TITLE) return translate(GENERATED_REPORT_TITLE);
  return isGeneratedMeasurementTitle(title) ? translate(GENERATED_MEASUREMENT_TITLE) : title;
}

/** The title a measurement is saved with: Measure's generated one in English, anything else as it reads. */
export function measurementTitleForSave(title: string, generated: boolean): string {
  return generated ? GENERATED_MEASUREMENT_TITLE : title.trim() || GENERATED_MEASUREMENT_TITLE;
}
