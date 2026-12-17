/**
 * Payments as Finance's Overview and Payments tabs share them: the range's payments (newest first,
 * with who paid and for which invoice), the ways of paying in one color each wherever they show
 * (card pink, bank transfer teal, check orange, cash grey), and a payment as a row on a hairline.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { supabase } from "@/lib/api";
import { dateIn, dateLocale, formatMoneyCents, formatTime, todayIn } from "@/lib/format";
import { everyRow } from "@/lib/paging";
import { useSession } from "@/lib/session";
import type { Share } from "./parts";
import styles from "./Parts.module.css";
import { dayWords, type Range } from "./range";
import { msg, t } from "@/lib/i18n";

/** How a payment came in, and its color in every bar, chip and row. */
export const METHODS: Record<string, { label: string; color: string }> = {
  card: { label: msg("Card"), color: "var(--invoice)" },
  ach: { label: msg("Bank transfer"), color: "var(--job)" },
  check: { label: msg("Check"), color: "var(--req)" },
  cash: { label: msg("Cash"), color: "var(--fin-cash)" },
  other: { label: msg("Other"), color: "var(--border-strong)" },
};
export const methodKey = (m: string) => (METHODS[m] ? m : "other");
export const methodOf = (m: string) => { const method = METHODS[methodKey(m)]!; return { ...method, label: t(method.label) }; };

/** Payments received in the range, newest first, with who paid and for which invoice. */
export function usePayments(range: Range) {
  const { company } = useSession();
  return useQuery({
    queryKey: ["finance", company.id, "payments", range.from, range.to],
    placeholderData: keepPreviousData,
    queryFn: () =>
      everyRow(
        () =>
          supabase()
            .from("payments")
            .select("id, amount, fee_amount, tip_amount, method, received_at, notes, client:clients(id, display_name, email), invoice:invoices(id, number, issued_on)")
            .eq("company_id", company.id)
            .gte("received_at", range.start)
            .lt("received_at", range.end),
        { order: { column: "received_at", ascending: false } },
      ),
  });
}
export type Payment = NonNullable<ReturnType<typeof usePayments>["data"]>[number];

/** What came in by each way of paying, most first, then the refunds on their own (kept out of the bar). */
export function methodShares(payments: Payment[]): Share[] {
  const by = new Map<string, { value: number; count: number }>();
  let refunded = 0;
  let refunds = 0;
  for (const p of payments) {
    const amount = Number(p.amount);
    if (amount < 0) {
      refunded += amount;
      refunds++;
      continue;
    }
    const row = by.get(methodKey(p.method)) ?? { value: 0, count: 0 };
    row.value += amount;
    row.count++;
    by.set(methodKey(p.method), row);
  }
  const parts: Share[] = [...by.entries()]
    .filter(([, r]) => r.count)
    .sort((a, b) => b[1].value - a[1].value)
    .map(([k, r]) => ({ key: k, label: methodOf(k).label, color: METHODS[k]!.color, value: r.value, count: r.count }));
  if (refunds) parts.push({ key: "refunded", label: t("Refunded"), color: "var(--fill-3)", value: refunded, count: refunds, aside: true });
  return parts;
}

/** "Oct 16, 4:52 PM" in the company's zone. */
const paidAt = (iso: string, timeZone: string) => new Date(iso).toLocaleString(dateLocale(), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone });

/**
 * One payment on a hairline: the amount (and a tip under it), how it was paid, what for (the
 * invoice, which the row opens), who paid and when. `time` says the time of day, under a day's heading.
 */
export function PaymentRow({ p, time }: { p: Payment; time?: boolean }) {
  const { company } = useSession();
  const tz = company.timezone;
  const refund = Number(p.amount) < 0;
  const method = methodOf(p.method);
  const day = dateIn(p.received_at, tz);
  return (
    <li className={styles.pay} data-refund={refund || undefined} data-no-client={p.client ? undefined : ""}>
      <span className={styles.payAmount}>
        {formatMoneyCents(p.amount)}
        {Number(p.tip_amount) > 0 && <small>{t("+{amount} tip", { amount: formatMoneyCents(p.tip_amount) })}</small>}
      </span>
      <span className={styles.payMethod}><i style={{ background: method.color }} aria-hidden="true" />{method.label}</span>
      <span className={styles.payWhat}>
        {p.invoice ? (
          <Link className={styles.payFor} to={`/invoices/${p.invoice.id}`}>{refund ? t("Refund, #{number}", { number: p.invoice.number }) : t("Invoice #{number}", { number: p.invoice.number })}</Link>
        ) : (
          p.notes?.trim() || (refund ? t("Refund") : t("Payment"))
        )}
      </span>
      <span className={styles.payWho}>{p.client && <Link to={`/clients/${p.client.id}`}>{p.client.display_name}</Link>}</span>
      <time className={styles.payWhen} dateTime={p.received_at} title={paidAt(p.received_at, tz)}>{time ? formatTime(p.received_at, tz) : dayWords(day, todayIn(tz))}</time>
    </li>
  );
}
