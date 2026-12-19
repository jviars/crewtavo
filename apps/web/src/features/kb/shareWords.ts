/** What the Share dialog says after people are added to a guide (ShareGuideDialog.tsx). */
import { t } from "@/lib/i18n";

/**
 * What adding people did, in a sentence: who was added, and whether each got the link. `typed` is
 * how many addresses were typed. Not `ok` when someone was added but not emailed, with why.
 */
export function addedNote(result: { added: string[]; emailed: string[]; problem: string | null }, typed: number): { ok: boolean; text: string } {
  const n = result.added.length;
  if (!n) return { ok: true, text: typed === 1 ? t("They're already on the list.") : t("They're all on the list already.") };
  const added = n === 1 ? t("Added {who}", { who: result.added[0] }) : t("Added {count} people", { count: n });
  if (result.emailed.length === n) return { ok: true, text: n === 1 ? t("Added {who} and emailed them the link.", { who: result.added[0] }) : t("Added {count} people and emailed each of them the link.", { count: n }) };
  if (result.emailed.length) return { ok: false, text: `${t("{added}, and emailed {emailed} of them the link.", { added, emailed: result.emailed.length })} ${result.problem ?? t("The rest weren't emailed.")}` };
  return { ok: false, text: `${added}. ${result.problem ?? t("They weren't emailed the link.")}` };
}
