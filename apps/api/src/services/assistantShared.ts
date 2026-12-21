/** Company and business facts both the assistant routes and the resumable-run runner need. */
import { aiLimitFor, type AiLimit, type Role } from "@crewtavo/core";
import { MEMORIES_MOST, TAVO_NOTES_CHARS } from "@crewtavo/core/assistantChat";
import { BUILT_IN_SKILLS } from "@crewtavo/core/assistantSkills";
import { countryName } from "@crewtavo/core/countries";
import { msg } from "@crewtavo/core/i18n";
import { PRESETS } from "@crewtavo/core/presets";
import type { Env } from "../env";
import { dbError, HttpError } from "../lib/http";
import type { Db } from "../lib/supabase";
import { serverTwilio } from "../lib/twilio";
import { appsOn, type BusinessFacts, type NoteMemory } from "./assistantChat";

export interface AssistantCompany {
  name: string;
  timezone: string;
  country: string | null;
  currency: string | null;
  trade: string | null;
  settings: Record<string, unknown>;
  enabled: boolean;
  readOnly: boolean;
  /** How far it may go for each role (core assistants.ts AiLimit). */
  limitFor: (role: Role) => AiLimit;
}

export async function companyOf(admin: Db, companyId: string): Promise<AssistantCompany> {
  const { data, error } = await admin.from("companies").select("name, timezone, country, currency, trade_preset, settings").eq("id", companyId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new HttpError(404, msg("That company isn't there anymore."));
  const switches = (data.settings as { assistants?: { enabled?: boolean; read_only?: boolean; roles?: unknown } } | null)?.assistants ?? {};
  return {
    name: data.name,
    timezone: data.timezone ?? "UTC",
    country: data.country ?? null,
    currency: data.currency ?? null,
    trade: data.trade_preset ?? null,
    settings: (data.settings ?? {}) as Record<string, unknown>,
    enabled: switches.enabled !== false,
    readOnly: switches.read_only === true,
    limitFor: (role) => aiLimitFor(switches, role),
  };
}

/**
 * What Tavo is told of the business with each question, from its own records: its trade, country and
 * currency, the apps it has on (services/assistantChat.ts appsOn), and the owner's notes.
 */
export async function businessFacts(env: Env, admin: Db, companyId: string, company: AssistantCompany): Promise<BusinessFacts> {
  const [rows, calendars] = await Promise.all([
    admin.from("integrations").select("provider, status, external_account_id").eq("company_id", companyId),
    admin.from("calendar_sources").select("app").eq("company_id", companyId),
  ]);
  const notes = (company.settings.assistants as { notes?: unknown } | undefined)?.notes;
  return {
    trade: (company.trade && PRESETS[company.trade]?.name) || null,
    country: company.country ? countryName(company.country) : null,
    currency: company.currency,
    apps: appsOn({ rows: rows.data ?? [], calendars: calendars.data ?? [], settings: company.settings, serverStripe: Boolean(env.STRIPE_SECRET_KEY), serverTexts: Boolean(serverTwilio(env)) }),
    notes: typeof notes === "string" && notes.trim() ? notes.trim().slice(0, TAVO_NOTES_CHARS) : null,
  };
}

export interface AssistantSkillRef {
  key: string;
  name: string;
  description: string;
}

/**
 * Tavo's memory as the person may read it, for the note (services/assistantChat.ts questionNote):
 * read with their own client, so row-level security decides, the business's and their own only.
 */
export async function memoriesFor(db: Db, companyId: string): Promise<NoteMemory[]> {
  const { data, error } = await db.from("assistant_memories").select("id, text, personal, created_at").eq("company_id", companyId).order("created_at", { ascending: false }).limit(MEMORIES_MOST * 2);
  if (error) throw dbError(error);
  return data ?? [];
}

/**
 * The skills a question may use: built-ins (with the company's switches), then company and personal
 * rows. A company and a personal row with one key is the personal one, and either shadows a built-in
 * of the same key. "Only when asked" leaves one out until its name or key is in the ask.
 */
export async function assistantSkillCatalog(db: Db, companyId: string, settings: Record<string, unknown>, askedText: string): Promise<AssistantSkillRef[]> {
  const asked = askedText.toLowerCase();
  const rowsResult = await db
    .from("assistant_skills")
    .select("key, name, description, personal, only_when_asked")
    .eq("company_id", companyId)
    .eq("enabled", true)
    .order("personal", { ascending: false })
    .limit(100);
  if (rowsResult.error) throw dbError(rowsResult.error);
  const out = new Map<string, AssistantSkillRef>();
  for (const row of rowsResult.data ?? []) {
    if (out.has(row.key) || (row.only_when_asked && !asked.includes(row.key.toLowerCase()) && !asked.includes(row.name.toLowerCase()))) continue;
    out.set(row.key, { key: row.key, name: row.name, description: row.description });
  }
  const switches = ((settings.assistants as { skills?: Record<string, { enabled?: boolean; only_when_asked?: boolean }> } | undefined)?.skills ?? {}) as Record<string, { enabled?: boolean; only_when_asked?: boolean }>;
  for (const row of BUILT_IN_SKILLS) {
    if (out.has(row.key)) continue;
    const choice = switches[row.key] ?? {};
    if (choice.enabled === false) continue;
    if (choice.only_when_asked && !asked.includes(row.key) && !asked.includes(row.name.toLowerCase())) continue;
    out.set(row.key, { key: row.key, name: row.name, description: row.description });
  }
  return [...out.values()].slice(0, 40);
}
