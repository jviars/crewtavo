/**
 * Tavo deleting what was only a draft, or an expense put in by mistake: what the quote's, the
 * invoice's and the job's pages offer to delete (QuotePage.tsx, InvoicePage.tsx, ExpensesCard.tsx),
 * by the same people and with the same limits. None of it can be brought back, so each card says
 * which one, whose, how much, and what becomes of the work it was made from.
 */
import { createHash } from "node:crypto";
import { OFFICE, SALES } from "@crewtavo/core";
import { TRASH_DAYS } from "@crewtavo/core/drive";
import { formatter } from "@crewtavo/core/format";
import { translator } from "@crewtavo/core/i18n";
import { schedulePaymentName } from "@crewtavo/core/money";
import { givenBackWords, goneInvoiceWords, type JobDiscount } from "@crewtavo/core/promos";
import { localDate } from "@crewtavo/core/time";
import { z } from "zod";
import { peopleNames } from "./jobs";
import { companyArg, one, requireArea, requireRole, rows, tool, type AnyTool, type ToolContext } from "./tool";

/**
 * What a card was made from, kept in the call so what runs after the OK is still what the card said.
 * Never on the card itself: assistantChat's changeDetails leaves a `version` out.
 */
export const cardInput = z.array(z.object({ version: z.string().max(64) })).max(1).optional().describe("Leave out: Crewtavo fills it in for the card.");
export const cardOf = (facts: unknown) => [{ version: createHash("sha256").update(JSON.stringify(facts)).digest("hex").slice(0, 16) }];
/** Refuses when the card would say something else now. A call that had no card has nothing to compare. */
export function stillTheCard(card: z.infer<typeof cardInput>, facts: unknown, what: string) {
  if (card && card[0]?.version !== cardOf(facts)[0]!.version) throw new Error(`${what} changed after the person OK'd this, so nothing was done. Look again, and ask them with what it says now.`);
}

/** How facts are put: for the card, in the person's language with days written out ("Dec 22, 2026"); otherwise for the AI, in English with days as they're kept. */
export async function words(ctx: ToolContext, forCard = false) {
  const company = await one(ctx.db.from("companies").select("currency").eq("id", ctx.companyId).maybeSingle(), "Your company");
  const t = translator(forCard ? ctx.locale : "en");
  const write = formatter(t.locale, { country: ctx.country, currency: company.currency });
  return { t, money: (amount: number | string) => write.moneyCents(Number(amount)), day: (iso: string) => (forCard ? write.date(iso) : iso) };
}
export type Words = Awaited<ReturnType<typeof words>>;

/** The company's day a moment was on. */
const dayOf = (ctx: ToolContext, at: string) => localDate(new Date(at), ctx.timezone);

/** One thing to delete, looked at and allowed. */
interface Deleting {
  /** What it is: "Invoice #12". */
  name: string;
  /** What the card and the answer say of it, in the words' language. */
  facts: (w: Words) => Record<string, unknown>;
  /** Deletes it, only while it's as it was read; what more there is to say comes back. */
  remove: () => Promise<Record<string, unknown>>;
}

/** Refuses when nothing was deleted: it moved on between the read and the delete. */
async function gone(deleted: Parameters<typeof rows>[0]) {
  if (!(await rows(deleted)).length) throw new Error("It changed just now, so it wasn't deleted. Look again.");
  return {};
}

/** The words a quote's status reads as, in a sentence. */
const QUOTE_NOW: Record<string, string> = { sent: "was sent", changes_requested: "was sent, and the client asked for changes", approved: "is approved", converted: "became a job" };

/** A quote, held to what its page offers to delete: a draft, or one lost or archived, with no job made from it; or a template. */
async function draftQuote(ctx: ToolContext, id: string): Promise<Deleting> {
  requireArea(ctx, "quotes", true);
  requireRole(ctx, SALES, "sales");
  const quote = await one(
    ctx.db
      .from("quotes")
      .select("id, number, title, status, is_template, total, approved_at, request_id, deposit_invoice_id, updated_at, client:clients(id, display_name), jobs!jobs_company_id_quote_id_fkey(id, number)")
      .eq("id", id)
      .eq("company_id", ctx.companyId)
      .maybeSingle(),
    "That quote",
  );
  const name = quote.is_template ? `The template "${quote.title}"` : `Quote #${quote.number}`;
  if (!quote.is_template) {
    if (quote.deposit_invoice_id) throw new Error(`${name} has a deposit invoice, so it stays on record. ${quote.status === "archived" ? "Archived, it's out of the way." : "Archive it (mark_quote with status archived) and it's out of the way."}`);
    if (quote.jobs.length) throw new Error(`${name} has a job made from it (${quote.jobs.map((j) => `#${j.number}`).join(", ")}), so it can't be deleted.`);
    if (!["draft", "lost", "archived"].includes(quote.status)) {
      throw new Error(`${name} ${QUOTE_NOW[quote.status] ?? "isn't a draft"}, so it can't be deleted as it is.${quote.status === "converted" ? "" : " If it's not going ahead, archive it (mark_quote with status archived): it's out of the way and stays on record."}`);
    }
  }
  const facts = ({ t, money, day }: Words) =>
    quote.is_template
      ? { template: quote.title, what_happens: [t("Quotes made from it stay as they are. This can't be undone.")] }
      : {
          client: quote.client?.display_name,
          total: money(quote.total),
          status: quote.status,
          what_happens: [
            t("Its line items are deleted too. This can't be undone."),
            // An approved one that was archived since can be deleted on its page too, so the card says what goes with it.
            ...(quote.approved_at ? [t("It was approved on {date}. That approval is deleted with it.", { date: day(dayOf(ctx, quote.approved_at)) })] : []),
            ...(quote.request_id ? [t("The request it was made for stays.")] : []),
          ],
        };
  const remove = () => gone(ctx.db.from("quotes").delete().eq("id", quote.id).eq("company_id", ctx.companyId).eq("status", quote.status).eq("updated_at", quote.updated_at).select("id"));
  return { name, facts, remove };
}

/** The promo discounts on a job and where each went, which deleting one of its invoices can move (web: JobDiscountNote.tsx). None when they can't be read: it's only for saying. */
async function jobDiscounts(ctx: ToolContext, jobId: string | null): Promise<JobDiscount[] | null> {
  if (!jobId) return null;
  const { data, error } = await ctx.db.rpc("job_promo_discounts", { p_job: jobId });
  return error ? null : (data as unknown as JobDiscount[]);
}

/** A draft invoice, held to what its page offers to delete and the database's guards on it (invoice_delete_guard, autopay_invoice_guard). */
async function draftInvoice(ctx: ToolContext, id: string): Promise<Deleting> {
  requireArea(ctx, "invoices", true);
  requireRole(ctx, OFFICE, "invoices");
  const invoice = await one(
    ctx.db
      .from("invoices")
      .select(
        "id, number, status, kind, total, amount_paid, billing_month, updated_at, client:clients(id, display_name), job:jobs(id, number, status, kind), payments(id), stripe:stripe_invoices(status, detached_at), charges:autopay_charges(status), visits(id), extras:visit_extras(id), installments:job_installments(position, count), deposit_of:quotes!quotes_deposit_invoice_fkey(id, number), credits:referral_credits(id)",
      )
      .eq("id", id)
      .eq("company_id", ctx.companyId)
      .maybeSingle(),
    "That invoice",
  );
  const name = `Invoice #${invoice.number}`;
  if (invoice.status === "void") throw new Error(`${name} is void already. It stays on record.`);
  if (invoice.payments.length || Number(invoice.amount_paid) !== 0) throw new Error(`${name} has a payment on it, so it can't be deleted.`);
  if (invoice.status !== "draft") throw new Error(`${name} isn't a draft: it was sent, so it stays on record. If it shouldn't be owed, void it (void_invoice).`);
  if (invoice.charges.some((c) => c.status === "charging")) throw new Error(`${name} is being charged automatically right now. Try again in a few minutes.`);
  if (invoice.charges.some((c) => c.status === "processing") || invoice.stripe.some((s) => s.status === "processing" && !s.detached_at)) {
    throw new Error(`A bank payment for ${name.toLowerCase()} is on its way, so it can't be deleted until that's settled.`);
  }
  if (invoice.stripe.some((s) => ["creating", "open"].includes(s.status) && !s.detached_at)) {
    throw new Error(`Stripe still has ${name.toLowerCase()} open. It's closed there a few minutes after going back to draft: try again then.`);
  }
  const discounts = await jobDiscounts(ctx, invoice.job?.id ?? null);
  // A month is told of once (emit_invoice_reminders): after that it waits for the office, and before it the month is still to be billed, by itself where autopay is on.
  const told = invoice.billing_month && invoice.job ? await rows(ctx.db.from("invoice_reminders").select("id").eq("company_id", ctx.companyId).eq("job_id", invoice.job.id).eq("month", invoice.billing_month).limit(1)) : [];
  const facts = ({ t, money }: Words) => {
    const promo = givenBackWords(invoice.id, discounts, t);
    return {
      client: invoice.client?.display_name,
      total: money(invoice.total),
      what_happens: [
        ...(invoice.job ? [t("What it bills on job #{number} isn't invoiced anymore, until it's invoiced again.", { number: invoice.job.number ?? "" })] : []),
        ...(!invoice.billing_month ? [] : told.length ? [t("The month it bills waits to be invoiced again.")] : [t("The month it bills is still to be invoiced on its day, and is charged by itself then if the client's autopay is on.")]),
        ...(invoice.visits.length ? [t.plural(invoice.visits.length, { one: "{count} visit it covers can be invoiced again.", other: "{count} visits it covers can be invoiced again." })] : []),
        ...(invoice.extras.length ? [t("The extra work on it can be invoiced again.")] : []),
        ...invoice.installments.map((p) => t("{payment} on the job's payment schedule can be invoiced again.", { payment: schedulePaymentName(p.position, p.count, t) })),
        ...invoice.deposit_of.map((q) => t("Quote #{number}'s deposit isn't invoiced anymore.", { number: q.number ?? "" })),
        // Making the final invoice closed the job (create_invoice_for_job), and deleting it doesn't open it again.
        ...(invoice.job?.kind === "one_off" && invoice.job.status === "completed" ? [t("Job #{number} stays marked completed, so it isn't listed with the jobs to invoice.", { number: invoice.job.number ?? "" })] : []),
        ...(invoice.charges.some((c) => ["waiting", "needs_approval", "failed", "needs_client"].includes(c.status)) ? [t("The automatic charge waiting on it is called off.")] : []),
        ...(invoice.credits.length ? [t("The referral credit on it can be used on another invoice.")] : []),
        ...(promo ? [promo] : []),
      ],
      can_be_undone: false,
    };
  };
  const remove = async () => {
    await gone(ctx.db.from("invoices").delete().eq("id", invoice.id).eq("company_id", ctx.companyId).eq("status", "draft").eq("updated_at", invoice.updated_at).select("id"));
    // Which invoice the job's discount went to, now that it's known.
    const moved = discounts?.length ? goneInvoiceWords(invoice.id, discounts, await jobDiscounts(ctx, invoice.job?.id ?? null)) : null;
    return moved ? { discount: moved } : {};
  };
  return { name, facts, remove };
}

const draftOf = (ctx: ToolContext, a: { quote_id?: string; invoice_id?: string }) => {
  if (Boolean(a.quote_id) === Boolean(a.invoice_id)) throw new Error("Give one of quote_id or invoice_id.");
  return a.quote_id ? draftQuote(ctx, a.quote_id) : draftInvoice(ctx, a.invoice_id!);
};

/** The expense, for the office only, as its row and policy have it (a person without Job costs sees only their own). */
async function theExpense(ctx: ToolContext, id: string): Promise<Deleting> {
  requireRole(ctx, OFFICE);
  const e = await one(
    ctx.db
      .from("expenses")
      .select("id, vendor, category, description, amount, incurred_on, user_id, reimbursable, reimbursed_at, receipt_path, updated_at, job:jobs(id, number, title), logs:equipment_logs(id)")
      .eq("id", id)
      .eq("company_id", ctx.companyId)
      .maybeSingle(),
    "That expense",
  );
  const payer = (await peopleNames(ctx, [e.user_id])).get(e.user_id ?? "");
  const facts = ({ t, money, day }: Words) => {
    const name = payer || t("Former team member");
    return {
      vendor: e.vendor || (e.category && t(e.category)) || t("An expense"),
      amount: money(e.amount),
      date: e.incurred_on,
      job: e.job ? t("Job #{number}", { number: e.job.number ?? "" }) + (e.job.title ? ` · ${e.job.title}` : "") : null,
      ...(e.description && { description: e.description }),
      receipt: e.receipt_path ? t("Its receipt photo goes to the Trash for {days} days.", { days: TRASH_DAYS }) : null,
      ...((e.reimbursable || e.logs.length > 0) && {
        what_happens: [
          // Its page lets a paid-back one go too, so the card says what's lost with it.
          ...(e.reimbursed_at
            ? [t("It was marked paid back to {name} on {date}. That goes with it.", { name, date: day(dayOf(ctx, e.reimbursed_at)) })]
            : e.reimbursable ? [t("{name} paid for it and hasn't been paid back: it comes off what they're owed.", { name })] : []),
          ...(e.logs.length ? [t("The equipment work it paid for stays, without its cost.")] : []),
        ],
      }),
      can_be_undone: false,
    };
  };
  // Its receipt goes to the Trash by itself (trash_removed_files), as from the job's page.
  const remove = () => gone(ctx.db.from("expenses").delete().eq("id", e.id).eq("company_id", ctx.companyId).eq("updated_at", e.updated_at).select("id"));
  return { name: "That expense", facts, remove };
}

/** What the card pins: what's deleted and what becomes of the rest, in the person's language. */
async function pinned(ctx: ToolContext, { facts }: Deleting) {
  return { ...facts(await words(ctx, true)), card: cardOf(facts(await words(ctx))) };
}

async function deleteAsShown(ctx: ToolContext, card: z.infer<typeof cardInput>, { name, facts, remove }: Deleting) {
  const said = facts(await words(ctx));
  stillTheCard(card, said, name);
  return { deleted: name, ...said, ...(await remove()) };
}

export const deleteTools = {
  delete_draft: tool({
    description:
      "Delete one quote or invoice that was only a draft, for good. A quote: a draft, or one marked lost or archived, with no job made from it; or a quote template. An invoice: a draft with no payments, by the office. The visits and work a draft invoice billed can be invoiced again. One that was sent isn't deleted: archive the quote (mark_quote) or void the invoice (void_invoice).",
    input: z.object({
      quote_id: z.uuid().optional().describe("The quote or quote template (list_quotes)."),
      invoice_id: z.uuid().optional().describe("The invoice (list_invoices)."),
      card: cardInput,
      ...companyArg,
    }),
    // Quotes, whose people are the wider ones; draftInvoice holds an invoice to its own area and the office.
    area: "quotes",
    offeredTo: SALES,
    destructive: true,
    beta: true,
    pin: async (ctx, a) => pinned(ctx, await draftOf(ctx, a)),
    run: async (ctx, a) => deleteAsShown(ctx, a.card, await draftOf(ctx, a)),
  }),

  delete_expense: tool({
    description:
      "Delete one expense for good: a duplicate, or one put in by mistake (list_expenses has its id). It comes off its job's costs, and its receipt goes to the Trash. Only the office. To fix one, or mark it paid back, use save_expense.",
    input: z.object({ expense_id: z.uuid(), card: cardInput, ...companyArg }),
    area: "pay",
    offeredTo: OFFICE,
    destructive: true,
    beta: true,
    pin: async (ctx, a) => pinned(ctx, await theExpense(ctx, a.expense_id)),
    run: async (ctx, a) => deleteAsShown(ctx, a.card, await theExpense(ctx, a.expense_id)),
  }),
} satisfies Record<string, AnyTool>;
