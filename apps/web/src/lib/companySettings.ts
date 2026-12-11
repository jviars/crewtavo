/**
 * The company's settings as saved now, for the screens that change them (Settings, the apps' own
 * set-up, the revenue goal...), which read them fresh rather than trust the copy from sign-in
 * (useSession().company.settings). The browser doesn't read companies.settings itself:
 * public.company_settings() gives the office and sales all of them, and crew leads and field crew
 * what their screens use (fieldSettings in packages/core/src/companySettings.ts).
 */
import { supabase, unwrap } from "./api";

export async function loadSettings(companyId: string): Promise<Record<string, unknown>> {
  const settings = unwrap(await supabase().rpc("company_settings", { p_company: companyId }));
  return settings && typeof settings === "object" && !Array.isArray(settings) ? (settings as Record<string, unknown>) : {};
}

/**
 * Saves only the settings given, merged into the ones saved as they are when it saves
 * (public.merge_company_settings), so two people saving different settings at once both keep
 * theirs. A key's value replaces the one saved, except an object given for an object saved, whose
 * keys are merged in, one level down only: { assistants: { notes } } keeps the rest of assistants,
 * but { assistants: { roles } } replaces every role's limit. A key can't be taken away this way, so
 * a setting cleared is saved as null. Owners and admins only, as for any change to the company, and
 * the database still keeps the settings an area decides as they were for someone without it.
 */
export async function mergeSettings(companyId: string, settings: Record<string, unknown>): Promise<void> {
  unwrap(await supabase().rpc("merge_company_settings", { p_company: companyId, p_settings: settings as never }));
}
