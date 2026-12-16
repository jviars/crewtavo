/**
 * The money over the paving list (PavingPage, Trade-Paving-List): the open projects by where they
 * stand, read the way the list groups them (data.ts projectGroup), so a column and its group agree.
 * Being priced has no price yet, so it's counted and never summed; the others add up what each
 * project is worth: its price while it's out for signing or in work, what's left to bill once the
 * job is done, and what's still owed on invoices sent. Pure, so it's tested on its own.
 */
import { t } from "@/lib/i18n";
import { projectGroup, type ProjectGroupKey } from "./data";
import { pavingQuoteTitleText } from "./quoteTitle";

export interface StripRow {
  quote: {
    status: string;
    lines?: unknown[];
    title: string;
    total: number;
    jobs?: Array<{ status: string; invoices?: ReadonlyArray<{ status: string; total?: number | null; balance_due?: number | null }> | null }>;
  };
}

export interface StripColumn {
  key: "priced" | "signing" | "signed" | "invoice" | "unpaid";
  label: string;
  /** The stage's color, for its key and its part of the bar. */
  color: string;
  /** Null for a column that's counted, not summed. */
  amount: number | null;
  count: number;
  note: string;
}

const SETTLED = ["paid", "void", "written_off"];
const cents = (n: unknown) => Math.round((Number(n) || 0) * 100);
const projects = (n: number) => t.plural(n, { one: "{count} project", other: "{count} projects" });

/** What a finished job still has to bill: its price less every invoice made on it (not voided, not a draft). */
export function leftToBill(row: StripRow): number {
  const billed = (row.quote.jobs?.[0]?.invoices ?? []).filter((i) => i.status !== "void" && i.status !== "draft").reduce((t, i) => t + cents(i.total), 0);
  return Math.max(cents(row.quote.total) - billed, 0) / 100;
}

/** What's still owed on a job's invoices that went out. */
export function stillOwed(row: StripRow): number {
  return (row.quote.jobs?.[0]?.invoices ?? []).filter((i) => i.status !== "draft" && !SETTLED.includes(i.status)).reduce((t, i) => t + cents(i.balance_due), 0) / 100;
}

/** The columns over the list, from the open projects; `price` is what a project is worth (its cheapest option until signed). */
export function moneyStrip<R extends StripRow>(rows: readonly R[], price: (row: R) => number): StripColumn[] {
  const by = (keys: ProjectGroupKey[]) => rows.filter((r) => keys.includes(projectGroup(r.quote)));
  const sum = (list: readonly R[], of: (r: R) => number) => list.reduce((t, r) => t + cents(of(r)), 0) / 100;
  const priced = by(["working"]);
  const signing = by(["changes", "ready", "sent"]);
  const changes = by(["changes"]).length;
  const signed = by(["won", "job"]);
  const won = by(["won"]);
  const invoice = by(["invoice"]);
  const unpaid = by(["unpaid"]);
  const named = (list: readonly R[]) => (list.length === 1 ? t("{title} to schedule", { title: pavingQuoteTitleText(list[0]!.quote.title) }) : t("{count} to schedule", { count: list.length }));
  const columns: StripColumn[] = [
    { key: "priced", label: t("Being priced"), color: "var(--req)", amount: null, count: priced.length, note: priced.length ? t("to measure or price") : t("nothing waiting") },
    { key: "signing", label: t("Out for signing"), color: "var(--quote)", amount: sum(signing, price), count: signing.length, note: [projects(signing.length), changes ? t("{count} with changes asked for", { count: changes }) : ""].filter(Boolean).join(" · ") },
    { key: "signed", label: t("Signed and in work"), color: "var(--job)", amount: sum(signed, price), count: signed.length, note: [projects(signed.length), won.length ? named(won) : ""].filter(Boolean).join(" · ") },
    { key: "invoice", label: t("To invoice"), color: "var(--invoice)", amount: sum(invoice, leftToBill), count: invoice.length, note: [projects(invoice.length), invoice.length === 1 ? pavingQuoteTitleText(invoice[0]!.quote.title) : ""].filter(Boolean).join(" · ") },
  ];
  if (unpaid.length) columns.push({ key: "unpaid", label: t("Waiting to be paid"), color: "color-mix(in srgb, var(--invoice) 45%, var(--page))", amount: sum(unpaid, stillOwed), count: unpaid.length, note: projects(unpaid.length) });
  return columns;
}
