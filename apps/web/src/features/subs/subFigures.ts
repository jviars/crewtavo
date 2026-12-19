/**
 * The Subcontractors pages' figures and words (Subs-List.dc.html, Sub-Page.dc.html): each sub's
 * tile, their paperwork as dots with the problem in words, what's owed grouped by sub, what was paid
 * this year by sub and by month, the offers waiting and how many were taken, the average job, and
 * the reminder line. Days are the company's (todayIn, dateIn). No React or Supabase here, so it's
 * tested on its own (test/subFigures.test.ts). Office screens: plain English, no t().
 */
import { isChangeOffer } from "@crewtavo/core/subOffers";
import { currencySymbol, dateIn, dateLocale } from "@/lib/format";
import { ranOut } from "./offers";
import type { PaperworkRow } from "./paperwork";
import { msg, t } from "@/lib/i18n";

// ---------------------------------------------------------------------------------------------
// Names and tiles
// ---------------------------------------------------------------------------------------------

/** A business's legal ending, left off where the name is short: "LLC", "Inc.", "Co.", "Corp". */
const LEGAL = /[\s,]+(l\.?l\.?c\.?|inc\.?|incorporated|co\.?|corp\.?|corporation|ltd\.?|l\.?l\.?p\.?|pllc|lp)$/i;

/** "Precision Striping LLC" → "Precision Striping". */
export const shortName = (name: string) => name.trim().replace(LEGAL, "").trim() || name.trim();

/** "Precision Striping LLC" → "PS", "Acme" → "AC", "Valley Drain & Grate" → "VD". */
export function initials(name: string): string {
  const words = shortName(name).split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (!words.length) return "?";
  if (words.length === 1) return words[0]!.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 2).toUpperCase();
  return (words[0]![0]! + words[1]![0]!).toUpperCase();
}

/** "Precision and Summit": the first word of each, which is how the office says them. */
function firstWord(name: string): string {
  const words = shortName(name).split(/\s+/);
  return words[0] && words[0].length > 3 && !/^the$/i.test(words[0]) ? words[0] : words.slice(0, 2).join(" ");
}

/** One name in full, two by their first words, more as "A, B and 3 more". */
export function names(list: readonly string[]): string {
  const unique = [...new Set(list)];
  if (unique.length === 1) return shortName(unique[0]!);
  const short = unique.map(firstWord);
  if (short.length === 2) return t("{first} and {second}", { first: short[0]!, second: short[1]! });
  return t("{first} and {count} more", { first: short.slice(0, 2).join(", "), count: short.length - 2 });
}

/** Muted tile colors that carry white letters in either theme. */
export const TILE_COLORS = ["#a0602a", "#57546f", "#5a7790", "#3f6f6a", "#7a6a2e", "#4a7a32", "#55617a", "#8a4b5c"] as const;

/** The same color for the same sub every time. */
export function tileColor(key: string): string {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TILE_COLORS[h % TILE_COLORS.length]!;
}

// ---------------------------------------------------------------------------------------------
// Days
// ---------------------------------------------------------------------------------------------

const MONTHS_SHORT = Array.from({ length: 12 }, (_, m) => new Date(Date.UTC(2026, m, 15)).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }));

/** "Jan" … "Dec", for a chart's months. */
export const monthLabel = (m: number) => new Date(Date.UTC(2026, m, 15)).toLocaleDateString(dateLocale(), { month: "short", timeZone: "UTC" }) || MONTHS_SHORT[m]!;
/** "July", for a sentence. */
export const monthName = (m: number) => new Date(Date.UTC(2026, m, 15)).toLocaleDateString(dateLocale(), { month: "long", timeZone: "UTC" });

/** "Dec 2", or "Dec 2, 2025" in another year than `today`'s. */
export function dayWords(day: string, today: string): string {
  const d = new Date(`${day.slice(0, 10)}T12:00:00Z`);
  return d.toLocaleDateString(dateLocale(), { month: "short", day: "numeric", year: day.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric", timeZone: "UTC" });
}

/** "Apr 2023": the month a sub was added, the company's. */
export const monthYear = (at: string, timeZone: string) =>
  new Date(`${dateIn(at, timeZone)}T12:00:00Z`).toLocaleDateString(dateLocale(), { month: "short", year: "numeric", timeZone: "UTC" });

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

/** When an answer is due, near days by name: "today", "tomorrow", "Monday", else "Dec 20". */
export function answerDay(respondBy: string, timeZone: string, today: string): string {
  const day = dateIn(respondBy, timeZone);
  const ahead = daysBetween(today, day);
  if (ahead === 0) return "today";
  if (ahead === 1) return "tomorrow";
  if (ahead > 1 && ahead < 7) return new Date(`${day}T12:00:00Z`).toLocaleDateString(dateLocale(), { weekday: "long", timeZone: "UTC" });
  return dayWords(day, today);
}

// ---------------------------------------------------------------------------------------------
// Paperwork: a dot for each paper, and the problem in words
// ---------------------------------------------------------------------------------------------

/** A paper's dot: fine, running out within 30 days, missing or run out, or sent in and not checked yet. */
export type PaperTone = "ok" | "soon" | "bad" | "check";

/** The dot's words in the list's narrow column. */
export const PAPER_SHORT: Record<string, string> = { w9: "W-9", liability: msg("Liability", "paperwork"), workers_comp: msg("Comp", "paperwork") };
/** The paper's name on the sub's page. */
export const PAPER_LONG: Record<string, string> = { w9: "W-9", liability: msg("Liability insurance"), workers_comp: msg("Workers’ comp") };

/** The same order paperworkChip() reads them in: missing, sent and waiting, run out, not checked, running out, fine. */
export function paperTone(r: Pick<PaperworkRow, "state" | "verified" | "waiting">): PaperTone {
  if (r.state === "missing" || !r.state) return "bad";
  if (r.waiting) return "check";
  if (r.state === "expired") return "bad";
  if (r.verified === false) return "check";
  if (r.state === "expiring") return "soon";
  return "ok";
}

const RANK: Record<PaperTone, number> = { bad: 0, check: 1, soon: 2, ok: 3 };

/** "Comp runs out Dec 31, in 19 days", "Liability ran out Dec 2", "No W-9: get it before you pay them". */
export function paperProblem(r: Pick<PaperworkRow, "requirement" | "state" | "verified" | "waiting" | "expires_on" | "days_left">, today: string): string | null {
  const tone = paperTone(r);
  const name = t(PAPER_SHORT[r.requirement ?? ""] ?? msg("Paperwork"));
  switch (tone) {
    case "ok":
      return null;
    case "bad":
      if (r.state === "expired") return r.expires_on ? t("{name} ran out {when}", { name, when: dayWords(r.expires_on, today) }) : t("{name} ran out", { name });
      return r.requirement === "w9" ? t("No W-9: get it before you pay them") : r.requirement === "liability" ? t("No liability insurance on file") : t("No workers’ comp on file");
    case "check":
      if (!r.waiting) return t("{name} not checked yet", { name });
      return r.requirement === "liability"
        ? t("New liability sent in: check it")
        : r.requirement === "workers_comp"
          ? t("New comp sent in: check it")
          : t("New {name} sent in: check it", { name });
    case "soon": {
      const days = r.days_left ?? 0;
      if (days <= 0) return t("{name} runs out today", { name });
      if (days === 1) return t("{name} runs out tomorrow", { name });
      return r.expires_on
        ? t("{name} runs out {when}, in {days} days", { name, when: dayWords(r.expires_on, today), days })
        : t("{name} runs out in {days} days", { name, days });
    }
  }
}

/** A document's own dot, from its dates alone: for a sub who's turned off (no status kept) and papers beyond the three. */
export function docTone(d: { expires_on: string | null; verified_at: string | null }, today: string): PaperTone {
  if (d.expires_on && d.expires_on < today) return "bad";
  if (!d.verified_at) return "check";
  return d.expires_on && daysBetween(today, d.expires_on) <= 30 ? "soon" : "ok";
}

/**
 * The day the next reminder about a certificate goes out, by the rule the hourly upkeep keeps
 * (core paperworkAlert): 30 days before it ends, 7 days before, and the day it ends. Null once it
 * has ended, or with no end date.
 */
export function nextReminder(expiresOn: string | null, today: string): string | null {
  if (!expiresOn) return null;
  const left = daysBetween(today, expiresOn);
  if (left <= 0) return null;
  const at = (days: number) => new Date(Date.parse(`${expiresOn}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
  return left > 30 ? at(30) : left > 7 ? at(7) : expiresOn;
}

/** A sub's worst paper first, in words, and how many other papers need something; null when all are fine. */
export function paperworkProblem(rows: ReadonlyArray<Pick<PaperworkRow, "requirement" | "state" | "verified" | "waiting" | "expires_on" | "days_left">>, today: string): { tone: Exclude<PaperTone, "ok">; text: string; more: number } | null {
  const problems = rows
    .map((r, i) => ({ r, i, tone: paperTone(r) }))
    .filter((p) => p.tone !== "ok")
    .sort((a, b) => RANK[a.tone] - RANK[b.tone] || a.i - b.i);
  const worst = problems[0];
  if (!worst) return null;
  return { tone: worst.tone as Exclude<PaperTone, "ok">, text: paperProblem(worst.r, today)!, more: problems.length - 1 };
}

/** The worst tone among a sub's papers. */
export const worstTone = (rows: ReadonlyArray<Pick<PaperworkRow, "state" | "verified" | "waiting">>): PaperTone =>
  rows.map(paperTone).sort((a, b) => RANK[a] - RANK[b])[0] ?? "ok";

/** Paperwork to chase: how many subs have a paper missing or run out, sent in to check, or running out. */
export function chaseCounts(subs: ReadonlyArray<ReadonlyArray<Pick<PaperworkRow, "state" | "verified" | "waiting">>>) {
  const counts = { bad: 0, check: 0, soon: 0 };
  for (const rows of subs) {
    const tone = worstTone(rows);
    if (tone !== "ok") counts[tone]++;
  }
  return counts;
}

/** "2 missing or ran out, 2 run out within 30 days", "1 sent in to check", "everything’s on file". */
export function chaseNote(c: { bad: number; check: number; soon: number }): string {
  const parts = [
    c.bad && t.plural(c.bad, { one: "{count} missing or ran out", other: "{count} missing or ran out" }),
    c.check && t.plural(c.check, { one: "{count} sent in to check", other: "{count} sent in to check" }),
    c.soon && t.plural(c.soon, { one: "{count} runs out within 30 days", other: "{count} run out within 30 days" }),
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : t("everything’s on file");
}

// ---------------------------------------------------------------------------------------------
// Pay: what's owed, what was paid and when
// ---------------------------------------------------------------------------------------------

export interface PayFigure {
  id: string;
  subcontractor_id: string | null;
  status: string;
  total: number | string;
  earned_on: string | null;
  paid_at: string | null;
  paid_amount: number | string | null;
}

const cents = (n: number | string | null | undefined) => Math.round(Number(n ?? 0) * 100);
const dollars = (c: number) => c / 100;

/** Paid in `year` by the day it was paid, the company's. */
export const paidIn = <T extends Pick<PayFigure, "status" | "paid_at">>(rows: readonly T[], year: number, timeZone: string): T[] =>
  rows.filter((r) => r.status === "paid" && r.paid_at && dateIn(r.paid_at, timeZone).startsWith(`${year}-`));

export interface MonthFigure { amount: number; jobs: number }

/** What was paid in `year`, all told, by sub (with the last day paid) and by month. */
export function paidThisYear(rows: readonly PayFigure[], year: number, timeZone: string) {
  const paid = paidIn(rows, year, timeZone);
  const months = Array.from({ length: 12 }, () => ({ c: 0, jobs: 0 }));
  const bySub = new Map<string, { c: number; jobs: number; last: string }>();
  let total = 0;
  for (const r of paid) {
    const day = dateIn(r.paid_at!, timeZone);
    const c = cents(r.paid_amount);
    total += c;
    const m = months[Number(day.slice(5, 7)) - 1]!;
    m.c += c;
    m.jobs++;
    if (!r.subcontractor_id) continue;
    const s = bySub.get(r.subcontractor_id) ?? { c: 0, jobs: 0, last: day };
    s.c += c;
    s.jobs++;
    if (day > s.last) s.last = day;
    bySub.set(r.subcontractor_id, s);
  }
  return {
    amount: dollars(total),
    jobs: paid.length,
    months: months.map((m): MonthFigure => ({ amount: dollars(m.c), jobs: m.jobs })),
    bySub: new Map([...bySub].map(([id, s]) => [id, { amount: dollars(s.c), jobs: s.jobs, last: s.last }])),
  };
}

export interface OwedGroup<T> {
  subId: string;
  name: string;
  /** Oldest first. */
  pays: T[];
  total: number;
  /** The day the oldest of it was done. */
  since: string | null;
}

/** What's done and not paid, one group a sub, the most owed first. */
export function owedBySub<T extends Pick<PayFigure, "subcontractor_id" | "status" | "total" | "earned_on"> & { sub?: { name: string } | null }>(rows: readonly T[]): OwedGroup<T>[] {
  const groups = new Map<string, OwedGroup<T>>();
  for (const r of rows) {
    if (r.status !== "done" || !r.subcontractor_id) continue;
    const g = groups.get(r.subcontractor_id) ?? { subId: r.subcontractor_id, name: r.sub?.name ?? "Sub", pays: [], total: 0, since: null };
    g.pays.push(r);
    groups.set(r.subcontractor_id, g);
  }
  return [...groups.values()]
    .map((g) => {
      const pays = [...g.pays].sort((a, b) => (a.earned_on ?? "").localeCompare(b.earned_on ?? ""));
      return { ...g, pays, total: dollars(pays.reduce((s, p) => s + cents(p.total), 0)), since: pays.find((p) => p.earned_on)?.earned_on ?? null };
    })
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

/** The average paid job in `year` and the year before, by the day paid; null for a year with none. */
export function averageJob(rows: readonly PayFigure[], year: number, timeZone: string): { now: number | null; before: number | null } {
  const avg = (list: readonly PayFigure[]) => (list.length ? Math.round(list.reduce((s, r) => s + cents(r.paid_amount), 0) / list.length) / 100 : null);
  return { now: avg(paidIn(rows, year, timeZone)), before: avg(paidIn(rows, year - 1, timeZone)) };
}

// ---------------------------------------------------------------------------------------------
// Offers
// ---------------------------------------------------------------------------------------------

export interface OfferFigure {
  status: string;
  offered_at?: string | null;
  answered_at?: string | null;
  respond_by?: string | null;
  offer_outcome?: string | null;
  accepted_snapshot?: unknown;
}

/**
 * The job offers a sub answered among those sent in `year` (the company's): taken (they have the work,
 * or had it before it was cancelled), turned down, or not answered in time. Withdrawn ones and those
 * still waiting aren't counted.
 */
export function offersTaken(rows: readonly OfferFigure[], year: number, timeZone: string) {
  const sent = rows.filter((r) => r.offered_at && dateIn(r.offered_at, timeZone).startsWith(`${year}-`));
  const taken = sent.filter((r) => ["accepted", "done", "paid"].includes(r.status) || (r.status === "cancelled" && r.offer_outcome === "accepted")).length;
  const declined = sent.filter((r) => r.status === "declined");
  const expired = sent.filter((r) => r.status === "expired").length;
  const months = [...new Set(declined.map((r) => Number(dateIn(r.answered_at ?? r.offered_at!, timeZone).slice(5, 7)) - 1))];
  return { taken, answered: taken + declined.length + expired, declined: declined.length, expired, declinedIn: months.length === 1 ? months[0]! : null };
}

/** Under "Offers taken": "turned down 2 in July", "turned down 1, 1 not answered", "took every one". */
export function offersTakenNote(o: ReturnType<typeof offersTaken>): string {
  const parts = [
    o.declined && (o.declinedIn != null
      ? t("turned down {count} in {month}", { count: o.declined, month: monthName(o.declinedIn) })
      : t("turned down {count}", { count: o.declined })),
    o.expired && t("{count} not answered", { count: o.expired }),
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : o.answered === 1 ? t("took it") : t("took every one");
}

/** Offers still waiting for an answer: not run out yet. */
export const waiting = <T extends OfferFigure>(rows: readonly T[], now: Date = new Date()): T[] => rows.filter((r) => r.status === "offered" && !ranOut(r, now));

/** "Precision and Summit, answer by Monday", "Summit Hauling, no deadline". */
export function waitingNote(rows: ReadonlyArray<OfferFigure & { sub?: { name: string } | null }>, timeZone: string, today: string): string {
  if (!rows.length) return t("none out now");
  const who = names(rows.map((r) => r.sub?.name ?? "A sub"));
  const due = rows.filter((r) => r.respond_by).map((r) => r.respond_by!).sort();
  if (!due.length) return t("{who}, no deadline", { who });
  const days = new Set(due.map((d) => dateIn(d, timeZone)));
  const first = answerDay(due[0]!, timeZone, today);
  return `${who}, ${days.size === 1 && due.length === rows.length ? t("answer by") : t("first answer by")} ${first}`;
}

// ---------------------------------------------------------------------------------------------
// A sub's jobs
// ---------------------------------------------------------------------------------------------

/** The pill in a sub's list of jobs. Tones: wait (grey), am (amber), ok (green), info (blue), off (quiet). */
export function jobPill(p: OfferFigure, now: Date = new Date()): { label: string; tone: "wait" | "am" | "ok" | "info" | "off" } {
  // A new price they didn't answer in time leaves the one they agreed (offers.ts offerChip).
  if (isChangeOffer(p)) return ranOut(p, now) ? { label: t("Agreed"), tone: "info" } : { label: t("New price waiting"), tone: "wait" };
  if (p.status === "offered") return ranOut(p, now) ? { label: t("No answer"), tone: "off" } : { label: t("Offered"), tone: "wait" };
  switch (p.status) {
    case "draft":
      return { label: t("Draft"), tone: "off" };
    case "accepted":
      return { label: t("Agreed"), tone: "info" };
    case "done":
      return { label: t("Work done"), tone: "am" };
    case "paid":
      return { label: t("Paid"), tone: "ok" };
    case "declined":
      return { label: t("Turned down"), tone: "off" };
    case "expired":
      return { label: t("No answer"), tone: "off" };
    case "withdrawn":
      return { label: t("Withdrawn"), tone: "off" };
    default:
      return { label: t("Cancelled"), tone: "off" };
  }
}

/** The day a job's pay is listed by: when the work was done, else when it was offered or started. */
export const jobDay = (p: { earned_on: string | null; offered_at?: string | null; created_at: string }, timeZone: string) => p.earned_on ?? dateIn(p.offered_at ?? p.created_at, timeZone);

/** This year's, or still open (not agreed, agreed or done): what "Jobs this year" lists. */
export const thisYears = (p: { status: string; earned_on: string | null; offered_at?: string | null; created_at: string; paid_at: string | null }, year: number, timeZone: string) =>
  ["draft", "offered", "accepted", "done"].includes(p.status) || jobDay(p, timeZone).startsWith(`${year}-`) || Boolean(p.paid_at && dateIn(p.paid_at, timeZone).startsWith(`${year}-`));

// ---------------------------------------------------------------------------------------------
// Money in a chart, and the reminder line
// ---------------------------------------------------------------------------------------------

/** Above a bar: "$18K", "$7.7K", "$980", "$1.2M". */
export function barMoney(n: number, symbol = currencySymbol()): string {
  const a = Math.abs(n);
  const trim = (s: string) => s.replace(/\.0$/, "");
  if (a >= 1_000_000) return `${symbol}${trim((n / 1_000_000).toFixed(1))}M`;
  if (a >= 10_000) return `${symbol}${Math.round(n / 1000)}K`;
  if (a >= 1000) return `${symbol}${trim((n / 1000).toFixed(1))}K`;
  return `${symbol}${Math.round(n)}`;
}

/**
 * The quiet line at the foot of the list, from the real setting (companies.settings.subs.remind_subs)
 * and how this Crewtavo can reach them (an email or a text, as it's set up).
 */
export function reminderLine(on: boolean, reach: { email: boolean; sms: boolean }): string {
  if (!on) return t("Subs don’t get reminders when their insurance is about to run out. You still do");
  if (!reach.email && !reach.sms) return t("Reminders to subs are on, but email and texting aren’t set up here yet, so none go out. You still get yours");
  if (reach.email && reach.sms) return t("Subs get an email or text 30 days and 7 days before their insurance runs out, and the day it does");
  if (reach.sms) return t("Subs get a text 30 days and 7 days before their insurance runs out, and the day it does");
  return t("Subs get an email 30 days and 7 days before their insurance runs out, and the day it does");
}
