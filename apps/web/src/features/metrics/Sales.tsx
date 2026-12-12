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
import { both, TabBody, useTeam } from "../finance/shared";
import { leadSource } from "../marketing/website";
import { Bars, CellBar, Columns, Face, Fig, Head, Keys, Lead, Split, Table, type Part } from "./Parts";
import { percentChange, pointsChange, quoteTotals, ratio, WAITING, WON, eachUnit } from "./metricsData";
import { personOf, SourceName, sourceColorList, type Member } from "./people";
import s from "./Metrics.module.css";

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
        const t = quoteTotals(d.quotes);
        const b = before.data && !before.isPlaceholderData ? quoteTotals(before.data) : null;
        const after = (shown: string) => `on the ${formatNumber(range.days)} days before, ${shown}`;
        const tz = company.timezone;
        const wonOf = (q: { status: string }) => WON.has(q.status);
        const weeks = [
          bucketize(d.quotes.filter(wonOf), buckets, (q) => q.sent_at, (q) => Number(q.total), tz),
          bucketize(d.quotes.filter((q) => WAITING.has(q.status)), buckets, (q) => q.sent_at, (q) => Number(q.total), tz),
          bucketize(d.quotes.filter((q) => q.status === "lost"), buckets, (q) => q.sent_at, (q) => Number(q.total), tz),
        ];
        const parts: Part[] = [
          { key: "won", label: "Won", value: t.won, color: "var(--quote)" },
          { key: "waiting", label: "Waiting", value: t.waiting, color: "var(--mt-wait)" },
          { key: "lost", label: "Lost", value: t.lost, color: "var(--border-strong)" },
          ...(t.other ? [{ key: "archived", label: "Archived", value: t.other, color: "var(--fill-3)" }] : []),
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
        const reasonRows = [...reasons].sort((x, y) => Number(x[0] === "") - Number(y[0] === "") || y[1] - x[1]).map(([r, n]) => ({ key: r || "none", label: r || "No reason given", value: n, shown: formatNumber(n), quiet: r === "" }));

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

        const share = ratio(t.won, t.sent);
        const shareBefore = b ? ratio(b.won, b.sent) : null;
        return (
          <div className={s.body}>
            <div className={s.top}>
              <div className={s.main}>
                <Lead caption={`Won from quotes sent in these ${formatNumber(range.days)} days`} value={formatMoney(t.wonValue)} delta={b && percentChange(t.wonValue, b.wonValue)} after={b && after(formatMoney(b.wonValue))}>
                  <p className={s.text}>
                    {t.sent === 0
                      ? "No quotes were sent in these dates."
                      : `from ${formatNumber(t.won)} of the ${formatNumber(t.sent)} ${t.sent === 1 ? "quote" : "quotes"} sent.${t.waiting ? ` ${formatNumber(t.waiting)} more, worth ${formatMoney(t.waitingValue)}, ${t.waiting === 1 ? "is" : "are"} waiting on an answer.` : ""}`}
                  </p>
                  {t.sent > 0 && (
                    <>
                      <Split label={`${formatNumber(t.sent)} quotes`} parts={parts} />
                      <Keys parts={parts} />
                    </>
                  )}
                </Lead>
                <section aria-labelledby="sales-weeks">
                  <Head id="sales-weeks" title={`What was quoted ${eachUnit(buckets)}`} note="by how it turned out" />
                  <Columns
                    buckets={buckets}
                    series={[{ key: "won", label: "Won", color: "var(--quote)" }, { key: "waiting", label: "Waiting on an answer", color: "var(--mt-wait)" }, { key: "lost", label: "Lost", hatched: true }]}
                    values={buckets.map((_, i) => weeks.map((w) => w[i] ?? 0))}
                    format={formatMoney}
                    tick={formatMoneyCompact}
                    label={`Quoted value ${eachUnit(buckets)}, by how it turned out`}
                  />
                  <Keys figures={false} parts={[{ key: "won", label: "Won", value: 0, color: "var(--quote)" }, { key: "waiting", label: "Waiting on an answer", value: 0, color: "var(--mt-wait)" }, { key: "lost", label: "Lost", value: 0, hatched: true }]} />
                </section>
              </div>
              <aside className={s.side} aria-label="Sales figures">
                <Fig label="Quotes won" value={pctText(share)} delta={b && pointsChange(share, shareBefore)} note={`${formatNumber(t.won)} won · ${formatNumber(t.lost)} lost · ${formatNumber(t.waiting)} waiting`} />
                <Fig label="Average quote" value={t.sent ? formatMoney(t.sentValue / t.sent) : "–"} delta={b && b.sent ? percentChange(t.sent ? t.sentValue / t.sent : 0, b.sentValue / b.sent) : null} note={`${formatNumber(t.sent)} sent, ${formatMoney(t.sentValue)} in all`} />
                <Fig label="Days to approval" value={t.approvalDays === null ? "None yet" : formatNumber(t.approvalDays, 1)} delta={b && t.approvalDays !== null && b.approvalDays !== null ? percentChange(t.approvalDays, b.approvalDays, "down") : null} note={t.approvalDays === null ? "No quotes approved yet" : "from sent to approved, on average"} />
                <Fig label="Waiting on an answer" value={formatMoney(t.waitingValue)} note={<>{formatNumber(t.waiting)} {t.waiting === 1 ? "quote" : "quotes"} · <Link to="/pipeline">Open pipeline</Link></>} />
              </aside>
            </div>

            <div className={`${s.pair} ${s.pairWide}`}>
              <section className={s.part} aria-labelledby="sales-people">
                <Head id="sales-people" title="By salesperson" />
                <Table
                  label="By salesperson"
                  rows={sellers}
                  rowKey={(r) => r.id}
                  filename={`sales-by-person-${range.from}-to-${range.to}`}
                  initialSort={{ key: "value", desc: true }}
                  empty="No quotes sent in these dates"
                  note={named ? `${formatNumber(named)} ${named === 1 ? "person" : "people"} sent quotes` : undefined}
                  cols={[
                    { key: "name", label: "Salesperson", width: "34%", value: (r) => r.who?.name ?? "Unassigned", render: (r) => <span className={s.who}><Face who={r.who} /><span>{r.who?.name ?? "Unassigned"}<span className={s.whoSub}>{r.who ? r.who.role : "No salesperson set"}</span></span></span> },
                    { key: "sent", label: "Sent", num: true, width: "10%", phone: false, value: (r) => r.sent },
                    { key: "won", label: "Won", num: true, width: "10%", phone: false, value: (r) => r.won },
                    { key: "rate", label: "Won of sent", width: "28%", value: (r) => (r.sent ? Math.round((r.won / r.sent) * 100) : 0), render: (r) => <CellBar value={r.sent ? r.won / r.sent : 0} max={maxRate || 1} color="var(--quote)">{pctText(ratio(r.won, r.sent))}</CellBar> },
                    { key: "value", label: "Won value", num: true, width: "18%", value: (r) => Math.round(r.value * 100) / 100, render: (r) => <b>{formatMoney(r.value)}</b> },
                  ]}
                />
              </section>
              <section className={s.part} aria-labelledby="sales-lost">
                <Head id="sales-lost" title="Why quotes were lost" count={t.lost ? formatNumber(t.lost) : undefined} />
                <Bars label="Why quotes were lost" rows={reasonRows} color="var(--quote)" empty="No quotes were lost in these dates." />
              </section>
            </div>

            <section aria-labelledby="sales-sources">
              <Head id="sales-sources" title="Where the won work came from" count={sourceRows.length ? `${formatNumber(sourceRows.length)} ${sourceRows.length === 1 ? "source" : "sources"}` : undefined} note="a client's quotes count toward how they first found you" />
              <Table
                label="Where the won work came from"
                rows={sourceRows}
                rowKey={(r) => r.source}
                filename={`lead-sources-${range.from}-to-${range.to}`}
                initialSort={{ key: "value", desc: true }}
                empty="No new clients or quotes in these dates"
                note={sourceRows.some((r) => r.source.startsWith("Website form · ")) ? "Website form leads are split by where their visit came from" : "Website form leads are split by where their visit came from, once your website counts visits"}
                total={["All sources", formatNumber(d.clients.length), formatNumber(t.sent), formatNumber(t.won), formatMoney(t.wonValue)]}
                cols={[
                  { key: "source", label: "Source", width: "30%", value: (r) => r.source, render: (r) => <span className={s.barName}><SourceName name={r.source} /></span> },
                  { key: "clients", label: "New clients", num: true, width: "12%", phone: false, value: (r) => r.clients },
                  { key: "quotes", label: "Quotes sent", num: true, width: "12%", value: (r) => r.quotes },
                  { key: "won", label: "Won", num: true, width: "10%", phone: false, value: (r) => r.won },
                  { key: "value", label: "Won value", width: "36%", totalEnd: true, value: (r) => Math.round(r.value * 100) / 100, render: (r) => <CellBar value={r.value} max={maxSource} color={colors.get(r.source) ?? "var(--src-other)"}>{formatMoney(r.value)}</CellBar> },
                ]}
              />
            </section>
          </div>
        );
      }}
    </TabBody>
  );
}
