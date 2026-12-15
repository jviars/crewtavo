/**
 * A roofing project's title for display. Titles are business data and stay as typed, but the two titles
 * NewTakeoffDialog makes itself ("Roof estimate", "Roof at 12 Oak St") are app wording saved in
 * canonical English; those read in the reader's language, with the street inside unchanged.
 */
import { t } from "@/lib/i18n";

// i18n-ignore: canonical saved English, translated by shape where shown
export const GENERATED_ROOF_TITLE = "Roof estimate";
const ROOF_AT = /^Roof at (.+)$/;

/** The title as it reads on screen. Any other name someone typed stays exactly as typed. */
export function roofingQuoteTitleText(title: string): string {
  if (title === GENERATED_ROOF_TITLE) return t("Roof estimate");
  const street = ROOF_AT.exec(title)?.[1];
  return street ? t("Roof at {street}", { street }) : title;
}
