/**
 * Metrics → Scorecards: each technician's visits, revenue, time keeping, callbacks, reviews and
 * quotes over the range, worked out by the API (services/scorecards.ts, with what counts written in
 * packages/core/src/scorecards.ts). Owners and admins compare the team and open anyone's card;
 * office staff open one person's at a time. Revenue is for those who see invoices.
 */
import { CALLBACK_DAYS, callbackDays, type Scorecard } from "@crewtavo/core/scorecards";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { RowPerson } from "@/components/ui/InboxList";
import { RelatedList, RelatedRow } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { Stat, StatStrip } from "@/components/ui/StatStrip";
import { EmptyState } from "@/components/ui/States";
import { api } from "@/lib/api";
import { formatDate, formatMoney, formatNumber } from "@/lib/format";
import { hasRole, useSession } from "@/lib/session";
import { HBars, ReportCard, ReportTable, reportStyles as styles } from "../finance/Charts";
import type { Range } from "../finance/range";
import { hrs, plural, TabBody, type RangeParams } from "../finance/shared";
import own from "./Metrics.module.css";

interface VisitNote { id: string; title: string; date: string | null; client: string | null; job_id: string | null }
type Totals = Omit<Scorecard, "user_id" | "name" | "late" | "callbacks" | "review_mentions"> & { callbacks: number; review_mentions: number };
interface Report {
  callback_days: number;
  arrival_window_min: number;
  team_view: boolean;
  money: boolean;
  members: Array<{ user_id: string; name: string }>;
  people: Scorecard[];
  team: Totals | null;
  visits: Record<string, VisitNote>;
}

const percent = (n: number | null) => (n === null ? "None yet" : `${Math.round(n * 100)}%`);
const money = (n: number | null) => (n === null ? "None yet" : formatMoney(n));
const clip = (s: string) => (s.length > 160 ? `${s.slice(0, 157).trimEnd()}…` : s);

export function Scorecards({ range, state }: { range: Range; state: RangeParams }) {
  const session = useSession();
  const compares = hasRole(session, "admin");
  const person = state.params.get("person");
  const days = callbackDays(state.params.get("callback_days"));
  const query = useQuery({
    queryKey: ["metrics", session.company.id, "scorecards", range.from, range.to, days, person],
    placeholderData: keepPreviousData,
    queryFn: () => api.get<Report>(`/metrics/scorecards?from=${range.from}&to=${range.to}&callback_days=${days}${person ? `&user_id=${person}` : ""}`),
  });
  const choose = (id: string | null) => state.update({ person: id });
  const windowPicker = (
    <label className={own.inlinePick}>
      <span>Callbacks within</span>
      <Select className="select" value={String(days)} onChange={(e) => state.update({ callback_days: e.target.value === "30" ? null : e.target.value })} aria-label="Callback window">
        {CALLBACK_DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}
      </Select>
    </label>
  );
  return (
    <TabBody query={query}>
      {(d) => {
        const picker = (
          <div className={own.toolbar}>
            <Select className="select" value={person ?? ""} onChange={(e) => choose(e.target.value || null)} aria-label="Person">
              {compares ? <option value="">Whole team</option> : !person && <option value="">Choose a person</option>}
              {d.members.map((m) => <option key={m.user_id} value={m.user_id}>{m.name}</option>)}
            </Select>
            {windowPicker}
          </div>
        );
        if (!person && !d.team_view) {
          return (
            <>
              {picker}
              <EmptyState icon="user" title="Choose a person to see their scorecard">Comparing the whole team is for owners and admins.</EmptyState>
            </>
          );
        }
        if (person) {
          const card = d.people[0];
          return (
            <>
              {picker}
              {card ? <PersonCard card={card} report={d} /> : <EmptyState title="Nothing for them in this period" />}
            </>
          );
        }
        return <TeamView report={d} picker={picker} linkTo={(id) => personLink(state, id)} />;
      }}
    </TabBody>
  );
}

const personLink = (state: RangeParams, id: string) => {
  const next = new URLSearchParams(state.params);
  next.set("person", id);
  return `?${next}`;
};

function TeamView({ report: d, picker, linkTo }: { report: Report; picker: React.ReactNode; linkTo: (id: string) => string }) {
  const t = d.team!;
  const scored = d.people.filter((p) => p.visits > 0);
  return (
    <>
      {picker}
      <StatStrip label="Team this period">
        <Stat label="Visits done" value={formatNumber(t.visits)} note={plural(scored.length, "person", "people")} />
        {d.money && <Stat label="Revenue" value={formatMoney(t.revenue)} note={t.avg_ticket === null ? "No visits" : `${formatMoney(t.avg_ticket)} a visit`} />}
        {d.money && <Stat label="Revenue per hour" value={money(t.revenue_per_hour)} note={`${hrs(t.hours)} worked`} />}
        <Stat label="On time" value={percent(t.on_time_rate)} note={t.timed_arrivals ? `${formatNumber(t.on_time)} of ${plural(t.timed_arrivals, "timed arrival")}` : "No timed arrivals"} />
        <Stat label="Callbacks" value={formatNumber(t.callbacks)} note={t.callback_rate === null ? `within ${d.callback_days} days` : `${percent(t.callback_rate)} of visits · ${d.callback_days} days`} />
        <Stat label="Review mentions" value={formatNumber(t.review_mentions)} note={t.review_rating === null ? "Reviews that name someone" : `${t.review_rating.toFixed(1)} stars on average`} />
      </StatStrip>
      <div className={styles.cols2}>
        {d.money ? (
          <ReportCard title="Revenue per hour" count={scored.length ? plural(scored.length, "person", "people") : undefined} info="Each visit's value, shared by the people on it, over the paid hours they worked in the period.">
            <HBars rows={scored.filter((p) => p.revenue_per_hour !== null).sort((a, b) => b.revenue_per_hour! - a.revenue_per_hour!).map((p) => ({ key: p.user_id, label: <Link className={own.name} to={linkTo(p.user_id)}>{p.name}</Link>, value: p.revenue_per_hour!, hint: `${hrs(p.hours)}` }))} format={formatMoney} empty="No visits done in this period" />
          </ReportCard>
        ) : (
          <ReportCard title="Visits done" count={scored.length ? plural(scored.length, "person", "people") : undefined}>
            <HBars rows={scored.map((p) => ({ key: p.user_id, label: <Link className={own.name} to={linkTo(p.user_id)}>{p.name}</Link>, value: p.visits }))} format={(n) => plural(n, "visit")} empty="No visits done in this period" />
          </ReportCard>
        )}
        <ReportCard title="On time" count={d.arrival_window_min ? `${d.arrival_window_min}-minute window` : "By the start time"} info="Of the visits with a start time they clocked in on: clocked in by the end of the arrival window (Settings → Company), or by the start time when there's none.">
          <HBars rows={d.people.filter((p) => p.timed_arrivals > 0).sort((a, b) => b.on_time_rate! - a.on_time_rate!).map((p) => ({ key: p.user_id, label: <Link className={own.name} to={linkTo(p.user_id)}>{p.name}</Link>, value: Math.round(p.on_time_rate! * 100), hint: `${p.on_time} of ${p.timed_arrivals}` }))} format={(n) => `${n}%`} empty="No timed arrivals in this period" />
        </ReportCard>
      </div>
      <ReportCard title="By person" count={d.people.length ? plural(d.people.length, "person", "people") : undefined}>
        <ReportTable
          rows={d.people}
          rowKey={(r) => r.user_id}
          filename="scorecards"
          initialSort={{ key: "visits", desc: true }}
          empty="No visits, time, quotes or reviews in this period"
          limit={50}
          columns={[
            { key: "name", label: "Name", value: (r) => r.name, render: (r) => <span className={styles.who}><RowPerson name={r.name} /><Link className="cell-link" to={linkTo(r.user_id)}>{r.name}</Link></span> },
            { key: "visits", label: "Visits", num: true, value: (r) => r.visits },
            ...(d.money
              ? [
                  { key: "revenue", label: "Revenue", num: true, value: (r: Scorecard) => r.revenue, render: (r: Scorecard) => formatMoney(r.revenue) },
                  { key: "avg_ticket", label: "Avg ticket", num: true, value: (r: Scorecard) => r.avg_ticket ?? 0, render: (r: Scorecard) => (r.avg_ticket === null ? "–" : formatMoney(r.avg_ticket)) },
                  { key: "revenue_per_hour", label: "Per hour", num: true, value: (r: Scorecard) => r.revenue_per_hour ?? 0, render: (r: Scorecard) => (r.revenue_per_hour === null ? "–" : formatMoney(r.revenue_per_hour)) },
                ]
              : []),
            { key: "on_time_rate", label: "On time", num: true, value: (r) => (r.on_time_rate === null ? -1 : Math.round(r.on_time_rate * 100)), render: (r) => (r.on_time_rate === null ? "–" : percent(r.on_time_rate)) },
            { key: "callbacks", label: "Callbacks", num: true, value: (r) => r.callbacks.length },
            { key: "reviews", label: "Reviews", num: true, value: (r) => r.review_mentions.length },
            { key: "conversion", label: "Quotes won", num: true, value: (r) => (r.conversion === null ? -1 : Math.round(r.conversion * 100)), render: (r) => (r.conversion === null ? "–" : `${r.quotes_won} of ${r.quotes_sent}`) },
          ]}
        />
      </ReportCard>
    </>
  );
}

function PersonCard({ card: c, report: d }: { card: Scorecard; report: Report }) {
  const visit = (id: string) => d.visits[id];
  const visitText = (id: string) => {
    const v = visit(id);
    return v ? [v.title, v.client].filter(Boolean).join(" · ") : "A visit";
  };
  return (
    <>
      <StatStrip label={`${c.name} this period`}>
        <Stat label="Visits done" value={formatNumber(c.visits)} note={`${hrs(c.hours)} worked`} />
        {d.money && <Stat label="Revenue" value={formatMoney(c.revenue)} note={c.revenue_per_hour === null ? "Their share of each visit" : `${formatMoney(c.revenue_per_hour)} an hour`} />}
        {d.money && <Stat label="Average ticket" value={money(c.avg_ticket)} note="The whole visit's value" />}
        <Stat label="On time" value={percent(c.on_time_rate)} note={c.timed_arrivals ? `${formatNumber(c.on_time)} of ${plural(c.timed_arrivals, "timed arrival")}` : "No timed arrivals"} />
        <Stat label="Callbacks" value={formatNumber(c.callbacks.length)} note={c.callback_rate === null ? `within ${d.callback_days} days` : `${percent(c.callback_rate)} of visits · ${d.callback_days} days`} />
        <Stat label="Quotes won" value={c.quotes_sent ? `${c.quotes_won} of ${c.quotes_sent}` : "None sent"} note={c.quotes_sent ? [percent(c.conversion), d.money && c.won_value ? formatMoney(c.won_value) : null].filter(Boolean).join(" · ") : "Credited as salesperson"} />
      </StatStrip>
      <div className={styles.cols2}>
        <ReportCard title="Callbacks" count={c.callbacks.length || undefined} info={`A return visit booked within ${d.callback_days} days for the same property and service, off the plan: its own job, or added to a one-off job after the work was done. A recurring job's next visit never is.`}>
          {c.callbacks.length ? (
            <RelatedList>
              {c.callbacks.map((b) => (
                <RelatedRow
                  key={b.visit_id}
                  title={visitText(b.visit_id)}
                  sub={[visit(b.visit_id)?.date && `Done ${formatDate(visit(b.visit_id)!.date!)}`, `booked again ${b.days === 0 ? "the same day" : `${plural(b.days, "day")} later`}: ${visit(b.return_visit_id)?.title ?? "a visit"}`]}
                  to={visit(b.return_visit_id)?.job_id ? `/jobs/${visit(b.return_visit_id)!.job_id}` : undefined}
                />
              ))}
            </RelatedList>
          ) : (
            <EmptyState inline title="No callbacks" />
          )}
        </ReportCard>
        <ReportCard title="Late arrivals" count={c.late.length || undefined} info={d.arrival_window_min ? `Clocked in after the ${d.arrival_window_min}-minute arrival window.` : "Clocked in after the start time (the business has no arrival window)."}>
          {c.late.length ? (
            <RelatedList>
              {c.late.map((l) => (
                <RelatedRow key={l.visit_id} title={visitText(l.visit_id)} sub={[visit(l.visit_id)?.date && formatDate(visit(l.visit_id)!.date!), `${plural(l.minutes_late, "minute")} late`]} to={visit(l.visit_id)?.job_id ? `/jobs/${visit(l.visit_id)!.job_id}` : undefined} />
              ))}
            </RelatedList>
          ) : (
            <EmptyState inline title={c.timed_arrivals ? "On time every time" : "No timed arrivals"} />
          )}
        </ReportCard>
      </div>
      <ReportCard title="Reviews that name them" count={c.review_mentions.length || undefined} info="Reviews posted in the period with their full name, or their first name when nobody else on the team has it.">
        {c.review_mentions.length ? (
          <RelatedList>
            {c.review_mentions.map((r) => (
              <RelatedRow key={r.id} title={r.comment ? `“${clip(r.comment)}”` : "A rating without words"} sub={[r.reviewer_name || "A client", r.rating !== null && `${r.rating} stars`, formatDate(r.posted_at)]} />
            ))}
          </RelatedList>
        ) : (
          <EmptyState inline title="No reviews name them in this period" />
        )}
      </ReportCard>
    </>
  );
}
