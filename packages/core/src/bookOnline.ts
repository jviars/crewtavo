/**
 * Booking a priced service online (Settings → Online booking, a form that offers services): what
 * the client picked comes to, as the business will bill it, and the deposit taken to book it. The
 * booking form shows it and the API books it at it, so both work it out here.
 *
 * Each item is booked once at its price (a price list item marked "Book online", never one priced
 * by a formula). The price list's "Add to every job" items go on too, as they do on every job, and
 * the business's minimum charge tops the visit up as its invoice will. Tax is the business's rate on
 * what's taxed. An item that repeats (weekly mowing) makes a recurring job billed by the visit: the
 * first visit comes to everything booked, and each one after to what repeats. The deposit is a
 * fixed amount or a percent of the first visit's total, never more than it.
 */
import { minimumCharge } from "./billing";
import { lineTotal, quoteTotals, toCents, type Amount } from "./money";
import { t } from "./i18n";

/** The most items a client books at once. */
export const BOOK_ONLINE_MAX = 12;
/** How often a repeating item can repeat, in weeks. */
export const BOOK_EVERY_WEEKS_MAX = 8;

export interface BookableItem {
  id: string;
  name: string;
  description?: string | null;
  unit: string;
  unit_price: Amount;
  taxable: boolean;
  /** Weeks between visits for an item that repeats; null for one visit. */
  every_weeks?: number | null;
}

export type DepositKind = "none" | "fixed" | "percent";
export interface DepositRule {
  kind: DepositKind;
  value: Amount;
  /** The least a card payment can be in the currency (Stripe's minimum): a smaller deposit is raised to it, and a total below it takes none. */
  least?: Amount;
}

/** A line of what's booked, as the job gets it. `every_job`: an "Add to every job" item. */
export interface BookedLine {
  service_id: string;
  name: string;
  description: string | null;
  unit: string;
  unit_price: number;
  taxable: boolean;
  every_weeks: number | null;
  every_job: boolean;
}

export interface BookingPrice {
  lines: BookedLine[];
  /** The job's title: what repeats, or what was picked. */
  title: string;
  /** Weeks between visits, when something repeats. */
  every_weeks: number | null;
  /** What the minimum charge adds to the first visit (0 when it's met). */
  minimum: number;
  subtotal: number;
  tax: number;
  /** The first visit, everything booked, tax included. */
  total: number;
  /** Each visit after the first, tax included, when something repeats. */
  per_visit: number | null;
  /** Paid to book it (0 for none). */
  deposit: number;
  /** What's left of the first visit, paid as the business is paid for its work. */
  later: number;
}

/** Units that say one of a thing, or one visit: the price is what booking it costs. */
const ONE_OF = new Set(["", "ea", "each", "item", "job", "visit"]);

/**
 * The unit of an item priced by a measure ("sq ft", "hr", "yd"), or null for one of a thing or a
 * visit. A booking takes one of each item picked and asks for no quantity, so an item priced by a
 * measure is booked as one of its unit: 1 sq ft at $2.75, not a driveway's worth. The price list
 * and a booking form's setup say so before the business offers it, and the booking page shows the
 * unit with the price.
 */
export function measuredUnit(unit: string | null | undefined): string | null {
  const text = (unit ?? "").trim();
  return ONE_OF.has(text.toLowerCase()) ? null : text;
}

/** "Every week", "Every 2 weeks"; null for one visit. */
export function repeatWords(weeks: number | null | undefined): string | null {
  if (!weeks) return null;
  return weeks === 1 ? t("Every week") : t("Every {count} weeks", { count: weeks });
}

/** Why what was picked can't be booked together, or null when it can. */
export function bookingProblem(picked: readonly BookableItem[]): string | null {
  if (!picked.length) return t("Pick what you'd like done.");
  if (picked.length > BOOK_ONLINE_MAX) return t("Pick up to {count} services.", { count: BOOK_ONLINE_MAX });
  const repeats = new Set(picked.map((p) => p.every_weeks).filter((w): w is number => Boolean(w)));
  if (repeats.size > 1) return t("Pick services that repeat on the same schedule. Book the others separately.");
  return null;
}

/**
 * The deposit a rule takes from a total: a fixed amount (no more than the total) or a percent of it,
 * to the cent; at least the card minimum, and none when the whole total is less than that.
 */
export function depositFor(rule: DepositRule | null | undefined, total: number): number {
  if (!rule || rule.kind === "none" || total <= 0) return 0;
  const value = Number(rule.value ?? 0);
  if (!(value > 0)) return 0;
  const all = toCents(total);
  const least = toCents(rule.least ?? 0);
  if (all < least) return 0;
  const cents = rule.kind === "percent" ? Math.round((all * Math.min(value, 100)) / 100) : toCents(value);
  return Math.min(Math.max(cents, least), all) / 100;
}

/** What the minimum charge adds to lines that come to less, taxed when any charge is (private.fit_minimum_charge). */
function minimumLine(lines: readonly BookedLine[], settings: unknown): { amount: number; taxable: boolean } | null {
  const least = minimumCharge(settings as Record<string, unknown> | null);
  if (!least) return null;
  const charges = lines.filter((l) => toCents(l.unit_price) > 0);
  const sum = charges.reduce((cents, l) => cents + toCents(lineTotal(1, l.unit_price)), 0);
  if (sum <= 0 || sum >= toCents(least)) return null;
  return { amount: (toCents(least) - sum) / 100, taxable: charges.some((l) => l.taxable) };
}

function totals(lines: readonly BookedLine[], settings: unknown, taxRate: Amount) {
  const min = minimumLine(lines, settings);
  const all = [...lines.map((l) => ({ quantity: 1, unit_price: l.unit_price, taxable: l.taxable })), ...(min ? [{ quantity: 1, unit_price: min.amount, taxable: min.taxable }] : [])];
  return { ...quoteTotals(all, { taxRate }), minimum: min?.amount ?? 0 };
}

const asLine = (item: BookableItem, everyJob: boolean): BookedLine => ({
  service_id: item.id,
  name: item.name,
  description: item.description?.trim() || null,
  unit: item.unit || "ea",
  unit_price: toCents(item.unit_price) / 100,
  taxable: item.taxable !== false,
  every_weeks: everyJob ? null : item.every_weeks || null,
  every_job: everyJob,
});

/**
 * What a booking comes to. `everyJob`: the price list's "Add to every job" items (left off when one
 * was picked as well). `settings`: the company's, for its minimum charge. `taxRate`: its rate, as a
 * fraction. Check bookingProblem first.
 */
export function bookingPrice(
  picked: readonly BookableItem[],
  options: { everyJob?: readonly BookableItem[]; settings?: unknown; taxRate: Amount; deposit?: DepositRule | null },
): BookingPrice {
  const lines = picked.map((p) => asLine(p, false));
  for (const item of options.everyJob ?? []) if (!lines.some((l) => l.service_id === item.id)) lines.push(asLine(item, true));
  const first = totals(lines, options.settings, options.taxRate);
  const every = lines.find((l) => l.every_weeks)?.every_weeks ?? null;
  const repeating = lines.filter((l) => l.every_weeks || l.every_job);
  const perVisit = every ? totals(repeating, options.settings, options.taxRate).total : null;
  const deposit = depositFor(options.deposit, first.total);
  const named = every ? lines.filter((l) => l.every_weeks) : lines.filter((l) => !l.every_job);
  return {
    lines,
    // i18n-ignore: stored on the job as its title; titles stay in the business's words.
    title: (named.map((l) => l.name).join(", ") || "Booking").slice(0, 200),
    every_weeks: every,
    minimum: first.minimum,
    subtotal: first.subtotal,
    tax: first.tax,
    total: first.total,
    per_visit: perVisit,
    deposit,
    later: (toCents(first.total) - toCents(deposit)) / 100,
  };
}
