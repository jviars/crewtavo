/**
 * Tavo helping the office manage its subcontractors: who they are and what paperwork is on file, job
 * offers and their prices, and the record of what they've been paid. All of it is for owners, admins
 * and office staff with the Subcontractors area, as those pages and their routes are (routes/jobPay.ts,
 * routes/subOffers.ts). A sub never has Tavo, and nothing here acts as one.
 *
 * What opens a door for a sub is left to the person, on the sub's page: their sign-in, the link that
 * uploads paperwork, and the phone and email a sign-in's codes and notices go to. So is agreeing a
 * price for them. No tax number and no document's contents are ever given.
 */
import { createHash } from "node:crypto";
import {
  changeText, insuranceWarning, insuranceWarningText, isChangeOffer, isLivePay, jobPayMethodLabel, jobPayStatusLabel, localDate, localTime, moneyShort, normalizeKey,
  OFFICE, offerText, parseZonedTime, payLineAmount, respondByProblem, SUB_PAY_METHODS, subSettings, TAX_CLASSIFICATIONS, taxClassificationLabel, usesIrsForms, zonedTimeToUtc, type PaperworkStatus, type PayBasis,
} from "@crewtavo/core";
import { andList } from "@crewtavo/core/andList";
import { formatter } from "@crewtavo/core/format";
import { msg, translator } from "@crewtavo/core/i18n";
import { z } from "zod";
import { settingsAs } from "../lib/companySettings";
import { smsReady } from "../lib/notify";
import { markPayPaid, payById, startPay, suggestPay, subYearTotals, unmarkPayPaid, wcAudit } from "../services/jobPay";
import { changeOffer, offerLimit, sendOffer, withdrawOffer, type OfferLine } from "../services/subOffers";
import { all, byIds } from "./jobs";
import { changed, companyArg, one, requireRole, rows, scopeOf, tool, type AnyTool, type ToolContext } from "./tool";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
/** Text that can be cleared: blank or null leaves the field empty. */
const text = (max: number) => z.string().trim().max(max).nullable().optional();
const cents = (n: number) => Math.round(n * 100) / 100;
const total = <T>(list: readonly T[], of: (row: T) => number | string | null) => cents(list.reduce((sum, row) => sum + Number(of(row) ?? 0), 0));

const requireSubs = (ctx: ToolContext) => requireRole(ctx, OFFICE, "subs");
const business = (ctx: ToolContext) => one(ctx.db.from("companies").select("currency, country").eq("id", ctx.companyId).maybeSingle(), "Your company");
const todayOf = (ctx: ToolContext) => localDate(new Date(), ctx.timezone);
/** A name as it's matched: "Daves concrete" is Dave's Concrete. */
const key = (name: string | null) => normalizeKey(name ?? "") || (name ?? "").trim().toLowerCase();
const jobName = (j: { number: number | null; title: string } | null) => (j ? [j.number && `#${j.number}`, j.title].filter(Boolean).join(" ") : null);

/** A page of a list read whole: the rows, how many there are, and where the next page starts. */
function pageOf<T>(list: readonly T[], a: { limit: number; offset: number }) {
  const shown = list.slice(a.offset, a.offset + a.limit);
  const next = a.offset + shown.length;
  return { shown, total: list.length, next_offset: shown.length && next < list.length ? next : null };
}

/**
 * What a card was worked out from, as one short string. The card carries it (changeDetails hides a
 * `version`), and what runs after the OK works it out again: when they differ, what the person said
 * yes to isn't so any more. Made only of ids, figures and dates, never of words in a language.
 */
const versionOf = (facts: unknown) => createHash("sha256").update(JSON.stringify(facts)).digest("hex").slice(0, 24);
const filledIn = z.array(z.object({ version: z.string() })).optional().describe("Leave out: Crewtavo fills it in.");
function stillSo(as_shown: Array<{ version: string }> | undefined, version: string) {
  if (as_shown && as_shown[0]?.version !== version) throw new Error("Something the card showed has changed since the person OK'd it, so nothing was done. Look at it again with list_subs, and ask them again.");
}

const SUB = "id, name, contact_name, phone, email, trade, address, tax_classification, notes, active";
const subById = (ctx: ToolContext, id: string) => one(ctx.db.from("subcontractors").select(SUB).eq("company_id", ctx.companyId).eq("id", id).maybeSingle(), "That sub");

/** Which of these subs have a sign-in here that works while they're active: who hears about offers and pay. */
async function withSignIn(ctx: ToolContext, ids: readonly string[]): Promise<Set<string>> {
  const found = await byIds([...new Set(ids)], (some) => rows(ctx.db.from("memberships").select("subcontractor_id").eq("company_id", ctx.companyId).eq("role", "subcontractor").eq("active", true).in("subcontractor_id", some)));
  return new Set(found.flatMap((m) => m.subcontractor_id ?? []));
}

// ---------------------------------------------------------------------------------------------
// Looking
// ---------------------------------------------------------------------------------------------

type Paper = Omit<PaperworkStatus, "document_id">;

/** The paperwork every active sub needs, as the Subs page reads it (public.sub_paperwork): three rows a sub, a W-9 only in the US. */
async function paperwork(ctx: ToolContext, country: string | null, subId?: string): Promise<Map<string, Paper[]>> {
  const found = await all((from, to) => {
    const q = ctx.db.from("sub_paperwork").select("subcontractor_id, requirement, state, kind, expires_on, days_left, verified, waiting").eq("company_id", ctx.companyId);
    return (subId ? q.eq("subcontractor_id", subId) : q).order("subcontractor_id").order("requirement").range(from, to);
  });
  const bySub = new Map<string, Paper[]>();
  for (const { subcontractor_id, ...p } of found) {
    if (!subcontractor_id || (p.requirement === "w9" && !usesIrsForms(country))) continue;
    bySub.set(subcontractor_id, [...(bySub.get(subcontractor_id) ?? []), p as Paper]);
  }
  return bySub;
}

/** Anything the office would chase: missing, run out, running out, or sent by the sub and not checked yet. */
const needsLook = (p: Paper) => p.state !== "ok" || p.verified === false || p.waiting;

function paperWords(papers: readonly Paper[] | undefined) {
  const words = (p: Paper) => {
    if (p.state === "missing") return "not on file";
    const state = p.state === "expired" ? `ran out ${p.expires_on}` : p.state === "expiring" ? `runs out ${p.expires_on} (${p.days_left} days)` : p.expires_on ? `on file until ${p.expires_on}` : "on file";
    return `${state}${p.verified === false ? ", sent by the sub and not checked yet" : p.waiting ? ", and a newer one from the sub is waiting to be checked" : ""}`;
  };
  return Object.fromEntries((papers ?? []).map((p) => [p.requirement === "liability" ? "liability_insurance" : p.requirement, words(p)]));
}

const PAY = "id, job_id, subcontractor_id, status, total, paid_amount, earned_on, paid_at, method, reference, respond_by, accepted_snapshot, created_at, job:jobs(number, title)";
/** Offered, and past the time to answer by: upkeep marks it within the hour, and the office's screens already say so (web subs/offers.ts ranOut). */
const ranOut = (p: { status: string; respond_by: string | null }) => p.status === "offered" && Boolean(p.respond_by) && Date.parse(p.respond_by!) <= Date.now();
const waiting = (p: { status: string; respond_by: string | null }) => p.status === "offered" && !ranOut(p);
const agreedBefore = (p: { accepted_snapshot: unknown }) => Number((p.accepted_snapshot as { total?: number | string } | null)?.total ?? 0);
/** Paid in the company's calendar year, as Subcontractors counts it (web subs/subFigures.ts paidIn). */
const paidIn = (ctx: ToolContext, year: number) => {
  const [start, end] = [year, year + 1].map((y) => zonedTimeToUtc(`${y}-01-01`, "00:00", ctx.timezone).getTime()) as [number, number];
  return (p: { status: string; paid_at: string | null }) => p.status === "paid" && p.paid_at !== null && Date.parse(p.paid_at) >= start && Date.parse(p.paid_at) < end;
};
const count = <T>(list: readonly T[], of: (row: T) => number | string | null) => ({ count: list.length, total: total(list, of) });

const lookInput = z.object({
  sub_id: z.uuid().optional().describe("One sub: contact details, paperwork, and their pay job by job, newest first."),
  find: z.string().trim().min(1).max(100).optional().describe("Text in the name, contact or trade."),
  only: z.enum(["paperwork", "offers", "owed", "turned_off"]).optional().describe("paperwork: something missing, run out, running out or to check. offers: one waiting. owed: finished work not paid."),
  year: z.number().int().min(2015).max(2100).optional().describe("Instead: what each sub was paid that year and who needs a 1099."),
  from: date.optional().describe("With to, instead: the workers' comp audit, sub pay for work in those dates and whether a certificate covered it."),
  to: date.optional(),
  limit: z.number().int().min(1).max(100).default(30),
  offset: z.number().int().min(0).default(0),
  ...companyArg,
});
type Look = z.infer<typeof lookInput>;

/** The Subs page and Pay, in one list: each sub's paperwork, offers waiting, what's owed and what was paid this year. */
async function everySub(ctx: ToolContext, a: Look) {
  const { country } = await business(ctx);
  const year = Number(todayOf(ctx).slice(0, 4));
  const pay = () => ctx.db.from("job_pay").select("subcontractor_id, status, total, paid_amount, earned_on, paid_at, respond_by").eq("company_id", ctx.companyId).not("subcontractor_id", "is", null);
  const [subs, papers, open, paid] = await Promise.all([
    all((from, to) => ctx.db.from("subcontractors").select("id, name, contact_name, trade, active").eq("company_id", ctx.companyId).order("id").range(from, to)),
    paperwork(ctx, country),
    all((from, to) => pay().in("status", ["offered", "done"]).order("id").range(from, to)),
    all((from, to) => pay().eq("status", "paid").gte("paid_at", zonedTimeToUtc(`${year}-01-01`, "00:00", ctx.timezone).toISOString()).order("id").range(from, to)),
  ]);
  const paidThisYear = paid.filter(paidIn(ctx, year));
  const [offers, owed] = [open.filter(waiting), open.filter((p) => p.status === "done")];
  const list = subs.map((s) => {
    const own = <T extends { subcontractor_id: string | null }>(pays: readonly T[]) => pays.filter((p) => p.subcontractor_id === s.id);
    return { ...s, papers: papers.get(s.id) ?? [], offers: own(offers), owed: own(owed), paid: own(paidThisYear) };
  });
  const wanted = a.find && key(a.find);
  const picked = list
    .filter((s) => !wanted || [s.name, s.contact_name, s.trade].some((x) => key(x).includes(wanted)))
    .filter((s) => (a.only === "paperwork" ? s.papers.some(needsLook) : a.only === "offers" ? s.offers.length > 0 : a.only === "owed" ? s.owed.length > 0 : a.only === "turned_off" ? !s.active : s.active || Boolean(wanted)))
    .sort((x, y) => (a.only === "owed" ? total(y.owed, (p) => p.total) - total(x.owed, (p) => p.total) : 0) || x.name.localeCompare(y.name) || (x.id < y.id ? -1 : 1));
  const { shown, ...page } = pageOf(picked, a);
  const off = list.filter((s) => !s.active).length;
  return {
    subs: shown.map((s) => ({
      sub_id: s.id,
      name: s.name,
      ...(s.trade && { trade: s.trade }),
      ...(s.active ? { paperwork: paperWords(s.papers) } : { active: false }),
      ...(s.offers.length && { offers_waiting: count(s.offers, (p) => p.total) }),
      ...(s.owed.length && { owed: { jobs: s.owed.length, total: total(s.owed, (p) => p.total), oldest_work_done: s.owed.map((p) => p.earned_on).filter(Boolean).sort()[0] ?? null } }),
      ...(s.paid.length && { paid_this_year: total(s.paid, (p) => p.paid_amount) }),
    })),
    ...page,
    all_subs: {
      active: subs.length - off,
      ...(off && { turned_off: off }),
      paperwork_to_see_to: list.filter((s) => s.papers.some(needsLook)).length,
      offers_waiting: count(offers, (p) => p.total),
      owed_now: { subs: new Set(owed.map((p) => p.subcontractor_id)).size, jobs: owed.length, total: total(owed, (p) => p.total) },
      paid_this_year: total(paidThisYear, (p) => p.paid_amount),
    },
  };
}

/** One sub, as their page shows them, without their documents. */
async function oneSub(ctx: ToolContext, sub_id: string, a: Look) {
  const [{ country }, sub] = await Promise.all([business(ctx), subById(ctx, sub_id)]);
  const [papers, pays, signIn] = await Promise.all([
    paperwork(ctx, country, sub.id),
    all((from, to) => ctx.db.from("job_pay").select(PAY).eq("company_id", ctx.companyId).eq("subcontractor_id", sub.id).order("created_at", { ascending: false }).order("id").range(from, to)),
    withSignIn(ctx, [sub.id]),
  ]);
  const owed = pays.filter((p) => p.status === "done");
  const { shown, ...page } = pageOf(pays, a);
  const { id, tax_classification, ...details } = sub;
  return {
    sub: { sub_id: id, ...details, ...(tax_classification && usesIrsForms(country) && { tax_classification: taxClassificationLabel(tax_classification) }), has_sign_in: signIn.has(id) },
    paperwork: sub.active ? paperWords(papers.get(id)) : "Not watched while they're turned off.",
    owed_now: { jobs: owed.length, total: total(owed, (p) => p.total) },
    offers_waiting: count(pays.filter(waiting), (p) => p.total),
    paid_this_year: total(pays.filter(paidIn(ctx, Number(todayOf(ctx).slice(0, 4)))), (p) => p.paid_amount),
    pay: shown.map((p) => ({
      pay_id: p.id,
      job_id: p.job_id,
      job: jobName(p.job),
      status: ranOut(p) ? "No answer in time" : isChangeOffer(p) ? "New price waiting for an answer" : jobPayStatusLabel(p.status),
      total: Number(p.total),
      ...(isChangeOffer(p) && { agreed_before: agreedBefore(p) }),
      ...(p.status === "offered" && { answer_by: whenWords(ctx, p.respond_by) }),
      ...(p.earned_on && { work_done: p.earned_on }),
      ...(p.status === "paid" && { paid: Number(p.paid_amount), paid_on: p.paid_at && localDate(new Date(p.paid_at), ctx.timezone), method: jobPayMethodLabel(p.method), reference: p.reference }),
    })),
    ...page,
  };
}

/** Each sub's year for the 1099s, as Subcontractors → Year-end totals (services/jobPay.ts subYearTotals), without how to reach them or any tax number. */
async function yearEnd(ctx: ToolContext, year: number, a: Look) {
  const [{ country }, totals] = await Promise.all([business(ctx), subYearTotals(scopeOf(ctx), year)]);
  const irs = usesIrsForms(country);
  const { shown, ...page } = pageOf([...totals.subs].sort((x, y) => (irs ? Number(y.needs_1099) - Number(x.needs_1099) : 0) || y.total - x.total || (x.subcontractor_id < y.subcontractor_id ? -1 : 1)), a);
  return {
    year,
    paid_in_all: totals.total,
    ...(irs ? { needing_a_1099: totals.needing_1099, threshold: totals.threshold, ...(totals.threshold_note && { threshold_note: totals.threshold_note }) } : { note: "1099s are a US form, so this business has none to send." }),
    subs: shown.map((s) => ({ sub_id: s.subcontractor_id, name: s.name, paid: s.total, ...(irs && { needs_1099: s.needs_1099, ...(s.note && { note: s.note }) }) })),
    ...page,
  };
}

/** What the workers' comp auditor asks: the totals, and each job's pay with what wasn't covered first (services/jobPay.ts wcAudit). */
async function compAudit(ctx: ToolContext, from: string, to: string, a: Look) {
  const report = await wcAudit(scopeOf(ctx), from, to);
  const { shown, ...page } = pageOf([...report.rows].sort((x, y) => Number(y.uncovered_amount) - Number(x.uncovered_amount) || (x.job_pay_id < y.job_pay_id ? -1 : 1)), a);
  return {
    from,
    to,
    totals: report.totals,
    pay: shown.map((r) => ({
      sub_id: r.subcontractor_id,
      sub: r.sub_name,
      job: jobName({ number: r.job_number, title: r.job_title }),
      amount: Number(r.amount),
      covered: r.coverage,
      ...(Number(r.uncovered_amount) > 0 && { not_covered: Number(r.uncovered_amount), days_not_covered: r.work_dates.filter((d) => !r.covered_dates.includes(d)) }),
    })),
    ...page,
    // One answer from the database holds 1,000 rows, for this and for the report on screen.
    ...(report.rows.length >= 1000 && { note: "There may be more than these 1,000: ask for shorter dates to be sure of the totals." }),
  };
}

// ---------------------------------------------------------------------------------------------
// Adding or changing a sub
// ---------------------------------------------------------------------------------------------

const ADDRESS_PARTS = ["line1", "line2", "city", "region", "postal_code"] as const;
const subInput = z.object({
  sub_id: z.uuid().optional().describe("The sub to change (list_subs), with only what changes. Left out, one is added."),
  name: z.string().trim().min(1).max(120).optional().describe("The business's legal name."),
  contact_name: text(120),
  phone: text(30),
  email: z.union([z.literal(""), z.email().max(254)]).nullable().optional(),
  trade: text(80),
  address: z.object({ line1: text(200), line2: text(200), city: text(100), region: text(100), postal_code: text(12) }).optional().describe("Mailing address."),
  tax_classification: z.enum(TAX_CLASSIFICATIONS.map((c) => c.key)).nullable().optional().describe("Box 3 of their W-9, in the US."),
  notes: text(4000).describe("For the office only."),
  active: z.boolean().optional().describe("false turns them off."),
  as_shown: filledIn,
  ...companyArg,
});
type SubInput = z.infer<typeof subInput>;
type SubPatch = Partial<Pick<Awaited<ReturnType<typeof subById>>, "contact_name" | "phone" | "email" | "trade" | "address" | "tax_classification" | "notes" | "active" | "name">>;

/** What saving would change, checked as Add a sub and Edit sub do (web subs/SubDialogs.tsx), and what it means for their sign-in. */
async function planSub(ctx: ToolContext, a: SubInput) {
  requireSubs(ctx);
  const now = a.sub_id ? await subById(ctx, a.sub_id) : null;
  if (!now && !a.name) throw new Error("Give the sub's business name.");
  if (a.tax_classification && !usesIrsForms((await business(ctx)).country)) throw new Error("A W-9's tax classification is only for a business in the US.");
  const was = (now?.address ?? {}) as Partial<Record<(typeof ADDRESS_PARTS)[number], string>>;
  const wanted: SubPatch = {
    ...(a.name && { name: a.name }),
    ...Object.fromEntries((["contact_name", "phone", "email", "trade", "notes"] as const).flatMap((field) => (a[field] === undefined ? [] : [[field, a[field] || null]]))),
    // Only the parts filled in, as the dialog keeps it, so an empty address stays {}.
    ...(a.address && { address: Object.fromEntries(ADDRESS_PARTS.flatMap((k) => { const part = a.address![k] === undefined ? was[k] : a.address![k]; return part ? [[k, part]] : []; })) }),
    ...(a.tax_classification !== undefined && { tax_classification: a.tax_classification }),
    ...(a.active !== undefined && { active: a.active }),
  };
  const same = (k: keyof SubPatch) => (k === "address" ? ADDRESS_PARTS.every((part) => ((wanted.address as typeof was)[part] ?? "") === (was[part] ?? "")) : (wanted[k] ?? null) === (now![k] ?? null));
  const patch = (now ? Object.fromEntries(Object.entries(wanted).filter(([k]) => !same(k as keyof SubPatch))) : wanted) as SubPatch;
  if (now && !Object.keys(patch).length) throw new Error(`Nothing to change: ${now.name} is already like that.`);
  if (patch.name) {
    const others = await all((from, to) => ctx.db.from("subcontractors").select("id, name").eq("company_id", ctx.companyId).order("id").range(from, to));
    const like = others.find((o) => o.id !== now?.id && key(o.name) === key(patch.name!));
    if (like) throw new Error(`There's already a sub called ${like.name} (sub_id ${like.id}). Change that one. If this really is another business with the same name, it's added on the Subcontractors page.`);
  }
  const signIn = Boolean(now && (await withSignIn(ctx, [now.id])).size);
  // Codes to sign in go to the phone and email kept here (services/subAccess.ts), so a new one lets someone else in.
  if (signIn && ("phone" in patch || "email" in patch)) throw new Error(`${now!.name} signs in to Crewtavo with codes sent to their phone or email, so the person changes those themselves, with Edit on the sub's page under Subcontractors. Nothing was changed.`);
  if (signIn && patch.active) throw new Error(`Turning ${now!.name} back on lets them sign in to Crewtavo again, so the person does that themselves, with Edit on the sub's page under Subcontractors. Nothing was changed.`);
  const turningOff = now !== null && patch.active === false;
  const open = turningOff ? await rows(ctx.db.from("job_pay").select("status, total").eq("company_id", ctx.companyId).eq("subcontractor_id", now.id).in("status", ["offered", "accepted", "done"]).order("id")) : [];
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, now?.[k as keyof SubPatch] ?? null]));
  // Back on, they're in the hourly look at whose insurance is running out (services/subs.ts remindSubs).
  const reminders = now !== null && patch.active === true && Boolean((patch.email ?? now.email) || (patch.phone ?? now.phone)) && subSettings(await settingsAs(ctx.db, ctx.companyId)).remind_subs;
  return { now, patch, before, turningOff, reminders, open, version: versionOf([now?.id, before, signIn, open]) };
}

// ---------------------------------------------------------------------------------------------
// Offering a job
// ---------------------------------------------------------------------------------------------

/** An instant as the company's clock says it: "2026-12-26 17:00". */
const whenWords = (ctx: ToolContext, at: string | null) => (at ? `${localDate(new Date(at), ctx.timezone)} ${localTime(new Date(at), ctx.timezone)}` : null);

/** The most visits one offer names: a card has to be read. */
const MOST_VISITS = 100;
const offerInput = z.object({
  job_id: z.uuid(),
  sub_id: z.uuid(),
  price: z.number().positive().max(1_000_000).optional().describe("One price for the work. Or lines. With neither, their own rates price it, or an offer that's out keeps its price."),
  lines: z
    .array(z.object({ description: z.string().trim().min(1).max(200), quantity: z.number().min(0).max(1_000_000).default(1), unit: z.string().trim().min(1).max(20).optional().describe('What it\'s priced by ("square", "day"); none for the job.'), rate: z.number().min(0).max(1_000_000) }))
    .min(1)
    .max(50)
    .optional(),
  visit_ids: z.array(z.uuid()).max(MOST_VISITS).optional().describe("The visits it covers (get_job). Default: those still to do, or the ones an offer that's out covers."),
  answer_by: z.string().regex(/^\d{4}-\d{2}-\d{2}( ([01]\d|2[0-3]):[0-5]\d)?$/, "Use YYYY-MM-DD, or YYYY-MM-DD HH:MM.").nullable().optional().describe("The day (its end), or day and 24-hour time, in the company's time zone, at most 90 days off. null for no deadline."),
  withdraw: z.literal(true).optional().describe("Take back the offer that's waiting."),
  as_shown: filledIn,
  ...companyArg,
});
type OfferInput = z.infer<typeof offerInput>;
type LivePay = Awaited<ReturnType<typeof payById>>;
type JobVisit = { id: string; title: string; status: string; scheduled_on: string | null };

const lineOf = (l: LivePay["lines"][number]): OfferLine => ({ description: l.description, basis: l.basis as PayBasis, unit: l.unit, quantity: Number(l.quantity), rate: Number(l.rate), service_id: l.service_id, pay_rate_id: l.pay_rate_id });
/** What two prices are compared by, as the database does (private.snapshot_terms), with the places its columns keep. */
const terms = (lines: ReadonlyArray<{ description: string; basis?: string; unit?: string | null; quantity?: number; rate: number }>) => JSON.stringify(lines.map((l) => [l.description, l.basis ?? "per_job", l.unit ?? null, Number(Number(l.quantity ?? 1).toFixed(3)), Number(Number(l.rate).toFixed(4))]));
const lineAmount = (l: OfferLine) => payLineAmount(l.quantity ?? 1, l.rate);

/** The price asked for, or null when none was given. A single price keeps the wording of the one line it replaces. */
function askedLines(a: OfferInput, live: LivePay | null): OfferLine[] | null {
  if (a.price !== undefined && a.lines) throw new Error("Give one price, or lines, not both.");
  if (a.lines) return a.lines.map((l) => ({ ...l, unit: l.unit ?? "job", basis: !l.unit || l.unit === "job" ? "per_job" : l.unit === "day" ? "per_day" : "per_unit" }));
  if (a.price === undefined) return null;
  const only = live?.lines.length === 1 && live.lines[0]!.basis === "per_job" ? lineOf(live.lines[0]!) : null;
  return [{ ...(only ?? { description: "Price for the job", basis: "per_job", unit: "job" }), quantity: 1, rate: a.price }];
}

/**
 * All of an offer worked out and checked before anything is written, for the card and again when it
 * runs: which pay it is (none yet, the office's draft, one waiting, or agreed, whose price changes),
 * its visits, lines and deadline, and what's wrong with their insurance, as the job's page and the
 * sub's do (web jobs/OfferDialogs.tsx, subs/OfferJobDialog.tsx). The database checks it all again.
 */
async function planOffer(ctx: ToolContext, a: OfferInput) {
  requireSubs(ctx);
  const s = scopeOf(ctx);
  const [sub, job, pays, { currency, country }, signIn] = await Promise.all([
    subById(ctx, a.sub_id),
    one(ctx.db.from("jobs").select("id, number, title, status, client:clients(display_name), property:properties(line1, city, region)").eq("company_id", ctx.companyId).eq("id", a.job_id).maybeSingle(), "That job"),
    rows(ctx.db.from("job_pay").select("id, status, total, offered_at, respond_by, accepted_snapshot, created_at").eq("company_id", ctx.companyId).eq("job_id", a.job_id).eq("subcontractor_id", a.sub_id).order("created_at", { ascending: false }).order("id")),
    business(ctx),
    withSignIn(ctx, [a.sub_id]),
  ]);
  const found = pays.find((p) => isLivePay(p.status));
  const live = found ? await payById(s, found.id) : null;
  /** Agreed already, so this is a new price for it, whether or not one is waiting. */
  const reprice = live !== null && (live.status === "accepted" || isChangeOffer(live));
  const base = { sub, job, live, reprice, currency, country, earlier: pays.find((p) => p.offered_at) ?? null };
  const about = [sub.id, sub.name, job.id, job.title, job.status, live && [live.id, live.status, live.offer_round, Number(live.total)]];

  if (a.withdraw) {
    if (live?.status !== "offered") throw new Error(`${sub.name} has no offer waiting for an answer on that job.`);
    return { ...base, withdraw: true as const, version: versionOf(about) };
  }
  if (live?.status === "done" || live?.status === "paid") throw new Error(`${sub.name}'s work on that job is ${live.status === "done" ? "done, so the price stays as agreed" : "already paid"}.`);
  if (!live && job.status !== "active") throw new Error("That job isn't active any more, so there's nothing to offer on it.");
  if (!sub.active) throw new Error(`${sub.name} is turned off, so they can't be offered work. The person can turn them back on, on the sub's page under Subcontractors.`);
  if (!signIn.has(sub.id)) throw new Error(`${sub.name} has no sign-in, so an offer has nowhere to go. The person can give them one on the sub's page under Subcontractors, or agree the price by phone and add it on the job's page, under Sub and crew pay.`);

  const jobVisits: JobVisit[] = await all((from, to) => ctx.db.from("visits").select("id, title, status, scheduled_on").eq("company_id", ctx.companyId).eq("job_id", job.id).neq("status", "cancelled").order("scheduled_on", { nullsFirst: false }).order("id").range(from, to));
  if (reprice && a.visit_ids) throw new Error("A new price is for the visits they already agreed. Which visits those are is changed on the job's page, under Sub and crew pay.");
  if (a.visit_ids?.some((id) => !jobVisits.some((v) => v.id === id))) throw new Error("One of those visits isn't on that job, or was cancelled. get_job lists its visits.");
  const covered = new Set(a.visit_ids ?? (live ? live.visits.map((v) => v.visit_id) : jobVisits.filter((v) => v.status !== "completed").map((v) => v.id)));
  const visits = jobVisits.filter((v) => covered.has(v.id));
  if (!reprice && visits.length > MOST_VISITS) throw new Error(`That job has ${visits.length} visits still to do, and one offer covers up to ${MOST_VISITS}. Ask which ones, and give visit_ids.`);

  const asked = askedLines(a, live);
  if (!asked && reprice) throw new Error("They've agreed a price for that job. Say the new one: price, or lines.");
  // What's on the draft or the offer that's out, else what their own rates come to.
  const kept = !asked && live && Number(live.total) > 0 ? live.lines.map(lineOf) : null;
  const rated = asked || kept ? null : (await suggestPay(s, { job_id: job.id, subcontractor_id: sub.id, visit_ids: visits.map((v) => v.id) })).lines;
  const lines: OfferLine[] = asked ?? kept ?? rated!.map((l) => ({ description: l.description, basis: l.basis as PayBasis, unit: l.unit, quantity: Number(l.quantity), rate: Number(l.rate), service_id: l.service_id, pay_rate_id: l.pay_rate_id }));
  const price = total(lines, lineAmount);
  if (price <= 0) throw new Error(rated ? `${sub.name}'s own rates don't price this job. Ask the person what to pay, and give price.` : "Say what they'll be paid: more than nothing.");
  if (reprice) {
    const agreed = live.status === "accepted" ? live.lines : ((live.accepted_snapshot as { lines?: LivePay["lines"] } | null)?.lines ?? []);
    if (terms(lines) === terms(agreed)) throw new Error("That's the price they agreed already.");
  }

  // To the minute, and from its words each time, so the card and the run mean the same instant.
  const deadline = a.answer_by !== undefined ? a.answer_by : live?.status === "offered" && !ranOut(live) ? whenWords(ctx, live.respond_by) : null;
  const [day, time = "23:59"] = deadline?.split(" ") ?? [];
  const at = day ? parseZonedTime(day, time, ctx.timezone) : null;
  const problem = day ? (at ? respondByProblem(at) : "That isn't a day on the calendar.") : null;
  if (problem) throw new Error(problem);
  const respondBy = at?.toISOString() ?? null;
  const answerBy = day ? `${day} ${time}` : null;
  // One that's out just like this isn't taken back and sent again: they'd hear twice for nothing.
  if (live?.status === "offered" && terms(lines) === terms(live.lines) && answerBy === whenWords(ctx, live.respond_by) && visits.length === live.visits.length && live.visits.every((v) => covered.has(v.visit_id))) {
    throw new Error("That offer is already out just like that, waiting for their answer, so nothing was sent. To change it, say the price, the visits or when they answer by.");
  }

  const lastDay = visits.map((v) => v.scheduled_on).filter((d) => d !== null).sort().at(-1) ?? todayOf(ctx);
  const [papers, sms] = await Promise.all([paperwork(ctx, country, sub.id), smsReady(ctx.env, ctx.companyId)]);
  const insurance = insuranceWarning((papers.get(sub.id) ?? []).map((p) => ({ ...p, document_id: null })), lastDay);
  return {
    ...base, withdraw: false as const, visits, lines, given: asked !== null, price, respondBy, answerBy, insurance, sms,
    check: rated?.flatMap((l) => (l.check_it && l.note ? [`${l.description}: ${l.note}`] : [])) ?? [],
    version: versionOf([about, job.property?.line1, job.property?.city, visits.map((v) => [v.id, v.status, v.scheduled_on]), terms(lines), price, respondBy, insurance.map((i) => [i.requirement, i.problem, i.expires_on]), sms]),
  };
}
type OfferPlan = Extract<Awaited<ReturnType<typeof planOffer>>, { withdraw: false }>;

/** What the sub is sent, word for word (core subOffers, which mirrors the database). */
const offerWords = (ctx: ToolContext, p: OfferPlan) => {
  const by = { respondBy: p.respondBy, timeZone: ctx.timezone, country: p.country };
  return p.reprice
    ? changeText({ title: p.job.title, total: p.price, agreed: p.live!.status === "accepted" ? p.live!.total : agreedBefore(p.live!), currency: p.currency }, by)
    : offerText({ title: p.job.title, dates: p.visits.map((v) => v.scheduled_on), lines: p.lines.map((l) => ({ basis: l.basis!, unit: l.unit ?? null, quantity: l.quantity ?? 1, amount: lineAmount(l) })), total: p.price, currency: p.currency, country: p.country }, by);
};

/** "Concrete: 24 square x $85.00 = $2,040.00". */
const lineWords = (l: OfferLine, money: (n: number) => string) =>
  l.basis === "per_job" && (l.quantity ?? 1) === 1 ? `${l.description}: ${money(l.rate)}` : `${l.description}: ${l.quantity ?? 1} ${l.unit ?? ""} x ${money(l.rate)} = ${money(lineAmount(l))}`.replace("  ", " ");

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A pay's visits and lines made what they should be. New ones go in before the old come out, so it's never empty in between. */
async function setParts(ctx: ToolContext, pay: LivePay, want: { visits: readonly string[]; lines: readonly OfferLine[] }) {
  const on = { company_id: ctx.companyId, job_pay_id: pay.id };
  const has = pay.visits.map((v) => v.visit_id);
  const [more, fewer] = [want.visits.filter((id) => !has.includes(id)), has.filter((id) => !want.visits.includes(id))];
  if (more.length) await rows(ctx.db.from("job_pay_visits").insert(more.map((visit_id) => ({ ...on, visit_id }))).select("visit_id"));
  if (fewer.length) await rows(ctx.db.from("job_pay_visits").delete().eq("company_id", ctx.companyId).eq("job_pay_id", pay.id).in("visit_id", fewer).select("visit_id"));
  if (terms(pay.lines) === terms(want.lines)) return;
  await rows(ctx.db.from("job_pay_lines").insert(want.lines.map((l, i) => ({ ...on, description: l.description, basis: l.basis ?? "per_job", unit: l.unit ?? null, quantity: l.quantity ?? 1, rate: l.rate, service_id: l.service_id ?? null, pay_rate_id: l.pay_rate_id ?? null, sort: i + 1 }))).select("id"));
  if (pay.lines.length) await rows(ctx.db.from("job_pay_lines").delete().eq("company_id", ctx.companyId).in("id", pay.lines.map((l) => l.id)).select("id"));
}

/** Runs what sends an offer. When its answer is lost, the pay itself says whether it went: a sub told once isn't told again. */
async function went(ctx: ToolContext, payId: string, send: () => Promise<unknown>) {
  try {
    await send();
  } catch (error) {
    const now = await ctx.db.from("job_pay").select("status").eq("company_id", ctx.companyId).eq("id", payId).maybeSingle();
    if (now.data?.status !== "offered") throw error;
  }
}

/**
 * A draft sent as an offer: the office's own, or one made for this. Read back before it goes, so what
 * the sub is told is what the card said. If anything fails first, a draft made here is deleted and
 * the office's own is put back as it was.
 */
async function sendDraft(ctx: ToolContext, p: OfferPlan): Promise<string> {
  const s = scopeOf(ctx);
  const visits = p.visits.map((v) => v.id);
  const theirs = p.live?.status === "draft" ? p.live : null;
  const pay = theirs ?? (await startPay(s, { job_id: p.job.id, subcontractor_id: p.sub.id, visit_ids: visits }));
  try {
    await setParts(ctx, pay, { visits, lines: p.lines });
    const ready = await payById(s, pay.id);
    const covers = ready.visits.map((v) => v.visit_id).sort().join();
    if (terms(ready.lines) !== terms(p.lines) || Number(ready.total) !== p.price || covers !== [...visits].sort().join()) throw new Error("The price or the visits changed while it was being sent, so it didn't go. Try again.");
    await went(ctx, pay.id, () => sendOffer(s, pay.id, p.respondBy));
    return pay.id;
  } catch (error) {
    const undo = theirs
      ? payById(s, theirs.id).then((now) => setParts(ctx, now, { visits: theirs.visits.map((v) => v.visit_id), lines: theirs.lines.map(lineOf) }))
      : changed(ctx.db.from("job_pay").delete().eq("company_id", ctx.companyId).eq("id", pay.id).eq("status", "draft").select("id"), "That draft");
    const undone = await undo.then(() => true, () => false);
    throw new Error(undone ? said(error) : `${said(error)} A draft of it is still on the job's page, under Sub and crew pay: tell the person to check it there.`);
  }
}

/** Sends the offer as planned. One that's waiting is taken back first, as the database asks, which the sub hears about too. */
async function sendPlanned(ctx: ToolContext, p: OfferPlan): Promise<string> {
  const s = scopeOf(ctx);
  const replacing = p.live?.status === "offered";
  if (replacing) await withdrawOffer(s, p.live!.id);
  try {
    if (!p.reprice) return await sendDraft(ctx, p);
    await went(ctx, p.live!.id, () => changeOffer(s, p.live!.id, { lines: p.lines, respond_by: p.respondBy }));
    return p.live!.id;
  } catch (error) {
    throw new Error(replacing ? `The offer that was waiting is withdrawn, and they've been told, but the new one didn't go out: ${said(error)} Tell the person, and offer it again if they want.` : said(error));
  }
}

// ---------------------------------------------------------------------------------------------
// Marking pay paid
// ---------------------------------------------------------------------------------------------

/** The most pay one call marks: each is a line on the card, which shows 50. */
const MOST_PAY = 50;
const paidInput = z.object({
  sub_id: z.uuid().optional().describe("Everything owed to this sub now. Or pay_ids."),
  pay_ids: z.array(z.uuid()).min(1).max(MOST_PAY).optional().describe("These jobs' pay (pay_id in list_subs with sub_id)."),
  method: z.enum(SUB_PAY_METHODS).optional().describe("How they were paid; ach is a bank transfer. Ask if it wasn't said."),
  paid_on: date.optional().describe("Default today."),
  reference: z.string().trim().max(200).optional().describe("Check number or transfer reference."),
  amount: z.number().min(0).max(1e7).optional().describe("What they were paid, if not the job's agreed total. One job only."),
  take_back: z.literal(true).optional().describe("Take the paid mark off these pay_ids, so they're owed again."),
  pays: filledIn,
  ...companyArg,
});
type PaidInput = z.infer<typeof paidInput>;

const versionOfPay = (p: { id: string; status: string; total: number; paid_amount: number | null }) => `${p.id} ${p.status} ${Number(p.total).toFixed(2)} ${p.paid_amount === null ? "" : Number(p.paid_amount).toFixed(2)}`;

/** The pay to mark, or to take the mark off, checked before any of it is written. After an OK it's exactly the card's, each as it was then. */
async function planPaid(ctx: ToolContext, a: PaidInput) {
  requireSubs(ctx);
  const okd = a.pays?.map((p) => p.version);
  const ids = okd ? okd.map((v) => v.split(" ")[0]!) : a.pay_ids && [...new Set(a.pay_ids)];
  if (!ids && a.take_back) throw new Error("Say which pay to take the paid mark off: pay_ids, from list_subs with sub_id.");
  if (!ids && !a.sub_id) throw new Error("Say who was paid (sub_id), or for which jobs (pay_ids, from list_subs with sub_id).");
  if (!a.take_back && !a.method) throw new Error("Ask how they were paid: check, bank transfer, cash, card or app, payroll or another way.");
  const today = todayOf(ctx);
  if (a.paid_on && a.paid_on > today) throw new Error("Pick the day they were paid. It can't be in the future.");
  const pay = () => ctx.db.from("job_pay").select("id, job_id, subcontractor_id, status, total, paid_amount, earned_on, paid_at, job:jobs(number, title), sub:subcontractors(name, active)").eq("company_id", ctx.companyId).not("subcontractor_id", "is", null);
  const found = ids
    ? await rows(pay().in("id", ids).order("earned_on").order("id"))
    : await all((from, to) => pay().eq("subcontractor_id", a.sub_id!).eq("status", "done").order("earned_on").order("id").range(from, to));
  if (okd && (found.length !== okd.length || found.some((p) => !okd.includes(versionOfPay(p))))) throw new Error("Some of that pay has changed since the person OK'd it, so nothing was marked. Look again with list_subs, and ask them again.");
  if (ids && found.length !== ids.length) throw new Error("One of those isn't a sub's pay here. pay_id comes from list_subs with sub_id; pay for the team is marked by pay period, with mark_paid.");
  if (!found.length) throw new Error(`Nothing is owed to ${(await subById(ctx, a.sub_id!)).name} for finished work. Work that's agreed is owed once it's marked done, on the job's page.`);
  if (found.length > MOST_PAY) throw new Error(`That's ${found.length} jobs' pay, and one call marks up to ${MOST_PAY}. Give pay_ids for some of them at a time.`);
  const wrong = found.filter((p) => p.status !== (a.take_back ? "paid" : "done"));
  if (wrong.length) {
    const list = wrong.map((p) => `${jobName(p.job)} for ${p.sub?.name} (${jobPayStatusLabel(p.status).toLowerCase()})`).join("; ");
    throw new Error(a.take_back ? `Not marked paid: ${list}. Nothing was changed.` : `Only finished work that's owed can be marked paid. Not owed: ${list}. Work is marked done on the job's page. Nothing was changed.`);
  }
  if (a.amount !== undefined && found.length > 1) throw new Error("Mark them paid one at a time to give each its own amount.");
  return { pays: found, paid_on: a.paid_on ?? today, total: a.take_back ? total(found, (p) => p.paid_amount) : (a.amount ?? total(found, (p) => p.total)) };
}

// ---------------------------------------------------------------------------------------------
// The tools
// ---------------------------------------------------------------------------------------------

const REMINDED_AGAIN = msg("Their paperwork reminders start again: if their insurance has run out or is about to, Crewtavo emails or texts them for a new one within the hour (from 8 AM).");

export const subTools = {
  list_subs: tool({
    description:
      "The business's subcontractors, for the office: each one's trade, paperwork (W-9, liability insurance, workers' comp: on file, running out, run out or missing), offers waiting, what's owed for finished work and what they've been paid this year, with totals for all of them. sub_id gives one with their pay by job; year, who needs a 1099; from and to, the workers' comp audit. Never tax numbers or the documents themselves: those, sending a link to upload paperwork, and giving a sign-in are on the sub's page under Subcontractors.",
    input: lookInput,
    beta: true,
    run: async (ctx, a) => {
      requireSubs(ctx);
      if (Boolean(a.from) !== Boolean(a.to)) throw new Error("Give both from and to for the workers' comp audit.");
      if (a.from && a.to) return compAudit(ctx, a.from, a.to, a);
      if (a.year) return yearEnd(ctx, a.year, a);
      return a.sub_id ? oneSub(ctx, a.sub_id, a) : everySub(ctx, a);
    },
  }),

  save_sub: tool({
    description:
      "Add a subcontractor, or change one (sub_id): name, contact, trade, address, W-9 classification, notes, or turning them off or on (on again, Crewtavo reminds them of insurance that has run out). It doesn't give a sign-in, ask for paperwork, set their rates, change the phone or email of a sub who signs in, or turn one who signs in back on: the person does those on the sub's page.",
    input: subInput,
    area: "crews",
    offeredTo: OFFICE,
    beta: true,
    pin: async (ctx, a) => {
      const plan = await planSub(ctx, a);
      const t = translator(ctx.locale);
      const has = (status: string) => plan.open.filter((p) => p.status === status);
      const { currency } = await business(ctx);
      return {
        // Its name first, whatever changes, so the card says whose record this is.
        ...(plan.now && { it_says_now: { name: plan.now.name, ...Object.fromEntries(Object.entries(plan.before).filter(([k]) => k !== "active")) } }),
        ...(plan.turningOff && {
          // The words of turning one off on their page (web subs/SubPage.tsx askTurnOff).
          note: t("They leave the list, stop getting reminders and can't sign in. Their paperwork stays, and you can turn them back on any time."),
          ...(plan.open.length > 0 && {
            still_open: { ...(has("offered").length && { offers_waiting: has("offered").length }), ...(has("accepted").length && { agreed_jobs: has("accepted").length }), ...(has("done").length && { owed: formatter(t.locale, { currency }).moneyCents(total(has("done"), (p) => p.total)) }) },
          }),
        }),
        ...(plan.reminders && { note: t(REMINDED_AGAIN) }),
        as_shown: [{ version: plan.version }],
      };
    },
    run: async (ctx, a) => {
      const plan = await planSub(ctx, a);
      stillSo(a.as_shown, plan.version);
      const page = (id: string) => `${ctx.origin}/subs/${id}`;
      if (!plan.now) {
        const made = await one(ctx.db.from("subcontractors").insert({ ...plan.patch, name: a.name!, company_id: ctx.companyId }).select("id").single(), "That sub");
        return { added: true, sub_id: made.id, page: page(made.id), note: "The person can ask for their paperwork, give them a sign-in and set their rates on that page." };
      }
      await changed(ctx.db.from("subcontractors").update(plan.patch).eq("company_id", ctx.companyId).eq("id", plan.now.id).select("id"), "That sub");
      return { saved: true, sub_id: plan.now.id, changed: Object.keys(plan.patch), ...(plan.reminders && { note: REMINDED_AGAIN }), page: page(plan.now.id) };
    },
  }),

  offer_to_sub: tool({
    description:
      "Offer a job, or some of its visits, to a sub for a price; change an offer that's waiting, or the price they agreed; or withdraw an offer. They hear at once, in Crewtavo and by email or text, and accept or decline there. Changing one that's waiting withdraws it first, so they hear twice. A new price for agreed work leaves the old one standing until they accept. The client isn't told. It doesn't agree a price for them, mark work done or call a job off: those are on the job's page, under Sub and crew pay.",
    input: offerInput,
    area: "pay",
    offeredTo: OFFICE,
    beta: true,
    pin: async (ctx, a) => {
      const p = await planOffer(ctx, a);
      const t = translator(ctx.locale);
      const money = (n: number | string) => formatter(t.locale, { currency: p.currency }).moneyCents(Number(n));
      // Said by name here too, with who picks it up.
      const place = { goes_to: [p.sub.name, p.sub.contact_name].filter(Boolean).join(" · "), client: p.job.client?.display_name, address: p.job.property ?? undefined };
      const version = { as_shown: [{ version: p.version }] };
      const agreed = p.reprice ? moneyShort(p.live!.status === "accepted" ? p.live!.total : agreedBefore(p.live!), p.currency) : null;
      if (p.withdraw) {
        return { ...place, offered: money(p.live!.total), answer_by: undefined, price: undefined, lines: undefined, visit_ids: undefined, note: agreed ? t("They're told it's withdrawn. The price they agreed ({price}) stays.", { price: agreed }) : t("They're told it's withdrawn."), ...version };
      }
      const notes = [
        ...(p.live?.status === "offered" ? [t("The offer that's waiting is withdrawn first, and they're told that too.")] : []),
        // The words of Change price on the job's page.
        ...(agreed ? [t("{name} will be asked to accept the new price. If they say no or don't answer in time, the price they agreed ({price}) stays, and they stay on the job.", { name: p.sub.name, price: agreed })] : []),
        ...(p.visits.length ? [] : [t("It covers no visits, so they won't be put on the job when they accept it.")]),
      ];
      return {
        ...place,
        ...(p.reprice ? { visits: p.visits.map((v) => [v.title, v.scheduled_on].filter(Boolean).join(" · ")) } : { visit_ids: p.visits.map((v) => v.id) }),
        ...(!p.given && { work: p.lines.map((l) => lineWords(l, money)) }),
        ...(p.check.length > 0 && { check: p.check }),
        total: money(p.price),
        answer_by: p.answerBy,
        ...(p.earlier && { earlier_offer: { total: money(p.earlier.total), sent: p.earlier.offered_at && localDate(new Date(p.earlier.offered_at), ctx.timezone), status: jobPayStatusLabel(ranOut(p.earlier) ? "expired" : p.earlier.status, t) } }),
        ...(p.insurance.length > 0 && { insurance: p.insurance.map((i) => insuranceWarningText(i, "office", p.country, t)) }),
        ...(notes.length > 0 && { note: notes }),
        message: offerWords(ctx, p),
        // The words of Send the offer on the job's page (web subs/offers.ts reachWords).
        how_they_hear: p.sms
          ? t("They get it in Crewtavo, and by email or text as their notification settings allow. They accept or decline it in one tap.")
          : t("They get it in Crewtavo, and by email as their notification settings allow. They accept or decline it in one tap."),
        ...version,
      };
    },
    run: async (ctx, a) => {
      const p = await planOffer(ctx, a);
      stillSo(a.as_shown, p.version);
      const about = { sub: p.sub.name, job: jobName(p.job) };
      if (p.withdraw) {
        await withdrawOffer(scopeOf(ctx), p.live!.id);
        return { withdrawn: true, ...about, ...(p.reprice && { agreed_price_stays: agreedBefore(p.live!) }), note: "They've been told." };
      }
      await offerLimit(ctx.env, ctx.userId);
      const pay_id = await sendPlanned(ctx, p);
      return {
        sent: true, ...about, pay_id, total: p.price, answer_by: p.answerBy, visits: p.visits.length,
        ...(p.insurance.length > 0 && { insurance: p.insurance.map((i) => insuranceWarningText(i, "office", p.country)) }),
        note: "They've been told, and the office hears when they answer.",
      };
    },
  }),

  mark_sub_paid: tool({
    description:
      "Record that a sub was paid for finished work, by check, cash, bank transfer or another way, with the date and reference; or take that mark back (take_back). It only records it: no money moves. The sub hears it's paid if they have a sign-in. Pay for the team is mark_paid.",
    input: paidInput,
    area: "pay",
    offeredTo: OFFICE,
    beta: true,
    pin: async (ctx, a) => {
      // Worked out from what was asked, never from pay the call itself says was shown.
      const plan = await planPaid(ctx, { ...a, pays: undefined });
      const t = translator(ctx.locale);
      const { currency } = await business(ctx);
      const money = (n: number | string | null) => formatter(t.locale, { currency }).moneyCents(Number(n));
      const told = a.take_back ? new Set<string>() : await withSignIn(ctx, plan.pays.map((p) => p.subcontractor_id!));
      const names = [...new Set(plan.pays.flatMap((p) => (p.sub?.active && told.has(p.subcontractor_id!) ? [p.sub.name] : [])))];
      return {
        // Each is named in `pays`, with its amount.
        sub_id: undefined,
        pay_ids: undefined,
        pays: plan.pays.map((p) => ({ sub: p.sub?.name, job: jobName(p.job), amount: money(a.take_back ? p.paid_amount : (a.amount ?? p.total)), ...(a.amount !== undefined && !a.take_back && { agreed: money(p.total) }), ...(p.earned_on && { work_done: p.earned_on }), version: versionOfPay(p) })),
        total: money(plan.total),
        ...(a.take_back ? { method: undefined, paid_on: undefined, reference: undefined, amount: undefined } : { paid_on: plan.paid_on }),
        note: [t("This only records it. No money moves."), ...(names.length ? [t("{names} will be told it's paid.", { names: andList(names, t) })] : [])],
      };
    },
    run: async (ctx, a) => {
      const plan = await planPaid(ctx, a);
      const s = scopeOf(ctx);
      const ids = plan.pays.map((p) => p.id);
      const list = plan.pays.map((p) => ({ pay_id: p.id, sub: p.sub?.name, job: jobName(p.job), amount: a.take_back ? Number(p.paid_amount) : (a.amount ?? Number(p.total)) }));
      if (a.take_back) {
        await unmarkPayPaid(s, ids);
        return { marks_taken_back: list, owed_again: total(plan.pays, (p) => p.total) };
      }
      await markPayPaid(s, { ids, method: a.method!, paid_on: plan.paid_on, reference: a.reference, amount: a.amount });
      return { marked_paid: list, total: plan.total, paid_on: plan.paid_on, note: "Recorded only: no money moved." };
    },
  }),
} satisfies Record<string, AnyTool>;
