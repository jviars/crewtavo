/**
 * An invoice's details for the business's own invoice email (Settings → Company → Invoice email,
 * core invoiceEmail.ts), as the send dialog fills them in: money and dates as the office reads them.
 */
import { itemNames, type InvoiceEmailLine, type InvoiceEmailValues } from "@crewtavo/core/invoiceEmail";
import { formatDate, formatMoneyCents } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { Company } from "@/lib/session";

export interface EmailedInvoice {
  number: number | null;
  total: number | string | null;
  balance_due: number | string | null;
  due_on: string | null;
  client: { display_name: string | null } | null;
  lines: readonly InvoiceEmailLine[];
}

export function invoiceEmailFill(inv: EmailedInvoice, company: Pick<Company, "name" | "phone">): InvoiceEmailValues {
  return {
    clientName: inv.client?.display_name,
    companyName: company.name,
    companyPhone: company.phone,
    number: inv.number,
    items: itemNames(inv.lines, t),
    total: formatMoneyCents(Number(inv.total ?? 0)),
    balance: formatMoneyCents(Number(inv.balance_due ?? 0)),
    dueDate: inv.due_on ? formatDate(inv.due_on) : t("On receipt"),
  };
}
