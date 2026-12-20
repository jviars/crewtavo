/**
 * What a PDF the server makes needs to know of the business that sends it: a purchase order to a
 * supplier (services/purchaseOrders.ts) and an invoice on its email (services/invoicePaper.ts).
 */
import { addressLines, taxName, taxNumber } from "@crewtavo/core";
import { businessCountry } from "@crewtavo/core/countries";
import { paperSize, pickTemplate } from "@crewtavo/core/documents";
import type { DocumentCompany } from "../../../web/src/features/documents/types";
import type { Env } from "../env";
import { must } from "../lib/http";
import { adminClient } from "../lib/supabase";
import { logoImage } from "./logo";

/**
 * The business as the paper's letterhead shows it (its name, contact details, address, logo, what it
 * calls its tax and its number for it, and its paper), with its row and the template its documents
 * print on: the one it chose as its default, else its trade's starter (core pickTemplate). Read with
 * the server's key, as the browser's role doesn't read companies.settings.
 */
export async function documentBusiness(env: Env, companyId: string) {
  const admin = adminClient(env);
  const [found, templates] = await Promise.all([
    admin.from("companies").select("name, phone, email, website, address, country, currency, timezone, trade_preset, settings").eq("id", companyId).maybeSingle(),
    admin.from("document_templates").select("id, is_default, settings").eq("company_id", companyId),
  ]);
  const row = must(found);
  const country = businessCountry(row);
  const company: DocumentCompany = {
    name: row.name,
    phone: row.phone?.trim() || null,
    email: row.email?.trim() || null,
    website: row.website?.trim() || null,
    address: addressLines(row.address),
    logo: logoImage("", companyId, row.settings)?.src ?? null,
    settings: row.settings ?? {},
    taxName: taxName(row.settings, country),
    taxNumber: taxNumber(row.settings),
    paper: paperSize(country),
  };
  return { row, company, country, template: pickTemplate(templates.data ?? [], null, row.trade_preset) };
}
