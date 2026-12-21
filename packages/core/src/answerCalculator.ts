/**
 * The calculator an AI answer may write in a fenced ```calculator block: JSON, never code. Its boxes
 * and choices are fixed here, and its sums are the formulas quotes use (formulas.ts), which read
 * numbers and names and can't run anything. A block that isn't whole, or whose sums read a value it
 * doesn't have, is left as the code block it arrived as.
 */
import { evaluateFormula, formulaVariables } from "./formulas";

export type AnswerCalculatorFormat = "number" | "money" | "percent";

export interface AnswerCalculatorInput {
  key: string;
  label: string;
  unit?: string;
  /** What it starts at; null starts empty. */
  value: number | null;
  min?: number;
  max?: number;
  step?: number;
  /** A pick from a list in place of a box to type in; its value is the one picked. */
  options?: Array<{ label: string; value: number }>;
}

export interface AnswerCalculatorResult {
  /** The name a later result reads this one by. */
  key: string | null;
  label: string;
  formula: string;
  format: AnswerCalculatorFormat;
  unit?: string;
  digits: number;
}

export interface AnswerCalculatorSpec {
  title?: string;
  inputs: AnswerCalculatorInput[];
  results: AnswerCalculatorResult[];
  note?: string;
}

const KEY = /^[A-Za-z][A-Za-z0-9_]{0,30}$/;
const FORMATS = new Set(["number", "money", "percent"]);
const MOST_INPUTS = 10;
const MOST_RESULTS = 10;
const MOST_OPTIONS = 20;

const short = (value: unknown, most: number) => (typeof value === "string" && value.trim() && value.length <= most ? value.trim() : null);
const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e12 ? value : null);
const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

function inputFrom(item: unknown): AnswerCalculatorInput | null {
  const raw = record(item);
  const label = short(raw?.label, 60);
  if (!raw || !label || typeof raw.key !== "string" || !KEY.test(raw.key)) return null;
  const unit = short(raw.unit, 20);
  const base = { key: raw.key, label, ...(unit ? { unit } : {}) };
  if (raw.options !== undefined) {
    if (!Array.isArray(raw.options) || !raw.options.length || raw.options.length > MOST_OPTIONS) return null;
    const options: Array<{ label: string; value: number }> = [];
    for (const each of raw.options as unknown[]) {
      const option = record(each);
      const name = short(option?.label, 60);
      const value = number(option?.value);
      if (!name || value === null) return null;
      options.push({ label: name, value });
    }
    const picked = number(raw.value);
    return { ...base, value: options.some((o) => o.value === picked) ? picked : options[0]!.value, options };
  }
  if (raw.value != null && number(raw.value) === null) return null;
  const [min, max, step] = [number(raw.min), number(raw.max), number(raw.step)];
  return { ...base, value: number(raw.value), ...(min !== null ? { min } : {}), ...(max !== null ? { max } : {}), ...(step !== null && step > 0 ? { step } : {}) };
}

/** Reads a calculator block, or returns null when it isn't one Crewtavo can work out safely. */
export function parseAnswerCalculator(code: string): AnswerCalculatorSpec | null {
  let raw: Record<string, unknown> | null;
  try {
    raw = record(JSON.parse(code));
  } catch {
    return null;
  }
  if (!raw || !Array.isArray(raw.inputs) || !Array.isArray(raw.results)) return null;
  if (!raw.inputs.length || raw.inputs.length > MOST_INPUTS || !raw.results.length || raw.results.length > MOST_RESULTS) return null;
  const inputs = raw.inputs.map(inputFrom);
  if (!inputs.every((input) => input !== null)) return null;

  const names = new Set(inputs.map((input) => input.key));
  if (names.size !== inputs.length) return null;
  const results: AnswerCalculatorResult[] = [];
  for (const each of raw.results as unknown[]) {
    const item = record(each);
    const label = short(item?.label, 60);
    const formula = short(item?.formula, 300);
    const format = item?.format === undefined ? "number" : typeof item.format === "string" ? item.format.toLowerCase() : "";
    if (!item || !label || !formula || !FORMATS.has(format)) return null;
    try {
      // It reads the boxes and the results above it, and nothing else.
      for (const name of formulaVariables(formula)) if (!names.has(name)) return null;
    } catch {
      return null;
    }
    const key = item.key === undefined ? null : typeof item.key === "string" && KEY.test(item.key) && !names.has(item.key) ? item.key : undefined;
    if (key === undefined) return null;
    if (key) names.add(key);
    const unit = short(item.unit, 20);
    const digits = number(item.digits);
    results.push({ key, label, formula, format: format as AnswerCalculatorFormat, ...(unit ? { unit } : {}), digits: digits === null ? 2 : Math.min(4, Math.max(0, Math.round(digits))) });
  }
  const title = short(raw.title, 90);
  const note = short(raw.note, 300);
  return { ...(title ? { title } : {}), inputs, results, ...(note ? { note } : {}) };
}

/** Each result for what's in the boxes, in order: null for one that can't be worked out yet (a box left empty, a division by zero). */
export function workOut(spec: AnswerCalculatorSpec, values: Record<string, number | null>): Array<number | null> {
  const known: Record<string, number | null> = {};
  for (const { key } of spec.inputs) known[key] = values[key] ?? null;
  return spec.results.map(({ key, formula }) => {
    let result: number | null;
    try {
      result = evaluateFormula(formula, known);
    } catch {
      result = null;
    }
    if (key) known[key] = result;
    return result;
  });
}

/** The values a calculator starts with. */
export const startingValues = (spec: AnswerCalculatorSpec): Record<string, number | null> => Object.fromEntries(spec.inputs.map(({ key, value }) => [key, value]));
