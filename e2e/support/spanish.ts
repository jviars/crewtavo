/**
 * Pieces for the Spanish browser runs (*.es.spec.ts, the `spanish` project, which has its own servers:
 * see playwright.config.ts). They never touch the demo people the English runs sign in as: each run
 * makes its own Spanish crew member, named pw-es-<unique>@crewtavo.test, which teardown removes.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { ES_EMAIL_DOMAIN, ES_EMAIL_PREFIX, PASSWORD, SUPABASE_SECRET, SUPABASE_URL } from "./env";
import { must, type Company } from "./fixtures";

/** The server's key (RLS doesn't apply), for what a test sets up outside the app. */
export function serverClient(): SupabaseClient {
  if (!SUPABASE_URL || !SUPABASE_SECRET) throw new Error("No Supabase server key: fill in .dev.vars (see e2e/README.md).");
  return createClient(SUPABASE_URL, SUPABASE_SECRET, { auth: { persistSession: false, autoRefreshToken: false } });
}

/**
 * A field crew member whose language is Spanish, in the demo company: confirmed, with a password, an
 * active membership, and the location notice already acknowledged so it doesn't cover My day.
 */
export async function makeSpanishCrew(co: Company, label: string) {
  const admin = serverClient();
  const email = `${ES_EMAIL_PREFIX}${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}${ES_EMAIL_DOMAIN}`;
  const name = "Rosa Medina";
  const created = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true, user_metadata: { full_name: name } });
  if (created.error || !created.data.user) throw new Error(`Couldn't make ${email}: ${created.error?.message}`);
  const userId = created.data.user.id;
  // The sign-up trigger made the profile; its language is what the app follows once they sign in.
  must(await admin.from("profiles").update({ locale: "es", full_name: name }).eq("user_id", userId).select("user_id"), "profile language");
  must(await admin.from("memberships").insert({ company_id: co.id, user_id: userId, role: "field_crew", labor_rate: 24, active: true }).select("user_id"), "membership");
  const notices = (["clock_location", "clock_at_property"] as const).map((notice) => ({ company_id: co.id, user_id: userId, notice }));
  must(await admin.from("worker_notices").upsert(notices, { onConflict: "company_id,user_id,notice", ignoreDuplicates: true }).select("notice"), "location notice");
  return { email, name, userId, password: PASSWORD };
}

/**
 * Sends a quote or invoice from the demo office the way the Send dialog's "Copy link" does, and returns
 * the Client Hub token from the link. It goes through the English API (the office is English); the token
 * is the same for either API, so the Spanish web opens it.
 */
export async function clientLinkToken(co: Company, kind: "quote" | "invoice", id: string): Promise<string> {
  const { data: session } = await co.db.auth.getSession();
  const api = process.env.CREWTAVO_API_URL ?? "http://localhost:8787";
  const response = await fetch(`${api}/api/${kind}s/${id}/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.session?.access_token}`, "X-Company-Id": co.id },
    body: JSON.stringify({ channel: "link" }),
  });
  if (!response.ok) throw new Error(`Sending the ${kind} as a link: ${response.status} ${await response.text()}`);
  const { link } = (await response.json()) as { link: string };
  const token = link.match(/\/hub\/([\w.-]+)/)?.[1];
  if (!token) throw new Error(`No client link in ${link}`);
  return token;
}
