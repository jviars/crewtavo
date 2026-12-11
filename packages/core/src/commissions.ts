/**
 * Commissions: a percent of sold work, of paid work, or both, paid with the pay period next to
 * hourly and piece pay. The database earns them as quotes are won and payments, refunds and
 * write-offs come in, and writes each down (supabase/migrations/20261211140000_commissions.sql);
 * these are its words, the rule for which rate applies (as the database picks it), and a person's
 * statement for a period with its download. docs/commissions.md says it for the business.
 */
import type { Role } from "./roles";

export const COMMISSION_BASES = [
  { key: "sold", label: "Sold work", hint: "Quotes won, credited to the salesperson on the quote (else whoever made it)." },
  { key: "paid", label: "Paid work", hint: "Invoice payments, split among the people on the visits they paid for. Money paid before a visit is finished, like a deposit, is earned when the first one is." },
] as const;
export type CommissionBasis = (typeof COMMISSION_BASES)[number]["key"];
export const commissionBasisLabel = (basis: string) => COMMISSION_BASES.find((b) => b.key === basis)?.label ?? basis;

/** When commission on sold work is earned (commission_settings.sold_earned). */
export const SOLD_EARNED = [
  { key: "sold", label: "When the quote is won", hint: "On its value before tax, on the day it's approved." },
  { key: "paid", label: "As the client pays", hint: "On each payment for the work, before tax and tips. Nothing is earned on what's never paid." },
] as const;
export type SoldEarned = (typeof SOLD_EARNED)[number]["key"];

/** What each entry in the ledger is (commission_entries.event). */
export const COMMISSION_EVENTS: Record<string, string> = {
  sold: "Quote won",
  unsold: "Quote reopened",
  paid: "Payment",
  refund: "Refund",
  payment_removed: "Payment changed or removed",
  written_off: "Written off",
  write_off_undone: "Write-off undone or paid",
};
export const commissionEventLabel = (event: string) => COMMISSION_EVENTS[event] ?? event;

/** A rate (commission_rules): for one person or an access level, every category or one. */
export interface CommissionRule {
  id?: string;
  basis: string;
  user_id: string | null;
  role: string | null;
  category: string | null;
  percent: number | string;
}

const sameCategory = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/**
 * The rule that sets a person's rate for this kind of commission and category, or null: the person's
 * for the category, the person's, their level's for the category, their level's. As
 * private.commission_rate() picks it. A sub is never paid commission.
 */
export function commissionRuleFor<R extends CommissionRule>(rules: readonly R[], person: { user_id: string; role: Role | string }, basis: CommissionBasis, category: string | null = null): R | null {
  if (person.role === "subcontractor") return null;
  const fits = rules.filter((r) => r.basis === basis && (r.user_id === person.user_id || (!r.user_id && r.role === person.role)) && (!r.category || sameCategory(r.category, category)));
  const rank = (r: R) => (r.user_id ? 2 : 0) + (r.category ? 1 : 0);
  return fits.sort((a, b) => rank(b) - rank(a))[0] ?? null;
}

/** "5%", "2.5%". */
export const percentText = (percent: number | string) => `${Number(Number(percent).toFixed(3))}%`;

/** A person's rates in a few words: "5% of sold work · 10% of paid work, 20% on Install". */
export function ratesText(rules: readonly CommissionRule[], person: { user_id: string; role: Role | string }): string {
  if (person.role === "subcontractor") return "";
  const parts: string[] = [];
  for (const basis of ["sold", "paid"] as const) {
    const general = commissionRuleFor(rules, person, basis);
    const named = new Map<string, string>();
    for (const r of rules) if (r.basis === basis && r.category && !named.has(r.category.trim().toLowerCase())) named.set(r.category.trim().toLowerCase(), r.category.trim());
    const categories = [...named.values()]
      .map((c) => ({ c, rule: commissionRuleFor(rules, person, basis, c) }))
      .filter((x) => x.rule && x.rule.category && Number(x.rule.percent) !== Number(general?.percent ?? -1));
    if (!general && !categories.length) continue;
    const head = general ? `${percentText(general.percent)} of ${basis === "sold" ? "sold" : "paid"} work` : `${basis === "sold" ? "Sold" : "Paid"} work`;
    parts.push([head, ...categories.map((x) => `${percentText(x.rule!.percent)} on ${x.rule!.category!.trim()}`)].join(", "));
  }
  return parts.join(" · ");
}

/** One line of the ledger (commission_entries). */
export interface CommissionEntry {
  id: string;
  user_id: string;
  basis: string;
  event: string;
  quote_id?: string | null;
  invoice_id?: string | null;
  payment_id?: string | null;
  label: string;
  category: string | null;
  base: number | string;
  share: number | string;
  percent: number | string;
  amount: number | string;
  earned_on: string;
  pay_period_id?: string | null;
}

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * A person's commission statement for a period: each entry in date order, what sold and paid work
 * earned, what was taken back (refunds, write-offs, a payment changed or removed, a quote reopened),
 * and the total the period pays.
 */
export function commissionStatement(entries: readonly CommissionEntry[]) {
  const lines = [...entries]
    .map((e) => ({ ...e, base: Number(e.base), share: Number(e.share), percent: Number(e.percent), amount: Number(e.amount) }))
    .sort((a, b) => a.earned_on.localeCompare(b.earned_on) || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  const earned = (basis: string) => cents(lines.filter((l) => l.basis === basis && l.amount > 0).reduce((s, l) => s + l.amount, 0));
  return {
    lines,
    sold: earned("sold"),
    paid: earned("paid"),
    taken_back: cents(lines.filter((l) => l.amount < 0).reduce((s, l) => s + l.amount, 0)),
    total: cents(lines.reduce((s, l) => s + l.amount, 0)),
  };
}

/** "2/3 of" for a share that isn't the whole. */
export function shareText(share: number | string): string {
  const n = Number(share);
  if (!(n > 0) || n >= 1) return "";
  for (let d = 2; d <= 12; d++) {
    const top = Math.round(n * d);
    if (top > 0 && Math.abs(top / d - n) < 0.000_01) return `${top}/${d} of`;
  }
  return `${Math.round(n * 1000) / 10}% of`;
}

/** How an entry was worked out: "10% of 2/3 of $200.00". */
export function entryMath(e: Pick<CommissionEntry, "base" | "share" | "percent">, money: (n: number) => string): string {
  return [percentText(e.percent), "of", shareText(e.share), money(Number(e.base))].filter(Boolean).join(" ");
}

// RFC 4180, with a leading = + - @ (or tab or CR) quoted out so a spreadsheet doesn't run it as a
// formula. Plain numbers like -250.5 are left alone. As apps/web/src/lib/csv.ts.
const cell = (value: unknown) => {
  const s = value == null ? "" : String(value);
  const isNumber = typeof value === "number" || /^-?\d+(\.\d+)?$/.test(s);
  const safe = !isNumber && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** The statement as a spreadsheet: one row per entry, then the total. */
export function commissionStatementCsv(statement: ReturnType<typeof commissionStatement>, person: string): string {
  const header = ["Person", "Date", "For", "What", "Kind", "Category", "Of", "Share", "Rate", "Commission"];
  const rows = statement.lines.map((l) => [
    person, l.earned_on, l.label, commissionEventLabel(l.event), commissionBasisLabel(l.basis), l.category ?? "", l.base.toFixed(2), Number(l.share.toFixed(6)), Number(l.percent.toFixed(3)), l.amount.toFixed(2),
  ]);
  rows.push([person, "", "Total", "", "", "", "", "", "", statement.total.toFixed(2)]);
  return [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
}
