/**
 * Getting paid on site, from a finished visit (apps/api/src/routes/fieldPay.ts): the client scans a
 * code on the crew's phone and pays, or saves a card for autopay, on Stripe's own page on their own
 * phone; or the crew records cash or a check. The card number is only ever typed into Stripe's page,
 * so it never reaches the business's server or the crew's phone.
 *
 * Who may: the office with Invoices and payments, always; crew leads, and field crew too, only when
 * the business says so (settings.field_payments, Settings → Company). Never an estimator or a sub.
 */
import { msg } from "./i18n";
import { OFFICE } from "./roles";

/** settings.field_payments: who takes payments on site besides the office. */
export type FieldPayments = "office" | "crew_lead" | "crew";

export const FIELD_PAYMENTS: ReadonlyArray<{ value: FieldPayments; label: string }> = [
  { value: "office", label: msg("Owners, admins and office only") },
  { value: "crew_lead", label: msg("Crew leads too") },
  { value: "crew", label: msg("Crew leads and field crew too") },
];

/** The business's choice, read from its settings: the office only unless it chose more. */
export function fieldPayments(settings: unknown): FieldPayments {
  const value = settings && typeof settings === "object" ? (settings as { field_payments?: unknown }).field_payments : undefined;
  return value === "crew_lead" || value === "crew" ? value : "office";
}

/**
 * Whether this person takes payments on a finished visit: the owner, the office and admins with
 * Invoices and payments, and crew leads or field crew as the business chose. A crew member only on
 * their own visits (the server checks that).
 */
export function takesPaymentsOnSite(role: string, permissions: readonly string[], setting: FieldPayments): boolean {
  if (role === "owner") return true;
  if ((OFFICE as readonly string[]).includes(role)) return permissions.includes("invoices");
  if (role === "crew_lead") return setting !== "office";
  if (role === "field_crew") return setting === "crew";
  return false;
}

/**
 * The invoice a visit is paid on: what the job page's Create invoice offers first. A one-off job's
 * final invoice, or a per-visit job's finished visits. Null for a fixed price, which the office
 * bills by the month.
 */
export function fieldInvoiceKind(job: { kind: string; pricing: string | null }): "standard" | "visits" | null {
  if (job.kind !== "recurring") return "standard";
  return job.pricing === "fixed" ? null : "visits";
}

/**
 * How long a code shown on a crew's phone keeps working. Long enough to pay later that day from the
 * same scan, short enough that a photo of the screen soon stops opening anything.
 */
export const SITE_LINK_HOURS = 4;
