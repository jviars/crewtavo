/**
 * POST /api/public/documents/<name>.pdf: an estimate or invoice as a PDF (services/documentPdf.ts).
 * A page that prints sends the document it shows as a form, into a new tab (apps/web pdfPrint.ts),
 * and the tab shows the PDF: on an iPhone, Safari prints it on the whole sheet. The name is the
 * file's ("Invoice 1042.pdf"), since Safari names a file it saves or shares by its address.
 *
 * A form can't carry the sign-in, so it carries a print ticket the page asked for just before:
 * POST /api/documents/print-ticket for a signed-in member of the business (the office's Print), or
 * POST /api/hub/<token>/print-ticket for a Client Hub link (its quote or invoice, and only that one).
 * The PDF's pictures only come from the ticket's business's own storage. It's limited by the
 * visitor too, and by how big a document may be.
 */
import { STAFF, type Permission } from "@crewtavo/core";
import { templateSettings } from "@crewtavo/core/documents";
import { translator, type Translate } from "@crewtavo/core/i18n";
import { Hono, type Context } from "hono";
import type { DocumentData } from "../../../web/src/features/documents/types";
import type { AppEnv } from "../env";
import { requireCompany, requireUser } from "../lib/auth";
import { HttpError, must } from "../lib/http";
import { allow } from "../lib/limit";
import { reportError } from "../lib/monitoring";
import { adminClient } from "../lib/supabase";
import { clientIp } from "../lib/visitor";
import { Busy, TookTooLong } from "../pdf/threads";
import { documentPdf, documentPdfInput, printTicket, readPrintTicket, ticketCovers, tooMuchToDraw, tooMuchToRead } from "../services/documentPdf";
import { formPage } from "../services/websiteForms";
import { link } from "./public";

export const documentPdfRoutes = new Hono<AppEnv>();

/** The file's name in its address: "Invoice 1042.pdf". */
const FILE = /^[\p{L}\p{N} ._#'&(),-]{1,100}\.pdf$/u;

/**
 * What the tab says when there's no PDF to show it: a page for the person printing, not an error's
 * text. In the client's language when the page said it (a Spanish page sends it with the ticket, and
 * its document has it too), else English: the translator is the gate, English while nobody may choose.
 */
const sorry = (c: Context<AppEnv>, status: 400 | 403 | 404 | 413 | 429 | 500 | 503, text: (t: Translate) => string, language?: unknown) => {
  const t = translator(typeof language === "string" ? language : null);
  const title = t("Couldn't make the PDF");
  const page = formPage({ title, heading: title, text: text(t), company: null, tone: "problem" });
  return c.html(t.locale === "es" ? page.replace('<html lang="en">', '<html lang="es">') : page, status, { "Cache-Control": "no-store" });
};

/** The sentence under each page's first, as a line of its own so each has its Spanish. */
const again = (t: Translate) => t("Close this tab and try Print again.");
const printPage = (t: Translate) => t("Print the page itself instead, from your browser's Share or File menu.");

documentPdfRoutes.post("/public/documents/:file", async (c) => {
  const notADocument = (t: Translate) => `${t("This isn't a document to print.")} ${again(t)}`;
  if (!FILE.test(c.req.param("file") ?? "")) return sorry(c, 404, notADocument);
  if (!(await allow(c.env, `document-pdf:${clientIp(c)}`, 60, 3600))) return sorry(c, 429, (t) => t("That's a lot of PDFs at once. Wait a few minutes, then try Print again."));
  const form = await c.req.parseBody();
  // A Spanish page says so with the form (pdfPrint.ts), so even a print that has run out is answered in it.
  let language: unknown = form.locale;
  const ticket = await readPrintTicket(c.env, form.ticket);
  if (!ticket) return sorry(c, 403, (t) => `${t("This print has run out.")} ${again(t)}`, language);
  let json: unknown = null;
  try {
    json = typeof form.document === "string" ? JSON.parse(form.document) : null;
  } catch {
    // Not JSON: refused below.
  }
  // The document's own language, once it's been read this far.
  const written = (json as { data?: { locale?: unknown } } | null)?.data?.locale;
  if (typeof written === "string") language = written;
  // Counted before it's read any further, so an outsized one costs next to nothing.
  const tooBig = (t: Translate) => `${t("This document is too big to make into a PDF.")} ${printPage(t)}`;
  if (tooMuchToRead(json)) return sorry(c, 413, tooBig, language);
  const input = documentPdfInput.safeParse(json);
  if (!input.success) return sorry(c, 400, notADocument, language);
  const { template, company, data, currency, timeZone } = input.data;
  // A Client Hub link's ticket is for its own quote or invoice.
  if (!ticketCovers(ticket, data)) return sorry(c, 403, (t) => `${t("This isn't the document this page prints.")} ${again(t)}`, language);
  if (tooMuchToDraw(data as DocumentData)) return sorry(c, 413, tooBig, language);
  let pdf: Buffer;
  try {
    pdf = await documentPdf(c.env, { companyId: ticket.c, template: templateSettings(template), company, data: data as DocumentData, currency, timeZone });
  } catch (error) {
    if (error instanceof Busy) return sorry(c, 503, (t) => t("Lots of PDFs are being made right now. Wait a minute, then try Print again."), language);
    reportError(error, { route: "document pdf" });
    if (error instanceof TookTooLong) return sorry(c, 500, (t) => `${t("This document took too long to make into a PDF.")} ${printPage(t)}`, language);
    return sorry(c, 500, (t) => `${t("Something went wrong making it.")} ${again(t)} ${t("Or print the page itself, from your browser's Share or File menu.")}`, language);
  }
  return c.body(new Uint8Array(pdf), 200, {
    "Content-Type": "application/pdf",
    "Content-Disposition": fileHeader(data),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
});

/**
 * The file's name in the header: "Invoice 1042.pdf". A Spanish document's is "Cotización n.º 77.pdf"
 * (as the client reads its number), with the plain letters as the name older readers take.
 */
function fileHeader(data: { kind: "estimate" | "invoice"; number: number | null; locale?: string | null }): string {
  const t = translator(data.locale);
  if (t.locale !== "es") return `inline; filename="${data.kind === "estimate" ? "Estimate" : "Invoice"}${data.number != null ? ` ${data.number}` : ""}.pdf"`;
  const estimate = data.kind === "estimate";
  const name = `${data.number != null ? (estimate ? t("Quote #{number}", { number: data.number, context: "client" }) : t("Invoice #{number}", { number: data.number, context: "client" })) : estimate ? t("Estimate") : t("Invoice")}.pdf`;
  const plain = name.normalize("NFD").replace(/[^\x20-\x7e]/g, "");
  return `inline; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** The areas with a screen that prints a document: Quotes (the roofing visit's too), Invoices, and Settings' template sample. */
const PRINTS: readonly Permission[] = ["sales", "invoices", "settings"];

/** A print ticket for a signed-in member of the business on screen (X-Company-Id), for any of its documents. */
documentPdfRoutes.post("/documents/print-ticket", requireUser, requireCompany(STAFF), async (c) => {
  if (!PRINTS.some((area) => c.var.permissions.includes(area))) throw new HttpError(403, "You don't have permission to do that. Ask an admin if you need it.");
  return c.json({ ticket: await printTicket(c.env, c.var.companyId) });
});

/** A print ticket from a Client Hub link to a quote or invoice, for that document only: its kind and number. */
documentPdfRoutes.post("/hub/:token/print-ticket", async (c) => {
  if (!(await allow(c.env, `document-pdf-ticket:${clientIp(c)}`, 120, 3600))) throw new HttpError(429, "That's a lot of printing at once. Wait a few minutes, then try again.");
  const l = await link(c, ["quote", "invoice"]);
  const record = must(
    await adminClient(c.env).from(l.t === "quote" ? "quotes" : "invoices").select("number").eq("company_id", l.c).eq("id", l.id).maybeSingle(),
    "This link isn't valid anymore.",
  );
  return c.json({ ticket: await printTicket(c.env, l.c, { kind: l.t === "quote" ? "estimate" : "invoice", number: record.number ?? null }) });
});
