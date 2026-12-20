/**
 * Equipment's charts, plain CSS (Equipment-List.dc.html, Equipment-Truck.dc.html): Coming due (a
 * line from when each was last done to when it's due, today marked), a machine's miles or hours
 * each week with its service and repairs under the weeks, its cost to own by year, and the small
 * service-and-repairs bar the list and the years share. Figures come from equipmentFigures.ts.
 */
import { formatMeter, meterUnit, type Meter } from "@crewtavo/core/equipment";
import { addDays } from "@crewtavo/core/time";
import { useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { dateLocale, formatDate, formatMoney, formatMoneyCompact, formatNumber } from "@/lib/format";
import { chartPosition, DUE_AHEAD, DUE_BEHIND, dueTicks, niceScale, type DueLine, type UpkeepSplit, type UpkeepYear } from "./equipmentFigures";
import styles from "./Equipment.module.css";
import { t } from "@/lib/i18n";

/** "Dec 18": a day in the chart's marks and the history's date column. */
export const shortDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString(dateLocale(), { month: "short", day: "numeric", timeZone: "UTC" });
/** "Dec 18", or "Dec 18, 2025" in another year than `today`'s. */
export const dayInYear = (day: string, today: string) => (day.slice(0, 4) === today.slice(0, 4) ? shortDay(day) : formatDate(day));

const SHOWN = 12;

/** Coming due: one row a schedule or paper, the machine's name a link to its page. */
export function ComingDueChart({ lines, today }: { lines: DueLine[]; today: string }) {
  const [all, setAll] = useState(false);
  const start = addDays(today, -DUE_BEHIND);
  const span = DUE_BEHIND + DUE_AHEAD;
  const now = chartPosition(today, start, span);
  const shown = all ? lines : lines.slice(0, SHOWN);
  const overdue = lines.filter((l) => l.tone === "danger").length;
  return (
    <div className={styles.due}>
      <p className="sr-only">
        {overdue ? t("{count} coming due, {overdue} overdue. Each row runs from when it was last done to when it's due.", { count: lines.length, overdue }) : t("{count} coming due. Each row runs from when it was last done to when it's due.", { count: lines.length })}
      </p>
      <div className={styles.dueTicks} aria-hidden="true">
        <span />
        <span className={styles.dueScale}>
          {dueTicks(today).map((tick, i) => (
            <b key={tick.date} data-now={tick.now || undefined} data-first={i === 0 || undefined} data-minor={i > 1 && i % 2 === 0 ? "" : undefined} style={{ left: `${chartPosition(tick.date, start, span)}%` }}>
              {tick.now ? t("Today") : shortDay(tick.date)}
            </b>
          ))}
        </span>
        <span />
      </div>
      {shown.map((l) => {
        const tone = l.tone === "danger" ? "var(--danger)" : l.tone === "warning" ? "var(--eq-amber)" : "var(--job)";
        const end = l.due ? chartPosition(l.due, start, span) : null;
        const from = l.from ? chartPosition(l.from, start, span) : 0;
        const cut = !l.from || l.from < start;
        const late = l.due != null && l.due < today;
        return (
          <div key={l.key} className={styles.dueRow}>
            <Link className={styles.dueLabel} to={`/equipment/${l.equipmentId}`}>
              <b>{l.equipmentName}</b>
              <span>{l.name}</span>
            </Link>
            <span className={styles.dueTrack} style={{ "--c": tone } as CSSProperties}>
              {end != null ? (
                <>
                  <i className={styles.dueSpan} data-paper={l.paper || undefined} data-cut={cut || undefined} style={{ left: `${Math.min(from, end)}%`, width: `${Math.max(end - from, 0)}%` }} />
                  {late && <i className={styles.dueLate} style={{ left: `${end}%`, width: `${now - end}%` }} />}
                  <i className={styles.dueEnd} style={{ left: `${end}%` }} title={l.estimated ? t("About {date}, by how much it runs", { date: formatDate(l.due) }) : formatDate(l.due)} />
                </>
              ) : (
                <span className={styles.dueUndated}>{t("No recent readings to date it")}</span>
              )}
              <s style={{ left: `${now}%` }} />
            </span>
            <span className={styles.dueWords} data-tone={l.tone}>{l.words}</span>
          </div>
        );
      })}
      {lines.length > SHOWN && (
        <button type="button" className={styles.fold} onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? t("Show less") : t.plural(lines.length - SHOWN, { one: "{count} more coming due", other: "{count} more coming due" }, { count: lines.length - SHOWN })}
        </button>
      )}
      <div className={styles.keys}>
        <span><i style={{ background: "var(--danger)" }} />{t("Overdue")}</span>
        <span><i style={{ background: "var(--eq-amber)" }} />{t("Due within 3 weeks")}</span>
        <span><i style={{ background: "var(--job)" }} />{t("Later")}</span>
        <span><i className={styles.keyPaper} />{t("Tags and inspections")}</span>
        <span className={styles.keysQuiet}>{t("Hours and miles are dated by how much each machine runs")}</span>
      </div>
    </div>
  );
}

/** Service and repairs side by side, as a share of `max`. */
export function UpkeepBar({ split, max, thick }: { split: UpkeepSplit; max: number; thick?: boolean }) {
  const pct = (n: number) => (max > 0 ? `${(n / max) * 100}%` : "0%");
  return (
    <span className={styles.upBar} data-thick={thick || undefined} title={t("Service {service}, repairs {repairs}", { service: formatMoney(split.service), repairs: formatMoney(split.repairs) })}>
      {split.service > 0 && <i style={{ width: pct(split.service), background: "var(--job)" }} />}
      {split.repairs > 0 && <i style={{ width: pct(split.repairs), background: "var(--eq-amber)" }} />}
    </span>
  );
}

/** Each year since it was bought: service and repairs, the year bought from the month it was, this year so far. */
export function CostYears({ years, boughtOn, thisYear }: { years: UpkeepYear[]; boughtOn: string | null; thisYear: number }) {
  const max = Math.max(...years.map((y) => y.total), 0);
  const month = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(dateLocale(), { month: "short", timeZone: "UTC" });
  const dec = () => new Date("2000-12-01T12:00:00Z").toLocaleDateString(dateLocale(), { month: "short", timeZone: "UTC" });
  return (
    <div className={styles.years}>
      {years.map((y) => {
        const bought = boughtOn && Number(boughtOn.slice(0, 4)) === y.year && boughtOn.slice(5, 7) !== "01";
        return (
          <div key={y.year}>
            <span className={styles.year}>
              {y.year}
              {y.year === thisYear ? <small>{t("so far")}</small> : bought ? <small>{month(boughtOn)} – {dec()}</small> : null}
            </span>
            <UpkeepBar split={y} max={max} thick />
            <b>{formatMoney(y.total)}</b>
          </div>
        );
      })}
    </div>
  );
}

/** What happened in a week under its column: a repair amber, service teal. */
export type WeekEvent = "service" | "repair";

/** Miles or hours each week: a column a week, unknown weeks left empty, the service and repairs in each under it. */
export function MeterWeeksChart({ weeks, starts, events, meter, today }: { weeks: Array<number | null>; starts: string[]; events: Array<WeekEvent | null>; meter: Meter; today: string }) {
  const max = Math.max(...weeks.map((w) => w ?? 0), 0);
  const { top, step } = niceScale(max);
  const unit = meterUnit(meter);
  // Every fourth week, counted back from this one.
  const label = (i: number) => (weeks.length - 1 - i) % 4 === 0;
  const known = weeks.filter((w): w is number => w != null);
  const Unit = unit[0]!.toUpperCase() + unit.slice(1);
  const summary = known.length
    ? t.plural(weeks.length, { one: "{unit} each week for {weeks} week, up to {max} in a week.", other: "{unit} each week for {weeks} weeks, up to {max} in a week." }, { unit: Unit, weeks: weeks.length, max: formatMeter(Math.max(...known), meter) })
    : t.plural(weeks.length, { one: "No {unit} logged in these {weeks} weeks.", other: "No {unit} logged in these {weeks} weeks." }, { unit, weeks: weeks.length });
  return (
    <div className={styles.cols} role="img" aria-label={summary}>
      <div className={styles.colsAxis} aria-hidden="true">
        <span>{formatNumber(top)}</span>
        <span>{formatNumber(step)}</span>
        <span>0</span>
      </div>
      <div className={styles.colsPlot} style={{ "--n": weeks.length } as CSSProperties}>
        {weeks.map((w, i) => (
          <span key={starts[i]} className={styles.col} title={w == null ? t("Week of {day}: no readings", { day: shortDay(starts[i]!) }) : starts[i]! <= today && today < addDays(starts[i]!, 7) ? t("Week of {day}: {reading} so far", { day: shortDay(starts[i]!), reading: formatMeter(w, meter) }) : t("Week of {day}: {reading}", { day: shortDay(starts[i]!), reading: formatMeter(w, meter) })}>
            {w != null && top > 0 && <i style={{ height: `${(w / top) * 100}%` }} />}
            {events[i] && <em data-kind={events[i]} />}
          </span>
        ))}
      </div>
      <div className={styles.colsDates} style={{ "--n": weeks.length } as CSSProperties} aria-hidden="true">
        {starts.map((s, i) => <span key={s}>{label(i) ? shortDay(s) : ""}</span>)}
      </div>
    </div>
  );
}

/** Money as a chart's scale says it: "$1.5K". */
export const scaleMoney = (n: number) => formatMoneyCompact(n);
