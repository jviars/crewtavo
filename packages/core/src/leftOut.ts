/**
 * Why a package line was left off a roof estimate, in the reader's language, wherever the office is
 * asked about it: the send dialog, and the card of an assistant that sends one. The server writes the
 * reason in English (roofing.ts leftOutReason, and old quotes keep it that way); only the fixed
 * sentence around the roof edges is translated here. Service names, formulas and anything someone
 * typed stay as they are.
 */
import { msg, type Translate } from "./i18n";
import { translateError } from "./i18n/patterns";

const EDGE_WORDS: Record<string, string> = {
  eaves: msg("Eaves", "measure"),
  rakes: msg("Rakes", "measure"),
  ridges: msg("Ridges", "measure"),
  hips: msg("Hips", "measure"),
  valleys: msg("Valleys", "measure"),
};

/** "eaves, rakes or valleys" in the reader's language, or null when the words aren't the generated ones. */
function negativeEdges(words: string, t: Translate): string | null {
  // English keeps the server's exact words ("eaves, rakes or valleys"); only Spanish uses ni.
  if (t.locale === "en") return words;
  const edges = words.split(/, | or /).map((word) => EDGE_WORDS[word]);
  if (edges.some((edge) => !edge)) return null;
  const localized = edges.map((edge) => t(edge!).toLowerCase());
  return localized.length === 1 ? localized[0]! : `${localized.slice(0, -1).join(", ")} ni ${localized.at(-1)}`;
}

/** A left-off reason for display: exact server sentences by pattern, and the generated roof-edge sentence translated around its edge names. */
export function leftOutReasonText(reason: string, t: Translate): string {
  const edges = /^No (.+) marked on the roof$/.exec(reason)?.[1];
  const localized = edges ? negativeEdges(edges, t) : null;
  if (localized) return t("No {edges} marked on the roof", { edges: localized });
  return translateError(t.locale, reason);
}
