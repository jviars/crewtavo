/**
 * Metrics → Work (Metrics-Work.dc.html): the visits done in the range (work on jobs and
 * assessments) against the same length of time before it, how many on a working weekday, and a
 * square for each day, stronger in color on busier days. Beside it the requests received, jobs completed (to
 * Profit by job), the busiest day and each weekday's average. Then the requests each day, week or
 * month, and where those requests are now (to Requests). Days rain stopped the crews aren't kept
 * anywhere, so they aren't shown.
 */
import { previousRange } from "@crewtavo/core/reports";
import { localDate } from "@crewtavo/core/time";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { CSSProperties } from "react";
import { Link } from "react-router-dom";
import { supabase } from "@/lib/api";
import { formatNumber, weekdayName } from "@/lib/format";
import { everyRow } from "@/lib/paging";
import { can, useSession, type Session } from "@/lib/session";
import { bucketize, bucketsFor, shortDate, type Range } from "../finance/range";
import { TabBody } from "../finance/shared";
import { Bars, Columns, Fig, Head, Keys, Lead, Split, type Part } from "./Parts";
import { bandWords, eachUnit, heatBands, heatLevel, heatTop, heatWeeks, percentChange, weekdayAverages } from "./metricsData";
import s from "./Metrics.module.css";

const KINDS = ["job", "assessment"];
const counted = (r: { count: number | null; error: unknown }) => {
  if (r.error) throw r.error;
  return r.count ?? 0;
};

export function Work({ range }: { range: Range }) {
  const session = useSession();
  const { company } = session;
  const cid = company.id;
  const query = useQuery({
    queryKey: ["metrics", cid, "work", range.from, range.to],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const db = supabase();
      const [visits, requests, jobs] = await Promise.all([
        everyRow(() => db.from("visits").select("id, completed_at, kind").eq("company_id", cid).eq("status", "completed").in("kind", KINDS).gte("completed_at", range.start).lt("completed_at", range.end)),
        everyRow(() => db.from("requests").select("id, status, created_at").eq("company_id", cid).gte("created_at", range.start).lt("created_at", range.end)),
        db.from("jobs").select("id", { count: "exact", head: true }).eq("company_id", cid).in("status", ["requires_invoicing", "completed"]).gte("updated_at", range.start).lt("updated_at", range.end),
      ]);
      return { visits, requests, jobs: counted(jobs) };
    },
  });
  // The same length of time just before, counted only: one more read, for the changes.
  const prev = previousRange(range);
  const before = useQuery({
    queryKey: ["metrics", cid, "work-before", prev.from, prev.to],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const db = supabase();
      const [visits, requests, jobs] = await Promise.all([
        db.from("visits").select("id", { count: "exact", head: true }).eq("company_id", cid).eq("status", "completed").in("kind", KINDS).gte("completed_at", prev.start).lt("completed_at", prev.end),
        db.from("requests").select("id", { count: "exact", head: true }).eq("company_id", cid).gte("created_at", prev.start).lt("created_at", prev.end),
        db.from("jobs").select("id", { count: "exact", head: true }).eq("company_id", cid).in("status", ["requires_invoicing", "completed"]).gte("updated_at", prev.start).lt("updated_at", prev.end),
      ]);
      return { visits: counted(visits), requests: counted(requests), jobs: counted(jobs) };
    },
  });
  const buckets = bucketsFor(range);
  return (
    <TabBody query={query}>
      {(d) => {
        const b = before.data && !before.isPlaceholderData ? before.data : null;
        const tz = company.timezone;
        const today = localDate(new Date(), tz);
        const perDay = new Map<string, number>();
        for (const v of d.visits) if (v.completed_at) { const day = localDate(new Date(v.completed_at), tz); perDay.set(day, (perDay.get(day) ?? 0) + 1); }
        const days = weekdayAverages(range.from, range.to, today, perDay);
        const assessments = d.visits.filter((v) => v.kind === "assessment").length;
        const onJobs = d.visits.length - assessments;
        const shownDays = days.averages.filter((w) => w.dow < 7 || w.done > 0);
        const busiest = [...days.averages].filter((w) => w.days > 0).sort((x, y) => y.average - x.average)[0];
        const words = [
          days.weekdays && d.visits.length ? `About ${formatNumber(days.weekdayDone / days.weekdays, 1)} on a working weekday.` : null,
          d.visits.length ? `${assessments ? `${formatNumber(assessments)} ${assessments === 1 ? "was an assessment" : "were assessments"} and ` : ""}${formatNumber(onJobs)} ${onJobs === 1 ? "was" : "were"} work on jobs.` : "No visits were done in these dates.",
        ].filter(Boolean).join(" ");
        const quoted = d.requests.filter((r) => ["quoted", "converted"].includes(r.status)).length;
        return (
          <div className={s.body}>
            <div className={s.top}>
              <div className={s.main}>
                <Lead caption="Visits done" value={formatNumber(d.visits.length)} delta={b && percentChange(d.visits.length, b.visits)} after={b && `on the ${formatNumber(range.days)} days before, ${formatNumber(b.visits)}`}>
                  <p className={s.text}>{words}</p>
                </Lead>
                <section aria-labelledby="work-days">
                  <Head id="work-days" title="A square a day" note="stronger color on busier days" />
                  <Heat range={range} today={today} perDay={perDay} />
                </section>
              </div>
              <aside className={s.side} aria-label="Work figures">
                <Fig label="Requests received" value={formatNumber(d.requests.length)} delta={b && percentChange(d.requests.length, b.requests)} note={d.requests.length ? `${formatNumber(quoted)} quoted or booked, ${Math.round((quoted / d.requests.length) * 100)}%` : "None came in"} />
                <Fig label="Jobs completed" value={formatNumber(d.jobs)} delta={b && percentChange(d.jobs, b.jobs)} note={can(session, "invoices") ? <Link to="/finance?tab=profit">Profit by job</Link> : undefined} />
                {busiest && busiest.average > 0 && <Fig label="Busiest day" value={weekdayName(busiest.dow % 7)} note={`${formatNumber(busiest.average, 1)} visits on average`} />}
                {d.visits.length > 0 && (
                  <Fig wide label="Visits by weekday" value={null}>
                    <Bars thin label="Visits on each weekday, on average" color="var(--job)" rows={shownDays.map((w) => ({ key: String(w.dow), label: <span>{weekdayName(w.dow % 7, "short")}</span>, value: w.average, shown: formatNumber(w.average, 1) }))} />
                  </Fig>
                )}
              </aside>
            </div>
            <Requests session={session} rows={d.requests} buckets={buckets} />
          </div>
        );
      }}
    </TabBody>
  );
}

/** A square for each day of the range, Monday at the top, darker the more visits were done. */
function Heat({ range, today, perDay }: { range: Range; today: string; perDay: Map<string, number> }) {
  const weeks = heatWeeks(range.from, range.to, today, perDay);
  const bands = heatBands(heatTop(perDay.values()));
  // With fewer than four bands (a quiet range), they take the darker shades.
  const shade = (level: number) => (level ? level + 4 - bands.length : 0);
  const label = (w: number) => (weeks.length <= 16 ? w % 2 === 0 : w % Math.ceil(weeks.length / 7) === 0);
  const plural = (n: number) => `${formatNumber(n)} ${n === 1 ? "visit" : "visits"}`;
  const busiest = [...perDay].sort((a, b) => b[1] - a[1])[0];
  const said = `Visits done each day, ${weeks.length} ${weeks.length === 1 ? "week" : "weeks"}${busiest ? `; the busiest was ${shortDate(busiest[0])} with ${plural(busiest[1])}` : ""}`;
  return (
    <>
      <div className={s.heat} role="img" aria-label={said} style={{ "--weeks": weeks.length, "--aspect": weeks.length > 16 ? 1 : 1.6, ...(weeks.length > 26 ? { "--heat-gap": "2px", "--heat-round": "2px" } : {}) } as CSSProperties}>
        <span aria-hidden="true" />
        {weeks.map((w, i) => <span key={w.monday} className={s.heatWeek} aria-hidden="true">{label(i) ? shortDate(w.monday < range.from ? range.from : w.monday) : ""}</span>)}
        {[0, 1, 2, 3, 4, 5, 6].map((row) => [
          <span key={`d${row}`} className={s.heatDay} aria-hidden="true">{row % 2 === 0 ? weekdayName((row + 1) % 7, "short") : ""}</span>,
          ...weeks.map((w) => {
            const day = w.days[row]!;
            return <i key={day.date} data-off={!day.shown || undefined} data-level={shade(heatLevel(day.count, bands))} title={day.shown ? `${shortDate(day.date)}: ${plural(day.count)}` : undefined} aria-hidden="true" />;
          }),
        ])}
      </div>
      <div className={`${s.keys} ${s.heatKey}`}>
        <span><i data-level="0" aria-hidden="true" />None</span>
        {bands.map((band, i) => <span key={i}><i data-level={shade(i + 1)} aria-hidden="true" />{bandWords(band)}</span>)}
      </div>
    </>
  );
}

/** The requests each bucket, and where those requests are now. */
function Requests({ session, rows, buckets }: { session: Session; rows: Array<{ status: string; created_at: string }>; buckets: ReturnType<typeof bucketsFor> }) {
  const n = (status: string) => rows.filter((r) => r.status === status).length;
  const fresh = n("new");
  const booked = n("assessment_scheduled");
  const done = n("assessment_complete");
  const parts: Part[] = [
    { key: "new", label: "New", value: fresh, color: "var(--req)" },
    { key: "assessment", label: "Assessment", value: booked + done, color: "var(--mt-req-2)" },
    { key: "quoted", label: "Quoted", value: n("quoted"), color: "var(--quote)" },
    { key: "booked", label: "Booked", value: n("converted"), color: "var(--job)" },
    { key: "archived", label: "Archived", value: n("archived"), color: "var(--border-strong)" },
  ];
  const be = (x: number) => (x === 1 ? "is" : "are");
  const still = [
    fresh ? `${formatNumber(fresh)} ${be(fresh)} still new` : null,
    booked + done ? `${formatNumber(booked + done)} ${be(booked + done)} at an assessment (${formatNumber(booked)} booked, ${formatNumber(done)} done)` : null,
  ].filter(Boolean);
  return (
    <div className={s.pair}>
      <section className={s.part} aria-labelledby="work-requests">
        <Head id="work-requests" title={`Requests ${eachUnit(buckets)}`} count={formatNumber(rows.length)} />
        <Columns short whole buckets={buckets} series={[{ key: "requests", label: "Requests", color: "var(--req)" }]} values={bucketize(rows, buckets, (r) => r.created_at, () => 1, session.company.timezone).map((v) => [v])} format={(v) => formatNumber(v)} label={`Requests received ${eachUnit(buckets)}`} />
      </section>
      <section className={s.part} aria-labelledby="work-now">
        <Head id="work-now" title={rows.length ? `Where those ${formatNumber(rows.length)} ${rows.length === 1 ? "request is" : "requests are"} now` : "Where requests are now"} />
        {rows.length ? (
          <div className={s.everyone}>
            <Split label={`${formatNumber(rows.length)} requests`} parts={parts} height={24} />
            <Keys parts={parts} />
            <p className={s.text} style={{ marginTop: 4, fontSize: 14 }}>
              {still.length ? `${still.join(" and ")}. ` : "None are waiting on a first look. "}
              <Link to="/requests">Open requests</Link>
            </p>
          </div>
        ) : (
          <p className={s.none}>No requests came in these dates.</p>
        )}
      </section>
    </div>
  );
}
