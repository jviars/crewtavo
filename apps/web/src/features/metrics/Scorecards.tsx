/**
 * Metrics → Scorecards (Metrics-Scorecards.dc.html, Metrics-Scorecard-Person.dc.html): each
 * technician's visits, revenue, time keeping, callbacks, reviews and quotes over the range, worked
 * out by the API (services/scorecards.ts, with what counts written in packages/core/src/scorecards.ts).
 * Owners and admins see the team's figures, a card for each person that opens their scorecard
 * (?person=), how these are counted, and everyone side by side with a download; office staff open
 * one person's at a time. One person's scorecard shows their figures, their timed arrivals as dots
 * (on time, then late: the report counts arrivals but lists only the late ones, so they can't be
 * put in date order), their late arrivals, callbacks, and the reviews that name them. Revenue is
 * for those who see invoices. Scorecards aren't compared with the period before.
 */
import { CALLBACK_DAYS, callbackDays, scorecardColumns, scorecardRow, type Scorecard } from "@crewtavo/core/scorecards";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Select } from "@/components/ui/Select";
import { EmptyState } from "@/components/ui/States";
import { api } from "@/lib/api";
import { formatMoney, formatNumber } from "@/lib/format";
import { hasRole, useSession } from "@/lib/session";
import { shortDate, type Range } from "../finance/range";
import { both, datesWords, hrs, TabBody, useTeam, type RangeParams } from "../finance/shared";
import { CellBar, Face, Head, Keys, Ring, Split, Table } from "./Parts";
import { personOf, type Member, type Person } from "./people";
import s from "./Metrics.module.css";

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
const clip = (text: string) => (text.length > 240 ? `${text.slice(0, 237).trimEnd()}…` : text);
const plural = (n: number, one: string, many = `${one}s`) => `${formatNumber(n)} ${n === 1 ? one : many}`;
/** Under 90% on time is worth a look: amber. */
const lowOnTime = (rate: number | null) => rate !== null && rate < 0.9;

export function Scorecards({ range, state }: { range: Range; state: RangeParams }) {
  const session = useSession();
  const compares = hasRole(session, "admin");
  const person = state.params.get("person");
  const days = callbackDays(state.params.get("callback_days"));
  const team = useTeam();
  const query = useQuery({
    queryKey: ["metrics", session.company.id, "scorecards", range.from, range.to, days, person],
    placeholderData: keepPreviousData,
    queryFn: () => api.get<Report>(`/metrics/scorecards?from=${range.from}&to=${range.to}&callback_days=${days}${person ? `&user_id=${person}` : ""}`),
  });
  const choose = (id: string | null) => state.update({ person: id });
  const windowPicker = (
    <label className={s.inlinePick}>
      <span>Callbacks within</span>
      <Select className="select" value={String(days)} onChange={(e) => state.update({ callback_days: e.target.value === "30" ? null : e.target.value })} aria-label="Callback window">
        {CALLBACK_DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}
      </Select>
    </label>
  );
  return (
    <TabBody query={both(query, team)}>
      {([d, list]) => {
        const members = list as Member[];
        const who = (c: { user_id: string; name: string }): Person => ({ ...personOf(members, c.user_id), name: c.name });
        const picker = (
          <div className={s.toolbar}>
            <Select className="select" value={person ?? ""} onChange={(e) => choose(e.target.value || null)} aria-label="Person">
              {compares ? <option value="">Whole team</option> : !person && <option value="">Choose a person</option>}
              {d.members.map((m) => <option key={m.user_id} value={m.user_id}>{m.name}</option>)}
            </Select>
            {windowPicker}
          </div>
        );
        if (!person && !d.team_view) {
          return (
            <div className={s.body}>
              {picker}
              <EmptyState icon="user" title="Choose a person to see their scorecard">Comparing the whole team is for owners and admins.</EmptyState>
            </div>
          );
        }
        if (person) {
          const card = d.people[0];
          const member = d.members.find((m) => m.user_id === person);
          return (
            <div className={s.body}>
              {picker}
              {card ? <PersonCard card={card} who={who(card)} report={d} range={range} today={state.today} /> : <EmptyState icon="user" title={member ? `Nothing for ${member.name} in these dates` : "Nothing for them in these dates"}>Try a longer range.</EmptyState>}
            </div>
          );
        }
        return <TeamView report={d} picker={picker} who={who} linkTo={(id) => personLink(state, id)} />;
      }}
    </TabBody>
  );
}

const personLink = (state: RangeParams, id: string) => {
  const next = new URLSearchParams(state.params);
  next.set("person", id);
  return `?${next}`;
};

/** A line of figures, a cell each, divided by hairlines. */
function Strip({ label, children }: { label: string; children: ReactNode }) {
  const cells = (Array.isArray(children) ? children : [children]).filter(Boolean).length;
  return <section className={s.strip} aria-label={label} style={{ "--cells": cells } as CSSProperties}>{children}</section>;
}
function Cell({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: "warning" }) {
  return (
    <div>
      <span className={s.stripLabel}>{label}</span>
      <span className={s.stripValue} data-tone={tone}>{value}</span>
      {note && <span className={s.stripNote}>{note}</span>}
    </div>
  );
}

const stars = (rating: number) => (
  <span className={s.stars} role="img" aria-label={`${rating} of 5 stars`}>
    {"★".repeat(Math.max(0, Math.min(5, Math.round(rating))))}
    <span>{"★".repeat(5 - Math.max(0, Math.min(5, Math.round(rating))))}</span>
  </span>
);

function TeamView({ report: d, picker, who, linkTo }: { report: Report; picker: ReactNode; who: (c: Scorecard) => Person; linkTo: (id: string) => string }) {
  const t = d.team!;
  const scored = d.people.filter((p) => p.visits > 0);
  const top = Math.max(0, ...d.people.map((p) => (d.money ? (p.revenue_per_hour ?? 0) : p.visits)));
  const sorted = [...d.people].sort((a, b) => b.visits - a.visits || a.name.localeCompare(b.name));
  return (
    <div className={s.body}>
      {picker}
      <Strip label="The team in these dates">
        <Cell label="Visits done" value={formatNumber(t.visits)} note={plural(scored.length, "person", "people")} />
        {d.money && <Cell label="Revenue" value={formatMoney(t.revenue)} note={t.avg_ticket === null ? "No visits" : `${formatMoney(t.avg_ticket)} a visit`} />}
        {d.money && <Cell label="Revenue per hour" value={money(t.revenue_per_hour)} note={`${hrs(t.hours)} worked`} />}
        <Cell label="On time" value={percent(t.on_time_rate)} tone={lowOnTime(t.on_time_rate) ? "warning" : undefined} note={t.timed_arrivals ? `${formatNumber(t.on_time)} of ${plural(t.timed_arrivals, "timed arrival")}` : "No timed arrivals"} />
        <Cell label="Callbacks" value={formatNumber(t.callbacks)} note={t.callback_rate === null ? `within ${d.callback_days} days` : `${percent(t.callback_rate)} of visits · ${d.callback_days} days`} />
        <Cell label="Review mentions" value={formatNumber(t.review_mentions)} note={t.review_rating === null ? "Reviews that name someone" : `${t.review_rating.toFixed(1)} stars on average`} />
      </Strip>

      <section aria-labelledby="score-people">
        <Head id="score-people" title="Each person" note={d.people.length ? "open a card for their late arrivals, callbacks and reviews" : undefined} />
        {d.people.length ? (
          <div className={s.cards}>
            {sorted.map((c) => {
              const main = d.money ? c.revenue_per_hour : c.visits;
              const callbacksHigh = t.callback_rate !== null && c.callback_rate !== null && c.callbacks.length >= 2 && c.callback_rate >= t.callback_rate * 1.5;
              return (
                <Link key={c.user_id} to={linkTo(c.user_id)} className={s.card} aria-label={`${c.name}'s scorecard`}>
                  <div className={s.cardTop}>
                    <Face who={who(c)} size={44} />
                    <div>
                      <b>{c.name}</b>
                      <span>{plural(c.visits, "visit")} · {hrs(c.hours)}</span>
                    </div>
                    <Ring share={c.on_time_rate} label="On time" />
                  </div>
                  <div className={s.cardMain}>
                    <span>{d.money ? "Revenue an hour" : "Visits done"}</span>
                    <span className={s.cardFigure}>
                      {d.money ? (c.revenue_per_hour === null ? "–" : formatMoney(c.revenue_per_hour)) : formatNumber(c.visits)}
                      <small> · {d.money ? `${formatMoney(c.revenue)} in all` : `${hrs(c.hours)} worked`}</small>
                    </span>
                    <span className={s.meter} aria-hidden="true"><i style={{ width: `${top > 0 && main ? (main / top) * 100 : 0}%` }} /></span>
                  </div>
                  <div className={s.four}>
                    <div data-tone={callbacksHigh ? "bad" : undefined}><b>{formatNumber(c.callbacks.length)}</b><span>Callbacks</span></div>
                    <div data-tone={c.review_mentions.length ? "star" : undefined}><b>{formatNumber(c.review_mentions.length)}</b><span>Reviews{c.review_rating !== null && `, ${c.review_rating.toFixed(1)}★`}</span></div>
                    {d.money ? <div><b>{c.avg_ticket === null ? "–" : formatMoney(c.avg_ticket)}</b><span>Avg ticket</span></div> : <div><b>{percent(c.on_time_rate) === "None yet" ? "–" : percent(c.on_time_rate)}</b><span>On time</span></div>}
                    <div><b>{c.quotes_sent ? `${c.quotes_won} of ${c.quotes_sent}` : "–"}</b><span>Quotes won</span></div>
                  </div>
                </Link>
              );
            })}
            <div className={s.counted}>
              <b>How these are counted</b>
              {d.money && <p>Revenue is each visit's value, shared by the people on it, over the paid hours they worked.</p>}
              <p>On time is clocking in {d.arrival_window_min ? `by the end of the ${d.arrival_window_min}-minute arrival window` : "by the start time (there's no arrival window in Settings → Company)"}, on visits with a start time. Amber means under 90%.</p>
              <p>A callback is a return visit for the same property and service, booked within {d.callback_days} days. A red count is half again the team's rate or more.</p>
            </div>
          </div>
        ) : (
          <EmptyState icon="users" title="No visits, time, quotes or reviews in these dates">Try a longer range.</EmptyState>
        )}
      </section>

      {d.people.length > 0 && (
        <section aria-labelledby="score-side">
          <Head id="score-side" title="Side by side" count={plural(d.people.length, "person", "people")} />
          <Table
            label="Scorecards side by side"
            rows={d.people}
            rowKey={(r) => r.user_id}
            filename="scorecards"
            initialSort={{ key: "visits", desc: true }}
            limit={50}
            note="Sorted by visits at first; choose a heading to sort by it"
            csv={{ columns: scorecardColumns(d.money), row: (r) => scorecardRow(r, d.money) }}
            cols={[
              { key: "name", label: "Name", width: d.money ? "22%" : "30%", value: (r) => r.name, render: (r) => <span className={s.who}><Face who={who(r)} /><Link className={s.whoLink} to={linkTo(r.user_id)}>{r.name}</Link></span> },
              { key: "visits", label: "Visits", num: true, width: "8%", phone: false, value: (r) => r.visits },
              ...(d.money
                ? [
                    { key: "revenue", label: "Revenue", num: true, width: "11%", phone: false as const, value: (r: Scorecard) => r.revenue, render: (r: Scorecard) => formatMoney(r.revenue) },
                    { key: "revenue_per_hour", label: "Per hour", width: "22%", value: (r: Scorecard) => r.revenue_per_hour ?? 0, render: (r: Scorecard) => (r.revenue_per_hour === null ? "–" : <CellBar value={r.revenue_per_hour} max={top} color="var(--job)">{formatMoney(r.revenue_per_hour)}</CellBar>) },
                  ]
                : [{ key: "hours", label: "Hours", num: true, width: "12%", value: (r: Scorecard) => r.hours, render: (r: Scorecard) => hrs(r.hours) }]),
              { key: "on_time_rate", label: "On time", num: true, width: "10%", value: (r) => (r.on_time_rate === null ? -1 : Math.round(r.on_time_rate * 100)), render: (r) => (r.on_time_rate === null ? "–" : <span className={lowOnTime(r.on_time_rate) ? s.late : undefined}>{percent(r.on_time_rate)}</span>) },
              { key: "callbacks", label: "Callbacks", num: true, width: "9%", phone: false, value: (r) => r.callbacks.length },
              { key: "reviews", label: "Reviews", num: true, width: "9%", phone: false, value: (r) => r.review_mentions.length },
              { key: "conversion", label: "Quotes won", num: true, width: "10%", phone: false, value: (r) => (r.conversion === null ? -1 : Math.round(r.conversion * 100)), render: (r) => (r.conversion === null ? "–" : `${r.quotes_won} of ${r.quotes_sent}`) },
            ]}
          />
        </section>
      )}
    </div>
  );
}

/** A list that shows its first few, with Show all under it. */
function Few<T>({ items, first, children }: { items: T[]; first: number; children: (item: T) => ReactNode }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <ul className={s.events}>{(all ? items : items.slice(0, first)).map(children)}</ul>
      {items.length > first && (
        <div className={s.foot}>
          <button type="button" className={s.footLink} onClick={() => setAll(!all)} aria-expanded={all}>{all ? "Show fewer" : `Show all ${formatNumber(items.length)}`}</button>
        </div>
      )}
    </>
  );
}

function PersonCard({ card: c, who, report: d, range, today }: { card: Scorecard; who: Person; report: Report; range: Range; today: string }) {
  const [allReviews, setAllReviews] = useState(false);
  const visit = (id: string) => d.visits[id];
  const first = c.name.split(/\s+/)[0] || c.name;
  const late = [...c.late].sort((a, b) => (visit(b.visit_id)?.date ?? "").localeCompare(visit(a.visit_id)?.date ?? ""));
  const callbacks = [...c.callbacks].sort((a, b) => (visit(b.return_visit_id)?.date ?? "").localeCompare(visit(a.return_visit_id)?.date ?? ""));
  const reviews = [...c.review_mentions].sort((a, b) => b.posted_at.localeCompare(a.posted_at));
  const shownReviews = allReviews ? reviews : reviews.slice(0, 4);
  const halves = [shownReviews.filter((_, i) => i % 2 === 0), shownReviews.filter((_, i) => i % 2 === 1)];
  const onTime = c.on_time;
  const lateCount = c.timed_arrivals - c.on_time;
  const arrivalParts = [
    { key: "on", label: `On time, ${formatNumber(onTime)}`, value: onTime, color: "var(--job)" },
    { key: "late", label: `Late, ${formatNumber(lateCount)}`, value: lateCount, color: "var(--mt-late)" },
  ];
  const windowWords = d.arrival_window_min ? `Clocked in by the end of the ${d.arrival_window_min}-minute arrival window` : "Clocked in by the start time";
  const jobLink = (id: string) => (visit(id)?.job_id ? `/jobs/${visit(id)!.job_id}` : null);
  return (
    <>
      <div className={s.person}>
        <Face who={who} size={56} />
        <div>
          <h2>{c.name}</h2>
          <p>{[who.role, `${plural(c.visits, "visit")} and ${hrs(c.hours).replace(/ h$/, " hours")}, ${datesWords(range.from, range.to, today)}`].filter(Boolean).join(" · ")}</p>
        </div>
      </div>
      <Strip label={`${c.name} in these dates`}>
        <Cell label="Visits done" value={formatNumber(c.visits)} note={`${hrs(c.hours)} worked`} />
        {d.money && <Cell label="Revenue" value={formatMoney(c.revenue)} note={c.revenue_per_hour === null ? "Their share of each visit" : `${formatMoney(c.revenue_per_hour)} an hour`} />}
        {d.money && <Cell label="Average ticket" value={money(c.avg_ticket)} note="The whole visit's value" />}
        <Cell label="On time" value={percent(c.on_time_rate)} tone={lowOnTime(c.on_time_rate) ? "warning" : undefined} note={c.timed_arrivals ? `${formatNumber(c.on_time)} of ${plural(c.timed_arrivals, "timed arrival")}` : "No timed arrivals"} />
        <Cell label="Callbacks" value={formatNumber(c.callbacks.length)} note={c.callback_rate === null ? `within ${d.callback_days} days` : `${percent(c.callback_rate)} of visits · ${d.callback_days} days`} />
        <Cell label="Quotes won" value={c.quotes_sent ? `${c.quotes_won} of ${c.quotes_sent}` : "None sent"} note={c.quotes_sent ? [percent(c.conversion), d.money && c.won_value ? formatMoney(c.won_value) : null].filter(Boolean).join(" · ") : "Credited as salesperson"} />
      </Strip>

      <section aria-labelledby="score-arrivals">
        <Head id="score-arrivals" title="Every timed arrival" count={c.timed_arrivals ? formatNumber(c.timed_arrivals) : undefined} note={c.timed_arrivals ? "on time, then late" : undefined} />
        {c.timed_arrivals ? (
          <>
            {c.timed_arrivals <= 240 ? (
              <div className={s.dots} role="img" aria-label={`${formatNumber(onTime)} on time and ${formatNumber(lateCount)} late of ${plural(c.timed_arrivals, "timed arrival")}`}>
                {Array.from({ length: c.timed_arrivals }, (_, i) => <i key={i} data-late={i >= onTime || undefined} />)}
              </div>
            ) : (
              <Split label="Timed arrivals" parts={arrivalParts} height={14} />
            )}
            <div style={{ marginTop: 12 }}>
              <Keys figures={false} parts={arrivalParts}><span className={s.keysQuiet}>{windowWords}</span></Keys>
            </div>
          </>
        ) : (
          <p className={s.none}>No visits with a start time they clocked in on in these dates.</p>
        )}
      </section>

      <div className={s.pair}>
        <section className={s.part} aria-labelledby="score-late">
          <Head id="score-late" title="Late arrivals" count={late.length ? formatNumber(late.length) : undefined} />
          {late.length ? (
            <Few items={late} first={5}>
              {(l) => {
                const v = visit(l.visit_id);
                const to = jobLink(l.visit_id);
                const body = (
                  <>
                    <span>{v?.date ? shortDate(v.date) : ""}</span>
                    <span><b>{v?.title ?? "A visit"}</b>{v?.client && <small>{v.client}</small>}</span>
                    <span className={s.tag}>{l.minutes_late} min late</span>
                  </>
                );
                return <li key={l.visit_id}>{to ? <Link className={s.event} to={to}>{body}</Link> : <div className={s.event}>{body}</div>}</li>;
              }}
            </Few>
          ) : (
            <p className={s.none}>{c.timed_arrivals ? "On time every time." : "No timed arrivals."}</p>
          )}
        </section>
        <section className={s.part} aria-labelledby="score-callbacks">
          <Head id="score-callbacks" title="Callbacks" count={callbacks.length ? formatNumber(callbacks.length) : undefined} />
          {callbacks.length ? (
            <Few items={callbacks} first={5}>
              {(b) => {
                const v = visit(b.visit_id);
                const again = visit(b.return_visit_id);
                const to = jobLink(b.return_visit_id);
                const body = (
                  <>
                    <span>{again?.date ? shortDate(again.date) : ""}</span>
                    <span>
                      <b>{[v?.title ?? "A visit", v?.client].filter(Boolean).join(" · ")}</b>
                      <small>{[v?.date && `Done ${shortDate(v.date)}`, `booked again ${b.days === 0 ? "the same day" : `${plural(b.days, "day")} later`}${again?.title ? `: ${again.title}` : ""}`].filter(Boolean).join(" · ")}</small>
                    </span>
                    <span className={s.tag} data-tone="bad">{b.days === 0 ? "Same day" : plural(b.days, "day")}</span>
                  </>
                );
                return <li key={b.visit_id}>{to ? <Link className={s.event} to={to}>{body}</Link> : <div className={s.event}>{body}</div>}</li>;
              }}
            </Few>
          ) : (
            <p className={s.none}>No callbacks within {d.callback_days} days.</p>
          )}
        </section>
      </div>

      <section aria-labelledby="score-reviews">
        <Head id="score-reviews" title={`Reviews that name ${first}`} count={reviews.length ? formatNumber(reviews.length) : undefined} note={c.review_rating !== null ? `${c.review_rating.toFixed(1)} stars on average` : undefined} />
        {reviews.length ? (
          <>
            <div className={s.quotes}>
              {halves.map((half, i) => (
                <div key={i}>
                  {half.map((r) => (
                    <figure key={r.id} className={s.quote} style={{ margin: 0 }}>
                      {r.rating !== null && stars(r.rating)}
                      <p>{r.comment ? `“${clip(r.comment)}”` : "A rating without words"}</p>
                      <span>{[r.reviewer_name || "A client", shortDate(r.posted_at.slice(0, 10))].join(" · ")}</span>
                    </figure>
                  ))}
                </div>
              ))}
            </div>
            {reviews.length > 4 && (
              <div className={s.foot}>
                <button type="button" className={s.footLink} onClick={() => setAllReviews(!allReviews)} aria-expanded={allReviews}>{allReviews ? "Show fewer" : `Show all ${formatNumber(reviews.length)}`}</button>
              </div>
            )}
          </>
        ) : (
          <p className={s.none}>No reviews name {first} in these dates. A review counts when it has their full name, or their first name when nobody else on the team has it.</p>
        )}
      </section>
    </>
  );
}
