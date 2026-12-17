/**
 * Finance's own pieces (Finance-*.dc.html), drawn in plain SVG and CSS: a part under a plain heading,
 * the change on the period before, a figure down the side, a total in parts (one bar and a row per
 * part), a running total against the period before, payments by how long they took, jobs by margin
 * with the target marked, a margin bar, a small line of weeks, services as dots by revenue and
 * margin, a client's initials, and a table that sorts, narrows to the rows that matter and downloads.
 * Metrics keeps its own charts (Charts.tsx); nothing here changes them.
 */
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cx } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { initials } from "@/components/ui/Avatar";
import { Menu } from "@/components/ui/Menu";
import { Section } from "@/components/ui/Section";
import { EmptyState } from "@/components/ui/States";
import { downloadCsv, toCsv } from "@/lib/csv";
import { formatMoney, formatNumber } from "@/lib/format";
import { reportStyles as rt } from "./Charts";
import { BANDS, bandCounts, bandUnder, changeOf, monotonePath, niceTicks, placeLabels, targetAt, wholeShares } from "./figures";
import styles from "./Parts.module.css";
import { t } from "@/lib/i18n";

export { styles as partStyles };

/* ------------------------------------------------------------------ Layout */

/** A part of a tab under a plain heading: a quiet figure after it, and a quiet note or one action on the right. */
export function Part({ title, count, note, action, children, className, flush }: { title: ReactNode; count?: ReactNode; note?: ReactNode; action?: ReactNode; children?: ReactNode; className?: string; flush?: boolean }) {
  return (
    <Section title={title} count={count as string | undefined} action={action ?? (note ? <span className={styles.partNote}>{note}</span> : undefined)} className={cx(styles.part, className)} flush={flush}>
      {children}
    </Section>
  );
}

/** The change on the period before: "↗ 18% on the 90 days before, $166,510"; with nothing before, just what it was. */
export function Delta({ now, before, period, format = formatMoney, invert = false }: { now: number; before: number; /** "the 90 days before" */ period?: string; format?: (n: number) => string; /** Less is better (costs). */ invert?: boolean }) {
  const change = changeOf(now, before);
  const onWords = period ? t("on {period}", { period }) : null;
  const inWords = period ? t("in {period}", { period }) : null;
  const after = onWords ? t("{words}, {amount}", { words: onWords, amount: format(before) }) : undefined;
  if (!change) return inWords ? <span className={styles.delta} data-dir="flat"><span>{t("{amount} {period}", { amount: format(0), period: inWords })}</span></span> : null;
  const good = change.dir === "flat" ? undefined : (change.dir === "up") !== invert;
  return (
    <span className={styles.delta} data-dir={change.dir === "flat" ? "flat" : good ? "up" : "down"}>
      {change.dir !== "flat" && <Icon name="arrowUpRight" size={14} bold className={change.dir === "down" ? styles.turn : undefined} />}
      <b>{change.dir === "flat" ? t("The same") : change.text}</b>
      <span className="sr-only">{change.dir === "up" ? t(" up") : change.dir === "down" ? t(" down") : ""}</span>
      {after && <span>{after}</span>}
    </span>
  );
}

/** A figure down the side: a quiet label, the figure, a change after it, a quiet line under it. */
export function SideFigure({ label, value, delta, note, tone }: { label: ReactNode; value: ReactNode; delta?: ReactNode; note?: ReactNode; tone?: "danger" | "warning" | "quiet" }) {
  return (
    <div className={styles.fig}>
      <span className={styles.figLabel}>{label}</span>
      <span className={styles.figValue} data-tone={tone}>{value}{delta}</span>
      {note && <span className={styles.figNote}>{note}</span>}
    </div>
  );
}

/** A client's initials in a tinted circle, the tint picked from the id so it stays put. */
export function ClientMark({ id, name }: { id: string; name: string }) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return <span className={styles.mark} data-tint={h % 5} aria-hidden="true">{initials(name)}</span>;
}

/* ------------------------------------------------------------------ A total in parts */

export interface Share { key: string; label: ReactNode; count?: number; value: number; color: string; tone?: "late1" | "late2" | "late3" | "late4"; /** Shown, but not in the bar (refunds). */ aside?: boolean }

/**
 * One bar in parts, then a row for each: its color, name and count, the amount and (with `shares`)
 * its part of the whole. Parts with nothing in them keep their row, quiet, and leave the bar.
 */
export function SplitRows({ parts, format = formatMoney, shares = true, label, empty }: { parts: Share[]; format?: (n: number) => string; shares?: boolean; label: string; empty?: string }) {
  const inBar = parts.filter((p) => !p.aside && p.value > 0);
  const total = inBar.reduce((s, p) => s + p.value, 0);
  const whole = wholeShares(inBar.map((p) => p.value));
  const shareOf = new Map(inBar.map((p, i) => [p.key, whole[i]!]));
  if (!parts.length) return <p className={styles.empty}>{empty ?? t("Nothing in this period")}</p>;
  return (
    <>
      <div className={styles.split} role="img" aria-label={t("{label}: {parts}", { label, parts: parts.map((p) => `${typeof p.label === "string" ? p.label : p.key} ${format(p.value)}`).join(", ") })} data-empty={total > 0 ? undefined : ""}>
        {inBar.map((p) => <i key={p.key} style={{ flexGrow: p.value, flexBasis: 0, background: p.color }} />)}
      </div>
      <ul className={cx("rel", styles.rows)} data-shares={shares}>
        {parts.map((p) => (
          <li key={p.key} className={styles.row} data-quiet={!p.value || undefined} data-negative={p.value < 0 || undefined}>
            <span className={styles.dot} style={{ background: p.aside || !p.value ? "var(--fill-3)" : p.color }} aria-hidden="true" />
            <span className={styles.rowLabel} data-tone={p.value ? p.tone : undefined}>{p.label}{p.count ? <small> · {formatNumber(p.count)}</small> : null}</span>
            <span className={styles.rowValue}>{format(p.value)}</span>
            {shares && <span className={styles.rowShare}>{shareOf.has(p.key) ? `${shareOf.get(p.key)}%` : ""}</span>}
          </li>
        ))}
      </ul>
    </>
  );
}

/* ------------------------------------------------------------------ Sizes */

/** The width an element is given, kept up to date (0 until it's measured). */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const watch = new ResizeObserver(([e]) => setWidth(Math.round(e!.contentRect.width)));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, width] as const;
}

/* ------------------------------------------------------------------ A running total */

export interface RunPoint { x: number; now: number | null; before: number; title: string }

/**
 * A running total from nothing on the first day (a solid line with a soft fill), against the same
 * length of time before (dashed), each ending in a dot and its figure. Points past today carry only
 * the period before. Hover a point for both figures; the label says what the chart shows.
 */
export function RunningChart({ points, dates, label, nowWord, beforeWord, format = formatMoney, tick }: { points: RunPoint[]; dates: Array<{ x: number; label: string }>; label: string; nowWord: string; beforeWord: string; format?: (n: number) => string; tick: (n: number) => string }) {
  const [box, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const gradient = `fin-run${useId().replace(/:/g, "")}`;
  const H = 252;
  const L = 56;
  const R = width < 520 ? 20 : 96;
  const T = 12;
  const B = 28;
  const W = Math.max(0, width - L - R);
  const ph = H - T - B;
  const nowPts = [{ x: 0, y: 0 }, ...points.filter((p) => p.now !== null).map((p) => ({ x: p.x, y: p.now! }))];
  const beforePts = [{ x: 0, y: 0 }, ...points.map((p) => ({ x: p.x, y: p.before }))];
  const top = Math.max(1, ...nowPts.map((p) => p.y), ...beforePts.map((p) => p.y));
  const ticks = niceTicks(top, 4);
  const yMax = ticks.at(-1)!;
  const X = (x: number) => L + x * W;
  const Y = (y: number) => T + ph - (Math.max(0, y) / yMax) * ph;
  const nowPath = monotonePath(nowPts.map((p) => [X(p.x), Y(p.y)]));
  const beforePath = monotonePath(beforePts.map((p) => [X(p.x), Y(p.y)]));
  const nowEnd = nowPts.at(-1)!;
  const beforeEnd = beforePts.at(-1)!;
  let ny = Y(nowEnd.y);
  let by = Y(beforeEnd.y);
  const sameX = Math.abs(X(nowEnd.x) - X(beforeEnd.x)) < 40;
  if (sameX && Math.abs(ny - by) < 18) {
    const mid = (ny + by) / 2;
    const up = nowEnd.y >= beforeEnd.y;
    ny = mid + (up ? -9 : 9);
    by = mid + (up ? 9 : -9);
  }
  const empty = nowEnd.y === 0 && beforeEnd.y === 0;
  const pick = (clientX: number, el: SVGSVGElement) => {
    const x = (clientX - el.getBoundingClientRect().left - L) / Math.max(1, W);
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(p.x - x) < Math.abs(points[best]!.x - x)) best = i;
    });
    setHover(points.length ? best : null);
  };
  const h = hover === null ? null : points[hover];
  // As many dates as fit, about one to every 72px, always the first and last.
  const fit = Math.max(2, Math.floor(W / 72));
  const shownDates = dates.length <= fit ? dates : [...new Set(Array.from({ length: fit }, (_, i) => Math.round((i * (dates.length - 1)) / (fit - 1))))].map((i) => dates[i]!);
  // Narrow: the end figures go in the key under the chart instead of beside the lines.
  const narrow = width < 520;
  return (
    <div className={styles.chart} ref={box}>
      {width > 0 && (
        <svg width={width} height={H} role="img" aria-label={label} onPointerMove={(e) => pick(e.clientX, e.currentTarget)} onPointerLeave={() => setHover(null)}>
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" className={styles.areaStop} stopOpacity={0.22} />
              <stop offset="100%" className={styles.areaStop} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <g className={styles.grid}>
            {ticks.map((t, i) => <line key={t} x1={L} x2={L + W + (narrow ? 0 : 8)} y1={Y(t)} y2={Y(t)} data-base={i === 0 || undefined} />)}
          </g>
          {!empty && ticks.map((t) => <text key={t} x={L - 10} y={Y(t) + 4} textAnchor="end">{tick(t)}</text>)}
          {shownDates.map((d, i) => <text key={`${d.label}${i}`} x={X(d.x)} y={H - 6} textAnchor={i === 0 ? "start" : i === shownDates.length - 1 ? "end" : "middle"}>{d.label}</text>)}
          {!empty && (
            <>
              <path d={`${nowPath} L${X(nowEnd.x)} ${Y(0)} L${X(0)} ${Y(0)} Z`} fill={`url(#${gradient})`} />
              <path d={beforePath} className={styles.lineWas} />
              <path d={nowPath} className={styles.lineNow} />
              <circle cx={X(beforeEnd.x)} cy={Y(beforeEnd.y)} r={4.5} className={styles.dotWas} />
              <circle cx={X(nowEnd.x)} cy={Y(nowEnd.y)} r={5} className={styles.dotNow} />
              {!narrow && (
                <>
                  <text x={X(beforeEnd.x) + 12} y={by + 4.5} className={styles.endWas}>{format(beforeEnd.y)}</text>
                  <text x={X(nowEnd.x) + 12} y={ny + 4.5} className={styles.endNow}>{format(nowEnd.y)}</text>
                </>
              )}
            </>
          )}
          {h && <line className={styles.guide} x1={X(h.x)} x2={X(h.x)} y1={T} y2={T + ph} />}
        </svg>
      )}
      {width > 0 && empty && <p className={styles.chartEmpty}>{t("Nothing in either period")}</p>}
      {h && (
        <div className={styles.tip} style={{ left: Math.min(Math.max(X(h.x), 90), width - 90), top: 0 }} aria-hidden="true">
          <b style={{ fontWeight: 600 }}>{h.title}</b>
          {h.now !== null && <span><i />{nowWord} <b>{format(h.now)}</b></span>}
          <span><i data-was="" />{beforeWord} <b>{format(h.before)}</b></span>
        </div>
      )}
      <div className={styles.legend} aria-hidden="true">
        <span><i />{nowWord}{narrow ? ` · ${format(nowEnd.y)}` : ""}</span>
        <span><i data-was="" />{beforeWord}{narrow ? ` · ${format(beforeEnd.y)}` : ""}</span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ Columns of shares */

/** A column for each group, as tall as its share, the share over it and the name and amount under it. */
export function ShareColumns({ groups, label, slowFrom = 2, format = formatMoney }: { groups: Array<{ key: string; label: string; amount: number; share: number }>; label: string; /** Groups from this one on are drawn paler (the slow ones). */ slowFrom?: number; format?: (n: number) => string }) {
  const whole = wholeShares(groups.map((g) => g.share));
  const most = Math.max(1, ...whole);
  return (
    <>
      <div className={styles.hist} role="img" aria-label={t("{label}: {groups}", { label, groups: groups.map((g, i) => `${t(g.label)} ${whole[i]}%, ${format(g.amount)}`).join("; ") })}>
        {groups.map((g, i) => (
          <div key={g.key} data-slow={i >= slowFrom || undefined} data-none={!g.amount || undefined}>
            <b>{whole[i]}%</b>
            <i style={{ height: `calc(${whole[i]! / most} * (100% - 24px))` }} />
          </div>
        ))}
      </div>
      <div className={styles.histX} aria-hidden="true">
        {groups.map((g) => <span key={g.key}>{t(g.label)}<small>{format(g.amount)}</small></span>)}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ Jobs by margin */

/** How many jobs fall in each margin band, the bands under the target in amber and a loss in red, the target as a dashed line. */
export function MarginBands({ margins, target }: { margins: Array<number | null>; target: number | null }) {
  const counts = bandCounts(margins);
  const ticks = niceTicks(Math.max(...counts, 1), 2, true);
  const top = ticks.at(-1)!;
  const at = target === null ? null : targetAt(target);
  // The line sits between columns: k columns of (100% - 6 gaps of 14px) / 7, and k gaps, less half a gap.
  const left = at === null ? null : `calc(${at} * ((100% - 84px) / 7) + ${at * 14 - 7}px)`;
  return (
    <div className={styles.bands}>
      <div className={styles.bandsY} aria-hidden="true">{[...ticks].reverse().map((t) => <span key={t}>{t}</span>)}</div>
      <div className={styles.bandsPlot} role="img" aria-label={target === null
          ? t("Jobs by margin: {bands}", { bands: BANDS.map((b, i) => `${t(b)} ${counts[i]}`).join(", ") })
          : t("Jobs by margin: {bands}. Your target is {target}%", { bands: BANDS.map((b, i) => `${t(b)} ${counts[i]}`).join(", "), target })}>
        {counts.map((n, i) => (
          <div key={BANDS[i]} data-band={i === 0 ? "loss" : bandUnder(i, target) ? "under" : undefined} data-none={!n || undefined}>
            <b>{n}</b>
            <i style={{ height: n ? `calc(${n / top} * (100% - 24px))` : 0 }} />
          </div>
        ))}
        {left && <span className={styles.target} style={{ left }} data-flip={at! > 5 || undefined}><span>{t("Your target, {target}%", { target: formatNumber(target!) })}</span></span>}
      </div>
      <div className={styles.bandsX} aria-hidden="true">{BANDS.map((b) => <span key={b}>{t(b)}</span>)}</div>
    </div>
  );
}

/** A margin in a cell: a bar to `scale`%, the target as a tick, the figure; amber under the target, red at a loss. */
export function MarginBar({ margin, target, scale = 60 }: { margin: number | null; target: number | null; scale?: number }) {
  if (margin === null) return <span className={styles.mg} data-tone="none"><span /><b>{t("None")}</b></span>;
  const tone = margin < 0 ? "loss" : target !== null && margin < target ? "under" : undefined;
  const fill = Math.min(100, Math.max(0, (margin / scale) * 100));
  return (
    <span className={styles.mg} data-tone={tone}>
      <span aria-hidden="true">
        {fill > 0 && <i style={{ width: `${fill}%` }} />}
        {target !== null && <s style={{ left: `${Math.min(100, (target / scale) * 100)}%` }} />}
      </span>
      <b>{formatNumber(Math.round(margin))}%</b>
    </span>
  );
}

/** A figure with a bar before it, the bar's length its share of the biggest. */
export function CellBar({ value, max, color, children }: { value: number; max: number; color: string; children: ReactNode }) {
  return (
    <span className={styles.cb}>
      <span aria-hidden="true"><i style={{ width: `${max > 0 ? Math.max(0, (value / max) * 100) : 0}%`, background: color }} /></span>
      <b>{children}</b>
    </span>
  );
}

/** A small line of a row's buckets with a soft fill under it. */
export function Spark({ values, color, label }: { values: number[]; color: string; label: string }) {
  const w = 120;
  const h = 28;
  const max = Math.max(...values, 0);
  if (values.length < 2) return null;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, h - 2 - (max > 0 ? (v / max) * (h - 4) : 0)] as const);
  const line = monotonePath(pts);
  return (
    <svg className={styles.spark} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label} preserveAspectRatio="none">
      <path d={`${line} L${w} ${h} L0 ${h} Z`} data-area="" style={{ fill: color }} />
      <path d={line} style={{ stroke: color }} />
    </svg>
  );
}

/* ------------------------------------------------------------------ Services as dots */

export interface Dot { key: string; name: string; x: number; y: number; color: string }

/** Each service as a dot by its revenue (across) and margin (up), named where there's room, the target margin dashed across. */
export function Scatter({ dots, target, label, format }: { dots: Dot[]; target: number | null; label: string; format: (n: number) => string }) {
  const [box, width] = useWidth<HTMLDivElement>();
  const H = 300;
  const L = 44;
  const R = 16;
  const T = 14;
  const B = 28;
  const W = Math.max(0, width - L - R);
  const ph = H - T - B;
  const xTicks = niceTicks(Math.max(1, ...dots.map((d) => d.x)), 5);
  const low = Math.min(0, ...dots.map((d) => d.y), target ?? 0);
  const high = Math.max(20, ...dots.map((d) => d.y), target ?? 0);
  const step = niceTicks(high - low, 3)[1]!;
  const yMin = Math.floor(low / step) * step;
  const yTicks = Array.from({ length: Math.round((Math.ceil(high / step) * step - yMin) / step) + 1 }, (_, i) => yMin + i * step);
  const yMax = yTicks.at(-1)!;
  const X = (x: number) => L + (x / xTicks.at(-1)!) * W;
  const Y = (y: number) => T + ph - ((y - yMin) / (yMax - yMin)) * ph;
  // The target's words sit over the line at whichever end has fewer dots under them (the left on a tie),
  // drawn after the dots so a dot never covers them; the names keep out of their box.
  const targetWords = target === null ? "" : t("Your target, {target}%", { target: formatNumber(target) });
  const tw = targetWords.length * 6.6 + 8;
  const under = (x0: number) => target === null ? 0 : dots.filter((d) => X(d.x) + 7 > x0 && X(d.x) - 7 < x0 + tw && Y(d.y) + 7 > Y(target) - 20 && Y(d.y) - 7 < Y(target)).length;
  const targetEnd = W > 0 && under(L + W - tw) < under(L);
  const tx = targetEnd ? L + W - tw : L;
  // Text runs about 7px a letter at 12.5px; the plot's own box is the bound.
  const placed = W ? placeLabels(dots.map((d) => ({ x: X(d.x) - L, y: Y(d.y) - T, r: 7, w: d.name.length * 7 + 4, h: 16 })), { w: W + R - 4, h: ph }, target === null ? [] : [{ x: tx - L, y: Y(target) - T - 20, w: tw, h: 18 }]) : [];
  return (
    <div className={cx(styles.chart, styles.scatter)} ref={box}>
      {width > 0 && (
        <svg width={width} height={H} role="img" aria-label={label}>
          <g className={styles.grid}>{yTicks.map((t) => <line key={t} x1={L} x2={L + W} y1={Y(t)} y2={Y(t)} data-base={t === yMin || undefined} />)}</g>
          {yTicks.map((t) => <text key={t} x={L - 10} y={Y(t) + 4} textAnchor="end">{t}%</text>)}
          {xTicks.map((t, i) => <text key={t} x={X(t)} y={H - 6} textAnchor={i === 0 ? "start" : i === xTicks.length - 1 ? "end" : "middle"}>{format(t)}</text>)}
          {target !== null && <line className={styles.target} x1={L} x2={L + W} y1={Y(target)} y2={Y(target)} />}
          {dots.map((d, i) => (
            <g key={d.key}>
              <circle cx={X(d.x)} cy={Y(d.y)} r={7} style={{ fill: d.color }}>
                <title>{t("{name}: {revenue}, {margin}% margin", { name: d.name, revenue: format(d.x), margin: formatNumber(Math.round(d.y)) })}</title>
              </circle>
              {placed[i] && <text className={styles.lab} x={placed[i]!.x + L} y={placed[i]!.y + T + 4} textAnchor={placed[i]!.anchor}>{d.name}</text>}
            </g>
          ))}
          {target !== null && <text className={styles.targetLabel} x={targetEnd ? L + W - 4 : L + 6} y={Y(target) - 6} textAnchor={targetEnd ? "end" : "start"}>{targetWords}</text>}
        </svg>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ A table of figures */

export interface FigureColumn<T> {
  key: string;
  /** The column's name, in its head and the CSV. */
  label: string;
  /** Drawn in the head instead of the label. */
  head?: ReactNode;
  num?: boolean;
  value: (row: T) => string | number | null;
  render?: (row: T) => ReactNode;
  /** Not sortable, and left out of the CSV (a picture of the row). */
  picture?: boolean;
  /** The figure in the totals row. */
  total?: ReactNode;
  style?: CSSProperties;
}

/**
 * A table that sorts by any column, shows `limit` rows (or, with `focus`, just the rows that matter,
 * in the order given) with Show all, and downloads every row as CSV. On a phone each row is a line,
 * its figures in the quiet line under it (Finance.module.css .rt), with a Sort menu in the foot.
 */
export function FigureTable<T>({ rows, columns, rowKey, filename, initialSort, limit = 10, focus, empty = t("Nothing in this period"), totals, foot, label }: {
  rows: T[];
  columns: FigureColumn<T>[];
  rowKey: (row: T) => string;
  filename: string;
  initialSort: { key: string; desc: boolean };
  limit?: number;
  /** Rows shown first, with the words for them: "The 9 under your 30% target, lowest margin first". */
  focus?: { rows: T[]; words: ReactNode };
  empty?: string;
  /** A totals row under the rows (its words in the first column). */
  totals?: ReactNode;
  /** Quiet words in the foot when there's no Show all: "Sorted by revenue". */
  foot?: ReactNode;
  label: string;
}) {
  const [sort, setSort] = useState(initialSort);
  // The rows that matter first (focus), then the first `limit` by the sort (some), or every row (all).
  const [view, setView] = useState<"focus" | "some" | "all">("focus");
  const sorted = useMemo(() => {
    const col = columns.find((c) => c.key === sort.key) ?? columns[0]!;
    return [...rows].sort((a, b) => {
      const x = col.value(a);
      const y = col.value(b);
      if (x === null && y !== null) return 1;
      if (y === null && x !== null) return -1;
      const cmp = typeof x === "number" && typeof y === "number" ? x - y : String(x ?? "").localeCompare(String(y ?? ""), undefined, { numeric: true });
      return sort.desc ? -cmp : cmp;
    });
  }, [rows, columns, sort]);
  if (!rows.length) return <EmptyState inline title={empty} />;
  const sortable = columns.filter((c) => !c.picture);
  const sortBy = (c: FigureColumn<T>) => {
    setSort({ key: c.key, desc: sort.key === c.key ? !sort.desc : Boolean(c.num) });
    if (view === "focus") setView("some");
  };
  const focusRows = focus?.rows.length ? focus.rows : null;
  const focused = view === "focus" && focusRows !== null;
  const shown = focused ? focusRows : view === "all" ? sorted : sorted.slice(0, limit);
  const current = columns.find((c) => c.key === sort.key) ?? columns[0]!;
  const exportCsv = () => downloadCsv(`${filename}.csv`, toCsv(sorted.map((r) => Object.fromEntries(sortable.map((c) => [c.key, c.value(r)]))), sortable.map((c) => ({ key: c.key, label: c.label }))));
  const last = columns.length - 1;
  const toggle = view === "all" ? (focusRows || sorted.length > limit ? t("Show fewer") : null) : rows.length > shown.length ? t("Show all {count}", { count: formatNumber(rows.length) }) : null;
  const words = focused ? focus!.words : foot;
  return (
    <>
      <div className={cx("rel", rt.rt, styles.table)}>
        <table aria-label={label}>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.key} scope="col" className={c.num ? rt.num : undefined} style={c.style} aria-sort={!focused && sort.key === c.key ? (sort.desc ? "descending" : "ascending") : undefined}>
                  {c.picture ? c.head ?? c.label : (
                    <button type="button" className={rt.sort} onClick={() => sortBy(c)}>
                      {c.head ?? c.label}
                      {!focused && sort.key === c.key && <Icon name={sort.desc ? "chevronDown" : "chevronUp"} size={12} />}
                    </button>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={rowKey(r)}>
                {columns.map((c, i) => (
                  <td key={c.key} className={cx(c.num && rt.num, i > 0 && i < last && rt.mid, i > 0 && i === last && rt.end, c.picture && styles.picture)} data-label={i > 0 ? c.label : undefined} style={c.style}>
                    {c.render ? c.render(r) : c.value(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {totals && (
            <tfoot>
              <tr>
                {columns.map((c, i) => <td key={c.key} className={c.num ? rt.num : undefined} style={c.style}>{i === 0 ? totals : c.total}</td>)}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <div className={cx("rel", styles.foot)}>
        <span className={styles.footWords}>
          {words}
          {words && toggle && <span aria-hidden="true"> · </span>}
          {toggle && <button type="button" className={styles.footMore} onClick={() => setView(view === "all" ? (focusRows ? "focus" : "some") : "all")} aria-expanded={view === "all"}>{toggle}</button>}
        </span>
        <span className={styles.gap} />
        <Menu
          items={sortable.map((c) => ({ label: c.label, checked: c.key === current.key, end: c.key === current.key ? (sort.desc ? t("High to low") : t("Low to high")) : undefined, onSelect: () => sortBy(c) }))}
          label={t("Sort by {label}", { label: current.label })}
          title={t("Sort by")}
          triggerClassName={cx(styles.footBtn, rt.phoneOnly)}
          trigger={<><Icon name="sort" size={15} />{t("Sort")}</>}
        />
        <button type="button" className={styles.footBtn} onClick={exportCsv}><Icon name="download" size={15} />{t("Download")}</button>
      </div>
    </>
  );
}
