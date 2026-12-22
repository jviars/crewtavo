/**
 * The slides Tavo made, one under another, drawn from the same layout their PowerPoint file is made
 * from (core slides.ts). Each is drawn at its real size, a point to a pixel, then scaled to the room.
 */
import type { AnswerChartSpec } from "@crewtavo/core/answerChart";
import { layoutDeck, SLIDE_FONT, SLIDE_HEIGHT, SLIDE_WIDTH, type Deck, type SlideBox } from "@crewtavo/core/slides";
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { formatNumber } from "@/lib/format";
import { t } from "@/lib/i18n";
import { useFileLinks } from "./data";
import styles from "./assistant.module.css";

/** Pixels to an inch, as a point is a seventy-second of one. */
const INCH = 72;
const WIDTH = SLIDE_WIDTH * INCH;
const HEIGHT = SLIDE_HEIGHT * INCH;
const QUIET = "#5B6875";

export default function SlidesDialog({ deck, name, onClose, onDownload }: { deck: Deck; name: string; onClose: () => void; onDownload: () => void }) {
  const slides = useMemo(() => layoutDeck(deck), [deck]);
  const pictures = useFileLinks(deck.slides.flatMap(({ picture }) => (picture ? [{ path: picture.path, name: picture.name, type: "image/jpeg", size: 0 }] : [])));
  const list = useRef<HTMLOListElement>(null);
  const [scale, setScale] = useState(0);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const measure = () => setScale(el.clientWidth / WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <Dialog open onClose={onClose} title={name} description={t("Words, tables and charts can be changed in PowerPoint, Keynote or Google Slides.")} size="xl">
      <div className="dialog-body">
        <ol ref={list} className={styles.slides}>
          {slides.map((slide, i) => (
            <li key={i}>
              <section className={styles.slide} style={{ height: HEIGHT * scale }} aria-label={t("Slide {number}", { number: i + 1 })}>
                <div style={{ width: WIDTH, height: HEIGHT, transform: `scale(${scale})`, background: slide.background, fontFamily: `${SLIDE_FONT}, sans-serif` }}>
                  {slide.boxes.map((box, n) => <Box key={n} box={box} pictures={pictures} />)}
                </div>
              </section>
              {slide.notes && <p className={styles.slideNotes}><b>{t("Notes")}</b> {slide.notes}</p>}
            </li>
          ))}
        </ol>
        <div className="form-actions">
          <Button variant="primary" onClick={onDownload}>{t("Download")}</Button>
        </div>
      </div>
    </Dialog>
  );
}

const DOWN = { top: "flex-start", middle: "center", bottom: "flex-end" } as const;

function Box({ box, pictures }: { box: SlideBox; pictures: Record<string, string> }) {
  const at: CSSProperties = { left: box.x * INCH, top: box.y * INCH, width: box.w * INCH, height: box.h * INCH };
  if (box.kind === "words") {
    return (
      <div className={styles.slideWords} style={{ ...at, fontSize: box.size, fontWeight: box.bold ? 700 : 400, color: box.color, textAlign: box.align ?? "left", justifyContent: DOWN[box.valign] }}>
        {box.lines.map((line, i) => (
          <p key={i} data-bullet={line.bullet || undefined} style={{ marginBottom: i < box.lines.length - 1 ? box.size * 0.45 : 0 }}>{line.text}</p>
        ))}
      </div>
    );
  }
  if (box.kind === "picture") return pictures[box.picture.path] ? <img className={styles.slidePicture} style={at} src={pictures[box.picture.path]} alt={box.picture.name} /> : null;
  if (box.kind === "chart") return <div className={styles.slideChart} style={at} role="img" aria-label={chartWords(box.chart, box.currency)}><SlideChart box={box} /></div>;
  return (
    <table className={styles.slideTable} style={{ ...at, fontSize: box.size }}>
      <colgroup>{box.widths.map((width, c) => <col key={c} style={{ width: width * INCH }} />)}</colgroup>
      <thead>
        <tr style={{ height: box.heights[0]! * INCH, background: box.color, color: box.ink }}>{box.columns.map((column, c) => <th key={c} scope="col">{column}</th>)}</tr>
      </thead>
      <tbody>
        {box.rows.map((row, r) => <tr key={r} style={{ height: box.heights[r + 1]! * INCH }}>{box.columns.map((_, c) => <td key={c}>{row[c]}</td>)}</tr>)}
      </tbody>
    </table>
  );
}

const amount = (chart: AnswerChartSpec, currency: string) => (n: number) => (chart.format === "money" ? `${currency}${formatNumber(n, 0)}` : chart.format === "percent" ? `${formatNumber(n, 1, 0)}%` : formatNumber(n, 2, 0));

/** The chart for someone who can't see it: every name with its figures. */
function chartWords(chart: AnswerChartSpec, currency: string): string {
  const say = amount(chart, currency);
  const rows = chart.data.map((row) => `${row[chart.x]}: ${chart.series.map(({ key, label }) => `${chart.series.length > 1 ? `${label} ` : ""}${typeof row[key] === "number" ? say(row[key]) : "–"}`).join(", ")}`);
  return [chart.title, ...rows].filter(Boolean).join(". ");
}

function SlideChart({ box }: { box: Extract<SlideBox, { kind: "chart" }> }) {
  const { chart, colors } = box;
  const title = chart.title ? 26 : 0;
  const keys = chart.type === "pie" ? chart.data.map((row) => String(row[chart.x])) : chart.series.length > 1 ? chart.series.map(({ label }) => label) : [];
  const size = { width: box.w * INCH, height: box.h * INCH - title - (keys.length ? 26 : 0) };
  const say = amount(chart, box.currency);
  const color = (i: number) => colors[i % colors.length]!;
  const tick = { fontSize: 12, fill: QUIET };
  const plot = (
    <>
      <CartesianGrid vertical={false} stroke="#E3E7EB" />
      <XAxis dataKey={chart.x} tickLine={false} axisLine={{ stroke: "#C6CDD4" }} tick={tick} interval="preserveStartEnd" />
      <YAxis tickLine={false} axisLine={false} width={64} tick={tick} tickFormatter={say} />
    </>
  );
  return (
    <>
      {chart.title && <p style={{ height: title, fontSize: 14, color: QUIET }}>{chart.title}</p>}
      {chart.type === "pie" ? (
        <PieChart {...size}>
          <Pie data={chart.data} dataKey={chart.series[0]!.key} nameKey={chart.x} outerRadius="78%" startAngle={90} endAngle={-270} stroke="#FFFFFF" strokeWidth={1.5} isAnimationActive={false} labelLine={false} label={({ x, y, textAnchor, value }) => <text x={x} y={y} textAnchor={textAnchor} dominantBaseline="central" fontSize={14} fill="#1B2733">{say(Number(value))}</text>}>
            {chart.data.map((_, i) => <Cell key={i} fill={color(i)} />)}
          </Pie>
        </PieChart>
      ) : chart.type === "bar" ? (
        <BarChart {...size} data={chart.data} barCategoryGap="25%">
          {plot}
          {chart.series.map(({ key, label }, i) => <Bar key={key} dataKey={key} name={label} fill={color(i)} stackId={chart.stacked ? "all" : undefined} isAnimationActive={false} />)}
        </BarChart>
      ) : chart.type === "line" ? (
        <LineChart {...size} data={chart.data}>
          {plot}
          {chart.series.map(({ key, label }, i) => <Line key={key} dataKey={key} name={label} stroke={color(i)} strokeWidth={2.25} dot={{ r: 3, fill: color(i) }} isAnimationActive={false} />)}
        </LineChart>
      ) : (
        <AreaChart {...size} data={chart.data}>
          {plot}
          {chart.series.map(({ key, label }, i) => <Area key={key} dataKey={key} name={label} stroke={color(i)} fill={color(i)} fillOpacity={0.85} isAnimationActive={false} />)}
        </AreaChart>
      )}
      {keys.length > 0 && <ul className={styles.slideKeys}>{keys.map((key, i) => <li key={i}><i style={{ background: color(i) }} />{key}</li>)}</ul>}
    </>
  );
}
