/**
 * Getting paid on site, from a finished visit (core fieldPay.ts): what the visit's Get paid card
 * shows, a code for the client to scan to pay its invoice or save a card for autopay on their own
 * phone, and cash or a check the crew took. Crews can't read invoices or payments themselves (the
 * database keeps money to the office), so these read and write with the server's key, after
 * checking who's asking: the office with Invoices and payments, or a crew lead or field crew the
 * business lets take payments (Settings → Company), on a visit they're on. They're told a visit's
 * invoice number, total and what's owed, never its lines, prices or costs.
 *
 * No card number passes through here or through the crew's phone. The code opens Crewtavo's Client
 * Hub on the client's own phone, as a link marked for it (lib/links.ts `site`) that opens only that
 * invoice's Pay, or saving a card, and runs out in hours; the client types the card on Stripe's own
 * page (routes/public.ts pay and autopay/setup).
 */
import { fieldInvoiceKind, fieldPayments, OFFICE, SITE_LINK_HOURS, STAFF, takesPaymentsOnSite } from "@crewtavo/core";
import { paymentProblem } from "@crewtavo/core/money";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { stripeAccess, syncStripeInvoice } from "../integrations/stripe";
import { requireCompany, requireUser } from "../lib/auth";
import { appUrl, dbError, HttpError, must, param, readJson, uuid } from "../lib/http";
import { clientLink } from "../lib/links";
import { noAssistants } from "../lib/noAssistants";
import { adminClient, type Db } from "../lib/supabase";
import { autopayAvailable, autopayOffered } from "../services/autopay";
import { peopleOnVisits } from "../services/visitPeople";
import { msg } from "@crewtavo/core/i18n";

export const fieldPay = new Hono<AppEnv>();

export const OFF_FOR_YOU = "Taking payments on site is off for your role. The office can turn it on in Settings → Payments.";
export const NOT_YOUR_VISIT = "This isn't one of your visits.";
const NO_JOB = "This visit isn't on a job, so there's nothing to bill.";
const FIXED_PRICE = "This job is a fixed price the office bills by the month, so there's nothing to pay on site.";
const ON_AUTOPAY = "This client is on autopay: their card is charged after the visit.";
const NOT_DONE = "Complete the visit first.";
export const ON_A_SCHEDULE = "This job is paid on a payment schedule, and none of its payments is due to collect now. Ask the office.";

const INVOICE = "id, number, status, total, balance_due, client_id";
type Invoice = { id: string; number: number; status: string; total: number; balance_due: number; client_id: string };
type Job = { id: string; kind: string; pricing: string | null; client_id: string };
type Visit = { id: string; status: string; invoice_id: string | null; job: Job | null };

/** What the crew's phone is told about an invoice: its number and amounts, never its lines. */
const summary = (i: Invoice) => ({ number: i.number, total: Number(i.total), balance_due: Number(i.balance_due), status: i.status });

/**
 * The visit, once it's clear this person takes its payment: the office with Invoices and payments on
 * any visit, a crew lead or field crew the business lets take payments only on one they're on.
 */
async function payable(c: Context<AppEnv>) {
  const visitId = param(c, "id");
  const admin = adminClient(c.env);
  const [company, visit] = await Promise.all([
    admin.from("companies").select("settings, currency").eq("id", c.var.companyId).maybeSingle(),
    admin.from("visits").select("id, status, invoice_id, job:jobs(id, kind, pricing, client_id)").eq("company_id", c.var.companyId).eq("id", visitId).maybeSingle(),
  ]);
  const settings = must(company);
  if (!takesPaymentsOnSite(c.var.role, c.var.permissions, fieldPayments(settings.settings))) throw new HttpError(403, OFF_FOR_YOU);
  const found = must(visit, "Visit not found.") as unknown as Visit;
  if (!(OFFICE as readonly string[]).includes(c.var.role)) {
    const people = await peopleOnVisits(admin, c.var.companyId, [found.id]);
    if (!people.get(found.id)?.includes(c.var.userId)) throw new HttpError(403, NOT_YOUR_VISIT);
  }
  return { admin, visit: found, currency: settings.currency as string | null };
}

/** An invoice of the company's by its id, unless it's void. */
async function invoiceById(admin: Db, companyId: string, id: string): Promise<Invoice | null> {
  const { data, error } = await admin.from("invoices").select(INVOICE).eq("company_id", companyId).eq("id", id).neq("status", "void").maybeSingle();
  if (error) throw dbError(error);
  return data as Invoice | null;
}

/**
 * The invoice that bills this visit, as the visit's own Invoice card finds it: a per-visit job's for
 * the visit (visits.invoice_id), a one-off job's final one. Null until it's made.
 *
 * A one-off job with a payment schedule isn't always paid on its final invoice: when later payments
 * follow the one due "when the work is done", that payment gets an invoice of its own (a progress
 * invoice, create_invoice_for_job) and the final comes later. So the payment's invoice counts too.
 * The one still owed is the one to collect, the earlier first; with nothing owed, the latest, so the
 * card says it's paid rather than making the next invoice before its time.
 */
async function visitInvoice(admin: Db, companyId: string, visit: Pick<Visit, "invoice_id">, job: Job, kind: "standard" | "visits"): Promise<Invoice | null> {
  if (kind === "visits") return visit.invoice_id ? invoiceById(admin, companyId, visit.invoice_id) : null;
  const [finals, payments] = await Promise.all([
    admin.from("invoices").select(INVOICE).eq("company_id", companyId).eq("job_id", job.id).eq("kind", "standard").neq("status", "void").order("number").limit(1),
    admin.from("job_installments").select("invoice_id").eq("company_id", companyId).eq("job_id", job.id).eq("due", "work_done").not("invoice_id", "is", null),
  ]);
  if (finals.error) throw dbError(finals.error);
  if (payments.error) throw dbError(payments.error);
  const found = new Map<string, Invoice>(((finals.data ?? []) as Invoice[]).map((i) => [i.id, i]));
  const ids = [...new Set((payments.data ?? []).map((p) => p.invoice_id).filter((id): id is string => Boolean(id) && !found.has(id as string)))];
  if (ids.length) {
    const { data, error } = await admin.from("invoices").select(INVOICE).eq("company_id", companyId).eq("job_id", job.id).in("id", ids).neq("status", "void");
    if (error) throw dbError(error);
    for (const i of (data ?? []) as Invoice[]) found.set(i.id, i);
  }
  const all = [...found.values()].sort((a, b) => a.number - b.number);
  return all.find((i) => Number(i.balance_due) > 0 && i.status !== "written_off") ?? all.at(-1) ?? null;
}

/** Whether the job has a payment schedule (job_installments, from the quote it came from). */
async function hasPaymentSchedule(admin: Db, companyId: string, jobId: string): Promise<boolean> {
  const { data, error } = await admin.from("job_installments").select("id").eq("company_id", companyId).eq("job_id", jobId).limit(1);
  if (error) throw dbError(error);
  return Boolean(data?.length);
}

/**
 * Whether autopay bills this visit itself (public.visit_autopay): then nobody takes a payment for it
 * on site. Asked as the person, as their visit screen asks it: the function reads the client's
 * agreement through private.client_on_autopay, which only signed-in people may call, and their own
 * access to the visit (checked by payable) lets them see the answer.
 */
async function onAutopay(c: Context<AppEnv>, visitId: string): Promise<boolean> {
  const { data, error } = await c.var.db.rpc("visit_autopay", { p_visit: visitId });
  if (error) throw dbError(error);
  return data === true;
}

/**
 * The visit's invoice, made now if it isn't yet, the way the office's Create invoice makes it
 * (create_invoice_for_job, with all its rules, through public.invoice_visit_on_site: crews can't make
 * invoices, and only the server may call that, after payable's checks), and out of draft: a payment
 * pays an invoice the client has. Only for a finished visit whose job is billed visit by visit or as
 * one job, and never one autopay bills.
 */
async function billed(c: Context<AppEnv>, admin: Db, visit: Visit, options: { stripe: boolean }): Promise<Invoice> {
  const job = visit.job;
  if (!job) throw new HttpError(409, NO_JOB);
  const kind = fieldInvoiceKind(job);
  if (!kind) throw new HttpError(409, FIXED_PRICE);
  if (visit.status !== "completed") throw new HttpError(409, NOT_DONE);
  if (await onAutopay(c, visit.id)) throw new HttpError(409, ON_AUTOPAY);
  const companyId = c.var.companyId;
  let invoice = await visitInvoice(admin, companyId, visit, job, kind);
  if (!invoice) {
    const made = await admin.rpc("invoice_visit_on_site", { p_visit: visit.id, p_kind: kind });
    if (made.error) {
      // The office reads the database's own reason (which payment waits for which day). A crew is
      // told only that the job's payment schedule leaves nothing to collect now.
      if (made.error.code === "22023" && !(OFFICE as readonly string[]).includes(c.var.role) && (await hasPaymentSchedule(admin, companyId, job.id))) throw new HttpError(409, ON_A_SCHEDULE);
      throw dbError(made.error);
    }
    // The invoice the database made, whatever kind it chose: on a job with a payment schedule that
    // can be the payment due when the work is done rather than the job's final invoice.
    invoice = made.data ? await invoiceById(admin, companyId, made.data) : null;
    if (!invoice) throw new HttpError(409, "There's nothing on this visit to invoice yet. Ask the office.");
  }
  if (invoice.status === "draft") {
    const { error } = await admin.from("invoices").update({ status: "sent" }).eq("company_id", companyId).eq("id", invoice.id).eq("status", "draft");
    if (error) throw dbError(error);
    invoice = { ...invoice, status: "sent" };
    // In Stripe now rather than at the next outbox run, so Pay is ready when the client scans (sales.ts sendInvoice).
    if (options.stripe) void syncStripeInvoice(c.env, admin, companyId, invoice.id).catch((error) => console.error("Stripe sync failed", error));
  }
  if (invoice.status === "written_off") throw new HttpError(409, "The office wrote off this invoice, so there's nothing to collect.");
  return invoice;
}

/** When a code made now stops working. */
const codeExpiry = () => new Date(Date.now() + SITE_LINK_HOURS * 3_600_000).toISOString();

/**
 * The visit's Get paid card: its invoice's number and amounts once it has one, whether the job is
 * billed on site at all, whether autopay bills it, and whether the business takes cards (Stripe) and
 * autopay. The card asks again every few seconds while a code is up, to say when it's paid.
 */
fieldPay.get("/visits/:id/get-paid", requireUser, requireCompany(STAFF), async (c) => {
  const { admin, visit } = await payable(c);
  const job = visit.job;
  const kind = job ? fieldInvoiceKind(job) : null;
  const [invoice, autopay, access, available, offered] = await Promise.all([
    job && kind ? visitInvoice(admin, c.var.companyId, visit, job, kind) : null,
    onAutopay(c, visit.id),
    stripeAccess(c.env, admin, c.var.companyId),
    autopayAvailable(c.env, admin, c.var.companyId),
    job ? autopayOffered(c.env, admin, c.var.companyId, job.client_id) : false,
  ]);
  return c.json({
    invoice: invoice && summary(invoice),
    // The job is billed on site at all: not a fixed price the office bills by the month.
    bills: Boolean(kind),
    // Autopay bills this visit itself.
    autopay,
    online: Boolean(access),
    // The business takes autopay and the client hasn't agreed to it: Save their card is offered.
    cards: offered,
    // The client has agreed to autopay: what the Save their card code waits for.
    agreed: Boolean(job) && available && !offered,
  });
});

/**
 * Get paid: `invoice` makes the visit's invoice, as the office's Create invoice would, so the crew
 * can tell the client what's owed. A code for the client to scan: `pay` opens the visit's invoice to
 * pay (making it first when it isn't made yet); `card` opens saving a card for autopay. Never for an
 * AI assistant: the link opens without a sign-in.
 */
fieldPay.post("/visits/:id/get-paid", requireUser, noAssistants, requireCompany(STAFF), async (c) => {
  const body = await readJson(c, z.object({ what: z.enum(["invoice", "pay", "card"]) }));
  const { admin, visit } = await payable(c);
  const job = visit.job;
  if (!job) throw new HttpError(409, NO_JOB);
  const companyId = c.var.companyId;
  if (body.what === "invoice") {
    const stripe = Boolean(await stripeAccess(c.env, admin, companyId));
    return c.json({ invoice: summary(await billed(c, admin, visit, { stripe })) });
  }
  const days = SITE_LINK_HOURS / 24;
  if (body.what === "card") {
    if (!(await autopayAvailable(c.env, admin, companyId))) throw new HttpError(409, "Autopay isn't on. The office turns it on in Settings → Payments.");
    if (!(await autopayOffered(c.env, admin, companyId, job.client_id))) throw new HttpError(409, "This client is already on autopay.");
    const link = await clientLink(c.env, appUrl(c), { c: companyId, t: "client", id: job.client_id, via: "office", site: 1 }, days);
    return c.json({ link: `${link}?view=autopay`, expires_at: codeExpiry() });
  }
  if (!(await stripeAccess(c.env, admin, companyId))) throw new HttpError(409, "Card payments aren't set up. The office connects Stripe on the Apps page. You can still record cash or a check.");
  const invoice = await billed(c, admin, visit, { stripe: true });
  if (Number(invoice.balance_due) <= 0) throw new HttpError(409, c.var.t(msg("Invoice #{number} is already paid."), { number: invoice.number }));
  const link = await clientLink(c.env, appUrl(c), { c: companyId, t: "invoice", id: invoice.id, via: "office", site: 1 }, days);
  return c.json({ link, expires_at: codeExpiry(), invoice: summary(invoice) });
});

/**
 * Cash or a check taken on site, as the office's Record payment keeps it: up to what's owed, a check
 * with its number, and who took it (recorded_by). `id` is made by the form when it opens, so a second
 * tap, or a try again after the answer was lost, is still one payment.
 *
 * The balance is checked here for a message in the business's currency, and again by the database
 * as the payment is saved (private.payment_balance_guard, for a payment that names who took it), so
 * two phones recording the same cash at the same moment pay the invoice once.
 */
fieldPay.post("/visits/:id/get-paid/cash", requireUser, requireCompany(STAFF), async (c) => {
  const body = await readJson(
    c,
    z.object({
      id: uuid,
      amount: z.number().positive().max(100_000_000),
      method: z.enum(["cash", "check"]),
      check_number: z.string().trim().max(40).optional(),
      note: z.string().trim().max(150).optional(),
    }),
  );
  if (body.method === "check" && !body.check_number) throw new HttpError(400, "Enter the check number.");
  const { admin, visit, currency } = await payable(c);
  const invoice = await billed(c, admin, visit, { stripe: false });
  const amount = Math.round(body.amount * 100) / 100;
  const problem = paymentProblem(amount, Number(invoice.balance_due), currency ?? undefined);
  if (problem) throw new HttpError(400, problem);
  const sent = await admin.from("payments").insert({
    id: body.id,
    company_id: c.var.companyId,
    invoice_id: invoice.id,
    client_id: invoice.client_id,
    amount,
    tip_amount: 0,
    method: body.method,
    received_at: new Date().toISOString(),
    // As the office writes it: the check number is the payment's reference.
    notes: [body.method === "check" ? body.check_number : "", body.note].filter(Boolean).join(" · ") || null,
    recorded_by: c.var.userId,
  });
  if (sent.error?.code === "23505") {
    // Already there under this id: an earlier try went through, unless the amount was changed since.
    const { data: recorded } = await admin.from("payments").select("amount").eq("company_id", c.var.companyId).eq("id", body.id).maybeSingle();
    if (!recorded || Number(recorded.amount) !== amount) throw new HttpError(409, "This payment is already recorded with another amount. Close this and check the visit.");
  } else if (sent.error) {
    throw dbError(sent.error);
  }
  const fresh = must(await admin.from("invoices").select(INVOICE).eq("company_id", c.var.companyId).eq("id", invoice.id).maybeSingle());
  return c.json({ invoice: summary(fresh as Invoice) });
});
