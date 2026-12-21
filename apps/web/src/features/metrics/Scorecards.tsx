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
import { both, datesWords, dayCount, hrs, longHours, personCount, timedArrivalCount, visitCount, TabBody, useTeam, type RangeParams } from "../finance/shared";
import { CellBar, Face, Head, Keys, Ring, Split, Table } from "./Parts";
import { personOf, type Member, type Person } from "./people";
import s from "./Metrics.module.css";
import { t } from "@/lib/i18n";
import { translateLine } from "@crewtavo/core/i18n/patterns";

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

const percent = (n: number | null) => (n === null ? t("None yet") : `${Math.round(n * 100)}%`);
const money = (n: number | null) => (n === null ? t("None yet") : formatMoney(n));
const clip = (text: string) => (text.length > 240 ? `${text.slice(0, 237).trimEnd()}…` : text);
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
      <span>{t("Callbacks within")}</span>
      <Select className="select" value={String(days)} onChange={(e) => state.update({ callback_days: e.target.value === "30" ? null : e.target.value })} aria-label={t("Callback window")}>
        {CALLBACK_DAYS.map((d) => <option key={d} value={d}>{dayCount(d)}</option>)}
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
            <Select className="select" value={person ?? ""} onChange={(e) => choose(e.target.value || null)} aria-label={t("Person")}>
              {compares ? <option value="">{t("Whole team")}</option> : !person && <option value="">{t("Choose a person")}</option>}
              {d.members.map((m) => <option key={m.user_id} value={m.user_id}>{m.name}</option>)}
            </Select>
            {windowPicker}
          </div>
        );
        if (!person && !d.team_view) {
          return (
            <div className={s.body}>
              {picker}
              <EmptyState icon="user" title={t("Choose a person to see their scorecard")}>{t("Comparing the whole team is for owners and admins.")}</EmptyState>
            </div>
          );
        }
        if (person) {
          const card = d.people[0];
          const member = d.members.find((m) => m.user_id === person);
          return (
            <div className={s.body}>
              {picker}
              {card ? <PersonCard card={card} who={who(card)} report={d} range={range} today={state.today} /> : <EmptyState icon="user" title={member ? t("Nothing for {name} in these dates", { name: member.name }) : t("Nothing for them in these dates")}>{t("Try a longer range.")}</EmptyState>}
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
  <span className={s.stars} role="img" aria-label={t("{rating} of 5 stars", { rating })}>
    {"★".repeat(Math.max(0, Math.min(5, Math.round(rating))))}
    <span>{"★".repeat(5 - Math.max(0, Math.min(5, Math.round(rating))))}</span>
  </span>
);

function TeamView({ report: d, picker, who, linkTo }: { report: Report; picker: ReactNode; who: (c: Scorecard) => Person; linkTo: (id: string) => string }) {
  const teamTotals = d.team!;
  const scored = d.people.filter((p) => p.visits > 0);
  const top = Math.max(0, ...d.people.map((p) => (d.money ? (p.revenue_per_hour ?? 0) : p.visits)));
  const sorted = [...d.people].sort((a, b) => b.visits - a.visits || a.name.localeCompare(b.name));
  return (
    <div className={s.body}>
      {picker}
      <Strip label={t("The team in these dates")}>
        <Cell label={t("Visits done")} value={formatNumber(teamTotals.visits)} note={personCount(scored.length)} />
        {d.money && <Cell label={t("Revenue")} value={formatMoney(teamTotals.revenue)} note={teamTotals.avg_ticket === null ? t("No visits") : t("{amount} a visit", { amount: formatMoney(teamTotals.avg_ticket) })} />}
        {d.money && <Cell label={t("Revenue per hour")} value={money(teamTotals.revenue_per_hour)} note={t("{hours} worked", { hours: hrs(teamTotals.hours) })} />}
        <Cell label={t("On time")} value={percent(teamTotals.on_time_rate)} tone={lowOnTime(teamTotals.on_time_rate) ? "warning" : undefined} note={teamTotals.timed_arrivals ? t("{onTime} of {arrivals}", { onTime: formatNumber(teamTotals.on_time), arrivals: timedArrivalCount(teamTotals.timed_arrivals) }) : t("No timed arrivals")} />
        <Cell label={t("Callbacks")} value={formatNumber(teamTotals.callbacks)} note={teamTotals.callback_rate === null ? t("within {days}", { days: dayCount(d.callback_days) }) : t("{percent} of visits · {days}", { percent: percent(teamTotals.callback_rate), days: dayCount(d.callback_days) })} />
        <Cell label={t("Review mentions")} value={formatNumber(teamTotals.review_mentions)} note={teamTotals.review_rating === null ? t("Reviews that name someone") : t("{rating} stars on average", { rating: teamTotals.review_rating.toFixed(1) })} />
      </Strip>

      <section aria-labelledby="score-people">
        <Head id="score-people" title={t("Each person")} note={d.people.length ? t("open a card for their late arrivals, callbacks and reviews") : undefined} />
        {d.people.length ? (
          <div className={s.cards}>
            {sorted.map((c) => {
              const main = d.money ? c.revenue_per_hour : c.visits;
              const callbacksHigh = teamTotals.callback_rate !== null && c.callback_rate !== null && c.callbacks.length >= 2 && c.callback_rate >= teamTotals.callback_rate * 1.5;
              return (
                <Link key={c.user_id} to={linkTo(c.user_id)} className={s.card} aria-label={t("{name}'s scorecard", { name: c.name })}>
                  <div className={s.cardTop}>
                    <Face who={who(c)} size={44} />
                    <div>
                      <b>{c.name}</b>
                      <span>{visitCount(c.visits)} · {hrs(c.hours)}</span>
                    </div>
                    <Ring share={c.on_time_rate} label={t("On time")} />
                  </div>
                  <div className={s.cardMain}>
                    <span>{d.money ? t("Revenue an hour") : t("Visits done")}</span>
                    <span className={s.cardFigure}>
                      {d.money ? (c.revenue_per_hour === null ? "–" : formatMoney(c.revenue_per_hour)) : formatNumber(c.visits)}
                      <small> · {d.money ? t("{amount} in all", { amount: formatMoney(c.revenue) }) : t("{hours} worked", { hours: hrs(c.hours) })}</small>
                    </span>
                    <span className={s.meter} aria-hidden="true"><i style={{ width: `${top > 0 && main ? (main / top) * 100 : 0}%` }} /></span>
                  </div>
                  <div className={s.four}>
                    <div data-tone={callbacksHigh ? "bad" : undefined}><b>{formatNumber(c.callbacks.length)}</b><span>{t("Callbacks")}</span></div>
                    <div data-tone={c.review_mentions.length ? "star" : undefined}><b>{formatNumber(c.review_mentions.length)}</b><span>{c.review_rating !== null ? t("Reviews, {rating}★", { rating: c.review_rating.toFixed(1) }) : t("Reviews")}</span></div>
                    {d.money ? <div><b>{c.avg_ticket === null ? "–" : formatMoney(c.avg_ticket)}</b><span>{t("Avg ticket")}</span></div> : <div><b>{c.on_time_rate === null ? "–" : percent(c.on_time_rate)}</b><span>{t("On time")}</span></div>}
                    <div><b>{c.quotes_sent ? t("{won} of {sent}", { won: c.quotes_won, sent: c.quotes_sent }) : "–"}</b><span>{t("Quotes won")}</span></div>
                  </div>
                </Link>
              );
            })}
            <div className={s.counted}>
              <b>{t("How these are counted")}</b>
              {d.money && <p>{t("Revenue is each visit's value, shared by the people on it, over the paid hours they worked.")}</p>}
              <p>{d.arrival_window_min ? t("On time is clocking in by the end of the {minutes}-minute arrival window, on visits with a start time. Amber means under 90%.", { minutes: d.arrival_window_min }) : t("On time is clocking in by the start time (there's no arrival window in Settings → Workday and time clock), on visits with a start time. Amber means under 90%.")}</p>
              <p>{t("A callback is a return visit for the same property and service, booked within {days}. A red count is half again the team's rate or more.", { days: dayCount(d.callback_days) })}</p>
            </div>
          </div>
        ) : (
          <EmptyState icon="users" title={t("No visits, time, quotes or reviews in these dates")}>{t("Try a longer range.")}</EmptyState>
        )}
      </section>

      {d.people.length > 0 && (
        <section aria-labelledby="score-side">
          <Head id="score-side" title={t("Side by side")} count={personCount(d.people.length)} />
          <Table
            label={t("Scorecards side by side")}
            rows={d.people}
            rowKey={(r) => r.user_id}
            filename="scorecards"
            initialSort={{ key: "visits", desc: true }}
            limit={50}
            note={t("Sorted by visits at first; choose a heading to sort by it")}
            csv={{ columns: scorecardColumns(d.money).map((c) => ({ ...c, label: t(c.label) })), row: (r) => scorecardRow(r, d.money) }}
            cols={[
              { key: "name", label: t("Name"), width: d.money ? "22%" : "30%", value: (r) => r.name, render: (r) => <span className={s.who}><Face who={who(r)} /><Link className={s.whoLink} to={linkTo(r.user_id)}>{r.name}</Link></span> },
              { key: "visits", label: t("Visits"), num: true, width: "8%", phone: false, value: (r) => r.visits },
              ...(d.money
                ? [
                    { key: "revenue", label: t("Revenue"), num: true, width: "11%", phone: false as const, value: (r: Scorecard) => r.revenue, render: (r: Scorecard) => formatMoney(r.revenue) },
                    { key: "revenue_per_hour", label: t("Per hour"), width: "22%", value: (r: Scorecard) => r.revenue_per_hour ?? 0, render: (r: Scorecard) => (r.revenue_per_hour === null ? "–" : <CellBar value={r.revenue_per_hour} max={top} color="var(--job)">{formatMoney(r.revenue_per_hour)}</CellBar>) },
                  ]
                : [{ key: "hours", label: t("Hours"), num: true, width: "12%", value: (r: Scorecard) => r.hours, render: (r: Scorecard) => hrs(r.hours) }]),
              { key: "on_time_rate", label: t("On time"), num: true, width: "10%", value: (r) => (r.on_time_rate === null ? -1 : Math.round(r.on_time_rate * 100)), render: (r) => (r.on_time_rate === null ? "–" : <span className={lowOnTime(r.on_time_rate) ? s.late : undefined}>{percent(r.on_time_rate)}</span>) },
              { key: "callbacks", label: t("Callbacks"), num: true, width: "9%", phone: false, value: (r) => r.callbacks.length },
              { key: "reviews", label: t("Reviews"), num: true, width: "9%", phone: false, value: (r) => r.review_mentions.length },
              { key: "conversion", label: t("Quotes won"), num: true, width: "10%", phone: false, value: (r) => (r.conversion === null ? -1 : Math.round(r.conversion * 100)), render: (r) => (r.conversion === null ? "–" : t("{won} of {sent}", { won: r.quotes_won, sent: r.quotes_sent })) },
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
          <button type="button" className={s.footLink} onClick={() => setAll(!all)} aria-expanded={all}>{all ? t("Show fewer") : t("Show all {count}", { count: formatNumber(items.length) })}</button>
        </div>
      )}
    </>
  );
}

function PersonCard({ card: c, who, report: d, range, today }: { card: Scorecard; who: Person; report: Report; range: Range; today: string }) {
  const [allReviews, setAllReviews] = useState(false);
  const visit = (id: string) => d.visits[id];
  const visitTitle = (id: string) => { const title = visit(id)?.title; return title ? translateLine(t.locale, title) : null; };
  const first = c.name.split(/\s+/)[0] || c.name;
  const late = [...c.late].sort((a, b) => (visit(b.visit_id)?.date ?? "").localeCompare(visit(a.visit_id)?.date ?? ""));
  const callbacks = [...c.callbacks].sort((a, b) => (visit(b.return_visit_id)?.date ?? "").localeCompare(visit(a.return_visit_id)?.date ?? ""));
  const reviews = [...c.review_mentions].sort((a, b) => b.posted_at.localeCompare(a.posted_at));
  const shownReviews = allReviews ? reviews : reviews.slice(0, 4);
  const halves = [shownReviews.filter((_, i) => i % 2 === 0), shownReviews.filter((_, i) => i % 2 === 1)];
  const onTime = c.on_time;
  const lateCount = c.timed_arrivals - c.on_time;
  const arrivalParts = [
    { key: "on", label: t("On time, {count}", { count: formatNumber(onTime) }), value: onTime, color: "var(--job)" },
    { key: "late", label: t("Late, {count}", { count: formatNumber(lateCount) }), value: lateCount, color: "var(--mt-late)" },
  ];
  const windowWords = d.arrival_window_min ? t("Clocked in by the end of the {minutes}-minute arrival window", { minutes: d.arrival_window_min }) : t("Clocked in by the start time");
  const jobLink = (id: string) => (visit(id)?.job_id ? `/jobs/${visit(id)!.job_id}` : null);
  return (
    <>
      <div className={s.person}>
        <Face who={who} size={56} />
        <div>
          <h2>{c.name}</h2>
          <p>{[who.role, t("{visits} and {hours}, {dates}", { visits: visitCount(c.visits), hours: longHours(c.hours), dates: datesWords(range.from, range.to, today) })].filter(Boolean).join(" · ")}</p>
        </div>
      </div>
      <Strip label={t("{name} in these dates", { name: c.name })}>
        <Cell label={t("Visits done")} value={formatNumber(c.visits)} note={t("{hours} worked", { hours: hrs(c.hours) })} />
        {d.money && <Cell label={t("Revenue")} value={formatMoney(c.revenue)} note={c.revenue_per_hour === null ? t("Their share of each visit") : t("{amount} an hour", { amount: formatMoney(c.revenue_per_hour) })} />}
        {d.money && <Cell label={t("Average ticket")} value={money(c.avg_ticket)} note={t("The whole visit's value")} />}
        <Cell label={t("On time")} value={percent(c.on_time_rate)} tone={lowOnTime(c.on_time_rate) ? "warning" : undefined} note={c.timed_arrivals ? t("{onTime} of {arrivals}", { onTime: formatNumber(c.on_time), arrivals: timedArrivalCount(c.timed_arrivals) }) : t("No timed arrivals")} />
        <Cell label={t("Callbacks")} value={formatNumber(c.callbacks.length)} note={c.callback_rate === null ? t("within {days}", { days: dayCount(d.callback_days) }) : t("{percent} of visits · {days}", { percent: percent(c.callback_rate), days: dayCount(d.callback_days) })} />
        <Cell label={t("Quotes won")} value={c.quotes_sent ? t("{won} of {sent}", { won: c.quotes_won, sent: c.quotes_sent }) : t("None sent")} note={c.quotes_sent ? [percent(c.conversion), d.money && c.won_value ? formatMoney(c.won_value) : null].filter(Boolean).join(" · ") : t("Credited as salesperson")} />
      </Strip>

      <section aria-labelledby="score-arrivals">
        <Head id="score-arrivals" title={t("Every timed arrival")} count={c.timed_arrivals ? formatNumber(c.timed_arrivals) : undefined} note={c.timed_arrivals ? t("on time, then late") : undefined} />
        {c.timed_arrivals ? (
          <>
            {c.timed_arrivals <= 240 ? (
              <div className={s.dots} role="img" aria-label={t("{onTime} on time and {late} late of {arrivals}", { onTime: formatNumber(onTime), late: formatNumber(lateCount), arrivals: timedArrivalCount(c.timed_arrivals) })}>
                {Array.from({ length: c.timed_arrivals }, (_, i) => <i key={i} data-late={i >= onTime || undefined} />)}
              </div>
            ) : (
              <Split label={t("Timed arrivals")} parts={arrivalParts} height={14} />
            )}
            <div style={{ marginTop: 12 }}>
              <Keys figures={false} parts={arrivalParts}><span className={s.keysQuiet}>{windowWords}</span></Keys>
            </div>
          </>
        ) : (
          <p className={s.none}>{t("No visits with a start time they clocked in on in these dates.")}</p>
        )}
      </section>

      <div className={s.pair}>
        <section className={s.part} aria-labelledby="score-late">
          <Head id="score-late" title={t("Late arrivals")} count={late.length ? formatNumber(late.length) : undefined} />
          {late.length ? (
            <Few items={late} first={5}>
              {(l) => {
                const v = visit(l.visit_id);
                const to = jobLink(l.visit_id);
                const body = (
                  <>
                    <span>{v?.date ? shortDate(v.date) : ""}</span>
                    <span><b>{visitTitle(l.visit_id) ?? t("A visit")}</b>{v?.client && <small>{v.client}</small>}</span>
                    <span className={s.tag}>{t("{minutes} min late", { minutes: formatNumber(l.minutes_late) })}</span>
                  </>
                );
                return <li key={l.visit_id}>{to ? <Link className={s.event} to={to}>{body}</Link> : <div className={s.event}>{body}</div>}</li>;
              }}
            </Few>
          ) : (
            <p className={s.none}>{c.timed_arrivals ? t("On time every time.") : t("No timed arrivals.")}</p>
          )}
        </section>
        <section className={s.part} aria-labelledby="score-callbacks">
          <Head id="score-callbacks" title={t("Callbacks")} count={callbacks.length ? formatNumber(callbacks.length) : undefined} />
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
                      <b>{[visitTitle(b.visit_id) ?? t("A visit"), v?.client].filter(Boolean).join(" · ")}</b>
                      <small>{[
                        v?.date && t("Done {date}", { date: shortDate(v.date) }),
                        (() => {
                          const words = b.days === 0 ? t("booked again the same day") : t.plural(b.days, { one: "booked again {count} day later", other: "booked again {count} days later" }, { count: formatNumber(b.days) });
                          return visitTitle(b.return_visit_id) ? t("{words}: {title}", { words, title: visitTitle(b.return_visit_id)! }) : words;
                        })(),
                      ].filter(Boolean).join(" · ")}</small>
                    </span>
                    <span className={s.tag} data-tone="bad">{b.days === 0 ? t("Same day") : dayCount(b.days)}</span>
                  </>
                );
                return <li key={b.visit_id}>{to ? <Link className={s.event} to={to}>{body}</Link> : <div className={s.event}>{body}</div>}</li>;
              }}
            </Few>
          ) : (
            <p className={s.none}>{t("No callbacks within {days}.", { days: dayCount(d.callback_days) })}</p>
          )}
        </section>
      </div>

      <section aria-labelledby="score-reviews">
        <Head id="score-reviews" title={t("Reviews that name {name}", { name: first })} count={reviews.length ? formatNumber(reviews.length) : undefined} note={c.review_rating !== null ? t("{rating} stars on average", { rating: c.review_rating.toFixed(1) }) : undefined} />
        {reviews.length ? (
          <>
            <div className={s.quotes}>
              {halves.map((half, i) => (
                <div key={i}>
                  {half.map((r) => (
                    <figure key={r.id} className={s.quote} style={{ margin: 0 }}>
                      {r.rating !== null && stars(r.rating)}
                      <p>{r.comment ? `“${clip(r.comment)}”` : t("A rating without words")}</p>
                      <span>{[r.reviewer_name || t("A client"), shortDate(r.posted_at.slice(0, 10))].join(" · ")}</span>
                    </figure>
                  ))}
                </div>
              ))}
            </div>
            {reviews.length > 4 && (
              <div className={s.foot}>
                <button type="button" className={s.footLink} onClick={() => setAllReviews(!allReviews)} aria-expanded={allReviews}>{allReviews ? t("Show fewer") : t("Show all {count}", { count: formatNumber(reviews.length) })}</button>
              </div>
            )}
          </>
        ) : (
          <p className={s.none}>{t("No reviews name {name} in these dates. A review counts when it has their full name, or their first name when nobody else on the team has it.", { name: first })}</p>
        )}
      </section>
    </>
  );
}
