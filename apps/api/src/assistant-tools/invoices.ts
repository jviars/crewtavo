/**
 * Invoices and payments: made from jobs, sent and reminded through services/sales.ts, as the
 * screens do (the database's create_invoice_for_job handles deposits, progress billing and completed
 * visits), and payments held to the invoice screen's rules. A sent invoice's lines change
 * through the database's edit_invoice, as the invoice screen's Edit invoice does, so the same rules
 * hold (20261113000440_edit_sent_invoices.sql). No tool here refunds or deletes a payment, or touches
 * Stripe: card payments come in through Stripe itself. The database refuses those only to an
 * assistant connected from outside (private.assistant_payment_guard); in Tavo's own chat nothing but
 * the lack of a tool does, so one added for either must always ask first. Invoices are money: "Full
 * access, no money" doesn't change them.
 */
import { createHash } from "node:crypto";
import { entryHours, localDate, paymentProblem, workLines, zonedTimeToUtc } from "@crewtavo/core";
import { formatter } from "@crewtavo/core/format";
import { z } from "zod";
import { noteFailedWrite } from "../lib/dbWrite";
import { assistantSendSchema, BATCH_JOBS, invoiceJob, invoiceJobs, lastContacted, loggedWork as jobWork, REMINDER_GAP_DAYS, remindInvoices, sendInvoice, TOO_MANY_JOBS } from "../services/sales";
import { customFieldsArg, customFieldsPatch } from "./customFields";
import { changed, companyArg, friendly, one, rows, tool, type ToolContext } from "./tool";

/** The sending the quote and invoice screens do, as an assistant: only to addresses on file (services/sales.ts). */
const salesScope = (ctx: ToolContext) => ({ db: ctx.db, env: ctx.env, companyId: ctx.companyId, baseUrl: (ctx.env.APP_URL ?? ctx.origin).replace(/\/$/, ""), assistant: true });

/** A job's logged work waiting to be billed (services/sales.ts loggedWork), as the person's client reads it. */
const loggedWork = (ctx: ToolContext, jobId: string) => jobWork(ctx.db, ctx.companyId, jobId);

const paymentInput = z.object({
  invoice_id: z.uuid(),
  amount: z.number().positive().max(1e8),
  method: z.enum(["cash", "check", "ach", "other"]),
  received_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Default today; never a day to come."),
  tip: z.number().min(0).max(1e6).optional(),
  notes: z.string().trim().max(500).optional(),
  record_anyway: z.boolean().optional().describe("Only after this tool refused it as maybe paid already, and the person wants it recorded all the same."),
  ...companyArg,
});
type PaymentArgs = z.infer<typeof paymentInput>;

const cents = (amount: number) => Math.round(amount * 100) / 100;

/** Past this, a bank payment in a Stripe account Crewtavo has left has cleared or bounced (as on the invoice screen, stripeInvoices.ts). */
const CLEARING_DAYS = 30;
/** An assistant from outside that lost the answer tries again within minutes. */
const SAME_AGAIN_MINUTES = 10;

/**
 * The payment's id, made from the call itself where Tavo knows it: the same call run again is the
 * same payment, which the database's own key keeps to one. The call's answer and details are in it
 * because some AI services number their calls from the start in every answer. None for an assistant
 * from outside, whose calls have no id that lasts.
 */
function paymentId(ctx: ToolContext, a: PaymentArgs): string | null {
  const call = ctx.chatProject;
  if (!call?.callId) return null;
  const from = [ctx.companyId, call.answerId, call.callId, a.invoice_id, a.amount, a.method, a.received_on ?? "", a.tip ?? 0, a.notes ?? ""];
  const hash = createHash("sha256").update(JSON.stringify(from)).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** Whether this same call got through before: its answer was lost, so what it recorded is the answer. */
const recorded = async (ctx: ToolContext, id: string | null) => id !== null && (await rows(ctx.db.from("payments").select("id").eq("company_id", ctx.companyId).eq("id", id))).length > 0;

/**
 * Everything that can turn a payment down, read before anything is written: what the invoice screen
 * checks, and what it asks about first (a bank payment on its way, or, with no id to tell by, the
 * same payment just recorded), which record_anyway goes past. Returns the invoice it's for.
 */
async function payable(ctx: ToolContext, a: PaymentArgs) {
  const invoice = await one(ctx.db.from("invoices").select("id, client_id, status, balance_due, company:companies(currency)").eq("id", a.invoice_id).eq("company_id", ctx.companyId).maybeSingle(), "That invoice");
  if (invoice.status === "void") throw new Error("This invoice is void.");
  if (a.received_on && a.received_on > localDate(new Date(), ctx.timezone)) throw new Error("That day hasn't come yet. Give the day the payment was received: today or earlier.");
  const problem = paymentProblem(a.amount, Number(invoice.balance_due), invoice.company?.currency);
  if (problem) throw new Error(problem);
  if (a.record_anyway) return invoice;
  const money = (amount: number) => formatter("en", { currency: invoice.company?.currency }).moneyCents(amount);
  const paying = await rows(ctx.db.from("stripe_invoices").select("amount_due, detached_at").eq("company_id", ctx.companyId).eq("invoice_id", invoice.id).eq("status", "processing"));
  const bank = paying.find((s) => !s.detached_at || Date.now() - Date.parse(s.detached_at) < CLEARING_DAYS * 86_400_000);
  if (bank) {
    throw new Error(
      `Nothing was recorded: a bank payment of ${money(Number(bank.amount_due))} for this invoice is already on its way through Stripe, and ${bank.detached_at ? "it's in a Stripe account Crewtavo no longer uses, so check it there" : "it shows up by itself once it clears, usually in a few business days"}. Another payment could have the client pay twice. Ask the person first, and record it only if they still want that (record_anyway).`,
    );
  }
  if (!paymentId(ctx, a)) {
    const since = new Date(Date.now() - SAME_AGAIN_MINUTES * 60_000).toISOString();
    const [same] = await rows(ctx.db.from("payments").select("id").eq("company_id", ctx.companyId).eq("invoice_id", invoice.id).eq("amount", cents(a.amount)).eq("method", a.method).gte("created_at", since).limit(1));
    if (same) throw new Error(`Nothing more was recorded: a ${money(a.amount)} ${a.method} payment was recorded on this invoice in the last few minutes, which is likely this one. Record another only if the client really paid that twice (record_anyway).`);
  }
  return invoice;
}

export const invoiceTools = {
  list_invoices: tool({
    description:
      "Invoices, newest first, with client, total, balance due, due date and last_contacted (when the client was last emailed or texted about it). Filter by status (draft, sent, partially_paid, paid, overdue, void, written_off, or unpaid: sent, partly paid and overdue) and client. Written off: the business took the loss on what's left, so it isn't counted as owed.",
    input: z.object({
      status: z.enum(["all", "unpaid", "draft", "sent", "partially_paid", "paid", "overdue", "void", "written_off"]).default("all"),
      client_id: z.uuid().optional(),
      limit: z.number().int().min(1).max(200).default(50),
      offset: z.number().int().min(0).default(0),
      ...companyArg,
    }),
    run: async (ctx, a) => {
      let q = ctx.db.from("invoices").select("id, number, kind, status, total, balance_due, issued_on, due_on, client:clients(id, display_name)", { count: "exact" }).eq("company_id", ctx.companyId);
      if (a.status === "unpaid") q = q.in("status", ["sent", "partially_paid", "overdue"]);
      else if (a.status !== "all") q = q.eq("status", a.status);
      if (a.client_id) q = q.eq("client_id", a.client_id);
      const { data, error, count } = await q.order("created_at", { ascending: false }).order("id").range(a.offset, a.offset + a.limit - 1);
      if (error) throw new Error(friendly(error.message));
      const next = a.offset + (data?.length ?? 0);
      const contacted = await lastContacted(ctx.db, ctx.companyId, (data ?? []).map((i) => i.id));
      const invoices = (data ?? []).map((i) => ({ ...i, last_contacted: contacted.get(i.id) ?? null }));
      return { total: count ?? invoices.length, invoices, next_offset: count !== null && next < count ? next : null };
    },
  }),
  get_invoice: tool({
    description:
      "An invoice in full: client, job, lines, totals, discounts and referral credits, tax, what's been paid (each payment), what's still owed, and its custom_fields (by key, list_custom_fields). A line's kind: minimum (the Minimum charge line, kept right while it's a draft, for minimum_charge) or late_fee (added once, late_fee_at; never when no_late_fee is true; remove_late_fee takes it off). Each line has its id, for edit_invoice_lines.",
    input: z.object({ invoice_id: z.uuid(), ...companyArg }),
    run: (ctx, a) =>
      one(
        ctx.db
          .from("invoices")
          .select("id, number, kind, status, subtotal, discount_amount, credit_amount, credits:referral_credits(amount, note), tax_amount, total, amount_paid, balance_due, issued_on, due_on, written_off_at, minimum_charge, late_fee_at, no_late_fee, custom_fields, job:jobs(id, number, title), client:clients(id, display_name, email, tax_exempt), lines:invoice_line_items(id, name, description, quantity, unit, unit_price, taxable, kind, sort), payments(id, amount, tip_amount, method, received_at, notes, processor)")
          .eq("id", a.invoice_id)
          .eq("company_id", ctx.companyId)
          .maybeSingle(),
        "That invoice",
      ),
  }),
  invoice_job: tool({
    description:
      "Invoice a job: standard (the job's lines, less any deposit or progress already billed), visits (the completed visits not yet billed, for recurring and per-visit jobs), deposit or progress (an amount), or retainage. It's a draft until sent. It gets the job's and its quote's custom field values for the fields invoices have too, a Minimum charge line when it's under the company's minimum, and the client's own payment terms and tax exemption. Add the job's logged hours and materials to it with bill_logged_work.",
    input: z.object({ job_id: z.uuid(), kind: z.enum(["standard", "visits", "deposit", "progress", "retainage"]).default("standard"), amount: z.number().positive().max(1e8).optional(), ...customFieldsArg, ...companyArg }),
    area: "invoices",
    run: async (ctx, a) => {
      // A field that can't be set is said before there's an invoice, or trying again would make a second one.
      await customFieldsPatch(ctx, "invoice", { values: {} }, a.custom_fields);
      const id = await invoiceJob(ctx, a.job_id, { kind: a.kind, amount: a.amount });
      const fields = await customFieldsPatch(ctx, "invoice", { id }, a.custom_fields);
      if (fields.custom_fields) await changed(ctx.db.from("invoices").update(fields).eq("id", id).eq("company_id", ctx.companyId).select("id"), "The invoice");
      return one(ctx.db.from("invoices").select("id, number, status, total, balance_due, custom_fields").eq("id", id).maybeSingle(), "The invoice");
    },
  }),
  logged_work: tool({
    description:
      "A job's logged hours (finished, approved or not; not breaks) and materials that no invoice bills yet, to put on its draft invoice with bill_logged_work. Materials are grouped by item and unit, each with a key; unit_price is null for one with no price list item, which needs a price. rates: the price list items sold by the hour that hours can be billed at, Labor first. What a worker is paid is never the price.",
    input: z.object({ job_id: z.uuid(), ...companyArg }),
    run: async (ctx, a) => {
      const work = await loggedWork(ctx, a.job_id);
      return {
        hours: work.hours.map((t) => ({ time_entry_id: t.id, user_id: t.user_id, started_at: t.started_at, hours: entryHours(t), approved: Boolean(t.approved_at) })),
        materials: work.materials.map(({ ids, ...m }) => ({ ...m, entries: ids.length })),
        rates: work.rates.map((r) => ({ service_id: r.id, name: r.name, unit: r.unit, unit_price: r.unit_price })),
      };
    },
  }),
  bill_logged_work: tool({
    description:
      "Put a job's logged hours and materials (logged_work) on its draft invoice (standard or completed visits; make it with invoice_job first). The hours go on as one line at rate_service_id's price (Labor unless given). time_entry_ids and material_keys default to everything logged_work offers that has a price; [] adds none. A material with no price list item goes on only with its price in material_prices, by key. Each is billed once: taking the line off or voiding the invoice frees it.",
    input: z.object({
      invoice_id: z.uuid(),
      time_entry_ids: z.array(z.uuid()).max(1000).optional(),
      rate_service_id: z.uuid().optional(),
      material_keys: z.array(z.string().max(300)).max(500).optional(),
      material_prices: z.record(z.string().max(300), z.number().min(0).max(10_000_000)).optional(),
      ...companyArg,
    }),
    area: "invoices",
    run: async (ctx, a) => {
      const invoice = await one(ctx.db.from("invoices").select("id, job_id, status, kind, lines:invoice_line_items(sort)").eq("id", a.invoice_id).eq("company_id", ctx.companyId).maybeSingle(), "That invoice");
      if (!invoice.job_id || invoice.status !== "draft" || !["standard", "visits"].includes(invoice.kind)) {
        throw new Error("Logged work goes on a draft invoice for a job's work (standard or completed visits).");
      }
      const work = await loggedWork(ctx, invoice.job_id);
      const hours = a.time_entry_ids ? work.hours.filter((t) => a.time_entry_ids!.includes(t.id)) : work.hours;
      if (a.time_entry_ids && hours.length < new Set(a.time_entry_ids).size) throw new Error("Some of those hours aren't waiting to be billed on this job (logged_work lists the ones that are).");
      const rate = a.rate_service_id ? work.rates.find((r) => r.id === a.rate_service_id) : work.rates[0];
      if (hours.length && !rate) {
        throw new Error(a.rate_service_id ? "That price list item isn't sold by the hour (unit hr)." : "The price list has no item sold by the hour, like Labor. Add one (add_services, unit hr) to bill hours.");
      }
      const priced = (m: (typeof work.materials)[number]) => m.unit_price !== null || a.material_prices?.[m.key] !== undefined;
      const materials = a.material_keys ? work.materials.filter((m) => a.material_keys!.includes(m.key)) : work.materials.filter(priced);
      const unpriced = materials.filter((m) => !priced(m));
      if (unpriced.length) throw new Error(`${unpriced.map((m) => `${m.name} (${m.key})`).join(", ")} has no price list item: give its price in material_prices.`);
      const lines = workLines({ hours, rate: rate ?? null, materials, prices: a.material_prices, timeZone: ctx.timezone, country: ctx.country });
      if (!lines.length) throw new Error("Nothing logged on this job is waiting to be billed.");
      const sort = Math.max(0, ...invoice.lines.map((l) => l.sort));
      await rows(ctx.db.from("invoice_line_items").insert(lines.map((l, i) => ({ ...l, company_id: ctx.companyId, invoice_id: invoice.id, sort: sort + i + 1 }))).select("id"));
      const left = work.materials.filter((m) => !materials.includes(m) && !priced(m));
      return {
        added: lines.length,
        ...(left.length && { still_to_price: left.map((m) => ({ key: m.key, name: m.name, quantity: m.quantity, unit: m.unit })) }),
        invoice: await one(ctx.db.from("invoices").select("id, number, subtotal, total, balance_due").eq("id", invoice.id).maybeSingle(), "The invoice"),
      };
    },
  }),
  update_invoice: tool({
    description:
      "Change an invoice's custom fields (list_custom_fields), by key, or turn late fees off for it (no_late_fee true: the hourly run never adds one; false turns them back on for an invoice that hasn't had one). Its lines change with edit_invoice_lines; its dates, discount and tax rate in Crewtavo, while it's a draft.",
    input: z.object({ invoice_id: z.uuid(), custom_fields: customFieldsArg.custom_fields, no_late_fee: z.boolean().optional(), ...companyArg }),
    area: "invoices",
    run: async (ctx, a) => {
      if (!a.custom_fields && a.no_late_fee === undefined) throw new Error("Give the custom fields to change, or no_late_fee.");
      const fields = await customFieldsPatch(ctx, "invoice", { id: a.invoice_id }, a.custom_fields);
      const patch = { ...(fields.custom_fields && { custom_fields: fields.custom_fields }), ...(a.no_late_fee !== undefined && { no_late_fee: a.no_late_fee }) };
      if (Object.keys(patch).length) await changed(ctx.db.from("invoices").update(patch).eq("id", a.invoice_id).eq("company_id", ctx.companyId).select("id"), "That invoice");
      return { saved: true, custom_fields: fields.custom_fields ?? null, ...(a.no_late_fee !== undefined && { no_late_fee: a.no_late_fee }) };
    },
  }),
  edit_invoice_lines: tool({
    description:
      "Change an invoice's lines after it's sent, payments and all (a draft's too). lines is every ordinary line as it should be, in order: give a line's id (get_invoice) to keep or change it, leave id out to add one; ordinary lines left out are removed. Late fee, minimum charge, promo discount and deposit or progress credit lines aren't given: they stay as they are. Payments are never touched, and the total can't go below what's been paid (refund the difference first). Not for a void, written-off or Stripe-made invoice, one with a payment on its way, or a deposit or progress invoice the job's final invoice has taken off. preview true changes nothing and says what it would come to.",
    input: z.object({
      invoice_id: z.uuid(),
      lines: z
        .array(
          z.object({
            id: z.uuid().optional(),
            name: z.string().trim().min(1).max(300),
            description: z.string().trim().max(2000).nullish(),
            quantity: z.number().min(-1e7).max(1e7).default(1),
            unit: z.string().trim().max(30).optional(),
            unit_price: z.number().min(-1e7).max(1e7),
            taxable: z.boolean().default(true),
          }),
        )
        .max(200),
      preview: z.boolean().default(false),
      ...companyArg,
    }),
    area: "invoices",
    run: async (ctx, a) => {
      // The invoice is this company's (the database checks the person's role for it).
      await one(ctx.db.from("invoices").select("id").eq("id", a.invoice_id).eq("company_id", ctx.companyId).maybeSingle(), "That invoice");
      const lines = a.lines.map((l) => ({ ...(l.id && { id: l.id }), name: l.name, description: l.description || null, quantity: l.quantity, unit: l.unit || "ea", unit_price: Math.round(l.unit_price * 100) / 100, taxable: l.taxable }));
      const { data, error } = await ctx.db.rpc("edit_invoice", { p_invoice: a.invoice_id, p_lines: lines, p_preview: a.preview });
      if (error) throw new Error(friendly(error.message));
      return { ...(a.preview ? { preview: true } : { saved: true }), invoice: data };
    },
  }),
  remove_late_fee: tool({
    description:
      "Take the late fee off an invoice (partly paid ones too) and turn late fees off for it, so the hourly run doesn't add one again. Not while the client is being charged or a bank payment is on its way, on a void or written-off invoice, or when the fee has been paid (refund the difference first).",
    input: z.object({ invoice_id: z.uuid(), ...companyArg }),
    area: "invoices",
    run: async (ctx, a) => {
      // The invoice is this company's (the database checks the person's role for it).
      await one(ctx.db.from("invoices").select("id").eq("id", a.invoice_id).eq("company_id", ctx.companyId).maybeSingle(), "That invoice");
      const { data, error } = await ctx.db.rpc("remove_late_fee", { p_invoice: a.invoice_id });
      if (error) throw new Error(friendly(error.message));
      return { removed: Number(data ?? 0), invoice: await one(ctx.db.from("invoices").select("id, number, status, total, balance_due, no_late_fee").eq("id", a.invoice_id).maybeSingle(), "That invoice") };
    },
  }),
  invoice_jobs: tool({
    description:
      "Invoice many finished jobs at once, at most 50 job_ids a call (for more, call it again with the next 50): one invoice each (completed visits for recurring and per-visit jobs), and email each one if send is true. Each job succeeds or fails on its own. Jobs charged automatically (autopay) are skipped while their charge waits.",
    input: z.object({ job_ids: z.array(z.uuid()).min(1).max(BATCH_JOBS, TOO_MANY_JOBS), send: z.boolean().default(false), ...companyArg }),
    area: "invoices",
    run: (ctx, a) => invoiceJobs(salesScope(ctx), a.job_ids, a.send),
  }),
  send_invoice: tool({
    description:
      "Send an invoice to the client by email (default) or text, in Crewtavo's usual words, with their link to view and pay it. It goes to the client and their contacts ticked for emails or texts, or to the ones recipients names from the client's own email or phone and their contacts' (get_client, 10 at most). An assistant never sends one to any other address, or to one an assistant put on file (the person sends those from Crewtavo), never with words of its own, and doesn't get the link. A draft becomes sent.",
    input: z.object({ invoice_id: z.uuid(), ...assistantSendSchema.shape, ...companyArg }).strict(),
    area: "invoices",
    run: async (ctx, { invoice_id, company_id: _, ...body }) => {
      // The link opens Crewtavo without anyone signing in, so it isn't handed back (lib/noAssistants.ts).
      const { link: _link, ...sent } = await sendInvoice(salesScope(ctx), invoice_id, body);
      return sent;
    },
  }),
  send_reminders: tool({
    description: `Email a friendly payment reminder for these unpaid invoices (up to 100). Skipped, and listed with why: ones with a bank payment on its way, and ones the client was emailed or texted about in the last ${REMINDER_GAP_DAYS} days (list_invoices last_contacted).`,
    input: z.object({
      invoice_ids: z.array(z.uuid()).min(1).max(100),
      remind_again: z.boolean().optional().describe(`Also the ones contacted in the last ${REMINDER_GAP_DAYS} days, when the person asks for that.`),
      ...companyArg,
    }),
    area: "invoices",
    // No card for reminders that would all be skipped: a bot that looks every day would propose the same one every day.
    pin: async (ctx, a) => {
      if (!a.remind_again) {
        const contacted = await lastContacted(ctx.db, ctx.companyId, a.invoice_ids, REMINDER_GAP_DAYS);
        if (a.invoice_ids.every((id) => contacted.has(id))) {
          throw new Error(`The client was already emailed or texted about ${a.invoice_ids.length === 1 ? "this invoice" : "each of these invoices"} in the last ${REMINDER_GAP_DAYS} days, so none is due another reminder yet. Send one now only if the person asks for that (remind_again).`);
        }
      }
      return {};
    },
    run: (ctx, a) => remindInvoices(salesScope(ctx), a.invoice_ids, a.remind_again ? {} : { skipContactedDays: REMINDER_GAP_DAYS }),
  }),
  record_payment: tool({
    description: "Record a payment the client made outside Crewtavo's online pay page: cash, check, ACH or other, up to the balance due, with an optional tip and a note (a check number). A draft invoice becomes sent. Card payments come in through Stripe. Card refunds are made from the invoice page (Refund) or in Stripe.",
    input: paymentInput,
    area: "invoices",
    // Said before there's a card to OK, so the person is asked about it rather than told after.
    pin: async (ctx, a) => {
      if (!(await recorded(ctx, paymentId(ctx, a)))) await payable(ctx, a);
      return {};
    },
    run: async (ctx, a) => {
      let id = paymentId(ctx, a);
      // Looked for first: when it's there, the balance has it by now and would turn it down.
      if (!(await recorded(ctx, id))) {
        const invoice = await payable(ctx, a);
        // The payment first, and only then a draft marked sent: one the database turns down (the
        // client's card is being charged, say) leaves the draft as it was. A payment on a draft counts
        // toward its balance and leaves it a draft (private.invoice_totals).
        const { data: payment, error } = await ctx.db
          .from("payments")
          .insert({
            ...(id && { id }),
            company_id: ctx.companyId,
            invoice_id: invoice.id,
            client_id: invoice.client_id,
            amount: cents(a.amount),
            tip_amount: a.tip ? cents(a.tip) : 0,
            method: a.method,
            received_at: zonedTimeToUtc(a.received_on ?? localDate(new Date(), ctx.timezone), "12:00", ctx.timezone).toISOString(),
            notes: a.notes || null,
          })
          .select("id")
          .single();
        // Refused, unless it's there after all: the same call running twice at the same moment, or an answer lost on the way.
        if (error && !(await recorded(ctx, id))) throw new Error(friendly(error.message));
        id = payment?.id ?? id;
      }
      // The money is recorded either way from here on: an error would only have it recorded again.
      await noteFailedWrite(ctx.db.from("invoices").update({ status: "sent" }).eq("id", a.invoice_id).eq("company_id", ctx.companyId).eq("status", "draft"), "mark an invoice sent after its payment", { company_id: ctx.companyId, invoice_id: a.invoice_id });
      const { data: after } = await ctx.db.from("invoices").select("status, balance_due").eq("id", a.invoice_id).eq("company_id", ctx.companyId).maybeSingle();
      return {
        payment_id: id,
        invoice_status: after?.status ?? null,
        balance_due: after?.balance_due ?? null,
        ...(after?.status === "draft" && { note: "The payment is recorded, but the invoice couldn't be marked sent and is still a draft. Don't record it again: mark the invoice sent from its page in Crewtavo." }),
      };
    },
  }),
  void_invoice: tool({
    description: "Void an invoice that hasn't been paid (one with payments can't be). It stays on record as void.",
    input: z.object({ invoice_id: z.uuid(), ...companyArg }),
    area: "invoices",
    destructive: true,
    run: async (ctx, a) => {
      await changed(ctx.db.from("invoices").update({ status: "void" }).eq("id", a.invoice_id).eq("company_id", ctx.companyId).select("id"), "That invoice");
      return { voided: true };
    },
  }),
  write_off_invoice: tool({
    description:
      "Write off what's still owed on a sent invoice the client is never going to pay (partly paid ones too): it stops counting as owed (receivables, past due, reminders) but still counts as invoiced, and keeps its visits. A payment that comes in later is still recorded on it. undo_write_off makes it owed again.",
    input: z.object({ invoice_id: z.uuid(), ...companyArg }),
    area: "invoices",
    destructive: true,
    run: async (ctx, a) => {
      await changed(ctx.db.from("invoices").update({ status: "written_off" }).eq("id", a.invoice_id).eq("company_id", ctx.companyId).select("id"), "That invoice");
      return one(ctx.db.from("invoices").select("id, number, status, balance_due, written_off_at").eq("id", a.invoice_id).maybeSingle(), "That invoice");
    },
  }),
  undo_write_off: tool({
    description: "Make a written-off invoice owed again: it's back with the unpaid invoices, past due if its due date has passed.",
    input: z.object({ invoice_id: z.uuid(), ...companyArg }),
    area: "invoices",
    run: async (ctx, a) => {
      await changed(ctx.db.from("invoices").update({ status: "sent" }).eq("id", a.invoice_id).eq("company_id", ctx.companyId).eq("status", "written_off").select("id"), "That written-off invoice");
      return one(ctx.db.from("invoices").select("id, number, status, balance_due").eq("id", a.invoice_id).maybeSingle(), "That invoice");
    },
  }),
};
