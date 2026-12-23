import type { PostgrestError } from "@supabase/supabase-js";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Json } from "@crewtavo/core";
import { forClients, isLocale, languageChoice, msg, translator, type Locale, type Translate } from "@crewtavo/core/i18n";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { databaseUnreachable, reportError } from "./monitoring";

/** A language saved on a client or a business, or null for none. */
export const savedLocale = (value: unknown): Locale | null => (isLocale(value) ? value : null);

/**
 * A no-account page's language: the client's own first, then the business's. Null while nobody may
 * choose one, so the page is exactly as it was before languages.
 */
export const pageLocale = (client: unknown, business: unknown): Locale | null => (languageChoice() ? savedLocale(client) ?? savedLocale(business) ?? "en" : null);

/**
 * What a client is sent (an email, a text, a calendar file) is written for them by this: their own
 * language first, then the business's (`settings.locale`), with usted. English while nobody may
 * choose a language, whatever either holds. One per recipient, never the global `t`; `.locale` is
 * the language to format its dates and money in.
 */
export const clientTranslator = (clientLocale: unknown, settings: unknown): Translate =>
  forClients(translator(savedLocale(clientLocale) ?? savedLocale(settings && typeof settings === "object" ? (settings as { locale?: unknown }).locale : null) ?? "en"));

/**
 * Requests a client makes: the Client Hub and the links and forms opened without signing in. They
 * are answered with usted where a line has a "client::" version. A team member's stop-a-report
 * page is the exception: it speaks to them as the app does.
 */
export const isClientPath = (path: string): boolean => /^\/api\/(hub|public)\//.test(path) && !path.startsWith("/api/public/report-stop/");

/** The translator a request answers with: the person's own, or with usted when it's a client's. */
export const requestTranslator = (path: string, t: Translate): Translate => (isClientPath(path) ? forClients(t) : t);

/** Throw this from handlers; the error handler turns it into { error } JSON. */
export class HttpError extends HTTPException {
  constructor(status: ContentfulStatusCode, message: string) {
    super(status, { message });
  }
}

const ASSISTANT_REFUSALS = ["assistant_read_only", "assistants_read_only", "assistants_off", "assistant_not_allowed"];

/** Map Postgres/PostgREST errors to a status and a message people can act on. */
export function dbError(error: PostgrestError | { message: string; code?: string }): HttpError {
  const code = error.code ?? "";
  // The gateway turning an AI assistant's change away on purpose (assistants.ts): an answer to pass on, not a fault.
  if (ASSISTANT_REFUSALS.includes(code)) return new HttpError(403, error.message);
  if (code === "42501" || code === "PGRST301") return new HttpError(403, msg("You don't have permission to do that."));
  if (code === "23505") return new HttpError(409, msg("That already exists."));
  if (code === "P0002" || code === "PGRST116") return new HttpError(404, error.message || msg("Not found."));
  if (code === "23503") return new HttpError(400, msg("Something this refers to no longer exists. Refresh the page and try again."));
  // Our own database functions raise readable messages with 22023.
  if (code === "22023") return new HttpError(400, error.message);
  if (code === "23514") return new HttpError(400, msg("One of the values isn't allowed. Check the form and try again."));
  if (code === "22P02") return new HttpError(400, msg("Something you entered doesn't look right. Check the form and try again."));
  // The database out of reach, or every connection to it busy: a wait, not a fault in what was asked.
  // A 503, which the web app retries a queued field action through; reported as one outage (reportError).
  if (databaseUnreachable(error)) {
    console.error("Database unreachable", error);
    reportError(new Error(`Database unreachable${code ? ` ${code}` : ""}: ${error.message}`));
    return new HttpError(503, msg("Something went wrong on our end. Try again in a moment."));
  }
  console.error("Database error", error);
  reportError(new Error(`Database error${code ? ` ${code}` : ""}: ${error.message}`));
  return new HttpError(500, msg("Something went wrong. Try again."));
}

/** For jsonb columns: values we built ourselves (presets, GeoJSON) are valid JSON. */
export const asJson = (value: unknown) => value as Exclude<Json, null>;

/** Unwrap a supabase-js result or throw an HttpError. */
export function must<R extends { data: unknown; error: PostgrestError | null }>(result: R, notFound = msg("Not found.")): NonNullable<R["data"]> {
  if (result.error) throw dbError(result.error);
  if (result.data === null || result.data === undefined) throw new HttpError(404, notFound);
  return result.data as NonNullable<R["data"]>;
}

export async function readJson<S extends z.ZodType>(c: Context<AppEnv>, schema: S): Promise<z.infer<S>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new HttpError(400, msg("Something went wrong. Try again."));
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, friendlyIssue(parsed.error.issues[0]!, c.var.t ?? translator("en"), isClientPath(c.req.path)));
  return parsed.data;
}

/** A request's query string, checked like readJson's body: a 400 in words people understand when it isn't right. */
export function readQuery<S extends z.ZodType>(c: Context<AppEnv>, schema: S): z.infer<S> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw new HttpError(400, friendlyIssue(parsed.error.issues[0]!, c.var.t ?? translator("en"), isClientPath(c.req.path)));
  return parsed.data;
}

const FIELD_NAMES: Record<string, string> = {
  client_id: msg("client", "validation"), property_id: msg("property", "validation"), job_id: msg("job", "validation"), quote_id: msg("quote", "validation"), request_id: msg("request", "validation"), visit_id: msg("visit", "validation"),
  to: msg("recipient", "validation"), body: msg("message", "validation"), due_on: msg("due date", "validation"), starts_at: msg("start time", "validation"), ends_at: msg("end time", "validation"), scheduled_on: msg("date", "validation"),
  full_name: msg("name", "validation"), display_name: msg("name", "validation"), line1: msg("street address", "validation"), postal_code: msg("ZIP or postal code", "validation"), api_key: msg("key", "validation"), amount: msg("amount", "validation"),
  config_id: msg("Configuration ID", "validation"),
  // What clients' forms send: the booking form, a referral, and the Client Hub's requests, visit changes, tips and promo codes.
  name: msg("name", "validation"), phone: msg("phone", "validation"), email: msg("email", "validation"), address: msg("address", "validation"), city: msg("city", "validation"),
  title: msg("title", "validation"), message: msg("message", "validation"), details: msg("details", "validation"), reason: msg("reason", "validation"),
  tip: msg("tip", "validation"), code: msg("code", "validation"), promo_code: msg("promo code", "validation"), services: msg("services", "validation"),
  locale: msg("language", "validation"), payment_method_id: msg("payment method", "validation"),
};

/** A validation problem in words a person can act on ("Enter a valid email address."), in the request's language. */
export function friendlyIssue(issue: z.core.$ZodIssue, t: Translate = translator("en"), client = false): string {
  // A refine's own words, when it was given some.
  if (issue.code === "custom" && issue.message && issue.message !== "Invalid input") return translateError(t.locale, issue.message, client);
  // So are a check's, written as a sentence ("A Configuration ID is all digits."). Zod's own never end with a full stop.
  if (/^[A-Z].*[.!?]$/s.test(issue.message ?? "")) return translateError(t.locale, issue.message!, client);
  const key = String(issue.path.at(-1) ?? "");
  const rawField = FIELD_NAMES[key] ?? key.replace(/_id$/, "").replace(/_/g, " ");
  if (!rawField || /^\d+$/.test(rawField)) return t("Something in the form isn't right. Check it and try again.");
  const field = t(rawField);
  // English names the field as a sentence's first word; Spanish's wording doesn't need it capitalized.
  const Field = t.locale === "es" ? field : field[0]!.toUpperCase() + field.slice(1);
  const missing = /undefined|required/i.test(issue.message);
  switch (issue.code) {
    case "too_small":
      return "origin" in issue && issue.origin === "string"
        ? (Number((issue as { minimum?: number }).minimum) <= 1 ? t("{field} is required.", { field: Field }) : t("{field} is too short.", { field: Field }))
        : t("{field} is too low.", { field: Field });
    case "too_big":
      return "origin" in issue && issue.origin === "string" ? t("{field} is too long.", { field: Field }) : t("{field} is too high.", { field: Field });
    case "invalid_format":
      return "format" in issue && issue.format === "email" ? t("Enter a valid email address.") : t("{field} doesn't look right.", { field: Field });
    case "invalid_type":
      return missing ? t("{field} is required.", { field: Field }) : t("{field} doesn't look right.", { field: Field });
    default:
      return t("Check the {field} and try again.", { field });
  }
}

export const uuid = z.uuid();
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");

export function param(c: Context<AppEnv>, name: string): string {
  const value = c.req.param(name);
  if (!value || !uuid.safeParse(value).success) throw new HttpError(404, msg("We couldn't find that. It may have been deleted."));
  return value;
}

/**
 * Public base URL for links in emails and OAuth redirects. Without APP_URL it's the address the
 * request came to, which is whatever the request's sender wrote: never used for a way into an
 * account (signInHome).
 */
export function appUrl(c: Context<AppEnv>): string {
  return (c.env.APP_URL ?? new URL(c.req.url).origin).replace(/\/$/, "");
}

export const NO_APP_URL = msg("Crewtavo doesn't know its own web address yet, so it can't make sign-in links. Whoever set it up needs to set APP_URL to that address.");

/**
 * Where sign-in, reset, invitation and welcome links open: APP_URL, never the address a request
 * came to, which a stranger asking for someone else's reset link would choose. Railway and docker
 * compose always set it; without it these links aren't made.
 */
export function signInHome(env: Env): string {
  if (!env.APP_URL) throw new HttpError(503, NO_APP_URL);
  return env.APP_URL.replace(/\/$/, "");
}

export function requireEnv<K extends keyof Env>(env: Env, key: K, feature: string): NonNullable<Env[K]> {
  const value = env[key];
  if (!value) {
    console.warn(`${feature} needs ${String(key)}`);
    throw new HttpError(501, `${feature} isn't turned on yet. Ask whoever set up Crewtavo to add it.`);
  }
  return value as NonNullable<Env[K]>;
}
