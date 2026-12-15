/**
 * Why a package line was left off, in the office's language. The server writes the reason in
 * English (and old quotes keep it that way); only the fixed sentence around the roof edges is
 * translated. Service names, formulas and anything someone typed stay as they are.
 */
import { translateError } from "@crewtavo/core/i18n/patterns";
import { getLocale, msg, t } from "@/lib/i18n";

const EDGE_WORDS: Record<string, string> = {
  eaves: msg("Eaves", "measure"),
  rakes: msg("Rakes", "measure"),
  ridges: msg("Ridges", "measure"),
  hips: msg("Hips", "measure"),
  valleys: msg("Valleys", "measure"),
};

/** "eaves, rakes or valleys" in the reader's language, or null when the words aren't the generated ones. */
function negativeEdges(words: string): string | null {
  // English keeps the server's exact words ("eaves, rakes or valleys"); only Spanish uses ni.
  if (t.locale === "en") return words;
  const edges = words.split(/, | or /).map((word) => EDGE_WORDS[word]);
  if (edges.some((edge) => !edge)) return null;
  const localized = edges.map((edge) => t(edge).toLowerCase());
  return localized.length === 1 ? localized[0]! : `${localized.slice(0, -1).join(", ")} ni ${localized.at(-1)}`;
}

/** A left-off reason for display: exact server sentences by pattern, and the generated roof-edge sentence translated around its edge names. */
export function leftOutReasonText(reason: string): string {
  const edges = /^No (.+) marked on the roof$/.exec(reason)?.[1];
  const localized = edges ? negativeEdges(edges) : null;
  if (localized) return t("No {edges} marked on the roof", { edges: localized });
  return translateError(getLocale(), reason);
}

/**
 * The note Crewtavo adds when the office chooses what the homeowner sees (services/sendCheck.ts),
 * in the reader's language. It's stored as canonical English; service and option names inside it
 * stay as typed, while the fixed sentences and generated reasons translate.
 */
export function leftOutNoteText(body: string): string {
  const lines = body.split("\n");
  if (lines[0] !== "Left off this estimate:") return body;
  const out = [`${t("Left off this estimate")}:`];
  for (const line of lines.slice(1)) {
    const row = /^• (.+?): (.+)\. (Shown to the homeowner as not included\.|Office only\.)$/.exec(line);
    if (!row) return body;
    const decision = row[3]!.startsWith("Shown") ? t("Shown to the homeowner as not included.") : t("Office only.");
    out.push(`• ${row[1]}: ${leftOutReasonText(row[2]!)}. ${decision}`);
  }
  return out.join("\n");
}

/** The note saved when the office marks a range as agreed (services/roofPackages.ts), display-translated around the names and range. */
export function rangeAgreedNoteText(body: string): string {
  const row = /^(.+?) said yes to the range \((.+?) to (.+?)\)(?:, leaning toward (.+?))?, marked by (.+)\.(\n[\s\S]*)?$/.exec(body);
  if (!row) return body;
  const [, client, low, high, option, by, extra] = row;
  // Only the server's own fallbacks translate inside the names; real client and team names stay as typed.
  const shownClient = client === "The homeowner" ? t("The homeowner") : client;
  const shownBy = by === "the office" ? t("the office") : by;
  const text = option
    ? t("{client} said yes to the range ({low} to {high}), leaning toward {option}, marked by {by}.", { client: shownClient, low, high, option, by: shownBy })
    : t("{client} said yes to the range ({low} to {high}), marked by {by}.", { client: shownClient, low, high, by: shownBy });
  return `${text}${extra ?? ""}`;
}

/** A note Crewtavo itself wrote on a roofing estimate, in the reader's language; one somebody typed stays as typed. */
export function generatedRoofingNoteText(body: string): string {
  if (body.startsWith("Left off this estimate:")) return leftOutNoteText(body);
  return rangeAgreedNoteText(body);
}
