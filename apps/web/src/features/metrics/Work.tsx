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
import { requestCount, TabBody, visitCount } from "../finance/shared";
import { Bars, Columns, Fig, Head, Keys, Lead, Split, type Part } from "./Parts";
import { bandWords, eachUnit, heatBands, heatLevel, heatTop, heatWeeks, percentChange, weekdayAverages } from "./metricsData";
import { beforeWords } from "../finance/figures";
import { andList } from "@crewtavo/core/andList";
import s from "./Metrics.module.css";
import { t } from "@/lib/i18n";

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
        const assessmentWords = t.plural(assessments, { one: "{count} was an assessment", other: "{count} were assessments" }, { count: formatNumber(assessments) });
        const jobWords = t.plural(onJobs, { one: "{count} was work on jobs", other: "{count} were work on jobs" }, { count: formatNumber(onJobs) });
        const visitWords = assessments ? t("{assessments} and {jobs}.", { assessments: assessmentWords, jobs: jobWords }) : t("{jobs}.", { jobs: jobWords });
        const words = [
          days.weekdays && d.visits.length ? t("About {count} on a working weekday.", { count: formatNumber(days.weekdayDone / days.weekdays, 1) }) : null,
          d.visits.length ? visitWords : t("No visits were done in these dates."),
        ].filter(Boolean).join(" ");
        const quoted = d.requests.filter((r) => ["quoted", "converted"].includes(r.status)).length;
        return (
          <div className={s.body}>
            <div className={s.top}>
              <div className={s.main}>
                <Lead caption={t("Visits done")} value={formatNumber(d.visits.length)} delta={b && percentChange(d.visits.length, b.visits)} after={b && t("on {period}, {count}", { period: beforeWords(range.days), count: formatNumber(b.visits) })}>
                  <p className={s.text}>{words}</p>
                </Lead>
                <section aria-labelledby="work-days">
                  <Head id="work-days" title={t("A square a day")} note={t("stronger color on busier days")} />
                  <Heat range={range} today={today} perDay={perDay} />
                </section>
              </div>
              <aside className={s.side} aria-label={t("Work figures")}>
                <Fig label={t("Requests received")} value={formatNumber(d.requests.length)} delta={b && percentChange(d.requests.length, b.requests)} note={d.requests.length ? t("{count} quoted or booked, {percent}%", { count: formatNumber(quoted), percent: Math.round((quoted / d.requests.length) * 100) }) : t("None came in")} />
                <Fig label={t("Jobs completed")} value={formatNumber(d.jobs)} delta={b && percentChange(d.jobs, b.jobs)} note={can(session, "invoices") ? <Link to="/finance?tab=profit">{t("Profit by job")}</Link> : undefined} />
                {busiest && busiest.average > 0 && <Fig label={t("Busiest day")} value={weekdayName(busiest.dow % 7)} note={t("{count} visits on average", { count: formatNumber(busiest.average, 1) })} />}
                {d.visits.length > 0 && (
                  <Fig wide label={t("Visits by weekday")} value={null}>
                    <Bars thin label={t("Visits on each weekday, on average")} color="var(--job)" rows={shownDays.map((w) => ({ key: String(w.dow), label: <span>{weekdayName(w.dow % 7, "short")}</span>, value: w.average, shown: formatNumber(w.average, 1) }))} />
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
  const busiest = [...perDay].sort((a, b) => b[1] - a[1])[0];
  const weekCount = t.plural(weeks.length, { one: "{count} week", other: "{count} weeks" }, { count: formatNumber(weeks.length) });
  const base = t("Visits done each day, {weeks}", { weeks: weekCount });
  const said = busiest ? t("{base}; the busiest was {date} with {visits}", { base, date: shortDate(busiest[0]), visits: visitCount(busiest[1]) }) : base;
  return (
    <>
      <div className={s.heat} role="img" aria-label={said} style={{ "--weeks": weeks.length, "--aspect": weeks.length > 16 ? 1 : 1.6, ...(weeks.length > 26 ? { "--heat-gap": "2px", "--heat-round": "2px" } : {}) } as CSSProperties}>
        <span aria-hidden="true" />
        {weeks.map((w, i) => <span key={w.monday} className={s.heatWeek} aria-hidden="true">{label(i) ? shortDate(w.monday < range.from ? range.from : w.monday) : ""}</span>)}
        {[0, 1, 2, 3, 4, 5, 6].map((row) => [
          <span key={`d${row}`} className={s.heatDay} aria-hidden="true">{row % 2 === 0 ? weekdayName((row + 1) % 7, "short") : ""}</span>,
          ...weeks.map((w) => {
            const day = w.days[row]!;
            return <i key={day.date} data-off={!day.shown || undefined} data-level={shade(heatLevel(day.count, bands))} title={day.shown ? t("{date}: {visits}", { date: shortDate(day.date), visits: visitCount(day.count) }) : undefined} aria-hidden="true" />;
          }),
        ])}
      </div>
      <div className={`${s.keys} ${s.heatKey}`}>
        <span><i data-level="0" aria-hidden="true" />{t("None")}</span>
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
    { key: "new", label: t("New"), value: fresh, color: "var(--req)" },
    { key: "assessment", label: t("Assessment"), value: booked + done, color: "var(--mt-req-2)" },
    { key: "quoted", label: t("Quoted"), value: n("quoted"), color: "var(--quote)" },
    { key: "booked", label: t("Booked"), value: n("converted"), color: "var(--job)" },
    { key: "archived", label: t("Archived"), value: n("archived"), color: "var(--border-strong)" },
  ];
  const atAssessment = booked + done;
  const still = [
    fresh ? t.plural(fresh, { one: "{count} is still new", other: "{count} are still new" }, { count: formatNumber(fresh) }) : null,
    atAssessment ? t.plural(atAssessment, { one: "{count} is at an assessment ({booked} booked, {done} done)", other: "{count} are at an assessment ({booked} booked, {done} done)" }, { count: formatNumber(atAssessment), booked: formatNumber(booked), done: formatNumber(done) }) : null,
  ].filter(Boolean) as string[];
  return (
    <div className={s.pair}>
      <section className={s.part} aria-labelledby="work-requests">
        <Head id="work-requests" title={t("Requests {unit}", { unit: eachUnit(buckets) })} count={formatNumber(rows.length)} />
        <Columns short whole buckets={buckets} series={[{ key: "requests", label: t("Requests"), color: "var(--req)" }]} values={bucketize(rows, buckets, (r) => r.created_at, () => 1, session.company.timezone).map((v) => [v])} format={(v) => formatNumber(v)} label={t("Requests received {unit}", { unit: eachUnit(buckets) })} />
      </section>
      <section className={s.part} aria-labelledby="work-now">
        <Head id="work-now" title={rows.length ? t.plural(rows.length, { one: "Where those {count} request is now", other: "Where those {count} requests are now" }, { count: formatNumber(rows.length) }) : t("Where requests are now")} />
        {rows.length ? (
          <div className={s.everyone}>
            <Split label={requestCount(rows.length)} parts={parts} height={24} />
            <Keys parts={parts} />
            <p className={s.text} style={{ marginTop: 4, fontSize: 14 }}>
              {still.length ? <>{andList(still, t)}. </> : <>{t("None are waiting on a first look.")} </>}
              <Link to="/requests">{t("Open requests")}</Link>
            </p>
          </div>
        ) : (
          <p className={s.none}>{t("No requests came in these dates.")}</p>
        )}
      </section>
    </div>
  );
}
