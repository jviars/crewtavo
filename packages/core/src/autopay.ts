/**
 * Autopay (docs/autopay-plan.md): a client saves a card or bank account once, agrees to be charged,
 * and each finished visit (or a one-off job's finished work) is billed and charged to it on the
 * server, after the company's wait. The rules live in Postgres
 * (supabase/migrations/20261101000100_autopay.sql); these are their words and their defaults, so
 * the screens, the emails and the database say the same thing: the company's settings with the
 * starter terms filled in, a saved card's name ("Visa ending 4242"), when a charge goes, and the
 * one rule for tips.
 */
import { msg, translator, type Translate } from "./i18n";
import { moneyPrefix } from "./money";
import { dateTag } from "./regional";
import { localDate, localTime, addDays } from "./time";

export type AutopayTiming = "now" | "end_of_day" | "days";

/** settings.autopay, as autopay_set_settings writes it (every key, always). */
export interface AutopaySettings {
  enabled: boolean;
  /** The words clients agree to. The timing sentence and the bank account paragraph are shown (and stored with the agreement) after them. */
  terms: string;
  /** Changes when the terms, timing, days or limit change: the client agrees to when they're charged, and to the most taken from a bank account, as well as the words. */
  terms_version: string;
  timing: AutopayTiming;
  /** 1 to 14 with timing "days", else null. */
  days: number | null;
  /** Dollars; a card's charge over it waits for the office's OK, and a bank account's is never made (its invoice goes to the client to pay). Null is no limit. */
  max_amount: number | null;
  /** Email a receipt after each automatic charge. */
  receipts: boolean;
  /** New recurring per-visit jobs of a client on autopay start with it on, and a client who agrees has theirs switched on. */
  jobs_default: boolean;
  /** Every client needs a card on file: a quote asks for one when it's signed, and the client's page and the office say so. */
  card_required: boolean;
  changed_at: string | null;
  changed_by: string | null;
}

/** The longest terms autopay_set_settings takes. */
export const AUTOPAY_TERMS_MAX = 4000;
/** The most days after a visit a charge can wait. Mirrors autopay_set_settings and private.autopay_due(). */
export const AUTOPAY_DAYS_MAX = 14;
/** The highest "most to charge without asking", in dollars. Mirrors autopay_set_settings. */
export const AUTOPAY_MAX_AMOUNT = 1_000_000;
/** The cap a company starts with, in dollars. */
export const AUTOPAY_DEFAULT_MAX = 500;

/** The choices for when to charge, as Settings → Payments lists them. */
export const AUTOPAY_TIMINGS: Array<{ value: AutopayTiming; label: string }> = [
  { value: "now", label: msg("Right away") },
  { value: "end_of_day", label: msg("At the end of the day") },
  { value: "days", label: msg("Days after") },
];

/**
 * The jobs autopay charges (autopay_job_guard holds to the same): recurring jobs billed per visit,
 * monthly plans (recurring, a fixed price, invoiced monthly: pricing and schedule from
 * core/jobBilling), and one-off jobs billed when the work is done.
 */
export const autopayAllowed = (kind: string | null | undefined, billingMode: string | null | undefined, pricing?: string | null, schedule?: string | null) =>
  (kind === "recurring" && billingMode === "per_visit") || (kind === "recurring" && pricing === "fixed" && schedule === "monthly") || (kind === "one_off" && billingMode === "on_completion");

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

const TURN_OFF = "Turn it off anytime from your client page or by calling us.";
/** The office can charge the card for any invoice too (Charge card), so every trade's terms say so. */
const OTHER_INVOICES = "and for other invoices we send you";
/** A monthly plan is charged once a month, not after each visit, so the terms that sell plans say so. */
const MONTHLY = "or once a month for a monthly plan";

/**
 * The starter terms for each trade (private.autopay_starter_terms has the same words). They say
 * "the card or bank account": a client can save either where the business takes both. Paving and
 * roofing charge for big jobs, so theirs talk about the agreed amount; lawn care, cleaning, pool
 * service and pest control sell plans billed by the visit or by the month, so theirs talk about
 * each visit and a monthly plan, as the general words do.
 */
const STARTER_TERMS: Record<string, string> = {
  lawn_exterior: `We charge the card or bank account on file after each visit is done, ${MONTHLY}, ${OTHER_INVOICES}. You'll get a receipt each time. ${TURN_OFF}`,
  cleaning: `We charge the card or bank account on file after each cleaning, ${MONTHLY}, ${OTHER_INVOICES}. You'll get a receipt each time. ${TURN_OFF}`,
  pool_service: `We charge the card or bank account on file after each pool service visit, ${MONTHLY}, ${OTHER_INVOICES}. You'll get a receipt each time. ${TURN_OFF}`,
  pest_control: `We charge the card or bank account on file after each treatment, ${MONTHLY}, ${OTHER_INVOICES}. You'll get a receipt each time. ${TURN_OFF}`,
  general: `We charge the card or bank account on file when each visit or job is done, ${MONTHLY}, ${OTHER_INVOICES}. You'll get a receipt each time. ${TURN_OFF}`,
  paving: `We charge the card or bank account on file when the work on your job is done, ${OTHER_INVOICES}. Charges over the amount we agreed wait until we've talked with you. You'll get a receipt each time. ${TURN_OFF}`,
  roofing_exteriors: `We charge the card or bank account on file when the work on your job is done, ${OTHER_INVOICES}. Charges over the amount we agreed wait until we've talked with you. You'll get a receipt each time. ${TURN_OFF}`,
};

/** The trades whose new recurring jobs start on autopay unless Settings → Payments says otherwise. */
const PLAN_TRADES = new Set(["lawn_exterior", "cleaning", "pool_service", "pest_control"]);

/** The starter terms for a trade (docs/autopay-plan.md). A trade we don't know gets the general one. */
export function starterAutopayTerms(trade?: string | null): string {
  return (trade && STARTER_TERMS[trade]) || STARTER_TERMS.general!;
}

/**
 * Whether the words a client agrees to cover a monthly plan's charge (private.autopay_covers_monthly):
 * they mention a monthly plan. A plan's month is charged without the office's OK only then.
 */
export const autopayCoversMonthly = (terms: string | null | undefined) => /monthly plan/i.test(terms ?? "");

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * Days after a visit, read as private.autopay_due() reads them: a number, rounded and kept within
 * 1 to 14, else 1. So a page never says "0 days after" when the database charges after one.
 */
function daysOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return Math.min(AUTOPAY_DAYS_MAX, Math.max(1, Math.round(value)));
}

/**
 * settings.autopay with the defaults filled in (never throws). Takes the company's whole settings
 * (companies.settings); a company that never turned autopay on gets its trade's starter terms, the
 * end of the day, a $500 cap and receipts, with autopay off.
 */
export function autopaySettings(settings: unknown, trade?: string | null): AutopaySettings {
  const a = isObject(settings) && isObject(settings.autopay) ? settings.autopay : {};
  const timing: AutopayTiming = a.timing === "now" || a.timing === "days" || a.timing === "end_of_day" ? a.timing : "end_of_day";
  const terms = typeof a.terms === "string" && a.terms.trim() ? a.terms.slice(0, AUTOPAY_TERMS_MAX) : starterAutopayTerms(trade);
  const cap = a.max_amount;
  return {
    enabled: a.enabled === true,
    terms,
    // -3: the bank account paragraph says an invoice over the limit is sent to the client to pay.
    terms_version: typeof a.terms_version === "string" && a.terms_version ? a.terms_version : `starter-${trade || "general"}-3`,
    timing,
    days: timing === "days" ? daysOf(a.days) : null,
    // Null is "no limit" only when it was saved that way; a missing or broken cap is the starter one.
    max_amount: "max_amount" in a && cap === null ? null
      : typeof cap === "number" && Number.isFinite(cap) && cap > 0 && cap <= AUTOPAY_MAX_AMOUNT ? cap : AUTOPAY_DEFAULT_MAX,
    receipts: typeof a.receipts === "boolean" ? a.receipts : true,
    jobs_default: typeof a.jobs_default === "boolean" ? a.jobs_default : PLAN_TRADES.has(trade ?? ""),
    card_required: a.card_required === true,
    changed_at: typeof a.changed_at === "string" ? a.changed_at : null,
    changed_by: typeof a.changed_by === "string" ? a.changed_by : null,
  };
}

/**
 * The one rule for tips: the company has them on (settings.hub_tips, Settings → Company), and the
 * invoice wasn't made in Stripe. The Pay screen, the receipt, the tip on a saved card and the
 * server's checks all ask this.
 */
export const tipsAllowed = (hubTips: unknown, imported: boolean) => hubTips === true && !imported;

/**
 * Said by the tips switch. A tip is paid to the business's Stripe account with the invoice and
 * shows only as a total on Finance, so passing it on is the business's to do: "An employer may not
 * keep tips received by its employees for any purposes" (29 U.S.C. 203(m)(2)(B)).
 */
export const TIPS_LAW_NOTE =
  msg("Tips belong to the crew: under federal law an employer may not keep tips its employees receive. They reach your Stripe account with the invoice's payment and show as a total on Finance, so pay them out to the people who did the work.");

// ---------------------------------------------------------------------------------------------
// Saved cards and bank accounts
// ---------------------------------------------------------------------------------------------

/** Card brands Postgres's initcap would spell differently from how people write them. */
const BRANDS: Record<string, string> = { amex: "American Express", mastercard: "Mastercard" };

/** Postgres's initcap(): the first letter of each run of letters and digits upper case, the rest lower. */
function initcap(value: string): string {
  return value.toLowerCase().replace(/(^|[^a-z0-9])([a-z])/g, (_, before: string, letter: string) => before + letter.toUpperCase());
}

/**
 * "Visa ending 4242", "Chase ending 6789", "Link". Same words as private.method_label in SQL. A
 * wallet (Apple Pay) saves the card underneath, so it reads as that card. `t` is the reader's language.
 */
export function methodLabel(m: { type: string; brand?: string | null; last4?: string | null; bank_name?: string | null; wallet?: string | null }, t: Translate = translator("en")): string {
  const named = (name: string) => (m.last4 ? t("{method} ending {last4}", { method: name, last4: m.last4 }) : name);
  if (m.type === "card") return named(m.brand ? BRANDS[m.brand.toLowerCase()] ?? initcap(m.brand) : t("Card"));
  if (m.type === "us_bank_account") return named(m.bank_name || t("Bank account"));
  if (m.type === "link") return t("Link", { context: "payment" });
  return named(initcap((m.type || "payment method").replace(/_/g, " ")));
}

/** "08/28", or null. */
export function methodExpiry(m: { exp_month?: number | null; exp_year?: number | null }): string | null {
  if (m.exp_month == null || m.exp_year == null) return null;
  return `${String(m.exp_month).padStart(2, "0")}/${String(m.exp_year).slice(-2)}`;
}

// ---------------------------------------------------------------------------------------------
// When a charge goes
// ---------------------------------------------------------------------------------------------

/**
 * "right after each visit" | "at the end of the day of each visit" | "2 days after each visit".
 * The same words as private.autopay_terms_shown's "We charge ..." sentence (tested on both sides).
 */
export function autopayTimingText(s: Pick<AutopaySettings, "timing" | "days">, t: Translate = translator("en")): string {
  if (s.timing === "now") return t("right after each visit");
  if (s.timing === "days") return t.plural(daysOf(s.days), { one: "{count} day after each visit", other: "{count} days after each visit" });
  return t("at the end of the day of each visit");
}

/** An amount as private.autopay_bank_text writes it: "$500.00", "$1,250.50", "£500.00" (core moneyPrefix). */
const dollars = (amount: number, currency?: string | null) =>
  `${moneyPrefix(currency)}${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** How the bank account paragraph starts, in every version of it. */
const BANK_PARAGRAPH = "If you pay from a bank account:";

/**
 * What a client paying from a bank account agrees to, shown and kept as the last paragraph of the
 * terms (the same words as private.autopay_bank_text, tested on both sides). The business's limit
 * (Most to charge without asking) is the most ever taken from a bank account: an invoice for more
 * isn't taken, by the automatic run or by the office's OK, and goes to the client to pay
 * (20261116000100_bank_charges_over_the_limit_go_to_the_client.sql). With no limit every charge is
 * taken, and the words say so. The limit is in the business's currency (companies.currency); US
 * dollars, as before there was one, when it isn't given.
 */
export function autopayBankText(s: Pick<AutopaySettings, "max_amount">, currency?: string | null): string {
  if (s.max_amount == null) return `${BANK_PARAGRAPH} each charge is for the invoice it pays, and is taken automatically whatever its amount.`;
  const cap = dollars(s.max_amount, currency);
  return `${BANK_PARAGRAPH} charges of ${cap} or less are taken automatically. An invoice for more than ${cap} is not taken from your bank account: we send it to you to pay.`;
}

/**
 * Whether a saved method is a bank account, by Stripe's type for it (private.autopay_is_bank): a US
 * bank account, or another country's bank debit (sepa_debit, acss_debit...). Cards and Link aren't.
 */
export const isBankAccount = (type: string | null | undefined) => type === "us_bank_account" || Boolean(type?.endsWith("_debit"));

/**
 * The limit named in the words a client agreed to (private.autopay_agreed_cap): the amount in the
 * bank account paragraph, as it's written now and as it was before ("more than $500.00"), after any
 * currency's symbol ("more than £500.00", "more than R 500.00"). Null when the words name none:
 * agreed with no limit set, or before the terms had the paragraph.
 */
export function autopayAgreedCap(terms: string | null | undefined): number | null {
  const at = (terms ?? "").lastIndexOf(BANK_PARAGRAPH);
  const found = at < 0 ? null : /more than (?:\$|£|€|R )([0-9][0-9,]*(?:\.[0-9]+)?)/.exec((terms ?? "").slice(at));
  const amount = found ? Number(found[1]!.replace(/,/g, "")) : NaN;
  return Number.isFinite(amount) ? amount : null;
}

/**
 * The most a bank account is charged (private.autopay_bank_limit): the business's limit now, or the
 * one in the words the client agreed to when that's lower. Null when neither names one.
 */
export function autopayBankLimit(cap: number | null, agreedTerms: string | null | undefined): number | null {
  const agreed = autopayAgreedCap(agreedTerms);
  if (cap == null) return agreed;
  return agreed == null ? cap : Math.min(cap, agreed);
}

/** Why a charge over a bank account's limit was closed, as the database writes it (private.autopay_bank_limit_reason). */
export const AUTOPAY_BANK_LIMIT_REASON = "Over the limit for a bank account. The client pays this one themselves";

/** Said to the client with such an invoice, in its email and on their page: why it's theirs to pay. */
export const AUTOPAY_YOURS_TO_PAY = msg("This invoice is above the amount you agreed to have taken automatically, so it's yours to pay.");

/** Everything a client agrees to, as the agreement keeps it (private.autopay_terms_shown): the terms, when charges go, and the bank account paragraph. */
export const autopayTermsShown = (s: Pick<AutopaySettings, "terms" | "timing" | "days" | "max_amount">, currency?: string | null): string =>
  `${s.terms.trim()}\n\nWe charge ${autopayTimingText(s)}.\n\n${autopayBankText(s, currency)}`;

/** Said under the limit in Settings → Payments: what it means for a client paying from a bank account. */
export const AUTOPAY_BANK_NOTE =
  msg("A client's bank account is never charged more than this, even with your OK: an invoice over it is sent to them to pay, and you're told. A client who agreed while the limit was lower keeps that lower limit for their bank account.");
export const AUTOPAY_NO_LIMIT_NOTE =
  msg("With no limit, a client's bank account is charged for every invoice, whatever its amount, and the terms say so. Set a limit if you take bank payments.");

const MONTH_DAY = new Map<string, Intl.DateTimeFormat>();
/** "Nov 3" in a time zone, the way the business's country writes it ("3 Nov" in the UK); in Spanish "3 de nov". */
function monthDay(at: Date, timeZone: string, country?: string | null, language: string = "en"): string {
  const tag = dateTag(country, language);
  let f = MONTH_DAY.get(`${tag} ${timeZone}`);
  if (!f) {
    f = new Intl.DateTimeFormat(tag, { month: "short", day: "numeric", timeZone });
    MONTH_DAY.set(`${tag} ${timeZone}`, f);
  }
  if (language !== "es") return f.format(at);
  const parts = f.formatToParts(at);
  return `${parts.find((p) => p.type === "day")?.value ?? ""} de ${parts.find((p) => p.type === "month")?.value ?? ""}`;
}

/** When a waiting charge goes, as a kind ("right away", "tonight", "tomorrow night", "today", "tomorrow", or "on" a date) and, for a date, how it is written. */
export function autopayDue(dueAt: string, timeZone: string, now: Date = new Date(), country?: string | null, language: string = "en"): { when: "right away" | "tonight" | "tomorrow night" | "today" | "tomorrow" | "on"; date: string } {
  const due = new Date(dueAt);
  if (Number.isNaN(due.getTime()) || due.getTime() <= now.getTime()) return { when: "right away", date: "" };
  const today = localDate(now, timeZone);
  const day = localDate(due, timeZone);
  if (localTime(due, timeZone) === "00:00") {
    const night = addDays(day, -1);
    if (night === today) return { when: "tonight", date: "" };
    if (night === addDays(today, 1)) return { when: "tomorrow night", date: "" };
  } else {
    if (day === today) return { when: "today", date: "" };
    if (day === addDays(today, 1)) return { when: "tomorrow", date: "" };
  }
  return { when: "on", date: monthDay(due, timeZone, country, language) };
}

/**
 * When a waiting charge goes: "right away", "tonight", "tomorrow night", "on Nov 3", in the company's
 * time zone. A charge due at local midnight (the end of the day, private.autopay_due) goes on the
 * night before it; one due at another time (a retry 3 days on) is "today", "tomorrow" or its date,
 * written the way the business's country writes it. Pass the reader's `t` for their language.
 */
export function autopayDueText(dueAt: string, timeZone: string, now: Date = new Date(), country?: string | null, t: Translate = translator("en")): string {
  const due = autopayDue(dueAt, timeZone, now, country, t.locale);
  return due.when === "on" ? t("on {date}", { date: due.date }) : t(due.when);
}

// ---------------------------------------------------------------------------------------------
// Office words
// ---------------------------------------------------------------------------------------------

/** Office words for a charge's status (two words at most). */
export const AUTOPAY_STATUS_TEXT: Record<string, string> = {
  waiting: msg("Waiting"),
  needs_approval: msg("Needs your OK"),
  charging: msg("Charging"),
  processing: msg("On its way"),
  paid: msg("Paid"),
  failed: msg("Failed"),
  needs_client: msg("Needs client"),
  called_off: msg("Called off"),
};
