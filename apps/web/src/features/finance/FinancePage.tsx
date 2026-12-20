/**
 * Finance (Finance-Overview, -Payments, -Profit and -Services.dc.html): money in, money owed and
 * profit over one date range, each figure against the same length of time before. The Overview
 * leads with what was collected (or net after fees, or invoiced) as a running total against the
 * period before, what's owed, past due and on the way to the bank down the side with the year's
 * goal; then how it was paid, unpaid invoices by lateness and how long invoices take to be paid;
 * then the past-due invoices (with Remind all), the clients who paid the most and the latest
 * payments. Sales, work, team and client figures are on Metrics. Owners and office staff who see invoices.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { cx } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { NoAccess } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { dateLocale, formatMoney, formatMoneyCents, formatMoneyCompact, formatNumber, todayIn } from "@/lib/format";
import { everyRow } from "@/lib/paging";
import { can, hasRole, useSession } from "@/lib/session";
import { addDays, localDate } from "@crewtavo/core/time";
import { agingBuckets, previousRange } from "@crewtavo/core/reports";
import { RemindAllButton } from "../invoices/InvoiceTools";
import { beforeWords, collectedWords, dayTicks, daysBetween, lateTone, waitGroups } from "./figures";
import { RevenueGoal } from "./goals";
import { ClientMark, Delta, Part, partStyles as p, RunningChart, ShareColumns, SideFigure, SplitRows, type RunPoint, type Share } from "./parts";
import { methodShares, PaymentRow, usePayments } from "./payments";
import { PaymentsTab } from "./PaymentsTab";
import { ProfitTab } from "./ProfitTab";
import { bucketize, bucketizeShifted, bucketsFor, shortDate, type Range } from "./range";
import { ServicesTab } from "./ServicesTab";
import { both, clientCount, datesWords, invoiceCount, openInvoiceCount, paymentCount, dayCount, RangeHeader, rangeQuery, sum, TabBody, TabPanel, useRangeParams } from "./shared";
import { msg, t } from "@/lib/i18n";

const TABS = [
  { key: "overview", label: msg("Overview") },
  { key: "payments", label: msg("Payments") },
  { key: "profit", label: msg("Profit") },
  { key: "services", label: msg("Services") },
] as const;
type TabKey = (typeof TABS)[number]["key"];
type OpenTab = (tab: TabKey) => void;
/** Tabs that moved to Metrics; old links to them still land. */
const METRICS_TABS = ["sales", "work", "team", "clients"];

/** When a deposit lands or landed, mid-sentence: "today", "tomorrow", "yesterday", or "Mon, Nov 24" (with the year from another one). */
const bankDay = (day: string, today: string) => {
  if (day === today) return t("today");
  if (day === addDays(today, 1)) return t("tomorrow");
  if (day === addDays(today, -1)) return t("yesterday");
  return new Date(`${day}T12:00:00Z`).toLocaleDateString(dateLocale(), { weekday: "short", month: "short", day: "numeric", year: day.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric", timeZone: "UTC" });
};
const monthName = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString(dateLocale(), { month: "short", timeZone: "UTC" });

export function FinancePage() {
  const session = useSession();
  const state = useRangeParams();
  const { params, range, update } = state;
  // Payments was called Money; old links still open it.
  const asked = params.get("tab") === "money" ? "payments" : params.get("tab");
  if (asked && METRICS_TABS.includes(asked)) return <Navigate to={`/metrics?${params}`} replace />;
  if (!hasRole(session, "admin", "office") || !can(session, "reports") || !can(session, "invoices")) return <NoAccess title={t("Finance")} />;
  const tab = (TABS.find((t) => t.key === asked)?.key ?? "overview") as TabKey;
  const openTab: OpenTab = (t) => {
    update({ tab: t === "overview" ? null : t });
    window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  return (
    <>
      <RangeHeader title={t("Finance")} state={state} tabs={TABS} tab={tab} compared />
      <TabPanel tab={tab}>
        {tab === "overview" && <Overview range={range} openTab={openTab} />}
        {tab === "payments" && <PaymentsTab range={range} />}
        {tab === "profit" && <ProfitTab range={range} />}
        {tab === "services" && <ServicesTab range={range} />}
      </TabPanel>
    </>
  );
}

/* ------------------------------------------------------------------ Overview */

const FIGURES = {
  collected: { label: msg("Collected"), chart: msg("Collected so far"), info: msg("Payments received, less refunds. Tips aren't included.") },
  net: { label: msg("Net after fees"), chart: msg("Net after fees so far"), info: msg("Collected, less card and bank processing fees: roughly what reaches your bank.") },
  invoiced: { label: msg("Invoiced"), chart: msg("Invoiced so far"), info: msg("Invoices issued, not counting drafts or voided invoices.") },
} as const;
type Figure = keyof typeof FIGURES;

/** Unpaid invoices by how late: grey not yet due, then amber, orange, dark red and red. */
const AGING: Record<string, { label?: string; color: string; tone?: Share["tone"] }> = {
  current: { label: msg("Not due yet"), color: "var(--border-strong)" },
  "30": { label: msg("1–30 days late"), color: "var(--late1)", tone: "late1" },
  "60": { label: msg("31–60 days late"), color: "var(--late2)", tone: "late2" },
  "90": { label: msg("61–90 days late"), color: "var(--late4)", tone: "late4" },
  "90+": { label: msg("Over 90 days late"), color: "var(--late3)", tone: "late3" },
};

function Overview({ range, openTab }: { range: Range; openTab: OpenTab }) {
  const { company } = useSession();
  const cid = company.id;
  const tz = company.timezone;
  const [figure, setFigure] = useState<Figure>("collected");
  const prev = previousRange(range);
  const payments = usePayments(range);
  const rest = useQuery({
    queryKey: ["finance", cid, "overview", range.from, range.to],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const db = supabase();
      const [before, invoices, open, quotes, payouts] = await Promise.all([
        everyRow(() => db.from("payments").select("amount, fee_amount, received_at").eq("company_id", cid).gte("received_at", prev.start).lt("received_at", prev.end)),
        everyRow(() => db.from("invoices").select("total, issued_on").eq("company_id", cid).not("status", "in", "(draft,void)").gte("issued_on", prev.from).lte("issued_on", range.to)),
        everyRow(() => db.from("invoices").select("id, number, subject, balance_due, due_on, client:clients(id, display_name)").eq("company_id", cid).in("status", ["sent", "partially_paid", "overdue"])),
        everyRow(() => db.from("quotes").select("status, total, sent_at").eq("company_id", cid).gte("sent_at", prev.start).lt("sent_at", range.end)),
        db.from("payouts").select("amount, status, arrival_on").eq("company_id", cid).order("arrival_on", { ascending: false }).limit(12),
      ]);
      return { before, invoices, open, quotes, payouts: unwrap(payouts) };
    },
  });
  const buckets = bucketsFor(range);
  const today = todayIn(tz);
  const before = beforeWords(range.days);
  return (
    <TabBody query={both(payments, rest)} skeleton={<OverviewSkeleton />}>
      {([pay, d]) => {
        const amount = (x: { amount: number | string }) => Number(x.amount);
        const net = (x: { amount: number | string; fee_amount: number | string | null }) => Number(x.amount) - Number(x.fee_amount ?? 0);
        const invoicedNow = d.invoices.filter((i) => i.issued_on >= range.from);
        const invoicedBefore = d.invoices.filter((i) => i.issued_on < range.from);
        const total = (i: { total: number | string }) => Number(i.total);
        const series: Record<Figure, { now: number[]; before: number[] }> = {
          collected: { now: bucketize(pay, buckets, (x) => x.received_at, amount, tz), before: bucketizeShifted(d.before, buckets, (x) => x.received_at, amount, tz, range.days) },
          net: { now: bucketize(pay, buckets, (x) => x.received_at, net, tz), before: bucketizeShifted(d.before, buckets, (x) => x.received_at, net, tz, range.days) },
          invoiced: { now: bucketize(invoicedNow, buckets, (i) => i.issued_on, total, tz), before: bucketizeShifted(invoicedBefore, buckets, (i) => i.issued_on, total, tz, range.days) },
        };
        const totals: Record<Figure, { now: number; before: number }> = {
          collected: { now: sum(pay, amount), before: sum(d.before, amount) },
          net: { now: sum(pay, net), before: sum(d.before, net) },
          invoiced: { now: sum(invoicedNow, total), before: sum(invoicedBefore, total) },
        };
        const received = pay.filter((x) => Number(x.amount) > 0);
        const refunds = pay.filter((x) => Number(x.amount) < 0);
        const fees = sum(pay, (x) => Number(x.fee_amount ?? 0));
        const methods = methodShares(pay);
        const paidIn = sum(methods.filter((m) => !m.aside), (m) => m.value);
        const owed = sum(d.open, (i) => Number(i.balance_due));
        const late = d.open.filter((i) => i.due_on && i.due_on < today && Number(i.balance_due) > 0).sort((a, b) => a.due_on!.localeCompare(b.due_on!));
        const oldest = late.length ? daysBetween(late[0]!.due_on!, today) : 0;
        const coming = d.payouts.filter((x) => x.status === "pending" || x.status === "in_transit");
        const deposited = d.payouts.find((x) => x.status === "paid");
        const quotesNow = d.quotes.filter((q) => q.sent_at && q.sent_at >= range.start);
        const wonNow = quotesNow.filter((q) => q.status === "approved" || q.status === "converted");
        // How long invoices took to be paid: issue date to payment date.
        const waits = received.filter((x) => x.invoice?.issued_on).map((x) => ({ amount: Number(x.amount), days: Math.max(0, daysBetween(x.invoice!.issued_on!, localDate(new Date(x.received_at), tz))) }));
        const avgWait = waits.length ? sum(waits, (w) => w.days) / waits.length : null;
        const payers = new Map<string, { id: string; name: string; count: number; paid: number }>();
        for (const x of pay) {
          if (!x.client) continue;
          const row = payers.get(x.client.id) ?? { id: x.client.id, name: x.client.display_name, count: 0, paid: 0 };
          row.paid += Number(x.amount);
          if (Number(x.amount) > 0) row.count++;
          payers.set(x.client.id, row);
        }
        const top = [...payers.values()].filter((c) => c.paid > 0).sort((a, b) => b.paid - a.paid).slice(0, 5);
        const aging: Share[] = agingBuckets(d.open, today).map((b) => ({ key: b.key, label: t(AGING[b.key]?.label ?? b.label), count: b.count, value: b.amount, color: AGING[b.key]?.color ?? "var(--border-strong)", tone: AGING[b.key]?.tone }));
        const now = totals[figure].now;
        const words =
          figure === "collected"
            ? collectedWords({ payments: received.length, refunds: refunds.length, top: methods[0] && !methods[0].aside && paidIn ? { method: methods[0].key, share: methods[0].value / paidIn } : null, wait: avgWait })
            : figure === "net"
              ? t("after {fees} in card and bank fees, from {collected} collected.", { fees: formatMoneyCents(fees), collected: formatMoney(totals.collected.now) })
              : t("on {invoices}, paid or not.", { invoices: invoiceCount(invoicedNow.length) });
        // The running totals, a point at the end of each bucket; this period's stop at today.
        let a = 0;
        let b = 0;
        const points: RunPoint[] = buckets.map((bk, i) => {
          a += series[figure].now[i] ?? 0;
          b += series[figure].before[i] ?? 0;
          const end = bk.from <= today && bk.to > today ? today : bk.to;
          return { x: (daysBetween(range.from, end) + 1) / range.days, now: bk.from <= today ? a : null, before: b, title: bk.title };
        });
        const ticks = dayTicks(range.from, range.to).map((t) => ({ x: t.x, label: t.month ? monthName(t.day) : shortDate(t.day) }));
        return (
          <div className={p.fx}>
            <div className={p.lead}>
              <section className={p.leadMain} aria-label={t(FIGURES[figure].label)}>
                <div className={p.leadTop}>
                  <div className="segmented" role="group" aria-label={t("Figure to show")}>
                    {(Object.keys(FIGURES) as Figure[]).map((k) => (
                      <button key={k} type="button" aria-pressed={figure === k} title={t(FIGURES[k].info)} onClick={() => setFigure(k)}>{t(FIGURES[k].label)}</button>
                    ))}
                  </div>
                  <div className={p.hero}>
                    <span className={p.heroValue}>{formatMoney(now)}</span>
                    <Delta now={now} before={totals[figure].before} period={before} />
                  </div>
                  <p className={p.words}>{words}</p>
                </div>
                <Part title={t(FIGURES[figure].chart)} note={t("a running total, against {before}", { before })}>
                  <RunningChart
                    key={figure}
                    points={points}
                    dates={ticks}
                    label={t("{chart}: {nowAmount} in {currentDates}, against {beforeAmount} in {before}, {beforeDates}", { chart: t(FIGURES[figure].chart), nowAmount: formatMoney(now), currentDates: datesWords(range.from, range.to, today), beforeAmount: formatMoney(totals[figure].before), before, beforeDates: datesWords(prev.from, prev.to, today) })}
                    nowWord={range.days === 1 ? t("This day") : t.plural(range.days, { one: "These {count} days", other: "These {count} days" }, { count: formatNumber(range.days) })}
                    beforeWord={before.charAt(0).toUpperCase() + before.slice(1)}
                    tick={formatMoneyCompact}
                  />
                </Part>
              </section>
              <aside className={p.side} aria-label={t("What you're owed")}>
                <SideFigure label={t("Owed to you")} value={formatMoney(owed)} note={<>{openInvoiceCount(d.open.length)} · <Link className={p.link} to="/invoices">{t("View")}</Link></>} />
                <SideFigure
                  label={t("Past due")}
                  value={formatMoney(sum(late, (i) => Number(i.balance_due)))}
                  tone={late.length ? "danger" : undefined}
                  note={late.length ? <>{t("{invoices}, the oldest {days} late", { invoices: invoiceCount(late.length), days: dayCount(oldest) })} · <Link className={p.link} to="/invoices?status=overdue">{t("View")}</Link></> : t("Nothing late")}
                />
                {coming.length > 0 ? (
                  <SideFigure label={t("On the way to your bank")} value={formatMoney(sum(coming, (x) => Number(x.amount)))} note={<>{t("Arrives {day}", { day: bankDay(coming.map((x) => x.arrival_on).sort()[0]!, today) })} · <Link className={p.link} to="/payouts">{t("Deposits")}</Link></>} />
                ) : deposited ? (
                  <SideFigure label={t("Last deposit")} value={formatMoney(Number(deposited.amount))} note={<>{t("Deposited {day}", { day: bankDay(deposited.arrival_on, today) })} · <Link className={p.link} to="/payouts">{t("Deposits")}</Link></>} />
                ) : null}
                <RevenueGoal />
              </aside>
            </div>

            <div className={p.three}>
              <Part title={t("How it was paid")} count={received.length ? paymentCount(received.length) : undefined}>
                <SplitRows parts={methods} label={t("Payments by how they were paid")} empty={t("No payments in this period")} />
              </Part>
              <Part title={t("Unpaid invoices")} count={formatMoney(owed)}>
                <SplitRows parts={aging} shares={false} label={t("Unpaid invoices by how late they are")} />
              </Part>
              <Part title={t("Time to get paid")} count={avgWait === null ? undefined : t("{days} on average", { days: dayCount(Math.round(avgWait)) })}>
                {waits.length ? <ShareColumns groups={waitGroups(waits)} label={t("Invoice payments by how long they took")} /> : <p className={p.empty}>{t("No invoice payments in this period")}</p>}
                <div className={p.also}>
                  <Link to={`/metrics?tab=sales&${rangeQuery(range)}`}>{t("Quotes won")}</Link>
                  <span>{quotesNow.length ? <><b>{t("{won} of {sent}", { won: formatNumber(wonNow.length), sent: formatNumber(quotesNow.length) })}</b> · {Math.round((wonNow.length / quotesNow.length) * 100)}%</> : t("None sent")}</span>
                </div>
              </Part>
            </div>

            <div className={p.pair}>
              <Part title={t("Past due")} count={late.length || undefined} action={late.length > 0 && <span className={p.remind}><RemindAllButton ids={late.map((i) => i.id)} /></span>}>
                {late.length ? (
                  <>
                    <ul className={cx("rel", p.list)} aria-label={t("Past due invoices, oldest first")}>
                      {late.slice(0, 7).map((i) => {
                        const n = daysBetween(i.due_on!, today);
                        return (
                          <li key={i.id} className={p.item}>
                            <span className={p.num}>#{i.number}</span>
                            <span className={p.who}>
                              <b><Link className={p.cover} to={`/invoices/${i.id}`}>{i.client?.display_name ?? t("Invoice #{number}", { number: i.number })}</Link></b>
                              <span>{[i.subject?.trim(), t("due {date}", { date: datesWords(i.due_on!, i.due_on!, today) })].filter(Boolean).join(" · ")}</span>
                            </span>
                            <span className={p.tag} data-tone={lateTone(n)}>{t("{days} late", { days: dayCount(n) })}</span>
                            <span className={p.amt}>{formatMoneyCents(i.balance_due)}</span>
                          </li>
                        );
                      })}
                    </ul>
                    {late.length > 7 && (
                      <div className={p.foot}>
                        <span>{t("{invoices}, {amount}", { invoices: t.plural(late.length - 7, { one: "{count} more invoice", other: "{count} more invoices" }, { count: formatNumber(late.length - 7) }), amount: formatMoney(sum(late.slice(7), (i) => Number(i.balance_due))) })}</span>
                        <span className={p.gap} />
                        <Link className={p.footBtn} to="/invoices?status=overdue">{t("View all {count}", { count: formatNumber(late.length) })}</Link>
                      </div>
                    )}
                  </>
                ) : (
                  <p className={p.empty}>{t("Every invoice is within its terms.")}</p>
                )}
              </Part>
              <Part title={t("Top clients by spend")} count={payers.size ? t("{clients} paid", { clients: clientCount(payers.size) }) : undefined}>
                {top.length ? (
                  <ul className={cx("rel", p.list)} aria-label={t("Who paid you the most in this period")}>
                    {top.map((c) => (
                      <li key={c.id} className={p.item} data-kind="people">
                        <ClientMark id={c.id} name={c.name} />
                        <span className={p.who}>
                          <b><Link className={p.cover} to={`/clients/${c.id}`}>{c.name}</Link></b>
                          <span>{paymentCount(c.count)}</span>
                        </span>
                        <span className={p.meter} aria-hidden="true"><i style={{ width: `${(c.paid / top[0]!.paid) * 100}%` }} /></span>
                        <span className={p.amt}>{formatMoney(c.paid)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className={p.empty}>{t("No payments in this period.")}</p>
                )}
              </Part>
            </div>

            <Part title={t("Recent payments")} action={pay.length > 0 && <button type="button" onClick={() => openTab("payments")}>{t("View all")}</button>}>
              {pay.length ? <ul className={cx("rel", p.pays)} aria-label={t("Recent payments")}>{pay.slice(0, 6).map((x) => <PaymentRow key={x.id} p={x} />)}</ul> : <p className={p.empty}>{t("No payments in this period.")}</p>}
            </Part>
          </div>
        );
      }}
    </TabBody>
  );
}

function OverviewSkeleton() {
  return (
    <div className={p.fx} aria-hidden="true">
      <div className={p.lead}>
        <div className={p.leadMain}>
          <div className={p.leadTop}>
            <Skeleton width={280} height={36} radius={10} />
            <Skeleton width={240} height={44} />
            <Skeleton width="70%" height={14} />
          </div>
          <Skeleton height={252} radius={8} />
        </div>
        <div className={p.side}>
          {[0, 1, 2].map((i) => <div key={i} className={p.fig}><Skeleton width="45%" height={12} /><Skeleton width="60%" height={26} /></div>)}
        </div>
      </div>
    </div>
  );
}
