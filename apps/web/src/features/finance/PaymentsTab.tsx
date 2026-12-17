/**
 * Finance → Payments (Finance-Payments.dc.html): seven figures across (collected, refunded, fees,
 * net, sales tax billed, tips, written off), the ways of paying as one bar with the filters under it
 * doubling as its key, search and a CSV of what's shown, the payments grouped by day 25 at a time,
 * and beside them who owes you as of today, largest balance first, sortable and downloadable.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { cx } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { CardSkeleton, StatsSkeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/States";
import { Stat, StatStrip } from "@/components/ui/StatStrip";
import { SearchField } from "@/components/ui/Toolbar";
import { supabase } from "@/lib/api";
import { downloadCsv, toCsv } from "@/lib/csv";
import { dateIn, dateLocale, formatMoney, formatMoneyCents, formatNumber, todayIn } from "@/lib/format";
import { everyRow } from "@/lib/paging";
import { useSession } from "@/lib/session";
import { daysBetween, lateTone } from "./figures";
import { Part, partStyles as p } from "./parts";
import { METHODS, methodKey, methodOf, PaymentRow, usePayments, type Payment } from "./payments";
import { dayWords, type Range } from "./range";
import { both, clientCount, datesWords, invoiceCount, openInvoiceCount, paymentCount, refundCount, sum , TabBody } from "./shared";
import { msg, t } from "@/lib/i18n";

const PAGE = 25;
const OWED_SHOWN = 7;

type OwedSort = "balance" | "oldest" | "count" | "name";
const OWED_SORTS: Array<{ key: OwedSort; label: string; lower: string }> = [
  { key: "balance", label: msg("Balance"), lower: msg("balance", "lower") },
  { key: "oldest", label: msg("Oldest due"), lower: msg("oldest due", "lower") },
  { key: "count", label: msg("Open invoices"), lower: msg("open invoices", "lower") },
  { key: "name", label: msg("Client"), lower: msg("client", "lower") },
];

export function PaymentsTab({ range }: { range: Range }) {
  const { company } = useSession();
  const cid = company.id;
  const tz = company.timezone;
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [count, setCount] = useState(PAGE);
  const [owedSort, setOwedSort] = useState<OwedSort>("balance");
  const [owedAll, setOwedAll] = useState(false);
  const payments = usePayments(range);
  const rest = useQuery({
    queryKey: ["finance", cid, "billed", range.from, range.to],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const db = supabase();
      const [invoices, open, writtenOff, payouts] = await Promise.all([
        everyRow(() => db.from("invoices").select("total, tax_amount").eq("company_id", cid).not("status", "in", "(draft,void)").gte("issued_on", range.from).lte("issued_on", range.to)),
        everyRow(() => db.from("invoices").select("balance_due, due_on, client:clients(id, display_name)").eq("company_id", cid).in("status", ["sent", "partially_paid", "overdue"])),
        // Bad debt: what was left on invoices written off in the range.
        everyRow(() => db.from("invoices").select("balance_due").eq("company_id", cid).eq("status", "written_off").gte("written_off_at", range.start).lt("written_off_at", range.end)),
        db.from("payouts").select("id", { count: "exact", head: true }).eq("company_id", cid),
      ]);
      if (payouts.error) throw payouts.error;
      return { invoices, open, writtenOff, payouts: payouts.count ?? 0 };
    },
  });
  return (
    <TabBody query={both(payments, rest)} skeleton={<><StatsSkeleton count={4} /><CardSkeleton lines={6} /></>}>
      {([pay, d]) => {
        const today = todayIn(tz);
        const refunds = pay.filter((x) => Number(x.amount) < 0);
        const paid = pay.filter((x) => Number(x.amount) >= 0);
        const collected = sum(pay, (x) => Number(x.amount));
        const fees = sum(pay, (x) => Number(x.fee_amount ?? 0));
        const writtenOff = sum(d.writtenOff, (i) => Number(i.balance_due));
        const tips = sum(pay, (x) => Number(x.tip_amount ?? 0));
        const filters = [
          { key: "all", label: t("All"), color: null as string | null, rows: pay },
          ...Object.keys(METHODS).map((k) => ({ key: k, label: methodOf(k).label, color: METHODS[k]!.color, rows: paid.filter((x) => methodKey(x.method) === k) })),
          { key: "refunds", label: t("Refunds"), color: "var(--fill-3)", rows: refunds },
        ].filter((f) => f.key === "all" || f.rows.length);
        const current = filters.find((f) => f.key === filter) ?? filters[0]!;
        const term = search.trim().toLowerCase().replace(/^#/, "");
        const shown = term
          ? current.rows.filter((x) => [x.client?.display_name, x.notes, x.invoice ? String(x.invoice.number) : null, methodOf(x.method).label, formatMoneyCents(x.amount), String(x.amount)].some((v) => v?.toLowerCase().includes(term)))
          : current.rows;
        const visible = shown.slice(0, count);
        const days: Array<{ day: string; rows: Payment[] }> = [];
        for (const x of visible) {
          const day = dateIn(x.received_at, tz);
          const last = days.at(-1);
          if (last?.day === day) last.rows.push(x);
          else days.push({ day, rows: [x] });
        }
        const pick = (key: string) => {
          setFilter(key);
          setCount(PAGE);
        };
        const bar = filters.filter((f) => f.key !== "all" && f.key !== "refunds");
        const exportCsv = () =>
          downloadCsv(
            `payments-${range.from}-to-${range.to}.csv`,
            toCsv(
              shown.map((x) => ({
                date: x.received_at, amount: x.amount, fee: x.fee_amount, tip: x.tip_amount, method: methodOf(x.method).label,
                status: Number(x.amount) < 0 ? t("Refunded") : t("Paid"), invoice: x.invoice?.number ?? "", client: x.client?.display_name ?? "", notes: x.notes ?? "",
              })),
              [
                { key: "date", label: t("Date") }, { key: "amount", label: t("Amount") }, { key: "fee", label: t("Fee") }, { key: "tip", label: t("Tip", { context: "gratuity" }) }, { key: "method", label: t("Method") },
                { key: "status", label: t("Status") }, { key: "invoice", label: t("Invoice") }, { key: "client", label: t("Client") }, { key: "notes", label: t("Notes") },
              ],
            ),
          );

        // Who owes you: each client's open invoices, balance and oldest due date.
        const balances = new Map<string, { id: string; name: string; count: number; balance: number; oldest: string | null }>();
        for (const i of d.open) {
          if (!i.client) continue;
          const row = balances.get(i.client.id) ?? { id: i.client.id, name: i.client.display_name, count: 0, balance: 0, oldest: null };
          row.count++;
          row.balance += Number(i.balance_due);
          if (i.due_on && (!row.oldest || i.due_on < row.oldest)) row.oldest = i.due_on;
          balances.set(i.client.id, row);
        }
        const owing = [...balances.values()].filter((r) => r.balance > 0);
        const byOwed = (a: (typeof owing)[number], b: (typeof owing)[number]) =>
          owedSort === "balance" ? b.balance - a.balance : owedSort === "count" ? b.count - a.count || b.balance - a.balance : owedSort === "name" ? a.name.localeCompare(b.name) : (a.oldest ?? "9999").localeCompare(b.oldest ?? "9999");
        const owedRows = [...owing].sort(byOwed);
        const owedShown = owedAll ? owedRows : owedRows.slice(0, OWED_SHOWN);
        const owedRest = owedRows.slice(OWED_SHOWN);
        const exportOwed = () =>
          downloadCsv(
            `client-balances-${today}.csv`,
            toCsv(owedRows.map((r) => ({ name: r.name, count: r.count, oldest: r.oldest, balance: Math.round(r.balance * 100) / 100 })), [
              { key: "name", label: t("Client") }, { key: "count", label: t("Open invoices") }, { key: "oldest", label: t("Oldest due") }, { key: "balance", label: t("Balance") },
            ]),
          );
        const sort = OWED_SORTS.find((s) => s.key === owedSort)!;
        const sortLabel = t(sort.label);
        const sortLower = t(sort.lower);
        const noPayments =
          current.key === "card" ? t("No card payments in this period")
            : current.key === "ach" ? t("No bank transfer payments in this period")
              : current.key === "check" ? t("No check payments in this period")
                : current.key === "cash" ? t("No cash payments in this period")
                  : current.key === "other" ? t("No other payments in this period")
                    : current.key === "refunds" ? t("No refunds payments in this period")
                      : t("No payments in this period");

        return (
          <div className={p.fx}>
            <StatStrip label={t("Payments this period")} className={p.strip7}>
              <Stat label={t("Collected")} value={formatMoney(collected)} note={paymentCount(paid.length)} />
              <Stat label={t("Refunded")} value={formatMoney(Math.abs(sum(refunds, (x) => Number(x.amount))))} note={refunds.length ? refundCount(refunds.length) : t("None")} />
              <Stat label={t("Processing fees")} value={formatMoneyCents(fees)} note={d.payouts ? <Link to="/payouts">{t("See deposits")}</Link> : t("Card and bank payments")} />
              <Stat label={t("Net after fees")} value={formatMoney(collected - fees)} note={t("roughly what reaches the bank")} />
              <Stat label={t("Sales tax billed")} value={formatMoney(sum(d.invoices, (i) => Number(i.tax_amount)))} note={t("on {invoices}", { invoices: invoiceCount(d.invoices.length) })} />
              <Stat label={t("Tips", { context: "gratuity" })} value={formatMoney(tips)} note={t("not in Collected")} />
              <Stat label={t("Written off")} value={formatMoney(writtenOff)} note={d.writtenOff.length ? <Link to="/invoices?status=written_off">{invoiceCount(d.writtenOff.length)}</Link> : t("None")} />
            </StatStrip>

            <section className={p.filterBar} aria-label={t("Payments")}>
              {bar.length > 0 && (
                <div className={p.split} role="img" aria-label={t("Payments by how they were paid: {parts}", { parts: bar.map((f) => `${f.label} ${formatMoney(sum(f.rows, (x) => Number(x.amount)))}`).join(", ") })}>
                  {bar.map((f) => <i key={f.key} style={{ flexGrow: sum(f.rows, (x) => Number(x.amount)), flexBasis: 0, background: f.color! }} />)}
                </div>
              )}
              <div className={p.tools}>
                {filters.length > 1 && (
                  <div className={p.chips} role="group" aria-label={t("Show payments")}>
                    {filters.map((f) => (
                      <button key={f.key} type="button" className={p.chip} aria-pressed={current.key === f.key} onClick={() => pick(f.key)}>
                        {f.color && <i style={{ background: f.color }} aria-hidden="true" />}
                        {f.label}
                        <span>{formatNumber(f.rows.length)}</span>
                      </button>
                    ))}
                  </div>
                )}
                <span className={p.gap} />
                <SearchField value={search} onChange={(v) => { setSearch(v); setCount(PAGE); }} placeholder={t("Client, invoice # or note")} label={t("Search payments")} />
                <button type="button" className={p.ghost} onClick={exportCsv} disabled={!shown.length}><Icon name="download" size={16} />{t("Download")}</button>
              </div>
            </section>

            <div className={p.pairWide}>
              <section aria-label={t("Payments by day")}>
                {visible.length ? (
                  <>
                    {days.map((g) => {
                      const words = dayWords(g.day, today);
                      const near = g.day === today || daysBetween(g.day, today) === 1;
                      return (
                        <section key={g.day} className={p.dayGroup} aria-label={words}>
                          <h3 className={p.day}>
                            {words}
                            {near && <span>{new Date(`${g.day}T12:00:00Z`).toLocaleDateString(dateLocale(), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })}</span>}
                            <span className={p.gap} />
                            <span>{formatNumber(g.rows.length)} ·</span>
                            <b>{formatMoneyCents(sum(g.rows, (x) => Number(x.amount)))}</b>
                          </h3>
                          <ul className={cx("rel", p.pays)}>{g.rows.map((x) => <PaymentRow key={x.id} p={x} time />)}</ul>
                        </section>
                      );
                    })}
                    <div className={p.foot}>
                      <span>
                        {visible.length < shown.length ? t("{shown} of {total}", { shown: formatNumber(visible.length), total: paymentCount(shown.length) }) : paymentCount(shown.length)}
                        {visible.length < shown.length && <> · <button type="button" className={p.footMore} onClick={() => setCount(count + PAGE)}>{t("Show {count} more", { count: formatNumber(Math.min(PAGE, shown.length - visible.length)) })}</button></>}
                      </span>
                      <span className={p.gap} />
                      <span><b>{formatMoneyCents(sum(shown, (x) => Number(x.amount)))}</b> {t("in all")}</span>
                    </div>
                  </>
                ) : (
                  <EmptyState icon="dollar" title={term ? t("No payments match “{search}”", { search: search.trim() }) : current.key === "all" ? t("No payments in this period") : noPayments}>
                    {term ? t("Try a client's name, an invoice number or part of a note.") : t("Payments show here as they come in, by card, bank transfer, check or cash.")}
                  </EmptyState>
                )}
              </section>

              <Part title={t("Who owes you")} count={owing.length ? clientCount(owing.length) : undefined} note={t("as of today")}>
                {owedRows.length ? (
                  <>
                    <ul className={cx("rel", p.list)} aria-label={t("Who owes you, by {sort}", { sort: sortLower })}>
                      {owedShown.map((r) => {
                        const late = r.oldest && r.oldest < today ? daysBetween(r.oldest, today) : 0;
                        return (
                          <li key={r.id} className={p.item} data-kind="owe">
                            <span className={p.who}>
                              <b><Link className={p.cover} to={`/clients/${r.id}`}>{r.name}</Link></b>
                              <span>{r.oldest ? t("{invoices} · oldest due {date}", { invoices: openInvoiceCount(r.count), date: datesWords(r.oldest, r.oldest, today) }) : openInvoiceCount(r.count)}</span>
                            </span>
                            <span className={p.tag} data-tone={late ? lateTone(late) : "ok"}>{late ? t.plural(late, { one: "{count} day late", other: "{count} days late" }, { count: formatNumber(late) }) : t("Not due yet")}</span>
                            <span className={p.amt}>{formatMoney(r.balance)}</span>
                          </li>
                        );
                      })}
                    </ul>
                    <div className={p.foot}>
                      <span>
                        {owedRest.length > 0 && !owedAll && <>{t.plural(owedRest.length, { one: "{count} more client", other: "{count} more clients" }, { count: formatNumber(owedRest.length) })}, {formatMoney(sum(owedRest, (r) => r.balance))} · </>}
                        {owedRest.length > 0 && <button type="button" className={p.footMore} onClick={() => setOwedAll(!owedAll)} aria-expanded={owedAll}>{owedAll ? t("Show fewer") : t("Show all")}</button>}
                      </span>
                      <span className={p.gap} />
                      <Menu
                        items={OWED_SORTS.map((s) => ({ label: t(s.label), checked: s.key === owedSort, onSelect: () => setOwedSort(s.key) }))}
                        label={t("Sort by {label}", { label: sortLabel })}
                        title={t("Sort by")}
                        triggerClassName={p.footBtn}
                        trigger={<><Icon name="sort" size={15} />{sortLabel}</>}
                      />
                      <button type="button" className={p.footBtn} onClick={exportOwed}><Icon name="download" size={15} />{t("Download")}</button>
                    </div>
                  </>
                ) : (
                  <p className={p.empty}>{t("Nothing owed.")}</p>
                )}
              </Part>
            </div>
          </div>
        );
      }}
    </TabBody>
  );
}
