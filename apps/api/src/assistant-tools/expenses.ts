/**
 * Expenses and payments in Tavo: what was spent, by whom and on which job, and what came in.
 *
 * Expenses follow the database's policies on them, as the Add expense form does
 * (apps/web/src/features/jobs/ExpensesCard.tsx): everyone on the team adds and sees their own, the
 * office with Job costs and profit sees and adds everyone's, and only the office changes one once
 * it's saved. Payments, deposits and autopay are the office's with Invoices, as the Finance page,
 * Deposits (invoices/PayoutsPage.tsx) and a client's Autopay card (clients/AutopayCard.tsx) are.
 * Nothing here tells a client anything, charges a card or moves money.
 */
import { createHash } from "node:crypto";
import { addDays, AUTOPAY_STATUS_TEXT, autopayDueText, autopaySettings, EXPENSE_CATEGORIES, localDate, methodExpiry, methodLabel, OFFICE, STAFF, zonedTimeToUtc } from "@crewtavo/core";
import { formatter } from "@crewtavo/core/format";
import { translator, type Translate } from "@crewtavo/core/i18n";
import { z } from "zod";
import { aiMade } from "../lib/aiMade";
import { settingsAs } from "../lib/companySettings";
import { reserveStorage, snapshotsFrom } from "../lib/storageLimits";
import { adminClient } from "../lib/supabase";
import { removeStored } from "../services/planFiles";
import { readableType } from "../services/receipts";
import { every } from "../services/scorecards";
import { changed, companyArg, friendly, one, requireRole, roleAllows, rows, tool, type AnyTool, type ToolContext } from "./tool";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
const cents = (n: number) => Math.round(n * 100) / 100;
const total = <T>(list: readonly T[], of: (row: T) => number | string | null) => cents(list.reduce((sum, row) => sum + Number(of(row) ?? 0), 0));
const sameWords = (a: string | null | undefined, b: string | null | undefined) => Boolean(a?.trim()) && a!.trim().toLowerCase() === b?.trim().toLowerCase();

/** The most rows one look adds up. Past it, it's refused: a total from only some of them would look as right as the whole. */
const ROWS_MOST = 25_000;
/** Every row of a read, a page at a time, with the database's errors in plain words. */
const all = <T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> =>
  every<T>((from, to) => page(from, to).then(({ data, error }) => ({ data, error: error && { message: friendly(error.message) } })), ROWS_MOST);

/** What the AI reads is in English; only a card (a tool's pin) is in the person's language. */
const EN = translator("en");

/** Money as the business writes it, for the sentences and the card. */
async function moneyWords(ctx: ToolContext) {
  const company = await one(ctx.db.from("companies").select("currency").eq("id", ctx.companyId).maybeSingle(), "Your company");
  return (amount: number | string, t: Translate = EN) => formatter(t.locale, { currency: company.currency }).moneyCents(Number(amount));
}
type Money = Awaited<ReturnType<typeof moneyWords>>;

/** The names of these people, as the team sees them. */
async function namesOf(ctx: ToolContext, ids: ReadonlyArray<string | null>, t: Translate = EN) {
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  const found = wanted.length ? await rows(ctx.db.from("profiles").select("user_id, full_name").in("user_id", wanted)) : [];
  const names = new Map(found.map((p) => [p.user_id, p.full_name]));
  return (id: string | null) => (id && names.get(id)) || t("Former team member");
}

/** A page of a list already read whole: the rows, how many there are, and where the next page starts. */
function pageOf<T>(list: readonly T[], a: { limit: number; offset: number }) {
  const shown = list.slice(a.offset, a.offset + a.limit);
  const next = a.offset + shown.length;
  return { shown, total: list.length, next_offset: shown.length && next < list.length ? next : null };
}
const paging = {
  limit: z.number().int().min(1).max(100).default(50).describe("Rows a page."),
  offset: z.number().int().min(0).default(0),
};

/**
 * An id for what a call saves, made from the call itself where Tavo knows it, so the same call run
 * again (its answer was lost) is the same record and not a second one, as a payment's is
 * (invoices.ts paymentId). None for an assistant from outside, whose calls have no id that lasts.
 */
export function callsOwnId(ctx: ToolContext, what: readonly unknown[]): string | null {
  const call = ctx.chatProject;
  if (!call?.callId) return null;
  const hash = createHash("sha256").update(JSON.stringify([ctx.companyId, call.answerId, call.callId, ...what])).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

// ---------------------------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------------------------

const EXPENSE = "id, vendor, description, category, amount, tax_amount, receipt_total, incurred_on, user_id, reimbursable, reimbursed_at, receipt_path, invoice_number, equipment_id, in_line_costs, job:jobs(id, number, title)";
interface Expense {
  id: string;
  vendor: string | null;
  description: string | null;
  category: string | null;
  amount: number;
  tax_amount: number | null;
  receipt_total: number | null;
  incurred_on: string;
  user_id: string | null;
  reimbursable: boolean;
  reimbursed_at: string | null;
  receipt_path: string | null;
  invoice_number: string | null;
  equipment_id: string | null;
  in_line_costs: boolean;
  job: { id: string; number: number | null; title: string } | null;
}

/** Whether the person sees everyone's expenses, as the job page and Finance show them: the office with Job costs and profit. */
const seesAll = (ctx: ToolContext) => roleAllows(ctx, OFFICE, "job_costs");
const owed = (e: Pick<Expense, "reimbursable" | "reimbursed_at">) => e.reimbursable && !e.reimbursed_at;

/** A day in a sentence: as it's kept in English, as the AI's dates are, and written out in Spanish. */
const dayWords = (ctx: ToolContext, day: string, t: Translate) => (t.locale === "en" ? day : formatter(t.locale, { country: ctx.country }).date(day));

/** "Shell, $84.00 on 2026-12-22, job #9". */
function inWords(ctx: ToolContext, e: Pick<Expense, "vendor" | "category" | "amount" | "incurred_on" | "job">, money: Money, t: Translate = EN) {
  // Crewtavo's own categories have their Spanish; one somebody typed stays as it is.
  const category = EXPENSE_CATEGORIES.some((c) => c === e.category) ? t(e.category!) : e.category;
  const said = { expense: e.vendor?.trim() || category || t("An expense"), amount: money(e.amount, t), date: dayWords(ctx, e.incurred_on, t) };
  return e.job?.number != null ? t("{expense}, {amount} on {date}, job #{number}", { ...said, number: e.job.number }) : t("{expense}, {amount} on {date}", { ...said });
}

const expenseInput = z.object({
  expense_id: z.uuid().optional().describe("The expense to change (list_expenses), with only what changes. Left out, one is added."),
  amount: z.number().positive().max(1e7).optional().describe("What was paid in all, tax included. Needed for a new one."),
  tax: z.number().min(0).max(1e7).optional().describe("The sales tax in it."),
  vendor: z.string().trim().max(200).optional().describe("The store or supplier."),
  category: z.enum(EXPENSE_CATEGORIES).optional().describe("Default Materials."),
  date: date.optional().describe("The day it was paid. Default today."),
  description: z.string().trim().max(500).optional().describe("What it was for."),
  job_id: z.uuid().optional().describe("The job it's for. For a visit, the visit's job."),
  user_id: z.uuid().optional().describe("Who paid. Default the person asking; only the office can say someone else."),
  to_pay_back: z.boolean().optional().describe("They paid with their own money, so the business owes it to them."),
  invoice_number: z.string().trim().max(60).optional().describe("The number on the receipt or supplier's invoice."),
  receipt_file: z.string().trim().min(1).max(200).optional().describe("The receipt: the name of a photo or PDF the person attached in this chat."),
  paid_back_ids: z.array(z.uuid()).min(1).max(100).optional().describe("Mark these as paid back to whoever paid. On its own, with nothing else."),
  add_anyway: z.boolean().optional().describe("Only after this tool said one like it is already in, and the person says it's another one."),
  ...companyArg,
});
type ExpenseArgs = z.infer<typeof expenseInput>;

const OFFICE_CHANGES = "Only the office can change an expense once it's saved, or mark one paid back. Ask an owner, admin or the office to.";

/** What can be wrong with the amounts and the day, as the Add expense form checks them. */
function checkFigures(ctx: ToolContext, amount: number, tax: number | null, day: string | undefined) {
  if (cents(amount) <= 0) throw new Error("Give an amount greater than zero.");
  if (tax !== null && tax > amount) throw new Error("The tax can't be more than the amount: the amount has the tax in it.");
  if (day && day > localDate(new Date(), ctx.timezone)) throw new Error("That day hasn't come yet. Give the day it was paid: today or earlier.");
}

const jobFor = (ctx: ToolContext, id: string) => one(ctx.db.from("jobs").select("id, number, title").eq("company_id", ctx.companyId).eq("id", id).maybeSingle(), "That job");

/** Who paid, when it isn't the person asking: someone on the team, said by an office person who sees everyone's. */
async function checkPayer(ctx: ToolContext, userId: string | undefined) {
  if (!userId || userId === ctx.userId) return;
  if (!seesAll(ctx)) throw new Error("You can add your own expenses. One someone else paid is theirs to add, or for the office with Job costs and profit.");
  const member = await rows(ctx.db.from("memberships").select("user_id").eq("company_id", ctx.companyId).eq("user_id", userId));
  if (!member.length) throw new Error("That person isn't on your team, so they can't be the one who paid.");
}

/** Days either side of a new expense's own that one like it is looked for in. */
const LIKE_DAYS = 3;

/**
 * An expense already in that this one may be, among those the person can see: the same receipt or
 * invoice number, or the same amount within a few days from the same vendor or by the same person.
 * Wider than the form's own question (jobs/expenseMaterials.ts lookalikes: same vendor, day and
 * total), since what's said in a chat is rounder than a receipt.
 */
async function oneLikeIt(ctx: ToolContext, e: { vendor: string | null; amount: number; incurred_on: string; user_id: string; invoice_number: string | null }): Promise<Expense | null> {
  const read = () => ctx.db.from("expenses").select(EXPENSE).eq("company_id", ctx.companyId);
  const number = e.invoice_number;
  const [near, numbered] = await Promise.all([
    all<Expense>((from, to) => read().gte("incurred_on", addDays(e.incurred_on, -LIKE_DAYS)).lte("incurred_on", addDays(e.incurred_on, LIKE_DAYS)).order("incurred_on", { ascending: false }).order("id").range(from, to)),
    number ? rows<Expense>(read().in("invoice_number", [...new Set([number, number.toUpperCase(), number.toLowerCase()])]).order("id").limit(20)) : [],
  ]);
  return (
    numbered.find((k) => sameWords(k.vendor, e.vendor) || !k.vendor?.trim() || !e.vendor) ??
    near.find((k) => [k.amount, k.receipt_total].some((n) => n !== null && cents(Number(n)) === e.amount) && (sameWords(k.vendor, e.vendor) || k.user_id === e.user_id)) ??
    null
  );
}

/** The photo or PDF named, as the person attached it in this chat, read and checked. Copied only once everything else is right. */
async function receiptFrom(ctx: ToolContext, name: string) {
  if (!ctx.chatFiles) throw new Error("A receipt comes from a photo or PDF attached in Crewtavo's own AI chat. Leave receipt_file out here, and add the receipt on the expense in Crewtavo.");
  const own = `${ctx.companyId}/ai-chat/${ctx.userId}/`;
  const files = ctx.chatFiles.filter((f) => f.path.startsWith(own)).reverse();
  const file = files.find((f) => f.name === name) ?? files.find((f) => f.name.toLowerCase() === name.toLowerCase());
  if (!file) throw new Error(`No file called ${name} was attached in this chat. Attached: ${files.map((f) => f.name).join(", ") || "none"}.`);
  const got = await adminClient(ctx.env).storage.from("files").download(file.path);
  if (got.error || !got.data) throw new Error(`${file.name} couldn't be opened. They can attach it again.`);
  const bytes = new Uint8Array(await got.data.arrayBuffer());
  const type = readableType(bytes);
  if (!type) throw new Error(`${file.name} isn't a photo or a PDF, so it can't be a receipt.`);
  if (aiMade(bytes, file.name)) throw new Error(`${file.name} was made with AI, so it can't be kept as a receipt.`);
  return { name: file.name, bytes, type };
}

/**
 * Stores a receipt where the expense form's uploads go, and as the person: the receipts folder opens
 * only to whoever put the file there and the office with Job costs, so one stored with the server's
 * key would be shut to the crew member whose receipt it is.
 */
async function keepReceipt(ctx: ToolContext, receipt: Awaited<ReturnType<typeof receiptFrom>>) {
  const admin = adminClient(ctx.env);
  const held = await reserveStorage(snapshotsFrom(() => admin), { company: ctx.companyId, user: ctx.userId, folder: "receipts", bytes: receipt.bytes.byteLength, contentType: receipt.type, name: receipt.name });
  if (!held.ok) throw new Error(held.message);
  const path = `${ctx.companyId}/receipts/${crypto.randomUUID()}.${receipt.type === "image/jpeg" ? "jpg" : receipt.type.split("/")[1]}`;
  const stored = await ctx.db.storage.from("files").upload(path, receipt.bytes, { contentType: receipt.type, upsert: false });
  if (stored.error) {
    held.release();
    throw new Error("The receipt couldn't be saved, so nothing was. Try again in a minute.");
  }
  return {
    path,
    kept: held.stored,
    /** The expense wasn't saved after all: the copy goes again. */
    undo: async () => {
      held.release();
      await removeStored(admin.storage.from("files"), [path]);
    },
  };
}

/** A new expense as it will be saved, with everything that can turn it down checked. `saved` is the one this same call already made. */
async function newExpense(ctx: ToolContext, a: ExpenseArgs) {
  if (a.amount === undefined) throw new Error("Say how much it was (amount). To change one that's there, give its expense_id (list_expenses).");
  checkFigures(ctx, a.amount, a.tax ?? null, a.date);
  await checkPayer(ctx, a.user_id);
  const row = {
    company_id: ctx.companyId,
    user_id: a.user_id ?? ctx.userId,
    job_id: a.job_id ?? null,
    vendor: a.vendor || null,
    description: a.description || null,
    category: a.category ?? "Materials",
    amount: cents(a.amount),
    tax_amount: a.tax === undefined ? null : cents(a.tax),
    incurred_on: a.date ?? localDate(new Date(), ctx.timezone),
    reimbursable: a.to_pay_back ?? false,
    invoice_number: a.invoice_number || null,
  };
  const id = callsOwnId(ctx, [row, a.receipt_file ?? null]);
  const saved = id ? ((await rows(ctx.db.from("expenses").select("id").eq("company_id", ctx.companyId).eq("id", id)))[0]?.id ?? null) : null;
  const job = a.job_id ? await jobFor(ctx, a.job_id) : null;
  if (!saved && !a.add_anyway) {
    const like = await oneLikeIt(ctx, row);
    if (like) {
      throw new Error(
        `Nothing was added: this looks like one that's already in (${inWords(ctx, like, await moneyWords(ctx))}${like.invoice_number ? `, number ${like.invoice_number}` : ""}, expense_id ${like.id}). Tell the person. If it's another one, add it with add_anyway.${a.receipt_file && !like.receipt_path && roleAllows(ctx, OFFICE) ? " If it's the same one, its receipt can go on it: expense_id with receipt_file." : ""}`,
      );
    }
  }
  return { row, id, saved, job };
}

/** The expense a change is for, and what of it changes: the office's only, as the database has it. */
async function expenseChange(ctx: ToolContext, a: ExpenseArgs) {
  if (!roleAllows(ctx, OFFICE)) throw new Error(OFFICE_CHANGES);
  const now = (await one(ctx.db.from("expenses").select(EXPENSE).eq("company_id", ctx.companyId).eq("id", a.expense_id!).maybeSingle(), "That expense")) as Expense;
  checkFigures(ctx, a.amount ?? Number(now.amount), a.tax ?? (now.tax_amount === null ? null : Number(now.tax_amount)), a.date);
  await checkPayer(ctx, a.user_id);
  const job = a.job_id ? await jobFor(ctx, a.job_id) : now.job;
  const moves = a.job_id !== undefined && a.job_id !== now.job?.id;
  const patch = {
    ...(a.amount !== undefined && { amount: cents(a.amount) }),
    ...(a.tax !== undefined && { tax_amount: cents(a.tax) }),
    ...(a.vendor !== undefined && { vendor: a.vendor || null }),
    ...(a.description !== undefined && { description: a.description || null }),
    ...(a.category !== undefined && { category: a.category }),
    ...(a.date !== undefined && { incurred_on: a.date }),
    ...(a.user_id !== undefined && { user_id: a.user_id }),
    ...(a.to_pay_back !== undefined && { reimbursable: a.to_pay_back }),
    ...(a.invoice_number !== undefined && { invoice_number: a.invoice_number || null }),
    // "Already in the job's line item costs" is said of the job it was on, not of the one it goes to.
    ...(moves && { job_id: a.job_id, ...(now.in_line_costs && { in_line_costs: false }) }),
  };
  if (!Object.keys(patch).length && !a.receipt_file) throw new Error("Say what to change about it.");
  return { now, patch, job, costsAgain: moves && now.in_line_costs };
}

/** Which of these expenses can be marked paid back, and why the others can't, in `t`'s language for a card. Turned down altogether, it says why in English: the AI reads that. */
async function toPayBack(ctx: ToolContext, a: ExpenseArgs, t: Translate = EN) {
  if (!roleAllows(ctx, OFFICE)) throw new Error(OFFICE_CHANGES);
  const { paid_back_ids: ids, company_id: _, add_anyway: __, ...others } = a;
  if (Object.values(others).some((v) => v !== undefined)) throw new Error("Marking expenses paid back is a change of its own: give paid_back_ids and nothing else.");
  const found = (await rows(ctx.db.from("expenses").select(EXPENSE).eq("company_id", ctx.companyId).in("id", ids!).order("incurred_on").order("id"))) as Expense[];
  const money = await moneyWords(ctx);
  const left = (t: Translate) => [
    ...[...new Set(ids!)].filter((id) => !found.some((e) => e.id === id)).map((id) => ({ expense: id, why: t("It isn't there, or you can't see it.") })),
    ...found.filter((e) => !owed(e)).map((e) => ({
      expense: inWords(ctx, e, money, t),
      why: e.reimbursed_at ? t("Already marked paid back on {date}.", { date: dayWords(ctx, localDate(new Date(e.reimbursed_at), ctx.timezone), t) }) : t("It isn't marked as paid with someone's own money. Set to_pay_back on it first, if they did."),
    })),
  ];
  const paying = found.filter(owed);
  if (!paying.length) throw new Error(`Nothing was marked paid back. ${left(EN).map((l) => `${l.expense}: ${l.why}`).join(" ")}`);
  return { paying, left: left(t), money, nameOf: await namesOf(ctx, paying.map((e) => e.user_id), t) };
}

/** How much goes to each person, most first. */
function byPayer(paying: readonly Expense[], nameOf: (id: string | null) => string) {
  const people = new Map<string, number>();
  for (const e of paying) people.set(nameOf(e.user_id), cents((people.get(nameOf(e.user_id)) ?? 0) + Number(e.amount)));
  return [...people].map(([name, amount]) => ({ name, amount })).sort((x, y) => y.amount - x.amount || x.name.localeCompare(y.name));
}

/** Groups a list hands out at most; the rest are added together and said. */
const GROUPS_MOST = 40;

// ---------------------------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------------------------

const PAYMENT = "id, amount, tip_amount, fee_amount, method, received_at, notes, client:clients(id, display_name), invoice:invoices(id, number)";
/** Payments of one deposit listed at most. */
const IN_DEPOSIT_MOST = 100;
/** The words the Deposits page has for where a deposit is. */
const DEPOSIT_STATUS: Record<string, string> = { paid: "Deposited", in_transit: "On the way", pending: "Pending", failed: "Failed", canceled: "Canceled" };
/** Autopay's charges as they need someone: what failed first, then what waits for an OK, then what's still to come, then what's done. */
const CHARGE_ORDER = ["failed", "needs_client", "needs_approval", "waiting", "charging", "processing", "paid"];

const paymentsInput = z.object({
  show: z
    .enum(["received", "deposits", "autopay", "no_card"])
    .default("received")
    .describe("received: payments that came in, and refunds. deposits: what Stripe sends to the bank, and the payments in each. autopay: automatic charges that failed, wait for an OK, are still to come or went through. no_card: active clients with no card on autopay."),
  from: date.optional().describe("Default the 1st of this month (deposits and charges paid: 30 days back); for one client or invoice, from the start."),
  to: date.optional(),
  client_id: z.uuid().optional(),
  invoice_id: z.uuid().optional(),
  method: z.enum(["card", "ach", "check", "cash", "other"]).optional(),
  ...paging,
  ...companyArg,
});
type PaymentsArgs = z.infer<typeof paymentsInput>;

/** The start of a day in the business's time zone. */
const startOf = (ctx: ToolContext, day: string) => zonedTimeToUtc(day, "00:00", ctx.timezone).toISOString();
const dayOf = (ctx: ToolContext, at: string) => localDate(new Date(at), ctx.timezone);

/** What came in over a period, as Finance → Payments lists it (finance/payments.tsx): newest first, a refund as money going back. */
async function received(ctx: ToolContext, a: PaymentsArgs) {
  const from = a.from ?? (a.client_id || a.invoice_id ? null : `${localDate(new Date(), ctx.timezone).slice(0, 7)}-01`);
  const found = await all((f, t) => {
    let q = ctx.db.from("payments").select(PAYMENT).eq("company_id", ctx.companyId);
    if (from) q = q.gte("received_at", startOf(ctx, from));
    if (a.to) q = q.lt("received_at", startOf(ctx, addDays(a.to, 1)));
    if (a.client_id) q = q.eq("client_id", a.client_id);
    if (a.invoice_id) q = q.eq("invoice_id", a.invoice_id);
    if (a.method) q = q.eq("method", a.method);
    return q.order("received_at", { ascending: false }).order("id").range(f, t);
  });
  const came = found.filter((p) => Number(p.amount) >= 0);
  const back = found.filter((p) => Number(p.amount) < 0);
  const methods = [...new Set(came.map((p) => p.method))];
  const { shown, ...page } = pageOf(found, a);
  return {
    from,
    to: a.to ?? null,
    totals: {
      received: total(came, (p) => p.amount),
      payments: came.length,
      ...(back.length && { refunded: -total(back, (p) => p.amount), refunds: back.length, received_less_refunds: total(found, (p) => p.amount) }),
      tips_on_top: total(found, (p) => p.tip_amount),
      card_fees: total(found, (p) => p.fee_amount),
      by_method: methods.map((method) => ({ method, amount: total(came.filter((p) => p.method === method), (p) => p.amount), payments: came.filter((p) => p.method === method).length })).sort((x, y) => y.amount - x.amount),
    },
    ...page,
    payments: shown.map((p) => ({
      payment_id: p.id,
      date: dayOf(ctx, p.received_at),
      client: p.client,
      invoice: p.invoice,
      amount: Number(p.amount),
      ...(Number(p.amount) < 0 && { refund: true }),
      ...(Number(p.tip_amount) && { tip: Number(p.tip_amount) }),
      ...(Number(p.fee_amount) && { fee: Number(p.fee_amount) }),
      method: p.method,
      notes: p.notes,
    })),
  };
}

/** What Stripe sends to the bank, as the Deposits page shows it (invoices/PayoutsPage.tsx), with the payments inside when it's a deposit or three. */
async function deposits(ctx: ToolContext, a: PaymentsArgs) {
  if (a.client_id || a.invoice_id || a.method) throw new Error("Deposits have many clients' payments in them, so they're looked up by day (from, to) and not by client, invoice or method.");
  const from = a.from ?? addDays(localDate(new Date(), ctx.timezone), -30);
  const found = await all((f, t) => {
    let q = ctx.db.from("payouts").select("id, amount, gross_amount, fee_amount, status, arrival_on, failure_message").eq("company_id", ctx.companyId).gte("arrival_on", from);
    if (a.to) q = q.lte("arrival_on", a.to);
    return q.order("arrival_on", { ascending: false }).order("id").range(f, t);
  });
  const { shown, ...page } = pageOf(found, a);
  const inside = shown.length ? await all((f, t) => ctx.db.from("payments").select(`${PAYMENT}, payout_id`).eq("company_id", ctx.companyId).in("payout_id", shown.map((p) => p.id)).order("received_at").order("id").range(f, t)) : [];
  const landed = found.filter((p) => p.status === "paid");
  const coming = found.filter((p) => p.status === "pending" || p.status === "in_transit");
  const opened = shown.length <= 3;
  return {
    from,
    to: a.to ?? null,
    totals: { deposited: total(landed, (p) => p.amount), deposits: landed.length, on_the_way: total(coming, (p) => p.amount), next_on_the_way: coming.at(-1)?.arrival_on ?? null },
    ...page,
    deposits: shown.map((p) => {
      const payments = inside.filter((i) => i.payout_id === p.id);
      return {
        arrives: p.arrival_on,
        status: DEPOSIT_STATUS[p.status] ?? p.status,
        amount: Number(p.amount),
        payments_total: p.gross_amount === null ? null : Number(p.gross_amount),
        fees: p.fee_amount === null ? null : Number(p.fee_amount),
        ...(p.failure_message && { why_it_failed: p.failure_message }),
        payment_count: payments.length,
        ...(opened && {
          payments: payments.slice(0, IN_DEPOSIT_MOST).map((i) => ({ client: i.client?.display_name ?? null, invoice: i.invoice?.number ?? null, date: dayOf(ctx, i.received_at), amount: cents(Number(i.amount) + Number(i.tip_amount)), fee: Number(i.fee_amount), method: i.method })),
          ...(payments.length > IN_DEPOSIT_MOST && { payments_not_listed: payments.length - IN_DEPOSIT_MOST }),
        }),
      };
    }),
    ...(!found.length && { note: "No deposits in these days. They come from Stripe: a business that doesn't take cards through its own Stripe account has none here." }),
    ...(!opened && { note: "Give from and to for one day to see the payments in its deposit." }),
  };
}

/** One client's card and agreement, by the Autopay card's rules (clients/AutopayCard.tsx clientAutopayOf): only the card their agreement names is ever charged. */
async function clientsCard(ctx: ToolContext, clientId: string) {
  const [agreement] = await rows(ctx.db.from("autopay_authorizations").select("payment_method_id, accepted_at, paused_at").eq("company_id", ctx.companyId).eq("client_id", clientId).is("revoked_at", null).order("accepted_at", { ascending: false }).limit(1));
  if (!agreement) return { autopay: "Not on autopay: they haven't agreed to it on a card of theirs." };
  const [card] = agreement.payment_method_id ? await rows(ctx.db.from("client_payment_methods").select("type, brand, last4, bank_name, wallet, exp_month, exp_year, status").eq("company_id", ctx.companyId).eq("id", agreement.payment_method_id)) : [];
  const state = agreement.paused_at ? "Paused by the office" : card?.status === "active" ? "On" : card?.status === "pending" ? "Their bank account is still being checked" : "Their card can't be charged: they need to add another";
  return { autopay: state, card: card ? methodLabel(card) : null, card_expires: card ? methodExpiry(card) : null, agreed_on: dayOf(ctx, agreement.accepted_at) };
}

const CHARGE = "id, status, due_at, last_error, charged_amount, charged_at, invoice:invoices!autopay_charges_invoice_fkey(id, number, balance_due), client:clients!autopay_charges_client_fkey(id, display_name), job:jobs!autopay_charges_job_fkey(id, number, title)";

/** Automatic charges: every one still open, and the ones that went through in the period. */
async function autopay(ctx: ToolContext, a: PaymentsArgs) {
  if (a.method) throw new Error("Automatic charges are all to a saved card or bank account, so method doesn't narrow them.");
  const from = a.from ?? (a.client_id || a.invoice_id ? null : addDays(localDate(new Date(), ctx.timezone), -30));
  const charges = (paid: boolean) =>
    all((f, t) => {
      let q = ctx.db.from("autopay_charges").select(CHARGE).eq("company_id", ctx.companyId);
      if (paid) {
        q = q.eq("status", "paid");
        if (from) q = q.gte("charged_at", startOf(ctx, from));
        if (a.to) q = q.lt("charged_at", startOf(ctx, addDays(a.to, 1)));
      } else q = q.in("status", CHARGE_ORDER.filter((s) => s !== "paid"));
      if (a.client_id) q = q.eq("client_id", a.client_id);
      if (a.invoice_id) q = q.eq("invoice_id", a.invoice_id);
      return q.order("due_at").order("id").range(f, t);
    });
  const [open, paid, settings, card] = await Promise.all([charges(false), charges(true), settingsAs(ctx.db, ctx.companyId), a.client_id ? clientsCard(ctx, a.client_id) : null]);
  // Newest first among the ones that went through; the others in the order they fall due.
  const found = [...open, ...paid.reverse()].sort((x, y) => CHARGE_ORDER.indexOf(x.status) - CHARGE_ORDER.indexOf(y.status));
  /** What it took, or takes: the invoice's balance. None yet for work that isn't billed until it's charged. */
  const amountOf = (c: (typeof found)[number]) => (c.charged_amount !== null ? Number(c.charged_amount) : c.invoice ? Number(c.invoice.balance_due) : null);
  const { shown, ...page } = pageOf(found, a);
  return {
    autopay_is_on: autopaySettings(settings).enabled,
    ...(card && { client: card }),
    charges_paid_from: from,
    to: a.to ?? null,
    totals: CHARGE_ORDER.flatMap((status) => {
      const some = found.filter((c) => c.status === status);
      const billed = some.filter((c) => amountOf(c) !== null);
      return some.length ? [{ status: AUTOPAY_STATUS_TEXT[status] ?? status, charges: some.length, amount: total(billed, amountOf), ...(billed.length < some.length && { not_billed_yet: some.length - billed.length }) }] : [];
    }),
    ...page,
    charges: shown.map((c) => ({
      status: AUTOPAY_STATUS_TEXT[c.status] ?? c.status,
      client: c.client,
      invoice: c.invoice && { id: c.invoice.id, number: c.invoice.number },
      job: c.job && { id: c.job.id, number: c.job.number, title: c.job.title },
      amount: amountOf(c),
      ...(c.status === "waiting" && { goes: autopayDueText(c.due_at, ctx.timezone, new Date(), ctx.country) }),
      ...(c.status === "paid" && c.charged_at && { charged_on: dayOf(ctx, c.charged_at) }),
      ...(c.last_error && c.status !== "paid" && { why: c.last_error }),
    })),
    ...(found.some((c) => c.status === "needs_approval" || c.status === "failed") && { note: "The office OKs a waiting charge, or tries a failed one again, on its invoice's page." }),
  };
}

/** Active clients with no agreement in force on a card that can be charged: the Clients page's Card not set up tab (clients/ClientsPage.tsx loadClients). */
async function noCard(ctx: ToolContext, a: PaymentsArgs) {
  if (a.client_id || a.invoice_id || a.method || a.from || a.to) throw new Error("no_card lists every active client without one: give nothing else but limit and offset. For one client's card, use show autopay with client_id.");
  const [clients, agreed, settings] = await Promise.all([
    all((f, t) => ctx.db.from("clients").select("id, display_name, email, phone").eq("company_id", ctx.companyId).eq("status", "active").order("display_name").order("id").range(f, t)),
    all((f, t) => ctx.db.from("autopay_authorizations").select("id, client_id, method:client_payment_methods(status)").eq("company_id", ctx.companyId).is("revoked_at", null).order("id").range(f, t)),
    settingsAs(ctx.db, ctx.companyId),
  ]);
  const set = new Set(agreed.filter((g) => g.method?.status === "active" || g.method?.status === "pending").map((g) => g.client_id));
  const { shown, ...page } = pageOf(clients.filter((c) => !set.has(c.id)), a);
  return { autopay_is_on: autopaySettings(settings).enabled, active_clients: clients.length, with_a_card: clients.filter((c) => set.has(c.id)).length, ...page, clients: shown };
}

export const expenseTools = {
  list_expenses: tool({
    description:
      "What was spent: expenses by period, job, person, vendor or category, with totals and what's still to be paid back to people who paid with their own money. The office with Job costs and profit sees everyone's; anyone else only their own. Totals count everything that matches, whatever the page.",
    input: z.object({
      from: date.optional().describe("Default the 1st of this month; for one job, or not_paid_back, from the start."),
      to: date.optional(),
      vendor: z.string().trim().min(1).max(200).optional().describe("Vendors with these words in their name."),
      category: z.string().trim().min(1).max(100).optional().describe(`One of: ${EXPENSE_CATEGORIES.join(", ")}.`),
      job_id: z.uuid().optional(),
      no_job: z.boolean().optional().describe("Only costs on no job, equipment upkeep left out."),
      user_id: z.uuid().optional().describe("Only what this person paid."),
      not_paid_back: z.boolean().optional().describe("Only what someone paid with their own money and is still owed."),
      no_receipt: z.boolean().optional().describe("Only those with no receipt kept."),
      group_by: z.enum(["category", "vendor", "person", "job"]).default("category").describe("How the total is split."),
      ...paging,
      ...companyArg,
    }),
    beta: true,
    run: async (ctx, a) => {
      const everyone = seesAll(ctx);
      if (!everyone && a.user_id && a.user_id !== ctx.userId) throw new Error("Your role sees only your own expenses. The office with Job costs and profit sees everyone's.");
      if (a.job_id && a.no_job) throw new Error("Give a job_id or no_job, not both.");
      const from = a.from ?? (a.job_id || a.not_paid_back ? null : `${localDate(new Date(), ctx.timezone).slice(0, 7)}-01`);
      const read = (await all((f, t) => {
        let q = ctx.db.from("expenses").select(EXPENSE).eq("company_id", ctx.companyId);
        if (!everyone) q = q.eq("user_id", ctx.userId);
        else if (a.user_id) q = q.eq("user_id", a.user_id);
        if (from) q = q.gte("incurred_on", from);
        if (a.to) q = q.lte("incurred_on", a.to);
        if (a.job_id) q = q.eq("job_id", a.job_id);
        // As Finance lists the costs with no job (finance/CostsWithoutJob.tsx): a machine's upkeep is its own.
        if (a.no_job) q = q.is("job_id", null).is("equipment_id", null);
        if (a.not_paid_back) q = q.eq("reimbursable", true).is("reimbursed_at", null);
        if (a.no_receipt) q = q.is("receipt_path", null);
        return q.order("incurred_on", { ascending: false }).order("id").range(f, t);
      })) as Expense[];
      const vendor = a.vendor?.toLowerCase();
      const found = read.filter((e) => (!vendor || e.vendor?.toLowerCase().includes(vendor)) && (!a.category || sameWords(e.category, a.category)));
      const { shown, ...page } = pageOf(found, a);
      const first = a.offset === 0;
      const nameOf = await namesOf(ctx, (first && a.group_by === "person" ? found : shown).map((e) => e.user_id));
      const keyOf = (e: Expense): [string, string] => {
        if (a.group_by === "person") return [e.user_id ?? "", nameOf(e.user_id)];
        if (a.group_by === "job") return e.job ? [e.job.id, `Job #${e.job.number} · ${e.job.title}`] : ["", "No job"];
        const word = (a.group_by === "vendor" ? e.vendor : e.category)?.trim();
        return word ? [word.toLowerCase(), word] : ["", a.group_by === "vendor" ? "No vendor given" : "No category"];
      };
      const groups = new Map<string, { name: string; amount: number; expenses: number }>();
      if (first) {
        for (const e of found) {
          const [key, name] = keyOf(e);
          const was = groups.get(key) ?? { name, amount: 0, expenses: 0 };
          groups.set(key, { name: was.name, amount: cents(was.amount + Number(e.amount)), expenses: was.expenses + 1 });
        }
      }
      const split = [...groups.values()].sort((x, y) => y.amount - x.amount || x.name.localeCompare(y.name));
      const rest = split.slice(GROUPS_MOST);
      const unpaid = found.filter(owed);
      // Receipts dropped in together and not checked yet (jobs/ReceiptDrafts.tsx) aren't expenses until someone saves them.
      const drafts = first && everyone && !a.vendor && !a.category && !a.user_id ? await ctx.db.from("expense_drafts").select("id", { count: "exact", head: true }).eq("company_id", ctx.companyId) : null;
      return {
        from,
        to: a.to ?? null,
        ...(!everyone && { note: "These are only your own expenses. The office with Job costs and profit sees everyone's." }),
        totals: { amount: total(found, (e) => e.amount), expenses: found.length, still_to_pay_back: total(unpaid, (e) => e.amount), without_a_receipt: found.filter((e) => !e.receipt_path).length },
        ...(first && { [`by_${a.group_by}`]: split.slice(0, GROUPS_MOST), ...(rest.length && { all_others: { groups: rest.length, amount: total(rest, (g) => g.amount), expenses: rest.reduce((n, g) => n + g.expenses, 0) } }) }),
        ...(drafts?.count && { receipts_waiting_to_be_checked: drafts.count, about_those: "Receipts dropped in that nobody has checked and saved yet, on any job and day. They aren't counted here." }),
        ...page,
        expenses: shown.map((e) => ({
          expense_id: e.id,
          date: e.incurred_on,
          vendor: e.vendor,
          category: e.category,
          description: e.description,
          amount: Number(e.amount),
          tax: e.tax_amount === null ? null : Number(e.tax_amount),
          paid_by: nameOf(e.user_id),
          user_id: e.user_id,
          job: e.job,
          ...(e.reimbursable && (e.reimbursed_at ? { paid_back_on: dayOf(ctx, e.reimbursed_at) } : { still_to_pay_back: true })),
          has_receipt: Boolean(e.receipt_path),
          ...(e.invoice_number && { invoice_number: e.invoice_number }),
        })),
      };
    },
  }),

  save_expense: tool({
    description:
      "Add an expense (amount, vendor, category, day, job, who paid, the receipt attached in this chat), change one (expense_id), or mark some paid back (paid_back_ids). Read the amount, vendor, day and tax off an attached receipt yourself; ask if one isn't clear. Everyone can add their own; only the office changes one or marks it paid back, which records it and sends no money. It says so instead of adding one that looks to be in already. Parts from a truck go on a job with change_stock, not here.",
    input: expenseInput,
    area: "pay",
    offeredTo: STAFF,
    beta: true,
    pin: async (ctx, a) => {
      const t = translator(ctx.locale);
      if (a.paid_back_ids) {
        const { paying, left, money, nameOf } = await toPayBack(ctx, a, t);
        // How much to whom, and what of it stays as it is: the ids themselves are kept as given, so the answer after the OK names those too.
        return { paid_back_to: byPayer(paying, nameOf).map((p) => `${p.name}: ${money(p.amount, t)}`), ...(left.length > 0 && { left_alone: left.map((l) => `${l.expense}: ${l.why}`) }) };
      }
      if (a.receipt_file) await receiptFrom(ctx, a.receipt_file);
      if (a.expense_id) {
        const { now } = await expenseChange(ctx, a);
        return { it_says_now: inWords(ctx, now, await moneyWords(ctx), t) };
      }
      const { row } = await newExpense(ctx, a);
      // OK'd tomorrow, it's still for the day it was asked, in the category the card said.
      return { date: row.incurred_on, category: row.category };
    },
    run: async (ctx, a) => {
      if (a.paid_back_ids) {
        const { paying, left, nameOf } = await toPayBack(ctx, a);
        // Only the ones still owed: one marked by someone else since keeps the day it has.
        const done = new Set((await changed(ctx.db.from("expenses").update({ reimbursed_at: new Date().toISOString() }).eq("company_id", ctx.companyId).in("id", paying.map((e) => e.id)).eq("reimbursable", true).is("reimbursed_at", null).select("id"), "Those expenses")).map((r) => r.id));
        const marked = paying.filter((e) => done.has(e.id));
        const missed = paying.filter((e) => !done.has(e.id)).map((e) => ({ expense: e.vendor || e.category || e.id, why: "Someone changed it at the same moment. Look again." }));
        return {
          marked_paid_back: marked.length,
          to: byPayer(marked, nameOf),
          expenses: marked.map((e) => ({ expense_id: e.id, vendor: e.vendor, amount: Number(e.amount), date: e.incurred_on, paid_by: nameOf(e.user_id) })),
          ...((left.length > 0 || missed.length > 0) && { not_changed: [...left, ...missed] }),
          note: "This only records it: no money was sent.",
        };
      }
      if (a.expense_id) {
        const { now, patch, job, costsAgain } = await expenseChange(ctx, a);
        const receipt = a.receipt_file ? await keepReceipt(ctx, await receiptFrom(ctx, a.receipt_file)) : null;
        try {
          await changed(ctx.db.from("expenses").update({ ...patch, ...(receipt && { receipt_path: receipt.path }) }).eq("company_id", ctx.companyId).eq("id", now.id).select("id"), "That expense");
        } catch (error) {
          await receipt?.undo();
          throw error;
        }
        receipt?.kept();
        return {
          saved: true,
          expense_id: now.id,
          job: job && { id: job.id, number: job.number },
          ...(receipt && { receipt_saved: true, ...(now.receipt_path && { old_receipt: "It's in the Trash." }) }),
          ...(costsAgain && { note: "It was marked as already in the old job's line item costs. That mark is off now, so it counts as a cost of its new job." }),
        };
      }
      const { row, id, saved, job } = await newExpense(ctx, a);
      const made = { vendor: row.vendor, category: row.category, amount: row.amount, date: row.incurred_on, job: job && { id: job.id, number: job.number }, ...(row.reimbursable && { to_pay_back: true }) };
      if (saved) return { added: true, expense_id: saved, ...made };
      const receipt = a.receipt_file ? await keepReceipt(ctx, await receiptFrom(ctx, a.receipt_file)) : null;
      const { data, error } = await ctx.db.from("expenses").insert({ ...(id && { id }), ...row, receipt_path: receipt?.path ?? null }).select("id").single();
      if (error) {
        await receipt?.undo();
        // The same call running twice at once: the other one saved it.
        if (id && (await rows(ctx.db.from("expenses").select("id").eq("company_id", ctx.companyId).eq("id", id))).length) return { added: true, expense_id: id, ...made };
        throw new Error(friendly(error.message));
      }
      receipt?.kept();
      return { added: true, expense_id: data.id, ...made, receipt_saved: Boolean(receipt) };
    },
  }),

  list_payments: tool({
    description:
      "Money coming in: who paid and how over a period (and refunds), Stripe's deposits to the bank with the payments in each, automatic charges (failed and why, waiting for an OK, still to come, paid) with one client's card, and active clients with no card on autopay. Only for the office with Invoices. For what's still owed use list_invoices.",
    input: paymentsInput,
    beta: true,
    run: async (ctx, a) => {
      requireRole(ctx, OFFICE, "invoices");
      return { received, deposits, autopay, no_card: noCard }[a.show](ctx, a);
    },
  }),
} satisfies Record<string, AnyTool>;
