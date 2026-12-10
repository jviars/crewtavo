/**
 * A purchase order on paper (Inventory, supabase/migrations/20261210100000_inventory.sql): its PDF,
 * drawn on the business's own template as an invoice is (pdf/document.ts, as a PaperKind), and the
 * email that sends it to the supplier from the business's own email, with the PDF attached.
 *
 * The order is read as the person asking, so only someone who may see it (the office with Job costs
 * and profit) gets one. The business's details, logo and template are read with the server's key, as
 * the browser's role doesn't read companies.settings.
 */
import { addressLines, localDate, taxName, taxNumber } from "@crewtavo/core";
import { businessCountry } from "@crewtavo/core/countries";
import { paperSize, pickTemplate } from "@crewtavo/core/documents";
import { orderTotal } from "@crewtavo/core/inventory";
import { dateTag } from "@crewtavo/core/regional";
import type { DocumentCompany, DocumentData } from "../../../web/src/features/documents/types";
import type { Env } from "../env";
import { companyAddress, firstName, isEmail, renderEmail } from "../lib/email";
import { dbError, HttpError, must } from "../lib/http";
import { emailReady, sendEmail, sendProblem } from "../lib/notify";
import { adminClient, type Db } from "../lib/supabase";
import { longDate, type PaperKind } from "../pdf/document";
import { documentPdf } from "./documentPdf";
import { logoImage } from "./logo";

/** A purchase order as the paper shows it: "Purchase order", to the supplier ("Order from"). */
export const PURCHASE_ORDER_PAPER: PaperKind = { kind: "Purchase order", eyebrow: "Order from" };

/** The most lines an order prints: far more than any real one. */
export const MOST_ORDER_LINES = 1000;

export interface PurchaseOrderRow {
  id: string;
  number: number;
  status: string;
  expected_on: string | null;
  notes: string | null;
  sent_at: string | null;
  created_at: string;
  supplier: { name: string; email: string | null; phone: string | null; contact_name: string | null; account_number: string | null } | null;
  location: { name: string } | null;
  job: { number: number | null; title: string | null } | null;
  lines: Array<{ name: string; part_number: string | null; quantity: number; unit: string; unit_cost: number | null; sort: number }>;
}

const ORDER_COLUMNS =
  "id, number, status, expected_on, notes, sent_at, created_at, supplier:suppliers(name, email, phone, contact_name, account_number), location:stock_locations(name), job:jobs(number, title), lines:purchase_order_lines(name, part_number, quantity, unit, unit_cost, sort)";

/** The order, as the person asking may see it; 404 when they can't. */
export async function loadPurchaseOrder(db: Db, companyId: string, id: string): Promise<PurchaseOrderRow> {
  const order = must(await db.from("purchase_orders").select(ORDER_COLUMNS).eq("company_id", companyId).eq("id", id).maybeSingle(), "Order not found.") as unknown as PurchaseOrderRow;
  return { ...order, lines: [...(order.lines ?? [])].sort((a, b) => a.sort - b.sort) };
}

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * The order as its paper shows it: the supplier where a client would be, each part with the
 * supplier's part number under it, and what it's for and by when on the strip under the address.
 * `today` is the business's own day, the order's date until it's sent.
 */
export function purchaseOrderDocument(order: PurchaseOrderRow, opts: { country: string | null; timezone: string }): DocumentData {
  const tag = dateTag(opts.country);
  const s = order.supplier;
  const day = localDate(new Date(order.sent_at ?? order.created_at), opts.timezone);
  const total = orderTotal(order.lines);
  return {
    kind: "invoice",
    number: order.number,
    date: day,
    facts: [
      order.location ? `For ${order.location.name}` : null,
      order.job?.number != null ? `Job #${order.job.number}` : null,
      order.expected_on ? `Needed by ${longDate(order.expected_on, tag)}` : null,
      s?.account_number ? `Our account ${s.account_number}` : null,
    ].filter((f): f is string => Boolean(f)),
    client: { name: s?.name ?? "Supplier", lines: [s?.contact_name ? `Attn: ${s.contact_name}` : null, s?.email ?? null, s?.phone ?? null].filter((l): l is string => Boolean(l)) },
    lines: order.lines.map((l) => ({
      name: l.name,
      description: l.part_number ? `Part no. ${l.part_number}` : null,
      quantity: Number(l.quantity),
      unit: l.unit,
      unit_price: Number(l.unit_cost ?? 0),
      total: cents(Number(l.quantity) * Number(l.unit_cost ?? 0)),
    })),
    subtotal: total,
    discount: 0,
    tax: 0,
    total,
    notes: order.notes,
  };
}

/** The business as the paper's letterhead shows it, and what its PDF needs to know of it. */
async function business(env: Env, companyId: string) {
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

/** The order's PDF and its file's name ("Purchase order 1042.pdf"). Throws Busy or TookTooLong as documentPdf does. */
export async function purchaseOrderPdf(env: Env, companyId: string, order: PurchaseOrderRow) {
  if (order.lines.length > MOST_ORDER_LINES) throw new HttpError(413, `This order has more than ${MOST_ORDER_LINES} parts, too many to print. Split it into two.`);
  const { row, company, country, template } = await business(env, companyId);
  const data = purchaseOrderDocument(order, { country, timezone: row.timezone || "UTC" });
  const pdf = await documentPdf(env, { companyId, template, company, data, currency: row.currency || "USD", paper: PURCHASE_ORDER_PAPER });
  return { pdf, name: `Purchase order ${order.number}.pdf`, row, data };
}

/** Sending needs the business's email (or the server's). */
export const NO_EMAIL = "Email isn't set up yet. An owner can connect the company's email in Settings → Email.";

/** "4 ea", "2.5 ft": how many of a line, as the email lists it. */
const howMany = (quantity: number, unit: string) => `${Number(quantity)} ${unit}`;

/**
 * Email the order to its supplier (or `to`), from the business's own email, with its PDF attached
 * and its parts listed in the email too; `message` in place of the usual first line. A draft
 * becomes sent. Refuses a cancelled order, one with no parts, one with nowhere to send it and a
 * business with no email set up; says why when the email didn't go.
 */
export async function sendPurchaseOrder(
  s: { env: Env; db: Db; companyId: string; baseUrl: string },
  id: string,
  body: { to?: string | null; message?: string | null },
): Promise<{ sent_to: string; status: string }> {
  const { env, db, companyId } = s;
  const order = await loadPurchaseOrder(db, companyId, id);
  if (order.status === "cancelled") throw new HttpError(400, `Order #${order.number} was cancelled. Make it a draft again to send it.`);
  if (!order.lines.length) throw new HttpError(400, "Add the parts to order first.");
  const to = (body.to?.trim() || order.supplier?.email?.trim()) ?? "";
  if (!to) throw new HttpError(400, order.supplier ? `Add ${order.supplier.name}'s email address first, or say where to send it.` : "Pick the supplier first, or say where to send it.");
  if (!isEmail(to)) throw new HttpError(400, `${to} isn't a valid email address.`);
  if (!(await emailReady(env, companyId))) throw new HttpError(400, NO_EMAIL);
  const { pdf, name, row, data } = await purchaseOrderPdf(env, companyId, order);
  const money = new Intl.NumberFormat("en-US", { style: "currency", currency: row.currency || "USD", currencyDisplay: "narrowSymbol" });
  const supplier = order.supplier;
  const greeting = `Hi ${supplier?.contact_name ? firstName(supplier.contact_name) : supplier?.name ?? "there"},`;
  const intro = body.message?.trim() || `Here's our purchase order #${order.number}, attached as a PDF.`;
  const parts = order.lines.map((l) => `- ${howMany(l.quantity, l.unit)} · ${l.name}${l.part_number ? ` (part no. ${l.part_number})` : ""}`).join("\n");
  const facts = [data.total > 0 ? `Total: ${money.format(data.total)}` : null, ...(data.facts ?? [])].filter(Boolean).join("\n");
  const text = [greeting, intro, parts, facts, `Thanks,\n${row.name}`].filter(Boolean).join("\n\n");
  const footer = [row.name, companyAddress(row.address as Record<string, string>), row.phone].filter(Boolean).join(" · ");
  const result = await sendEmail(
    env,
    {
      to,
      subject: `Purchase order #${order.number} from ${row.name}`,
      ...renderEmail({ companyName: row.name, logo: logoImage(s.baseUrl, companyId, row.settings), text, footer }),
      replyTo: row.email ?? undefined,
      fromName: row.name,
      attachments: [{ filename: name, contentType: "application/pdf", content: pdf }],
    },
    companyId,
  );
  if (!result.sent) {
    const problem = sendProblem(result);
    throw new HttpError(problem === "unset" || problem === "recipient" ? 400 : 502, result.reason || "The email didn't go. Try again.");
  }
  const status = order.status === "draft" ? "sent" : order.status;
  const { error } = await db.from("purchase_orders").update({ sent_to: to, ...(order.status === "draft" && { status }) }).eq("company_id", companyId).eq("id", order.id);
  if (error) throw dbError(error);
  return { sent_to: to, status };
}
