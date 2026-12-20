/**
 * What a client's copy of a quote or invoice shows besides its lines: the custom fields the business
 * marked to print or show, and the checklists it shows clients. The Client Hub sends them with a
 * quote or invoice (routes/public.ts), and the PDF on an invoice's email prints them
 * (services/invoicePaper.ts), so both show the client the same. The other fields and answers are
 * never read. With the server's key, each read limited to the business.
 */
import { shownCustomFields } from "@crewtavo/core/customFields";
import { clientAnswers, type ClientChecklist } from "@crewtavo/core/forms";
import { dbError } from "../lib/http";
import type { adminClient } from "../lib/supabase";

/**
 * An invoice's columns as its client's copy reads them: the Client Hub's page and the PDF on its
 * email (services/invoicePaper.ts), so the two never print different things.
 */
export const HUB_INVOICE_COLUMNS =
  "id, number, kind, status, subject, notes, issued_on, due_on, late_fee_at, no_late_fee, subtotal, discount_amount, credit_amount, tax_rate, tax_amount, total, retainage_amount, amount_paid, balance_due, client_id, job_id, billing_month, promo:promo_codes(code, kind, value, description), credits:referral_credits(amount, note, created_at), client:clients(display_name, billing_address, tax_exempt, tax_exempt_note, locale), job:jobs(property:properties(line1, city, region, postal_code), quote:quotes!jobs_company_id_quote_id_fkey(approval, option_id, roof_package_id, option:quote_options!quotes_option_fkey(name, warranty))), lines:invoice_line_items(name, description, quantity, unit, unit_price, list_price, sort, discount_quote_id), payments(amount, tip_amount, received_at), custom_fields";

/**
 * A quote's or invoice's custom fields the business marked to print (pdf_fields) and to show on the
 * Hub (portal_fields), as they read: the other fields, and the values behind them, are never sent.
 */
export async function hubFields(admin: ReturnType<typeof adminClient>, companyId: string, record: "quote" | "invoice", values: unknown, country?: string | null) {
  const { data } = await admin
    .from("custom_field_definitions")
    .select("key, label, type, choices, show_on_pdf, show_in_portal, sort, archived_at")
    .eq("company_id", companyId)
    .eq("record_type", record)
    .is("archived_at", null)
    .order("sort");
  const shown = (where: "pdf" | "portal") => shownCustomFields(data ?? [], values, where, country).map(({ label, text }) => ({ label, text }));
  return { pdf_fields: shown("pdf"), portal_fields: shown("portal") };
}

/**
 * The finished checklists on these visits that the business shows clients (Show to client, in
 * Settings → Checklists), as clientAnswers words them. The others' answers are never read.
 */
export async function clientChecklists(admin: ReturnType<typeof adminClient>, companyId: string, visits: ReadonlyArray<{ id: string; scheduled_on: string | null }>) {
  const byVisit = new Map<string, ClientChecklist[]>();
  if (!visits.length) return byVisit;
  const shown = await admin.from("checklist_templates").select("id, name, items").eq("company_id", companyId).eq("show_to_client", true);
  if (shown.error) throw dbError(shown.error);
  if (!shown.data.length) return byVisit;
  const { data, error } = await admin
    .from("checklist_responses")
    .select("visit_id, template_id, answers")
    .eq("company_id", companyId)
    .in("visit_id", visits.map((v) => v.id))
    .in("template_id", shown.data.map((t) => t.id))
    .not("completed_at", "is", null)
    .order("created_at");
  if (error) throw dbError(error);
  for (const r of data) {
    const template = shown.data.find((t) => t.id === r.template_id);
    const answers = template ? clientAnswers(template.items, r.answers) : [];
    if (!template || !answers.length) continue;
    const visit_on = visits.find((v) => v.id === r.visit_id)?.scheduled_on ?? null;
    byVisit.set(r.visit_id, [...(byVisit.get(r.visit_id) ?? []), { name: template.name, visit_on, answers }]);
  }
  return byVisit;
}

/**
 * The checklists an invoice prints (clientChecklists): those on the visits it bills, or with none
 * linked to it, its job's done visits (a monthly invoice's, that month's), by day.
 */
export async function invoiceChecklists(admin: ReturnType<typeof adminClient>, companyId: string, invoice: { id: string; job_id: string | null; billing_month: string | null }) {
  if (!invoice.job_id) return [];
  const { data, error } = await admin.from("visits").select("id, scheduled_on, invoice_id").eq("company_id", companyId).eq("job_id", invoice.job_id).eq("status", "completed").order("scheduled_on");
  if (error) throw dbError(error);
  const billed = data.filter((v) => v.invoice_id === invoice.id);
  const month = invoice.billing_month?.slice(0, 7);
  const visits = billed.length ? billed : data.filter((v) => !month || v.scheduled_on?.startsWith(month));
  const byVisit = await clientChecklists(admin, companyId, visits);
  return visits.flatMap((v) => byVisit.get(v.id) ?? []);
}
