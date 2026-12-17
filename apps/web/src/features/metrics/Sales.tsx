/**
 * Metrics → Sales (Metrics-Sales.dc.html): what was won from the quotes sent in the range, against
 * the same length of time before it, with how many were won, are waiting and were lost; what was
 * quoted each day, week or month by how it turned out; beside it the share won, the average quote,
 * the days to approval and what's waiting on an answer (to the pipeline). Then each salesperson's
 * quotes, why quotes were lost, and where the won work came from, each source with its real logo.
 */
import { previousRange } from "@crewtavo/core/reports";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { supabase } from "@/lib/api";
import { formatMoney, formatMoneyCompact, formatNumber } from "@/lib/format";
import { everyRow } from "@/lib/paging";
import { useSession } from "@/lib/session";
import { bucketize, bucketsFor, type Range } from "../finance/range";
import { both, quoteCount, TabBody, useTeam } from "../finance/shared";
import { leadSource } from "../marketing/website";
import { Bars, CellBar, Columns, Face, Fig, Head, Keys, Lead, Split, Table, type Part } from "./Parts";
import { percentChange, pointsChange, quoteTotals, ratio, WAITING, WON, eachUnit } from "./metricsData";
import { leadSourceText, personOf, SourceName, sourceColorList, type Member } from "./people";
import s from "./Metrics.module.css";
import { t } from "@/lib/i18n";
import { beforeWords } from "../finance/figures";

const QUOTE_FIELDS = "id, status, total, sent_at, approved_at, salesperson_id, created_by, lost_reason, client:clients(lead_source, requests(web_visit))";

const pctText = (n: number | null) => (n === null ? "–" : `${Math.round(n * 100)}%`);

export function Sales({ range }: { range: Range }) {
  const { company } = useSession();
  const cid = company.id;
  const team = useTeam();
  const query = useQuery({
    queryKey: ["metrics", cid, "sales", range.from, range.to],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const db = supabase();
      const [quotes, clients] = await Promise.all([
        everyRow(() => db.from("quotes").select(QUOTE_FIELDS).eq("company_id", cid).gte("sent_at", range.start).lt("sent_at", range.end)),
        everyRow(() => db.from("clients").select("id, lead_source, status, requests(web_visit)").eq("company_id", cid).gte("created_at", range.start).lt("created_at", range.end)),
      ]);
      return { quotes, clients };
    },
  });
  // The same length of time just before: one more read, its quotes only, for the changes.
  const prev = previousRange(range);
  const before = useQuery({
    queryKey: ["metrics", cid, "sales-before", prev.from, prev.to],
    placeholderData: keepPreviousData,
    queryFn: () => everyRow(() => supabase().from("quotes").select("id, status, total, sent_at, approved_at").eq("company_id", cid).gte("sent_at", prev.start).lt("sent_at", prev.end)),
  });
  const buckets = bucketsFor(range);
  // The figures wait for the team list: drawn before it had loaded, every salesperson read
  // "Former team member", which is only for someone who really isn't on the team any more.
  return (
    <TabBody query={both(query, team)}>
      {([d, list]) => {
        const members = list as Member[];
        const quote = quoteTotals(d.quotes);
        const b = before.data && !before.isPlaceholderData ? quoteTotals(before.data) : null;
        const after = (shown: string) => t("on {period}, {shown}", { period: beforeWords(range.days), shown });
        const tz = company.timezone;
        const wonOf = (q: { status: string }) => WON.has(q.status);
        const weeks = [
          bucketize(d.quotes.filter(wonOf), buckets, (q) => q.sent_at, (q) => Number(q.total), tz),
          bucketize(d.quotes.filter((q) => WAITING.has(q.status)), buckets, (q) => q.sent_at, (q) => Number(q.total), tz),
          bucketize(d.quotes.filter((q) => q.status === "lost"), buckets, (q) => q.sent_at, (q) => Number(q.total), tz),
        ];
        const parts: Part[] = [
          { key: "won", label: t("Won"), value: quote.won, color: "var(--quote)" },
          { key: "waiting", label: t("Waiting"), value: quote.waiting, color: "var(--mt-wait)" },
          { key: "lost", label: t("Lost"), value: quote.lost, color: "var(--border-strong)" },
          ...(quote.other ? [{ key: "archived", label: t("Archived"), value: quote.other, color: "var(--fill-3)" }] : []),
        ];

        // Each salesperson (or whoever made the quote), and the quotes nobody was set on.
        const people = new Map<string, { id: string; sent: number; won: number; value: number; sentValue: number }>();
        for (const q of d.quotes) {
          const id = q.salesperson_id ?? q.created_by ?? "none";
          const row = people.get(id) ?? { id, sent: 0, won: 0, value: 0, sentValue: 0 };
          row.sent++;
          row.sentValue += Number(q.total);
          if (wonOf(q)) { row.won++; row.value += Number(q.total); }
          people.set(id, row);
        }
        const sellers = [...people.values()].map((r) => ({ ...r, who: r.id === "none" ? null : personOf(members, r.id) }));
        const named = sellers.filter((r) => r.who).length;

        // Why quotes were lost, most given first; "No reason given" last.
        const reasons = new Map<string, number>();
        for (const q of d.quotes) if (q.status === "lost") reasons.set(q.lost_reason?.trim() || "", (reasons.get(q.lost_reason?.trim() || "") ?? 0) + 1);
        const reasonRows = [...reasons].sort((x, y) => Number(x[0] === "") - Number(y[0] === "") || y[1] - x[1]).map(([r, n]) => ({ key: r || "none", label: r || t("No reason given"), value: n, shown: formatNumber(n), quiet: r === "" }));

        // Where the won work came from: a client's quotes count toward how they first found you.
        const sources = new Map<string, { source: string; clients: number; quotes: number; won: number; value: number }>();
        const row = (key: string) => sources.get(key) ?? { source: key, clients: 0, quotes: 0, won: 0, value: 0 };
        for (const c of d.clients) {
          const key = leadSource(c.lead_source, c.requests);
          sources.set(key, { ...row(key), clients: row(key).clients + 1 });
        }
        for (const q of d.quotes) {
          const key = leadSource(q.client?.lead_source, q.client?.requests);
          const r = row(key);
          sources.set(key, { ...r, quotes: r.quotes + 1, won: r.won + (wonOf(q) ? 1 : 0), value: r.value + (wonOf(q) ? Number(q.total) : 0) });
        }
        const sourceRows = [...sources.values()].sort((x, y) => y.value - x.value || y.won - x.won || y.clients - x.clients);
        const colors = new Map(sourceColorList(sourceRows.map((r) => r.source)).map((c, i) => [sourceRows[i]!.source, c]));
        const maxSource = Math.max(0, ...sourceRows.map((r) => r.value));
        const maxRate = Math.max(0, ...sellers.map((r) => (r.sent ? r.won / r.sent : 0)));

        const share = ratio(quote.won, quote.sent);
        const shareBefore = b ? ratio(b.won, b.sent) : null;
        return (
          <div className={s.body}>
            <div className={s.top}>
              <div className={s.main}>
                <Lead caption={t.plural(range.days, { one: "Won from quotes sent in these {count} days", other: "Won from quotes sent in these {count} days" }, { count: formatNumber(range.days) })} value={formatMoney(quote.wonValue)} delta={b && percentChange(quote.wonValue, b.wonValue)} after={b && after(formatMoney(b.wonValue))}>
                  <p className={s.text}>
                    {quote.sent === 0
                      ? t("No quotes were sent in these dates.")
                      : <>
                          {t("from {won} of the {sent} sent.", { won: formatNumber(quote.won), sent: quoteCount(quote.sent) })}
                          {quote.waiting ? <> {t.plural(quote.waiting, { one: "{count} more, worth {value}, is waiting on an answer.", other: "{count} more, worth {value}, are waiting on an answer." }, { count: formatNumber(quote.waiting), value: formatMoney(quote.waitingValue) })}</> : null}
                        </>}
                  </p>
                  {quote.sent > 0 && (
                    <>
                      <Split label={quoteCount(quote.sent)} parts={parts} />
                      <Keys parts={parts} />
                    </>
                  )}
                </Lead>
                <section aria-labelledby="sales-weeks">
                  <Head id="sales-weeks" title={t("What was quoted {unit}", { unit: eachUnit(buckets) })} note={t("by how it turned out")} />
                  <Columns
                    buckets={buckets}
                    series={[{ key: "won", label: t("Won"), color: "var(--quote)" }, { key: "waiting", label: t("Waiting on an answer"), color: "var(--mt-wait)" }, { key: "lost", label: t("Lost"), hatched: true }]}
                    values={buckets.map((_, i) => weeks.map((w) => w[i] ?? 0))}
                    format={formatMoney}
                    tick={formatMoneyCompact}
                    label={t("Quoted value {unit}, by how it turned out", { unit: eachUnit(buckets) })}
                  />
                  <Keys figures={false} parts={[{ key: "won", label: t("Won"), value: 0, color: "var(--quote)" }, { key: "waiting", label: t("Waiting on an answer"), value: 0, color: "var(--mt-wait)" }, { key: "lost", label: t("Lost"), value: 0, hatched: true }]} />
                </section>
              </div>
              <aside className={s.side} aria-label={t("Sales figures")}>
                <Fig label={t("Quotes won")} value={pctText(share)} delta={b && pointsChange(share, shareBefore)} note={t("{won} won · {lost} lost · {waiting} waiting", { won: formatNumber(quote.won), lost: formatNumber(quote.lost), waiting: formatNumber(quote.waiting) })} />
                <Fig label={t("Average quote")} value={quote.sent ? formatMoney(quote.sentValue / quote.sent) : "–"} delta={b && b.sent ? percentChange(quote.sent ? quote.sentValue / quote.sent : 0, b.sentValue / b.sent) : null} note={t("{count} sent, {value} in all", { count: formatNumber(quote.sent), value: formatMoney(quote.sentValue) })} />
                <Fig label={t("Days to approval")} value={quote.approvalDays === null ? t("None yet") : formatNumber(quote.approvalDays, 1)} delta={b && quote.approvalDays !== null && b.approvalDays !== null ? percentChange(quote.approvalDays, b.approvalDays, "down") : null} note={quote.approvalDays === null ? t("No quotes approved yet") : t("from sent to approved, on average")} />
                <Fig label={t("Waiting on an answer")} value={formatMoney(quote.waitingValue)} note={<>{quoteCount(quote.waiting)} · <Link to="/pipeline">{t("Open pipeline")}</Link></>} />
              </aside>
            </div>

            <div className={`${s.pair} ${s.pairWide}`}>
              <section className={s.part} aria-labelledby="sales-people">
                <Head id="sales-people" title={t("By salesperson")} />
                <Table
                  label={t("By salesperson")}
                  rows={sellers}
                  rowKey={(r) => r.id}
                  filename={`sales-by-person-${range.from}-to-${range.to}`}
                  initialSort={{ key: "value", desc: true }}
                  empty={t("No quotes sent in these dates")}
                  note={named ? t.plural(named, { one: "{count} person sent quotes", other: "{count} people sent quotes" }, { count: formatNumber(named) }) : undefined}
                  cols={[
                    { key: "name", label: t("Salesperson"), width: "34%", value: (r) => r.who?.name ?? t("Unassigned"), render: (r) => <span className={s.who}><Face who={r.who} /><span>{r.who?.name ?? t("Unassigned")}<span className={s.whoSub}>{r.who ? r.who.role : t("No salesperson set")}</span></span></span> },
                    { key: "sent", label: t("Sent"), num: true, width: "10%", phone: false, value: (r) => r.sent },
                    { key: "won", label: t("Won"), num: true, width: "10%", phone: false, value: (r) => r.won },
                    { key: "rate", label: t("Won of sent"), width: "28%", value: (r) => (r.sent ? Math.round((r.won / r.sent) * 100) : 0), render: (r) => <CellBar value={r.sent ? r.won / r.sent : 0} max={maxRate || 1} color="var(--quote)">{pctText(ratio(r.won, r.sent))}</CellBar> },
                    { key: "value", label: t("Won value"), num: true, width: "18%", value: (r) => Math.round(r.value * 100) / 100, render: (r) => <b>{formatMoney(r.value)}</b> },
                  ]}
                />
              </section>
              <section className={s.part} aria-labelledby="sales-lost">
                <Head id="sales-lost" title={t("Why quotes were lost")} count={quote.lost ? formatNumber(quote.lost) : undefined} />
                <Bars label={t("Why quotes were lost")} rows={reasonRows} color="var(--quote)" empty={t("No quotes were lost in these dates.")} />
              </section>
            </div>

            <section aria-labelledby="sales-sources">
              <Head id="sales-sources" title={t("Where the won work came from")} count={sourceRows.length ? t.plural(sourceRows.length, { one: "{count} source", other: "{count} sources" }, { count: formatNumber(sourceRows.length) }) : undefined} note={t("a client's quotes count toward how they first found you")} />
              <Table
                label={t("Where the won work came from")}
                rows={sourceRows}
                rowKey={(r) => r.source}
                filename={`lead-sources-${range.from}-to-${range.to}`}
                initialSort={{ key: "value", desc: true }}
                empty={t("No new clients or quotes in these dates")}
                note={sourceRows.some((r) => r.source.startsWith("Website form · ")) ? t("Website form leads are split by where their visit came from") : t("Website form leads are split by where their visit came from, once your website counts visits")}
                total={[t("All sources"), formatNumber(d.clients.length), formatNumber(quote.sent), formatNumber(quote.won), formatMoney(quote.wonValue)]}
                cols={[
                  { key: "source", label: t("Source"), width: "30%", value: (r) => leadSourceText(r.source), render: (r) => <span className={s.barName}><SourceName name={r.source} /></span> },
                  { key: "clients", label: t("New clients"), num: true, width: "12%", phone: false, value: (r) => r.clients },
                  { key: "quotes", label: t("Quotes sent"), num: true, width: "12%", value: (r) => r.quotes },
                  { key: "won", label: t("Won"), num: true, width: "10%", phone: false, value: (r) => r.won },
                  { key: "value", label: t("Won value"), width: "36%", totalEnd: true, value: (r) => Math.round(r.value * 100) / 100, render: (r) => <CellBar value={r.value} max={maxSource} color={colors.get(r.source) ?? "var(--src-other)"}>{formatMoney(r.value)}</CellBar> },
                ]}
              />
            </section>
          </div>
        );
      }}
    </TabBody>
  );
}
