/**
 * Spanish for the starter rules and the review request, while people may choose a language (core
 * automationStarters.ts). A new business gets it when it is made (routes/account.ts); an existing
 * one asks for it with "Add Spanish versions" (routes/automations.ts). Only a message that is still
 * exactly a starter's English gets its Spanish, and only where it has none: what the business wrote,
 * or already translated, is never touched, and English never changes.
 */
import { addSpanishVersions, spanishReviewMessage } from "@crewtavo/core/automationStarters";
import { languageChoice } from "@crewtavo/core/i18n";
import type { Action } from "@crewtavo/core";
import { asJson } from "../lib/http";
import type { Db } from "../lib/supabase";

export interface SpanishAdded {
  /** The rules that now have a Spanish version, by name. */
  rules: string[];
  /** The review request's message now has one. */
  review: boolean;
}

/** Adds the Spanish starters to a business's rules and review message. Nothing at all while language choice is off. */
export async function addSpanishStarters(db: Db, companyId: string): Promise<SpanishAdded> {
  const none: SpanishAdded = { rules: [], review: false };
  if (!languageChoice()) return none;
  const { data: rows, error } = await db.from("automation_rules").select("id, name, actions").eq("company_id", companyId).order("created_at");
  if (error) throw new Error(error.message);
  const changed = addSpanishVersions((rows ?? []).map((r) => ({ id: r.id, name: r.name, actions: (r.actions ?? []) as unknown as Action[] })));
  const rules: string[] = [];
  for (const rule of changed) {
    const { error: updateError } = await db.from("automation_rules").update({ actions: asJson(rule.actions) }).eq("company_id", companyId).eq("id", rule.id);
    if (updateError) throw new Error(updateError.message);
    rules.push(rule.name);
  }
  const { data: company, error: companyError } = await db.from("companies").select("settings").eq("id", companyId).maybeSingle();
  if (companyError) throw new Error(companyError.message);
  const review = spanishReviewMessage((company?.settings ?? {}) as Record<string, unknown>);
  if (review) {
    const { error: mergeError } = await db.rpc("merge_company_settings", { p_company: companyId, p_settings: { review_message_es: review } });
    if (mergeError) throw new Error(mergeError.message);
  }
  return { rules, review: Boolean(review) };
}
