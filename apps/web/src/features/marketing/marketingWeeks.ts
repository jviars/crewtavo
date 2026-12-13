/**
 * What marketing did week by week, for the top of Marketing → Campaigns (Marketing-Results.dc.html):
 * the money it brought in each week, campaigns and referrals apart, and the weeks behind each figure
 * beside it. The database adds each day up (public.marketing_by_day). Pure, so it's unit tested.
 */
import { addDays } from "@crewtavo/core/time";
import { shortDate } from "../finance/range";

/** One of the company's days (YYYY-MM-DD) and what marketing did on it. Sums come back as strings. */
export interface MarketingDay {
  day: string;
  emails: number | string;
  opened: number | string;
  automated: number | string;
  texts: number | string;
  review_asks: number | string;
  review_clicks: number | string;
  referrals: number | string;
  referrals_won: number | string;
  campaign_paid: number | string;
  referral_paid: number | string;
}

/** Weeks across the top: a quarter, Monday to Sunday, the last this week so far. */
export const MARKETING_WEEKS = 13;

export interface MarketingWeek {
  /** The week's Monday. */
  from: string;
  /** "Oct 26", under its bar. */
  label: string;
  /** Paid work booked after a campaign click, and what referred clients paid, before tax. */
  campaign: number;
  referral: number;
}

export interface MarketingTotals {
  emails: number;
  opened: number;
  automated: number;
  texts: number;
  asks: number;
  askOpens: number;
  referrals: number;
  won: number;
  campaign: number;
  referral: number;
}

export interface MarketingHistory {
  /** The first week's Monday: "Since Sep 15". */
  since: string;
  weeks: MarketingWeek[];
  totals: MarketingTotals;
  /** Each week's count behind the figures, oldest first. */
  lines: { emails: number[]; texts: number[]; asks: number[]; referrals: number[] };
}

/** The Monday `weeks - 1` weeks before this one: the first day the page asks for. */
export function marketingSince(today: string, weeks = MARKETING_WEEKS): string {
  const monday = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
  return addDays(monday, -7 * (weeks - 1));
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Each week's money and counts, and their totals, from the days since `marketingSince`. Every week
 * is kept, quiet ones too: a week with nothing is part of how marketing went. Days after today (a
 * clock a little ahead) are left out.
 */
export function marketingHistory(days: MarketingDay[], today: string, weeks = MARKETING_WEEKS): MarketingHistory {
  const since = marketingSince(today, weeks);
  const out: MarketingWeek[] = Array.from({ length: weeks }, (_, i) => {
    const from = addDays(since, 7 * i);
    return { from, label: shortDate(from), campaign: 0, referral: 0 };
  });
  const lines = { emails: new Array<number>(weeks).fill(0), texts: new Array<number>(weeks).fill(0), asks: new Array<number>(weeks).fill(0), referrals: new Array<number>(weeks).fill(0) };
  const totals: MarketingTotals = { emails: 0, opened: 0, automated: 0, texts: 0, asks: 0, askOpens: 0, referrals: 0, won: 0, campaign: 0, referral: 0 };
  for (const d of days) {
    if (d.day < since || d.day > today) continue;
    const i = Math.floor((Date.parse(d.day) - Date.parse(since)) / (7 * 86_400_000));
    const n = (v: number | string) => Number(v) || 0;
    out[i]!.campaign += n(d.campaign_paid);
    out[i]!.referral += n(d.referral_paid);
    lines.emails[i]! += n(d.emails);
    lines.texts[i]! += n(d.texts);
    lines.asks[i]! += n(d.review_asks);
    lines.referrals[i]! += n(d.referrals);
    totals.emails += n(d.emails);
    totals.opened += n(d.opened);
    totals.automated += n(d.automated);
    totals.texts += n(d.texts);
    totals.asks += n(d.review_asks);
    totals.askOpens += n(d.review_clicks);
    totals.referrals += n(d.referrals);
    totals.won += n(d.referrals_won);
    totals.campaign += n(d.campaign_paid);
    totals.referral += n(d.referral_paid);
  }
  return {
    since,
    weeks: out.map((w) => ({ ...w, campaign: round(w.campaign), referral: round(w.referral) })),
    totals: { ...totals, campaign: round(totals.campaign), referral: round(totals.referral) },
    lines,
  };
}

/**
 * The money axis: a round step that puts three or four lines under the tallest week ($500, $1k,
 * $1.5k), and the top it reaches. Nothing paid yet still gets an axis, to $100.
 */
export function moneyTicks(max: number): { step: number; top: number } {
  if (!(max > 0)) return { step: 50, top: 100 };
  const rough = max / 3.5;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough)!;
  return { step, top: Math.ceil(max / step) * step };
}

/** "86% opened" of how many went, a whole percent; none sent is 0. */
export const share = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
