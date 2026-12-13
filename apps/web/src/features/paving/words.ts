/**
 * The words a paving project's page and list put to its records: what a takeoff measured, short
 * dates, and the facts beside the lot. Pure, so they're tested on their own (test/paving.test.ts).
 */
import type { Section } from "@crewtavo/core/geo";
import { PAVING_ITEMS, pavingQuantities, stallsAlong } from "@crewtavo/core/paving";
import { dateLocale, formatNumber } from "@/lib/format";

/** "Dec 8", with the year when it isn't this one ("Dec 8, 2025"). */
export function shortDate(value: string | Date | null | undefined, today = new Date()): string {
  if (!value) return "";
  const at = new Date(typeof value === "string" && value.length === 10 ? `${value}T12:00:00` : value);
  return at.toLocaleDateString(dateLocale(), { month: "short", day: "numeric", ...(at.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
}

const plural = (n: number, one: string, many = `${one}s`) => `${formatNumber(n)} ${n === 1 ? one : many}`;

/** How many shapes of an item a takeoff has (two stall rows, three cracks). */
const shapesOf = (sections: readonly Section[], item: string) => sections.filter((s) => s.item === item && s.kind !== "Cutout").length;

/**
 * What a takeoff measured, as a phrase: "26,380 sq ft of asphalt, 2 stall rows, 2 ADA stalls, 126 ft
 * of cracks". The areas first, then the lines and the counts, in the order Measure lists its items.
 * A takeoff drawn without items is its total area.
 */
export function takeoffWords(sections: readonly Section[], totalSqft = 0): string {
  const parts: string[] = [];
  for (const item of PAVING_ITEMS) {
    const mine = sections.filter((s) => s.item === item.id && s.kind !== "Cutout");
    if (!mine.length) continue;
    const value = mine.reduce((t, s) => t + Number(s.value), 0);
    if (item.geometry === "area") parts.push(`${formatNumber(value)} sq ft of ${item.name.toLowerCase()}`);
    else if (item.id === "stall_row") parts.push(plural(mine.length, "stall row"));
    else if (item.id === "crack") parts.push(`${formatNumber(value)} ft of cracks`);
    else if (item.geometry === "line") parts.push(`${formatNumber(value)} ft of ${item.name.toLowerCase()}`);
    else if (item.id === "ada_stall") parts.push(plural(value, "ADA stall"));
    else parts.push(plural(value, item.name.toLowerCase()));
  }
  if (!parts.length && totalSqft > 0) return `${formatNumber(totalSqft)} sq ft measured`;
  return parts.join(", ");
}

/**
 * The lot's facts beside its picture: the asphalt, the stall rows and their stalls, the ADA stalls,
 * cracks and the striping, then anything else measured, each once. Only what the takeoff has.
 */
export function siteFacts(sections: readonly Section[]): Array<{ label: string; value: string }> {
  const q = pavingQuantities(sections);
  const rows: Array<{ label: string; value: string }> = [];
  const done = new Set<string>();
  const add = (id: string, label: string, value: string) => {
    done.add(id);
    rows.push({ label, value });
  };
  const has = (id: string) => sections.some((s) => s.item === id && s.kind !== "Cutout");
  if (q.asphalt_sqft > 0) add("asphalt", "Asphalt", `${formatNumber(q.asphalt_sqft)} sq ft`);
  if (has("stall_row")) {
    const stalls = sections.filter((s) => s.item === "stall_row").reduce((t, s) => t + stallsAlong(Number(s.value)), 0);
    add("stall_row", "Stall rows", `${formatNumber(shapesOf(sections, "stall_row"))} · ${plural(stalls, "stall")}`);
  }
  if (q.ada_stalls > 0) add("ada_stall", "ADA stalls", formatNumber(q.ada_stalls));
  if (q.crack_ft > 0) add("crack", "Cracks", `${formatNumber(q.crack_ft)} ft`);
  if (q.stripe_ft > 0) rows.push({ label: "Striping", value: `${formatNumber(q.stripe_ft)} ft` });
  for (const item of PAVING_ITEMS) {
    if (done.has(item.id) || !has(item.id)) continue;
    const value = sections.filter((s) => s.item === item.id && s.kind !== "Cutout").reduce((t, s) => t + Number(s.value), 0);
    // The painted lines are in the striping above; a count is a count.
    if (item.group === "Striping" && item.geometry === "line" && item.id !== "crosswalk" && item.id !== "stop_bar") continue;
    add(item.id, item.name, item.geometry === "area" ? `${formatNumber(value)} sq ft` : item.geometry === "line" ? `${formatNumber(value)} ft` : formatNumber(value));
  }
  return rows;
}

/** A short line for a takeoff in the list: "26,380 sq ft · 47 stalls", and what else it marks. */
export function measuredLine(sections: readonly Section[], totalSqft: number): { lead: string; sub: string } {
  const q = pavingQuantities(sections);
  const area = q.asphalt_sqft || q.overlay_sqft || q.gravel_sqft || q.concrete_sqft || totalSqft;
  const lead = [area > 0 && `${formatNumber(area)} sq ft`, q.stalls > 0 && plural(q.stalls, "stall")].filter(Boolean).join(" · ");
  const names = PAVING_ITEMS.filter((item) => item.id !== "asphalt" && item.id !== "stall" && sections.some((s) => s.item === item.id && s.kind !== "Cutout")).map((item) => (item.id === "ada_stall" ? "ADA stalls" : item.id === "stall_row" ? "stall rows" : item.name.toLowerCase()));
  return { lead: lead || "Measured", sub: names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "") };
}

/** Whole days from `today` to `date` (YYYY-MM-DD); negative once it's past. */
export function daysUntil(date: string, today: string): number {
  return Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
}
