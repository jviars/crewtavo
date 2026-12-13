/**
 * Timesheets → Hours' grid (Timesheets-Hours.dc.html): a row for each person, each day drawn as a bar
 * across the working day (6 AM to 6 PM, wider when someone's time falls outside it) in the colors of
 * the kinds of work, and the week against 40 hours with what most needs seeing to. Choosing a row opens
 * that person's entries under the grid. On a phone each person is their name and week over a strip of
 * the seven days' hours. Crew text, so every word goes through t().
 */
import { OVERTIME_AFTER_HOURS } from "@crewtavo/core/pay";
import type { ReactNode } from "react";
import { t } from "@/lib/i18n";
import styles from "./Timesheets.module.css";
import { weekNote, weekScale, type PersonWeek, type Segment } from "./weekHours";

export interface GridPerson {
  userId: string;
  name: string;
  /** Under the name: their role. */
  role: string | null;
  face: ReactNode;
  week: PersonWeek;
  /** Each day's bar, Monday first. */
  segments: Segment[][];
}

/** The color of each kind of work in the bars and their key (Timesheets.module.css). */
export const CATEGORY_COLOR: Record<string, string> = {
  visit: "var(--ts-visit)",
  assessment: "var(--ts-assess)",
  drive: "var(--ts-drive)",
  shop: "var(--ts-shop)",
  other: "var(--ts-other)",
};
export const categoryColor = (category: string) => CATEGORY_COLOR[category] ?? CATEGORY_COLOR.other!;

const hrs = (n: number) => n.toFixed(2);

export function WeekGrid({ caption, days, people, selected, onSelect }: {
  caption: string;
  /** The week's days: their short name and number ("Mon", "7"), and whether it's today. */
  days: Array<{ date: string; name: string; number: string; today: boolean; label: string }>;
  people: GridPerson[];
  selected: string | null;
  onSelect: (userId: string) => void;
}) {
  return (
    <table className={styles.grid}>
      <caption className="sr-only">{caption}</caption>
      <colgroup>
        <col className={styles.colPerson} />
        {days.map((d) => <col key={d.date} />)}
        <col className={styles.colWeek} />
      </colgroup>
      <thead>
        <tr>
          <th scope="col">{t("Person")}</th>
          {days.map((d) => (
            <th key={d.date} scope="col" data-today={d.today || undefined}>
              <span title={d.label}>{d.name} {d.number}</span>
              {d.today && <span className={styles.todayTag}>{t("Today")}</span>}
            </th>
          ))}
          <th scope="col">{t("Week")}</th>
        </tr>
      </thead>
      <tbody>
        {people.map((p) => {
          const on = p.userId === selected;
          const note = weekNote(p.week);
          const scale = weekScale(p.week.total);
          return (
            <tr key={p.userId} data-selected={on || undefined} onClick={() => onSelect(p.userId)}>
              <th scope="row">
                <button type="button" className={styles.who} aria-pressed={on} onClick={(e) => { e.stopPropagation(); onSelect(p.userId); }}>
                  {p.face}
                  <span className={styles.whoText}>
                    <span className={styles.whoName}>{p.name}</span>
                    {p.role && <small>{p.role}</small>}
                  </span>
                </button>
              </th>
              {days.map((d, i) => {
                const h = p.week.days[i] ?? 0;
                const segs = p.segments[i] ?? [];
                const stopped = segs.some((s) => s.stopped);
                return (
                  <td key={d.date} data-today={d.today || undefined}>
                    <span className={styles.dayName} aria-hidden="true">{d.name}</span>
                    {segs.length ? (
                      <>
                        <b className={styles.dayHours}>
                          {hrs(h)}
                          {stopped && <span className={styles.flag} title={t("The clock was left running, so Crewtavo stopped it. Check the end time.")}>!<span className="sr-only"> {t("Check end time")}</span></span>}
                        </b>
                        <span className={styles.track} aria-hidden="true">
                          {segs.map((s) => (
                            <i
                              key={s.id}
                              data-rest={s.rest || undefined}
                              data-running={s.running || undefined}
                              style={{ left: `${(s.left * 100).toFixed(2)}%`, width: `max(2px, calc(${(s.width * 100).toFixed(2)}% - 1px))`, background: s.rest ? undefined : categoryColor(s.category) }}
                            />
                          ))}
                          {segs.filter((s) => s.stopped).map((s) => <s key={s.id} style={{ left: `calc(${((s.left + s.width) * 100).toFixed(2)}% - 1px)` }} />)}
                        </span>
                      </>
                    ) : (
                      <b className={styles.dayOff}>—</b>
                    )}
                  </td>
                );
              })}
              <td>
                <span className={styles.weekCell}>
                  <b className={styles.weekTotal}>{hrs(p.week.total)} <small>h</small></b>
                  <span className={styles.forty} aria-hidden="true">
                    <i data-over={p.week.total > OVERTIME_AFTER_HOURS || undefined} style={{ width: `${Math.min(100, (p.week.total / scale) * 100).toFixed(1)}%` }} />
                    <s style={{ left: `${((OVERTIME_AFTER_HOURS / scale) * 100).toFixed(1)}%` }} />
                  </span>
                  {note.tone !== "none" && (
                    <span className={styles.weekNote} data-tone={note.tone}>
                      {note.tone === "check"
                        ? t.plural(note.count, { one: "Check {count} end time", other: "Check {count} end times" })
                        : note.tone === "over"
                          ? t("{hours} h over 40", { hours: hrs(note.hours) })
                          : note.tone === "wait"
                            ? t("{count} to approve", { count: note.count })
                            : t("All approved")}
                    </span>
                  )}
                </span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Under the grid: the colors of the kinds of work this week has, breaks, the hours each bar covers, and the flag. */
export function GridKey({ categories, breaks, unpaidBreaks, window, flagged }: { categories: Array<{ key: string; label: string }>; breaks: boolean; unpaidBreaks: boolean; window: string; flagged: boolean }) {
  return (
    <div className={styles.key}>
      {categories.map((c) => <span key={c.key}><i style={{ background: categoryColor(c.key) }} />{c.label}</span>)}
      {breaks && <span><i data-rest="" />{unpaidBreaks ? t("Unpaid break") : t("Break")}</span>}
      <span>{window}</span>
      {flagged && <span><b className={styles.flag}>!</b>{t("Clock left running, stopped by Crewtavo")}</span>}
    </div>
  );
}

/** The week's own figures, beside its dates. */
export function WeekFigures({ figures }: { figures: Array<{ value: string; label: string; tone?: "warning" }> }) {
  return (
    <dl className={styles.figs}>
      {figures.map((f) => (
        <div key={f.label} data-tone={f.tone}>
          <dt>{f.label}</dt>
          <dd>{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}
