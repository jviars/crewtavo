/**
 * What a roof estimate's packages left off, and the notes Crewtavo itself writes on one, in the
 * office's language (core leftOut.ts has the reasons, which an assistant's card says too).
 */
import { leftOutReasonText as reasonText } from "@crewtavo/core/leftOut";
import { t } from "@/lib/i18n";

/** Why a line was left off, for display. */
export const leftOutReasonText = (reason: string): string => reasonText(reason, t);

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
