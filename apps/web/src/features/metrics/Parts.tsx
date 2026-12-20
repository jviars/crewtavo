/**
 * The pieces Metrics' tabs are drawn with (Metrics-*.dc.html), plain SVG and CSS as Marketing's are:
 * a tab's lead (its main figure, the change on the period before and what it means), the figures
 * down the side, a section's heading, columns a bucket stacked by how things turned out, a bar split
 * in parts with its key, bars across, a square a day, a ring, people's faces, and a table whose heads
 * sort, with Show all and Download (CSV) under it.
 */
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { Face as Photo } from "@/components/ui/Avatar";
import { cx } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { downloadCsv, toCsv } from "@/lib/csv";
import { formatNumber } from "@/lib/format";
import { shortDate, type Bucket } from "../finance/range";
import { bucketUnit, niceTicks, type Delta } from "./metricsData";
import s from "./Metrics.module.css";
import { t } from "@/lib/i18n";

/* ------------------------------------------------------------------ Figures */

const ARROWS = { up: "M7 17 17 7M9 7h8v8", down: "M7 7l10 10M17 9v8H9", same: "M5 12h14" } as const;

/** The change on the period before: an arrow and "22%", green when it went the right way, then what it's on ("on the 90 days before, $151,200"). */
export function Change({ delta, after }: { delta: Delta | null; after?: ReactNode }) {
  if (!delta) return null;
  const tone = delta.good === null ? "same" : delta.good ? "good" : "bad";
  return (
    <span className={s.change} data-tone={tone}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ARROWS[delta.dir]} /></svg>
      <span className="sr-only">{delta.dir === "up" ? t("Up ") : delta.dir === "down" ? t("Down ") : ""}</span>
      {delta.dir === "same" ? t("same") : delta.text}
      {after && <span className={s.changeAfter}> {after}</span>}
    </span>
  );
}

/** A tab's lead: what the figure is, the figure big with its change, and a line saying what it means. */
export function Lead({ caption, value, delta, after, children }: { caption: string; value: ReactNode; delta?: Delta | null; after?: ReactNode; children?: ReactNode }) {
  return (
    <section className={s.lead} aria-label={caption}>
      <p className={s.caption}>{caption}</p>
      <div className={s.hero}><b>{value}</b><Change delta={delta ?? null} after={after} /></div>
      {children}
    </section>
  );
}

/** A figure down the side: its name, the figure with its change, and a quiet note (a link, often). */
export function Fig({ label, value, delta, note, tone, wide, children }: { label: string; value: ReactNode; delta?: Delta | null; note?: ReactNode; tone?: "warning"; /** Across the whole side on a phone, where the figures pair up (a list of bars). */ wide?: boolean; children?: ReactNode }) {
  return (
    <div className={cx(s.fig, wide && s.wideFig)}>
      <span className={s.figLabel}>{label}</span>
      {value !== null && <span className={s.figValue} data-tone={tone}>{value}<Change delta={delta ?? null} /></span>}
      {note && <span className={s.figNote}>{note}</span>}
      {children}
    </div>
  );
}

/** A section's heading: its name, a quiet count after it, and a quiet note (or an action) on the right. */
export function Head({ title, count, note, level = 2, id }: { title: ReactNode; count?: ReactNode; note?: ReactNode; level?: 2 | 3; id?: string }) {
  const H = level === 2 ? "h2" : "h3";
  return (
    <div className={s.head}>
      <H className={s.h2} id={id}>{title}</H>
      {count !== undefined && count !== null && count !== "" && <span className={s.count}>{count}</span>}
      {note && <span className={s.headNote}>{note}</span>}
    </div>
  );
}

/* ------------------------------------------------------------------ Columns */

export interface Series { key: string; label: string; color?: string; hatched?: boolean }

/** Under a chart: the dates of a few of its columns, spaced so they don't crowd ("Sep 14 … Dec 7"). */
function axisWords(buckets: Bucket[]): string[] {
  const unit = bucketUnit(buckets);
  const every = Math.max(1, Math.ceil(buckets.length / 7));
  return buckets.map((b, i) => (i % every === 0 ? (unit === "month" ? b.label : shortDate(b.from)) : ""));
}

/**
 * A column for each of the range's days, weeks or months, its parts stacked from the bottom in the
 * order of `series`, on an axis of round steps. `values[i][j]` is bucket i's part j. Each column says
 * its parts on hover, and the chart says the totals to a screen reader.
 */
export function Columns({ buckets, series, values, format, tick = format, label, short, whole }: { buckets: Bucket[]; series: Series[]; values: number[][]; format: (n: number) => string; tick?: (n: number) => string; label: string; short?: boolean; whole?: boolean }) {
  const totals = values.map((v) => v.reduce((a, b) => a + Math.max(0, b), 0));
  const { top, ticks } = niceTicks(Math.max(0, ...totals), whole);
  const words = axisWords(buckets);
  const sums = series.map((_, j) => values.reduce((a, v) => a + (v[j] ?? 0), 0));
  const said = t("{label}: {parts} in all", { label, parts: series.map((x, j) => `${x.label} ${format(sums[j]!)}`).join(", ") });
  const n = buckets.length;
  return (
    <figure className={cx(s.cols, short && s.colsShort)} role="img" aria-label={said} style={{ "--n": n, "--gap": n > 40 ? "2px" : n > 16 ? "4px" : "10px" } as CSSProperties}>
      <div className={s.colsAxis} aria-hidden="true" style={ticks.length === 1 ? { justifyContent: "flex-end" } : undefined}>
        {[...ticks].reverse().map((t) => <span key={t}>{tick(t)}</span>)}
      </div>
      <div className={s.colsPlot} aria-hidden="true">
        {ticks.slice(1).map((t) => <i key={t} className={s.colsLine} style={{ bottom: `${(t / top) * 100}%` }} />)}
        {buckets.map((b, i) => (
          <span key={b.key} className={s.col} title={t("{title}: {parts}", { title: b.title, parts: series.map((x, j) => `${x.label} ${format(values[i]?.[j] ?? 0)}`).join(", ") })}>
            {series.map((x, j) => {
              const v = values[i]?.[j] ?? 0;
              return v > 0 ? <i key={x.key} data-hatched={x.hatched || undefined} style={{ height: `${(v / top) * 100}%`, background: x.hatched ? undefined : x.color }} /> : null;
            })}
          </span>
        ))}
      </div>
      <div className={s.colsDates} aria-hidden="true">
        {words.map((w, i) => <span key={buckets[i]!.key}>{w}</span>)}
      </div>
    </figure>
  );
}

/* ------------------------------------------------------------------ Parts of a whole */

export interface Part { key: string; label: ReactNode; value: number; color?: string; hatched?: boolean; shown?: string }

const partWords = (p: Part) => (typeof p.label === "string" ? p.label : p.key);

/**
 * A whole as one bar in parts, each as long as its share. The figures go in the key under it, not on
 * the colors, where white or dark words wouldn't read on every stage color in both themes.
 */
export function Split({ label, parts, height = 14 }: { label: string; parts: Part[]; height?: number }) {
  const drawn = parts.filter((p) => p.value > 0);
  if (!drawn.length) return null;
  return (
    <div className={s.split} role="img" aria-label={t("{label}: {parts}", { label, parts: parts.map((p) => `${partWords(p)} ${p.shown ?? formatNumber(p.value)}`).join(", ") })} style={{ height }}>
      {drawn.map((p) => (
        <i key={p.key} data-hatched={p.hatched || undefined} style={{ flexGrow: p.value, background: p.hatched ? undefined : p.color }} title={t("{label}: {value}", { label: partWords(p), value: p.shown ?? formatNumber(p.value) })} />
      ))}
    </div>
  );
}

/** The key under a chart: a swatch, the name and, when given, its figure. */
export function Keys({ parts, figures = true, children }: { parts: Part[]; figures?: boolean; children?: ReactNode }) {
  return (
    <div className={s.keys}>
      {parts.map((p) => (
        <span key={p.key}>
          <i data-hatched={p.hatched || undefined} style={{ background: p.hatched ? undefined : p.color }} aria-hidden="true" />
          {p.label}
          {figures && <b>{p.shown ?? formatNumber(p.value)}</b>}
        </span>
      ))}
      {children}
    </div>
  );
}

/* ------------------------------------------------------------------ Bars across */

export interface BarRow { key: string; label: ReactNode; value: number; shown: ReactNode; share?: string; color?: string; quiet?: boolean }

/** A list of bars across: each row's name and figure, and under them a bar as long as its share of the longest. */
export function Bars({ rows, label, color, empty, thin }: { rows: BarRow[]; label: string; color?: string; empty?: string; thin?: boolean }) {
  const max = Math.max(0, ...rows.map((r) => r.value));
  if (!rows.length || max <= 0) return empty ? <p className={s.none}>{empty}</p> : null;
  return (
    <ul className={cx(s.bars, thin && s.barsThin)} aria-label={label}>
      {rows.map((r) => (
        <li key={r.key} data-quiet={r.quiet || undefined}>
          <span className={s.barName}>{r.label}</span>
          <span className={s.barValue}>{r.shown}{r.share && <small>{r.share}</small>}</span>
          <span className={s.barTrack} aria-hidden="true"><i style={{ width: `${(r.value / max) * 100}%`, background: r.quiet ? "var(--border-strong)" : (r.color ?? color) }} /></span>
        </li>
      ))}
    </ul>
  );
}

/** A figure in a table cell with a bar before it, as long as its share of the longest. */
export function CellBar({ value, max, color, children }: { value: number; max: number; color: string; children: ReactNode }) {
  return (
    <span className={s.cellBar}>
      <span aria-hidden="true"><i style={{ width: `${max > 0 ? Math.max(0, Math.min(1, value / max)) * 100 : 0}%`, background: color }} /></span>
      <b>{children}</b>
    </span>
  );
}

/* ------------------------------------------------------------------ People */

export interface Who { name: string; color?: string | null; photo?: string | null }

/** A person's face: their photo, or their initials on their own color. Nobody (Unassigned) is a dashed outline. */
export function Face({ who, size = 30 }: { who: Who | null; size?: number }) {
  if (!who) return <span className={s.faceNone} style={{ width: size, height: size }} aria-hidden="true"><Icon name="user" size={Math.round(size * 0.5)} /></span>;
  return (
    <span className="avatar" aria-hidden="true" style={{ width: size, height: size, fontSize: Math.round(size * 0.4), background: who.color || "var(--avatar)" }}>
      <Photo name={who.name} photo={who.photo} />
    </span>
  );
}

/** A ring a share of the way round, the share in its middle: amber under 90%, teal from there. */
export function Ring({ share, label }: { share: number | null; label: string }) {
  const r = 18;
  const around = 2 * Math.PI * r;
  const low = share !== null && share < 0.9;
  return (
    <span className={s.ring} role="img" aria-label={share === null ? t("{label}: no timed arrivals", { label }) : t("{label}: {share}%", { label, share: Math.round(share * 100) })}>
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <circle cx="22" cy="22" r={r} fill="none" stroke="var(--fill-3)" strokeWidth="5" />
        {share !== null && share > 0 && <circle cx="22" cy="22" r={r} fill="none" stroke={low ? "var(--mk-review)" : "var(--job)"} strokeWidth="5" strokeLinecap="round" strokeDasharray={`${(around * share).toFixed(1)} ${around.toFixed(1)}`} />}
      </svg>
      <b aria-hidden="true">{share === null ? "–" : `${Math.round(share * 100)}%`}</b>
    </span>
  );
}

/* ------------------------------------------------------------------ Tables */

export interface Col<T> {
  key: string;
  label: string;
  num?: boolean;
  /** The column's share of the table's width, as the designs set them ("30%"). */
  width?: string;
  /** What it sorts and downloads by. */
  value: (row: T) => string | number | null;
  render?: (row: T) => ReactNode;
  /** Only in the download (CSV): figures the table shows as a bar. */
  csvOnly?: boolean;
  /** Not in the download: a column drawn for the eye only. */
  noCsv?: boolean;
  /** Quiet figures (an approval that's all done). */
  quiet?: (row: T) => boolean;
  /** Its total sits at the right, under the figures, though the column isn't all figures (a bar and its figure). */
  totalEnd?: boolean;
  /** false: left out on a phone, so the name and the main figure fit across without scrolling. */
  phone?: false;
}

/**
 * A table of figures: quiet heads that sort (click again to turn it round), hairline rows, a total
 * row when given, and under it a quiet line, Show all past `limit`, and Download (CSV) of every row in
 * the order shown. On a phone it leaves out the columns marked `phone: false` (still in the download),
 * and scrolls across if what's left is still too wide.
 */
export function Table<T>({ rows, cols, rowKey, initialSort, limit = 10, filename, note, legend, total, label, csv, empty = t("Nothing in these dates") }: { rows: T[]; cols: Col<T>[]; rowKey: (row: T) => string; initialSort?: { key: string; desc: boolean }; limit?: number; filename: string; note?: ReactNode; legend?: ReactNode; total?: ReactNode[]; label: string; /** The download's own columns, when it should match another (a scorecard's, as emailed). */ csv?: { columns: Array<{ key: string; label: string }>; row: (row: T) => Record<string, string | number> }; empty?: string }) {
  const shownCols = cols.filter((c) => !c.csvOnly);
  const [sort, setSort] = useState(initialSort ?? { key: shownCols[0]!.key, desc: false });
  const [all, setAll] = useState(false);
  const sorted = useMemo(() => {
    const col = cols.find((c) => c.key === sort.key) ?? shownCols[0]!;
    return [...rows].sort((a, b) => {
      const x = col.value(a);
      const y = col.value(b);
      const cmp = typeof x === "number" && typeof y === "number" ? x - y : String(x ?? "").localeCompare(String(y ?? ""), undefined, { numeric: true });
      return sort.desc ? -cmp : cmp;
    });
  }, [rows, cols, shownCols, sort]);
  if (!rows.length) return <p className={s.none}>{empty}</p>;
  const shown = all ? sorted : sorted.slice(0, limit);
  const by = (c: Col<T>) => setSort({ key: c.key, desc: sort.key === c.key ? !sort.desc : Boolean(c.num) });
  const download = () => {
    if (csv) return downloadCsv(`${filename}.csv`, toCsv(sorted.map(csv.row), csv.columns));
    const out = cols.filter((c) => !c.noCsv);
    downloadCsv(`${filename}.csv`, toCsv(sorted.map((r) => Object.fromEntries(out.map((c) => [c.key, c.value(r)]))), out.map((c) => ({ key: c.key, label: c.label }))));
  };
  return (
    <>
      <div className={s.tableWrap}>
        <table className={s.table} aria-label={label}>
          <thead>
            <tr>
              {shownCols.map((c) => (
                <th key={c.key} scope="col" style={{ width: c.width }} className={cx(c.num && s.num, c.phone === false && s.notPhone)} aria-sort={sort.key === c.key ? (sort.desc ? "descending" : "ascending") : undefined}>
                  <button type="button" className={s.sort} onClick={() => by(c)}>
                    {c.label}
                    {sort.key === c.key && <Icon name={sort.desc ? "chevronDown" : "chevronUp"} size={12} />}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={rowKey(r)}>
                {shownCols.map((c) => (
                  <td key={c.key} className={cx(c.num && s.num, c.quiet?.(r) && s.quiet, c.phone === false && s.notPhone)}>{c.render ? c.render(r) : c.value(r)}</td>
                ))}
              </tr>
            ))}
          </tbody>
          {total && (
            <tfoot>
              <tr>{total.map((cell, i) => <td key={i} className={cx((shownCols[i]?.num || shownCols[i]?.totalEnd) && s.num, shownCols[i]?.phone === false && s.notPhone)}>{cell}</td>)}</tr>
            </tfoot>
          )}
        </table>
      </div>
      {legend && <div className={s.legend}>{legend}</div>}
      <div className={s.foot}>
        {note && <span>{note}</span>}
        {sorted.length > limit && (
          <button type="button" className={s.footLink} onClick={() => setAll(!all)} aria-expanded={all}>{all ? t("Show fewer") : t("Show all {count}", { count: formatNumber(sorted.length) })}</button>
        )}
        <span className={s.gap} />
        <button type="button" className={s.footButton} onClick={download}><Icon name="download" size={15} />{t("Download")}</button>
      </div>
    </>
  );
}

/** Nothing to show in a part of a tab: quiet words where its chart would be, no box. */
export function None({ children }: { children: ReactNode }) {
  return <p className={s.none}>{children}</p>;
}
