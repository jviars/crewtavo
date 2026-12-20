/**
 * The chart an AI answer may write in a fenced ```chart block: JSON, never code, read into a small
 * shape the web app draws with Recharts. Anything outside the shape is dropped; anything malformed
 * is left as the code block it arrived as.
 */

export type AnswerChartType = "bar" | "line" | "area" | "pie";
export type AnswerChartFormat = "number" | "money" | "percent";

export interface AnswerChartSeries {
  key: string;
  label: string;
}

export interface AnswerChartSpec {
  type: AnswerChartType;
  title?: string;
  /** The data key each row is named by ("month"). */
  x: string;
  series: AnswerChartSeries[];
  /** Rows as { [x]: their name, [series key]: a number or null }. */
  data: Array<Record<string, string | number | null>>;
  format: AnswerChartFormat;
  /** Bar series stacked on each other rather than side by side. */
  stacked: boolean;
}

const KEY = /^[A-Za-z][A-Za-z0-9_]{0,30}$/;
const TYPES = new Set(["bar", "line", "area", "pie"]);
const FORMATS = new Set(["number", "money", "percent"]);
const MOST_ROWS = 100;
const MOST_SERIES = 6;

const short = (value: unknown, most: number) => (typeof value === "string" && value.trim() && value.length <= most ? value.trim() : null);
const keyName = (value: unknown) => (typeof value === "string" && KEY.test(value) ? value : null);
const words = (key: string) => key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

function seriesFrom(spec: Record<string, unknown>, data: Array<Record<string, unknown>>, x: string): AnswerChartSeries[] | null {
  const labels = spec.labels && typeof spec.labels === "object" && !Array.isArray(spec.labels) ? (spec.labels as Record<string, unknown>) : {};
  const label = (key: string) => short(labels[key], 60) ?? words(key);
  const one = (item: unknown): AnswerChartSeries | null => {
    if (typeof item === "string") {
      const key = keyName(item);
      return key ? { key, label: label(key) } : null;
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const key = keyName((item as Record<string, unknown>).key);
    return key ? { key, label: short((item as Record<string, unknown>).label, 60) ?? label(key) } : null;
  };
  if (typeof spec.y === "string" || Array.isArray(spec.y)) {
    const items = Array.isArray(spec.y) ? spec.y : [spec.y];
    if (!items.length || items.length > MOST_SERIES) return null;
    const series = items.map(one);
    return series.every(Boolean) ? (series as AnswerChartSeries[]) : null;
  }
  if (Array.isArray(spec.series)) {
    if (!spec.series.length || spec.series.length > MOST_SERIES) return null;
    const series = spec.series.map(one);
    return series.every(Boolean) ? (series as AnswerChartSeries[]) : null;
  }
  // Left implicit: the first numeric fields after the row's name, so a simple table of JSON rows still draws.
  const keys: string[] = [];
  for (const row of data.slice(0, 10)) {
    for (const [key, value] of Object.entries(row)) {
      if (key !== x && KEY.test(key) && typeof value === "number" && !keys.includes(key)) keys.push(key);
      if (keys.length === MOST_SERIES) break;
    }
    if (keys.length === MOST_SERIES) break;
  }
  return keys.map((key) => ({ key, label: label(key) }));
}

/** Reads a chart block, or returns null when it isn't a chart Crewtavo can draw safely. */
export function parseAnswerChart(code: string): AnswerChartSpec | null {
  let raw: unknown;
  try {
    raw = JSON.parse(code);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const spec = raw as Record<string, unknown>;
  const type = spec.type === undefined ? "bar" : typeof spec.type === "string" ? spec.type.toLowerCase() : "";
  if (!TYPES.has(type)) return null;
  if (!Array.isArray(spec.data) || !spec.data.length || spec.data.length > MOST_ROWS) return null;
  const rows = spec.data as unknown[];
  if (!rows.every((row) => row && typeof row === "object" && !Array.isArray(row))) return null;
  const dataRows = rows as Array<Record<string, unknown>>;

  const x = keyName(spec.x) ?? (type === "pie" ? keyName(spec.name) : null) ?? "x";
  if (!KEY.test(x)) return null;
  const series = seriesFrom(spec, dataRows, x);
  if (!series?.length) return null;
  if (type === "pie" && series.length !== 1) return null;

  const data: Array<Record<string, string | number | null>> = [];
  let values = 0;
  for (const row of dataRows) {
    const name = row[x];
    if (!["string", "number"].includes(typeof name) || String(name).length > 80) return null;
    const out: Record<string, string | number | null> = { [x]: String(name) };
    for (const { key } of series) {
      const value = row[key];
      if (value === null || value === undefined) out[key] = null;
      else if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 1e15) return null;
      else {
        if (type === "pie" && value < 0) return null;
        out[key] = value;
        values++;
      }
    }
    data.push(out);
  }
  if (!values) return null;
  const format = spec.format === undefined ? "number" : typeof spec.format === "string" ? spec.format.toLowerCase() : "";
  if (!FORMATS.has(format)) return null;
  return {
    type: type as AnswerChartType,
    ...(short(spec.title, 90) ? { title: short(spec.title, 90)! } : {}),
    x,
    series,
    data,
    format: format as AnswerChartFormat,
    stacked: spec.stacked === true,
  };
}
