/**
 * Metrics → Team (Metrics-Team.dc.html): the paid hours clocked in the range against the same
 * length of time before it, split by the kind of work each entry was clocked to (a visit, an
 * assessment, driving, the shop, a paid break, other work), and the hours each day, week or month
 * stacked the same way. Beside it the labor cost (with job costs), the hours waiting for approval (to
 * Timesheets), the share on visits, and who is clocked in now. Then each person's hours, where they
 * went, driving, the share approved and their labor cost, with a download.
 */
import { breakPay, isUnpaidBreak } from "@crewtavo/core/breaks";
import { previousRange, TIME_KIND_LABELS } from "@crewtavo/core/reports";
import { localDate } from "@crewtavo/core/time";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { StatusPill } from "@/components/ui/StatusPill";
import { supabase } from "@/lib/api";
import { formatMoney, formatNumber } from "@/lib/format";
import { everyRow } from "@/lib/paging";
import { can, useSession } from "@/lib/session";
import { bucketize, bucketsFor, hoursBetween, type Range } from "../finance/range";
import { both, hrs, longHours, personCount, TabBody, timeRates, useTeam } from "../finance/shared";
import { Columns, Face, Fig, Head, Keys, Lead, Split, Table, type Part } from "./Parts";
import { eachUnit, listWords, percentChange, pointsChange, ratio } from "./metricsData";
import { personOf, type Member, type Person } from "./people";
import s from "./Metrics.module.css";
import { t } from "@/lib/i18n";
import { beforeWords } from "../finance/figures";

/** The kinds of work, in the order they stack, each in its own color. */
const KINDS = [
  { key: "visit", color: "var(--job)" },
  { key: "assessment", color: "var(--mt-assess)" },
  { key: "drive", color: "var(--mk-review)" },
  { key: "shop", color: "var(--src-bid)" },
  { key: "break", color: "var(--mt-break)" },
  { key: "other", color: "var(--border-strong)" },
] as const;
type Kind = (typeof KINDS)[number]["key"];
const kindOf = (category: string): Kind => (KINDS.some((k) => k.key === category) ? (category as Kind) : "other");
const kindLabel = (k: Kind) => t(TIME_KIND_LABELS[k] ?? k);

interface Entry { id: string; user_id: string; started_at: string; ended_at: string | null; category: string; approved_at: string | null }
type Timed = Omit<Entry, "ended_at"> & { ended_at: string; labor_rate: number | null; running: boolean; paid: number };

/** A period's time entries and the pay rate each was costed at (only with job costs). */
export async function readTime(cid: string, costs: boolean, from: string, to: string) {
  const [rows, rates] = await Promise.all([
    everyRow(() => supabase().from("time_entries").select("id, user_id, started_at, ended_at, category, approved_at").eq("company_id", cid).gte("started_at", from).lt("started_at", to)),
    timeRates(costs, { from, to }),
  ]);
  return { rows: rows as Entry[], rates };
}

/** Each entry's paid hours: a running timer counts up to now, and a break the company doesn't pay for counts nothing. */
export function timed(rows: Entry[], rates: Record<string, number>, settings: unknown): Timed[] {
  const now = new Date().toISOString();
  const pay = breakPay(settings);
  return rows.map((e) => ({ ...e, labor_rate: rates[e.id] ?? null, running: !e.ended_at, ended_at: e.ended_at ?? now, paid: isUnpaidBreak(e, pay) ? 0 : hoursBetween(e.started_at, e.ended_at ?? now) }));
}

/** A period's hours added up: in all, by kind, waiting for approval, and their cost at each person's rate. */
export function totals(entries: Timed[], members: readonly Member[]) {
  const kinds = Object.fromEntries(KINDS.map((k) => [k.key, 0])) as Record<Kind, number>;
  let total = 0;
  let cost = 0;
  for (const e of entries) {
    total += e.paid;
    kinds[kindOf(e.category)] += e.paid;
    cost += e.paid * Number(e.labor_rate ?? members.find((m) => m.user_id === e.user_id)?.labor_rate ?? 0);
  }
  return { total, kinds, cost, onVisits: kinds.visit + kinds.assessment };
}

export function Team({ range }: { range: Range }) {
  const session = useSession();
  const { company } = session;
  const cid = company.id;
  const costs = can(session, "job_costs");
  const team = useTeam();
  const query = useQuery({
    queryKey: ["metrics", cid, "team", range.from, range.to],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { rows, rates } = await readTime(cid, costs, range.start, range.end);
      return timed(rows, rates, company.settings);
    },
  });
  // The same length of time just before: the same read again, for the changes.
  const prev = previousRange(range);
  const before = useQuery({
    queryKey: ["metrics", cid, "team-before", prev.from, prev.to],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { rows, rates } = await readTime(cid, costs, prev.start, prev.end);
      return timed(rows, rates, company.settings);
    },
  });
  const buckets = bucketsFor(range);
  // With the team list, as Sales waits for it: each person's name, and the pay rate their cost falls back to.
  return (
    <TabBody query={both(query, team)}>
      {([entries, list]) => {
        const members = list as Member[];
        const timeTotals = totals(entries, members);
        const b = before.data && !before.isPlaceholderData ? totals(before.data, members) : null;
        const shown = KINDS.filter((k) => timeTotals.kinds[k.key] > 0 || (k.key !== "break" && k.key !== "other"));
        const parts: Part[] = shown.map((k) => ({ key: k.key, label: kindLabel(k.key), value: timeTotals.kinds[k.key], color: k.color, shown: hrs(timeTotals.kinds[k.key]) }));

        const people = new Map<string, { id: string; who: Person; total: number; kinds: Record<Kind, number>; approved: number; cost: number; running: boolean }>();
        for (const e of entries) {
          const row = people.get(e.user_id) ?? { id: e.user_id, who: personOf(members, e.user_id), total: 0, kinds: Object.fromEntries(KINDS.map((k) => [k.key, 0])) as Record<Kind, number>, approved: 0, cost: 0, running: false };
          row.total += e.paid;
          row.kinds[kindOf(e.category)] += e.paid;
          if (e.approved_at) row.approved += e.paid;
          if (e.running) row.running = true;
          row.cost += e.paid * Number(e.labor_rate ?? members.find((m) => m.user_id === e.user_id)?.labor_rate ?? 0);
          people.set(e.user_id, row);
        }
        const rows = [...people.values()];
        const longest = Math.max(0, ...rows.map((r) => r.total));
        const waiting = entries.filter((e) => !e.approved_at && !e.running);
        const pending = waiting.reduce((a, e) => a + e.paid, 0);
        const waitingPeople = new Set(waiting.filter((e) => e.paid > 0).map((e) => e.user_id)).size;
        const onClock = rows.filter((r) => r.running);
        const today = localDate(new Date(), company.timezone);
        const share = ratio(timeTotals.onVisits, timeTotals.total);
        const approvedAll = timeTotals.total ? rows.reduce((a, r) => a + r.approved, 0) / timeTotals.total : null;
        const across = t.plural(rows.length, { one: "across {count} person", other: "across {count} people" }, { count: formatNumber(rows.length) });
        const visitShare = share === null ? null : t("{percent}% of it was on visits and assessments", { percent: Math.round(share * 100) });
        const words = timeTotals.total
          ? timeTotals.kinds.drive
            ? t("{across}. {share}; driving took {hours}, about {percent}%.", { across, share: visitShare ?? "", hours: longHours(timeTotals.kinds.drive), percent: Math.round((timeTotals.kinds.drive / timeTotals.total) * 100) })
            : visitShare
              ? t("{across}. {share}.", { across, share: visitShare })
              : t("{across}.", { across })
          : t("No time was clocked in these dates.");
        return (
          <div className={s.body}>
            <div className={s.top}>
              <div className={s.main}>
                <Lead caption={t("Paid hours")} value={hrs(timeTotals.total)} delta={b && percentChange(timeTotals.total, b.total)} after={b && t("on {period}, {hours}", { period: beforeWords(range.days), hours: hrs(b.total) })}>
                  <p className={s.text}>{words}</p>
                  {timeTotals.total > 0 && (
                    <>
                      <Split label={t("Paid hours by kind of work")} parts={parts} />
                      <Keys parts={parts} />
                    </>
                  )}
                </Lead>
                <section aria-labelledby="team-weeks">
                  <Head id="team-weeks" title={t("Hours {unit}", { unit: eachUnit(buckets) })} note={t("by kind of work")} />
                  <Columns
                    buckets={buckets}
                    series={shown.map((k) => ({ key: k.key, label: kindLabel(k.key), color: k.color }))}
                    values={(() => {
                      const per = shown.map((k) => bucketize(entries.filter((e) => kindOf(e.category) === k.key), buckets, (e) => e.started_at, (e) => e.paid, company.timezone));
                      return buckets.map((_, i) => per.map((p) => p[i] ?? 0));
                    })()}
                    format={hrs}
                    label={t("Paid hours {unit}, by kind of work", { unit: eachUnit(buckets) })}
                  />
                </section>
              </div>
              <aside className={s.side} aria-label={t("Team figures")}>
                {costs && <Fig label={t("Labor cost")} value={formatMoney(timeTotals.cost)} delta={b && percentChange(timeTotals.cost, b.cost, "neither")} note={timeTotals.total ? t("{rate} an hour, on their pay rates", { rate: formatMoney(timeTotals.cost / timeTotals.total) }) : undefined} />}
                <Fig label={t("Waiting for approval")} value={hrs(pending)} note={pending ? <>{personCount(waitingPeople)} · <Link to="/timesheets">{t("Review timesheets")}</Link></> : t("All caught up")} />
                <Fig label={t("On visits")} value={share === null ? "–" : `${Math.round(share * 100)}%`} delta={b && pointsChange(share, ratio(b.onVisits, b.total))} note={t("{hours} on visits and assessments", { hours: hrs(timeTotals.onVisits) })} />
                {range.to >= today && <Fig label={t("Clocked in now")} value={formatNumber(onClock.length)} note={onClock.length ? listWords(onClock.map((r) => r.who.name)) : t("Nobody is on the clock")} />}
              </aside>
            </div>

            <section aria-labelledby="team-people">
              <Head id="team-people" title={t("By team member")} count={rows.length ? personCount(rows.length) : undefined} />
              <Table
                label={t("Hours by team member")}
                rows={rows}
                rowKey={(r) => r.id}
                filename={`hours-by-person-${range.from}-to-${range.to}`}
                initialSort={{ key: "total", desc: true }}
                limit={25}
                empty={t("No time tracked in these dates")}
                note={t("Bars are each person's paid hours, longest first")}
                legend={<Keys figures={false} parts={parts} />}
                total={[t("Everyone"), "", hrs(timeTotals.total), hrs(timeTotals.kinds.drive), approvedAll === null ? "" : `${Math.round(approvedAll * 100)}%`, ...(costs ? [formatMoney(timeTotals.cost)] : [])]}
                cols={[
                  {
                    key: "name", label: t("Name"), width: "26%", value: (r) => r.who.name,
                    render: (r) => (
                      <span className={s.who}>
                        <Face who={r.who} />
                        <span>{r.who.name}{r.who.role && <span className={s.whoSub}>{r.who.role}</span>}</span>
                        {r.running && <StatusPill label={t("Clocked in")} tone="good" />}
                      </span>
                    ),
                  },
                  {
                    key: "where", label: t("Where their time went"), width: "30%", noCsv: true, value: (r) => r.total,
                    render: (r) => (
                      <span className={s.stack} role="img" aria-label={shown.filter((k) => r.kinds[k.key] > 0).map((k) => `${kindLabel(k.key)} ${hrs(r.kinds[k.key])}`).join(", ") || t("No hours")} style={{ width: `${longest ? (r.total / longest) * 100 : 0}%` }}>
                        {shown.filter((k) => r.kinds[k.key] > 0).map((k) => <i key={k.key} style={{ flexGrow: r.kinds[k.key], background: k.color }} />)}
                      </span>
                    ),
                  },
                  { key: "total", label: t("Total"), num: true, width: "10%", value: (r) => Math.round(r.total * 100) / 100, render: (r) => <b>{hrs(r.total)}</b> },
                  ...KINDS.filter((k) => k.key !== "drive").map((k) => ({ key: k.key, label: kindLabel(k.key), num: true, csvOnly: true, value: (r: (typeof rows)[number]) => Math.round(r.kinds[k.key] * 100) / 100 })),
                  { key: "drive", label: kindLabel("drive"), num: true, width: "10%", phone: false, value: (r) => Math.round(r.kinds.drive * 100) / 100, render: (r) => hrs(r.kinds.drive) },
                  { key: "approved", label: t("Approved"), num: true, width: "10%", phone: false, value: (r) => (r.total ? Math.round((r.approved / r.total) * 100) : 0), render: (r) => (r.total ? `${Math.round((r.approved / r.total) * 100)}%` : ""), quiet: (r) => r.total > 0 && r.approved >= r.total - 1e-9 },
                  ...(costs ? [{ key: "cost", label: t("Labor cost"), num: true, width: "14%", phone: false as const, value: (r: (typeof rows)[number]) => Math.round(r.cost * 100) / 100, render: (r: (typeof rows)[number]) => formatMoney(r.cost) }] : []),
                ]}
              />
            </section>
          </div>
        );
      }}
    </TabBody>
  );
}
