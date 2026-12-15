/**
 * Why a roof can't be measured from the air, as it's saved on the quote: the chosen reason in its
 * canonical English (so existing rows and notifications agree), then any note the office typed.
 * The chosen reason is app wording, so it translates where it's shown; the note stays as typed.
 */
import { msg, t } from "@/lib/i18n";

export const MEASURE_ON_SITE_REASONS = [msg("Trees cover the roof"), msg("The aerial is old or blurry"), msg("Too cut up to trace"), msg("Something else")] as const;
export const OTHER_MEASURE_ON_SITE_REASON = MEASURE_ON_SITE_REASONS[3];

/** "Trees cover the roof. The back half is under the oaks", or just the note for something else. */
export function onSiteReason(choice: string, note: string): string {
  const said = note.trim();
  if (choice === OTHER_MEASURE_ON_SITE_REASON) return said;
  return said ? `${choice}. ${said}` : choice;
}

/** The saved reason in the screen's language: the app's chosen reason translated, the office's note as typed. */
export function localizedOnSiteReason(reason: string): string {
  const trimmed = reason.trim();
  // It is inserted before the sentence's own period, so a trailing one doesn't double.
  const text = trimmed.replace(/[.!?]+$/, "");
  for (const choice of MEASURE_ON_SITE_REASONS.slice(0, 3)) {
    if (text === choice) return t(choice);
    if (text.startsWith(`${choice}. `)) return `${t(choice)}. ${text.slice(choice.length + 2)}`;
  }
  return text;
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** The reason as a lowercase fragment in a list. A typed "something else" is data, so Spanish leaves it as typed. */
export function localizedOnSiteReasonFragment(reason: string): string {
  const text = localizedOnSiteReason(reason);
  if (t.locale === "en") return lowerFirst(text);
  const fixed = MEASURE_ON_SITE_REASONS.slice(0, 3).some((choice) => {
    const local = t(choice);
    return text === local || text.startsWith(`${local}. `);
  });
  return fixed ? lowerFirst(text) : text;
}
