/**
 * The paving project page's own sections (ProjectFlow; Trade-Paving-Estimate and -Signed on the
 * design canvas):
 *
 * - ProposalPreview, "What <client> will see": the proposal as a small sheet of paper, its lines and
 *   totals as saved, and beside it what goes with it, each from the quote's own record (how it's
 *   sent, the deposit, how long it's good for, the takeoff sheet).
 * - WhenItGoes, "When it can go down": the next 8 days the business works (schedule.ts jobDays; a
 *   day off never shows), each with the crew's bookings ("Booked", with what's booked in the card's
 *   name and title) and, when the shop is near the lot, its forecast ("93% rain") checked against the
 *   business's weather rules. The first good day is the one offered, and the page's green button books it.
 * - JobLines, "The job it becomes": the lines that become the job's scope.
 * - useClientHistory: the client's jobs and what they've paid, for the side column.
 */
import { depositFor } from "@crewtavo/core/contracts";
import { pavingWorkOn } from "@crewtavo/core/paving";
import { jobWeatherRules, type PlaceWeather, type Sky, type WeatherRule } from "@crewtavo/core/weather";
import { countsOn } from "@crewtavo/core/money";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { cx } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { api, supabase, unwrap } from "@/lib/api";
import { loadSettings } from "@/lib/companySettings";
import { addressLine, dateIn, formatDay, formatMoney, formatMoneyCents, formatNumber, todayIn } from "@/lib/format";
import { useSession } from "@/lib/session";
import { visitTitleText } from "@/lib/visitText";
import { quantityUnit } from "@/lib/units";
import { initials } from "@/components/ui/Avatar";
import { viewedLines, type TakeoffRow } from "./data";
import type { FlowTrade, Line, Quote } from "./ProjectFlow";
import { formatAmount } from "./ProjectFlow";
import { crewFor, jobDays, milesBetween, NEAR_MILES, nextWorkdays, pickDay, planDays, type Booking, type DayPlan } from "./schedule";
import { daysUntil, shortDate } from "./words";
import styles from "./project.module.css";
import { T, t } from "@/lib/i18n";
import { translateLine } from "@crewtavo/core/i18n/patterns";
import { weatherRiskText } from "./weatherText";
import { pavingQuoteTitleText } from "./quoteTitle";

const SKY_ICON: Record<Sky, IconName> = {
  clear: "sun",
  partly_cloudy: "sun",
  cloudy: "cloud",
  fog: "cloud",
  drizzle: "drop",
  rain: "drop",
  freezing_rain: "cloudSnow",
  snow: "cloudSnow",
  storm: "drop",
};

/* ---------------------------------------------------------------------------------------------- */
/* What the client will see                                                                       */
/* ---------------------------------------------------------------------------------------------- */

/** The deposit the proposal asks for when it's signed, as the database works it out (core depositFor). */
export function depositOf(q: Pick<Quote, "deposit_amount" | "deposit_percent" | "total">): { amount: number; percent: number | null } {
  const percent = q.deposit_percent == null || !(Number(q.deposit_percent) > 0) ? null : Number(q.deposit_percent);
  return { amount: Number(depositFor(Number(q.deposit_amount ?? 0), Number(q.total), percent ?? undefined)) || 0, percent };
}

export function ProposalPreview({ quote, takeoff, sheet, canSell, picture, onChanged }: {
  quote: Quote;
  takeoff: TakeoffRow | null;
  sheet: FlowTrade["sheet"];
  canSell: boolean;
  /** The takeoff sheet's picture, when it was saved. */
  picture?: string;
  onChanged: () => void;
}) {
  const { company } = useSession();
  const showSheet = useMutation({
    mutationFn: async (on: boolean) => unwrap(await supabase().from("measurements").update({ show_on_quote: on, quote_id: quote.id }).eq("id", takeoff!.id)),
    onSuccess: onChanged,
  });
  const signed = quote.status === "approved" || quote.status === "converted";
  // The option shown first (once signed, the one chosen), with the shared lines: what the client opens to.
  const lines = viewedLines(quote.lines, quote.option_id).filter((l) => countsOn(l, quote.option_id) || l.optional);
  const deposit = depositOf(quote);
  const client = quote.client?.display_name ?? t("The client");
  const reach = quote.client?.email && quote.client?.phone ? t("email or text") : quote.client?.email ? t("email") : quote.client?.phone ? t("text") : "";
  const dated = quote.sent_at ?? quote.created_at ?? null;
  const today = todayIn(company.timezone);
  const left = quote.valid_until ? daysUntil(quote.valid_until, today) : null;
  const address = company.address ? addressLine(company.address) : "";
  return (
    <div className={styles.see}>
      <div className={styles.paperGround}>
        <article className={styles.paper} aria-label={t("The proposal as {client} sees it", { client })}>
          <header className={styles.letterhead}>
            <span className={styles.mark} aria-hidden="true">{initials(company.name)}</span>
            <span className={styles.lhText}>
              <b>{company.name}</b>
              {address && <small>{address}</small>}
            </span>
            <span className={styles.lhNo}>
              <b>{quote.number ? t("Proposal #{number}", { number: quote.number }) : t("Proposal")}</b>
              {dated && <small>{shortDate(dated)}</small>}
            </span>
          </header>
          <p className={styles.paperTitle}>{pavingQuoteTitleText(quote.title)}</p>
          {quote.property && <p className={styles.paperFor}>{client} · {addressLine(quote.property)}</p>}
          <ul className={styles.paperLines}>
            {lines.map((l) => (
              <li key={l.id}>
                <span>{translateLine(t.locale, l.name)}{l.optional && <em> · {t("optional")}</em>}</span>
                <small>{formatAmount(Number(l.quantity))} {quantityUnit(l.unit, Number(l.quantity))}</small>
                <b>{formatMoney(Number(l.quantity) * Number(l.unit_price))}</b>
              </li>
            ))}
          </ul>
          <dl className={styles.paperTotals}>
            {Number(quote.discount_amount) > 0 && <div><dt>{t("Discount")}</dt><dd>−{formatMoneyCents(quote.discount_amount)}</dd></div>}
            {Number(quote.tax_amount) > 0 && <div><dt>{t("Tax")}</dt><dd>{formatMoneyCents(quote.tax_amount)}</dd></div>}
            <div className={styles.paperTotal}><dt>{t("Total")}</dt><dd>{formatMoneyCents(quote.total)}</dd></div>
          </dl>
          <footer className={styles.sig}>
            <span>{signed && quote.approval?.signature ? <img src={quote.approval.signature} alt={t("Signature of {name}", { name: quote.approval.name ?? client })} /> : null}<small>{signed && quote.approval?.name ? t("Signed by {name}", { name: quote.approval.name }) : t("Client signature")}</small></span>
            <span><small>{t("Date")}{signed && quote.approved_at ? ` · ${shortDate(quote.approved_at)}` : ""}</small></span>
          </footer>
        </article>
      </div>
      <ul className={styles.facts}>
        <li>
          <Icon name="send" size={16} />
          <span>
            <b>{quote.sent_at ? t("Sent {date}", { date: shortDate(quote.sent_at), context: "proposal" }) : reach ? t("Goes by {reach}", { reach }) : t("Goes as a link")}</b>
            <small>{t("to {client}, with a link to read it and sign online", { client })}</small>
          </span>
        </li>
        {deposit.amount > 0 && (
          <li>
            <Icon name="dollar" size={16} />
            <span>
              <b>{deposit.percent ? t("{percent}% deposit when signed", { percent: formatNumber(deposit.percent, Number.isInteger(deposit.percent) ? 0 : 2) }) : t("A deposit when signed")}</b>
              <small>{quote.deposit_invoice_id ? t("{amount}, billed", { amount: formatMoneyCents(deposit.amount) }) : formatMoneyCents(deposit.amount)}</small>
            </span>
          </li>
        )}
        {quote.valid_until && (
          <li>
            <Icon name="calendar" size={16} />
            <span>
              <b>{left !== null && left < 0 ? t("No longer good") : t("Good until {date}", { date: shortDate(quote.valid_until) })}</b>
              <small>{left === null ? "" : left < 0 ? t("it ran out on {date}", { date: shortDate(quote.valid_until) }) : left === 0 ? t("today is the last day") : t.plural(left, { one: "{count} day from today", other: "{count} days from today" })}</small>
            </span>
          </li>
        )}
        {takeoff && (
          <li>
            <Icon name="area" size={16} />
            <label className={styles.factSwitch}>
              <span>
                <b>{takeoff.show_on_quote && takeoff.snapshot_path ? t("The {sheet} is attached", { sheet: t(sheet.name) }) : t("Attach the {sheet}", { sheet: t(sheet.name) })}</b>
                <small>{takeoff.snapshot_path ? t(sheet.text) : t(sheet.missing)}{picture && <> <a href={picture} target="_blank" rel="noreferrer">{t("See it")}</a></>}</small>
              </span>
              <input type="checkbox" className="switch" aria-label={t("Show the {sheet} on the proposal", { sheet: t(sheet.name) })} checked={takeoff.show_on_quote} disabled={!canSell || showSheet.isPending || !takeoff.snapshot_path} onChange={(e) => showSheet.mutate(e.target.checked)} />
            </label>
          </li>
        )}
      </ul>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------- */
/* When it can go down                                                                            */
/* ---------------------------------------------------------------------------------------------- */

interface Crew { id: string; name: string; color: string | null }
interface CrewVisit { id: string; title: string; scheduled_on: string | null; starts_at: string | null; job: { title: string; client: { display_name: string } | null } | null }

export interface WhenItGoesState {
  days: DayPlan[];
  crews: Crew[];
  crew: Crew | null;
  setCrew: (id: string) => void;
  /** The day picked, or offered: the first good one. */
  day: string | null;
  setDay: (date: string) => void;
  /** Where the forecast is from, in words; null when the days have no forecast. */
  forecast: string | null;
  /** Why there's no forecast, when there isn't. */
  noForecast: string | null;
  rules: WeatherRule[];
  loading: boolean;
  error: unknown;
}

export function shopForecastText(miles: number): string {
  return miles < 1
    ? t("the forecast at your shop, under a mile from the lot")
    : t.plural(Math.round(miles), { one: "the forecast at your shop, {count} mile from the lot", other: "the forecast at your shop, {count} miles from the lot" }, { count: formatNumber(miles) });
}

/**
 * The next 8 days the business works for the crew picked (the one whose name fits the work, else the
 * first), with its bookings, and the shop's forecast when the shop is within NEAR_MILES of the lot.
 * Only asked for while the schedule step is the one it's at (`enabled`).
 */
export function useWhenItGoes(quote: Quote, enabled: boolean, canSeeWeather: boolean): WhenItGoesState {
  const { company } = useSession();
  const tz = company.timezone;
  const today = todayIn(tz);
  // Only days the business works: a day off is never offered, picked or tinted.
  const dates = useMemo(() => nextWorkdays(today, jobDays(company.settings), 8), [today, company.settings]);
  const crews = useQuery({
    queryKey: ["paving-crews", company.id],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => unwrap(await supabase().from("crews").select("id, name, color").eq("company_id", company.id).eq("active", true).order("name")) as Crew[],
  });
  const [crewId, setCrew] = useState<string | null>(null);
  const [picked, setDay] = useState<string | null>(null);
  const list = crews.data ?? [];
  const crew = list.find((c) => c.id === crewId) ?? crewFor(list, quote.lines.map((l) => l.name));
  const from = dates[0] ?? today;
  const to = dates.at(-1) ?? today;
  const visits = useQuery({
    queryKey: ["paving-crew-days", company.id, crew?.id, from, to],
    enabled: enabled && Boolean(crew),
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("visits")
          .select("id, title, scheduled_on, starts_at, job:jobs(title, client:clients(display_name))")
          .eq("company_id", company.id)
          .eq("crew_id", crew!.id)
          .neq("status", "cancelled")
          .or(`and(scheduled_on.gte.${from},scheduled_on.lte.${to}),and(starts_at.gte.${from}T00:00:00Z,starts_at.lte.${to}T23:59:59Z)`)
          .limit(500),
      ) as unknown as CrewVisit[],
  });
  // The shop's forecast stands for the lot only when the shop is near it (snow/weather has the shop's or a job's).
  const depot = (company.settings?.depot ?? null) as { lat?: unknown; lng?: unknown } | null;
  const shop = typeof depot?.lat === "number" && typeof depot.lng === "number" ? { lat: depot.lat, lng: depot.lng } : null;
  const lot = quote.property?.lat != null && quote.property.lng != null ? { lat: Number(quote.property.lat), lng: Number(quote.property.lng) } : null;
  const miles = shop && lot ? milesBetween(shop, lot) : null;
  const near = miles !== null && miles <= NEAR_MILES;
  const weather = useQuery({
    queryKey: ["paving-shop-weather", company.id],
    enabled: enabled && canSeeWeather && near,
    retry: false,
    staleTime: 30 * 60_000,
    meta: { silent: true },
    queryFn: () => api.get<PlaceWeather>("/snow/weather"),
  });
  const rules = useQuery({
    queryKey: ["company", company.id, "weather"],
    enabled: enabled && near,
    queryFn: async () => {
      const saved = (await loadSettings(company.id)).weather_rules;
      return Array.isArray(saved) ? (saved.filter((r) => r && typeof r === "object") as WeatherRule[]) : [];
    },
  });
  const applied = useMemo(
    () => jobWeatherRules(null, rules.data ?? [], quote.lines.map((l) => l.name), new Map(quote.lines.flatMap((l) => (l.service_id ? [[l.service_id, l.name] as const] : []))), pavingWorkOn(quote.lines)),
    [rules.data, quote.lines],
  );
  const bookings = useMemo(() => {
    const map = new Map<string, Booking[]>();
    for (const v of visits.data ?? []) {
      const date = v.scheduled_on ?? (v.starts_at ? dateIn(v.starts_at, tz) : null);
      if (!date) continue;
      map.set(date, [...(map.get(date) ?? []), { title: v.job?.client?.display_name ?? v.job?.title ?? visitTitleText(v.title) }]);
    }
    return map;
  }, [visits.data, tz]);
  const outlook = weather.data ? weather.data.days.map((d) => ({ ...d, wind_max_mph: d.wind_max_mph })) : null;
  const days = useMemo(() => planDays(dates, bookings, outlook, applied), [dates, bookings, outlook, applied]);
  const day = picked && dates.includes(picked) ? picked : pickDay(days);
  const forecast = weather.data && miles !== null ? shopForecastText(miles) : null;
  const noForecast = !lot
    ? t("The lot has no map location, so there's no forecast here.")
    : !shop
      ? t("Your shop has no map location in Settings → Company, so there's no forecast here.")
      : !near
        ? t("Your shop is too far from the lot for its forecast to stand for the lot's.")
        : !canSeeWeather
          ? null
          : weather.isError
            ? t("The forecast couldn't be loaded right now.")
            : null;
  return {
    days,
    crews: list,
    crew,
    setCrew,
    day,
    setDay,
    forecast,
    noForecast,
    rules: applied,
    loading: crews.isPending || (Boolean(crew) && visits.isPending) || (weather.fetchStatus === "fetching" && !weather.data),
    error: crews.error ?? visits.error,
  };
}

/** A day in words: "Tue, Dec 15". */
export const dayWords = (date: string) => formatDay(`${date}T12:00:00`);

export function WhenItGoes({ when, footer }: { when: WhenItGoesState; footer?: ReactNode }) {
  if (when.loading) return <p className={styles.quiet} role="status">{t("Looking at the crew's days…")}</p>;
  if (when.error) return <p className={styles.quiet} role="alert">{t("The crew's days couldn't be loaded. Reload the page to try again.")}</p>;
  if (!when.crews.length) {
    return (
      <p className={styles.quiet}>
        <T text="No crews yet, so there are no crew days to pick from. Add them in <link>Settings → Crews</link>, or make the job and schedule it there." link={(inner) => <Link to="/settings?tab=crews">{inner}</Link>} />
      </p>
    );
  }
  const chosen = when.days.find((d) => d.date === when.day) ?? null;
  return (
    <div className={styles.when}>
      <ol className={styles.days} aria-label={t("The next days for {crew}", { crew: when.crew?.name ?? t("the crew") })}>
        {when.days.map((d) => {
          const on = d.date === when.day;
          const [weekday, ...rest] = dayWords(d.date).split(", ");
          // The whole day in words, what's booked included: the card's own name and its hover title.
          const booked = d.bookings.length ? t("{crew} has {bookings}", { crew: when.crew?.name ?? t("The crew"), bookings: d.bookings.map((b) => b.title).join(", ") }) : null;
          const wx = d.weather ? [d.weather.high != null && t("high of {high}°", { high: Math.round(d.weather.high) }), d.weather.rain != null && t("{pct}% chance of rain", { pct: d.weather.rain })].filter(Boolean).join(", ") : null;
          const words = [dayWords(d.date), wx, booked ?? d.note].filter(Boolean).join(". ");
          return (
            <li key={d.date}>
              <button type="button" className={cx(styles.day, d.good && (d.weather || !when.forecast) && styles.dayGood, on && styles.dayOn)} aria-pressed={on} aria-label={words} title={words} onClick={() => when.setDay(d.date)}>
                <span className={styles.dayName}>{weekday}</span>
                <span className={styles.dayDate}>{rest.join(", ")}</span>
                {d.weather ? (
                  <span className={styles.dayWx}>
                    <Icon name={SKY_ICON[d.weather.sky as Sky] ?? "cloud"} size={15} />
                    {d.weather.high != null ? `${Math.round(d.weather.high)}°` : "—"}
                    {d.weather.rain != null && d.weather.rain >= 30 && <small>{t("{pct}% rain", { pct: d.weather.rain })}</small>}
                  </span>
                ) : (
                  when.forecast && <span className={styles.dayWx}><small>{t("No forecast yet")}</small></span>
                )}
                <span className={styles.dayNote}>{d.note}</span>
              </button>
            </li>
          );
        })}
      </ol>
      {chosen ? (
        <p className={styles.chosen}>
          <Icon name="check" size={15} bold />
          <b>{dayWords(chosen.date)}</b>
          <span>
            {when.crew?.name}
            {chosen.bookings.length > 0 && <>, {t.plural(chosen.bookings.length, { one: "with {count} visit already", other: "with {count} visits already" })}</>}
            {chosen.risks.length > 0 && <>: {weatherRiskText(chosen.risks[0]!)}</>}
          </span>
        </p>
      ) : (
        <p className={styles.quiet}>{when.forecast
          ? t("No day in the next {count} fits the weather and the crew's bookings. Pick one anyway, or make the job and schedule it later.", { count: when.days.length })
          : t("No day in the next {count} fits the crew's bookings. Pick one anyway, or make the job and schedule it later.", { count: when.days.length })}</p>
      )}
      <p className={styles.quiet}>
        {when.forecast
          ? when.rules.length
            ? t("Weather from {forecast}, checked against your weather rules.", { forecast: when.forecast })
            : t("Weather from {forecast}, checked against your weather rules (none apply to this work yet).", { forecast: when.forecast })
          : when.noForecast ?? t("Crew bookings only: there's no forecast here.")}
        {footer && <> {footer}</>}
      </p>
    </div>
  );
}

/** The crew picker beside "When it can go down". */
export function CrewPicker({ when }: { when: WhenItGoesState }) {
  if (when.crews.length < 2 || !when.crew) return null;
  return (
    <label className={styles.crewPick}>
      <span className="sr-only">{t("Crew")}</span>
      <select className="input input-sm" value={when.crew.id} onChange={(e) => when.setCrew(e.target.value)}>
        {when.crews.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    </label>
  );
}

/** "The job it becomes": the lines that become its scope, as signed. */
export function JobLines({ quote }: { quote: Quote }) {
  const lines: Line[] = viewedLines(quote.lines, quote.option_id).filter((l) => countsOn(l, quote.option_id));
  return (
    <table className={cx("table", styles.jobTable)}>
      <thead><tr><th>{t("Work", { context: "job table" })}</th><th className="num">{t("Amount")}</th><th className="num">{t("Price")}</th></tr></thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.id}>
            <td className="strong">{translateLine(t.locale, l.name)}</td>
            <td className="num nowrap">{formatAmount(Number(l.quantity))} {quantityUnit(l.unit, Number(l.quantity))}</td>
            <td className="num">{formatMoney(Number(l.quantity) * Number(l.unit_price))}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/* ---------------------------------------------------------------------------------------------- */
/* The client                                                                                      */
/* ---------------------------------------------------------------------------------------------- */

/** "3 jobs since 2023 · $41,200 paid": the client's jobs and, for those who see invoices, what they've paid. */
export function useClientHistory(clientId: string | null, seesInvoices: boolean) {
  const { company } = useSession();
  return useQuery({
    queryKey: ["paving-client-history", company.id, clientId, seesInvoices],
    enabled: Boolean(clientId),
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const db = supabase();
      const [jobs, paid] = await Promise.all([
        db.from("jobs").select("created_at").eq("company_id", company.id).eq("client_id", clientId!).order("created_at").limit(500),
        seesInvoices ? db.from("invoices").select("total").eq("company_id", company.id).eq("client_id", clientId!).eq("status", "paid").limit(1000) : null,
      ]);
      const list = unwrap(jobs) as Array<{ created_at: string }>;
      const total = paid ? (unwrap(paid) as Array<{ total: number }>).reduce((t, i) => t + Number(i.total), 0) : null;
      return { jobs: list.length, since: list[0] ? new Date(list[0].created_at).getFullYear() : null, paid: total };
    },
  });
}

export function historyWords(h: { jobs: number; since: number | null; paid: number | null } | undefined): string | null {
  if (!h) return null;
  if (!h.jobs) return t("No jobs yet");
  const jobs = h.since
    ? t.plural(h.jobs, { one: "{count} job since {year}", other: "{count} jobs since {year}" }, { year: h.since })
    : t.plural(h.jobs, { one: "{count} job", other: "{count} jobs" });
  return [jobs, h.paid ? t("{amount} paid", { amount: formatMoney(h.paid) }) : null].filter(Boolean).join(" · ");
}
