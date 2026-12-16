/**
 * A paving project's title for display. Titles are business data and stay as typed, but the two
 * titles NewTakeoffDialog makes itself ("Paving takeoff", "Paving at 12 Main St") are app wording
 * saved in canonical English; those read in the reader's language, with the street inside unchanged.
 */
import { PAVING_CALCULATOR_ES } from "@crewtavo/core/paving";
import { t } from "@/lib/i18n";

// i18n-ignore: canonical saved English, translated by shape where shown
export const GENERATED_PAVING_TITLE = "Paving takeoff";
const PAVING_AT = /^Paving at (.+)$/;

const STANDARD_JOBS = ["Paving", ...Object.keys(PAVING_CALCULATOR_ES.jobs)].sort((a, b) => b.length - a.length);

/** A calculator quote's generated title for saving: canonical English, or Spanish for a Spanish starter setup. */
export function pavingQuoteTitleForSave(job: string, street: string | null, locale: unknown): string {
  if (locale === "es") return street ? PAVING_CALCULATOR_ES.titleAt(job, street) : job;
  // i18n-ignore: canonical saved English, translated by shape where shown
  return street ? `${job} at ${street}` : job;
}

/** A standard job name in a generated title: the work, not the nav's shorter "Pavimento". */
const standardJobText = (job: string) => (job === "Paving" ? t("Paving", { context: "calculator" }) : t(job));

/** The title as it reads on screen. Any other name someone typed stays exactly as typed. */
export function pavingQuoteTitleText(title: string): string {
  if (title === GENERATED_PAVING_TITLE) return t("Paving takeoff");
  const paving = PAVING_AT.exec(title)?.[1];
  if (paving) return t("Paving at {street}", { street: paving });
  for (const job of STANDARD_JOBS) {
    if (title === job) return standardJobText(job);
    if (title.startsWith(`${job} at `)) return t("{job} at {street}", { job: standardJobText(job), street: title.slice(job.length + 4) });
  }
  return title;
}
