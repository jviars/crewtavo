/**
 * The words a paving project's page and list put to its records: what a takeoff measured, short
 * dates, and the facts beside the lot. Pure, so they're tested on their own (test/paving.test.ts).
 */
import type { Section } from "@crewtavo/core/geo";
import { PAVING_ITEMS, pavingQuantities, stallsAlong, type PavingItem } from "@crewtavo/core/paving";
import { dateLocale, formatNumber } from "@/lib/format";
import { english, t } from "@/lib/i18n";

/** "Dec 8", with the year when it isn't this one ("Dec 8, 2025"). */
export function shortDate(value: string | Date | null | undefined, today = new Date()): string {
  if (!value) return "";
  const at = new Date(typeof value === "string" && value.length === 10 ? `${value}T12:00:00` : value);
  return at.toLocaleDateString(dateLocale(), { month: "short", day: "numeric", ...(at.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
}

const plural = (n: number, one: string, many = `${one}s`) => `${formatNumber(n)} ${n === 1 ? one : many}`;

/** How many shapes of an item a takeoff has (two stall rows, three cracks). */
const shapesOf = (sections: readonly Section[], item: string) => sections.filter((s) => s.item === item && s.kind !== "Cutout").length;

/** The item's name inside a phrase: Spanish common nouns stay lowercase there, while ADA keeps its capitals. */
const phraseName = (name: string) => {
  const text = t(name);
  return text.startsWith("ADA") ? text : `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
};

/** A counted standard item as a pluralized phrase. */
function countPhrase(item: PavingItem, count: number): string {
  const params = { count: formatNumber(count) };
  switch (item.id) {
    case "stall": return t.plural(count, { one: "{count} stall", other: "{count} stalls" }, params);
    case "ada_stall": return t.plural(count, { one: "{count} ADA stall", other: "{count} ADA stalls" }, params);
    case "arrow": return t.plural(count, { one: "{count} arrow", other: "{count} arrows" }, params);
    case "symbol": return t.plural(count, { one: "{count} stencil or symbol", other: "{count} stencil or symbols" }, params);
    case "wheel_stop": return t.plural(count, { one: "{count} wheel stop", other: "{count} wheel stops" }, params);
    case "bollard": return t.plural(count, { one: "{count} bollard", other: "{count} bollards" }, params);
    case "speed_bump": return t.plural(count, { one: "{count} speed bump", other: "{count} speed bumps" }, params);
    case "drain": return t.plural(count, { one: "{count} drain", other: "{count} drains" }, params);
    default: return plural(count, phraseName(item.name));
  }
}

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
    const value = mine.reduce((total, s) => total + Number(s.value), 0);
    if (item.geometry === "area") parts.push(t("{amount} sq ft of {item}", { amount: formatNumber(value), item: phraseName(item.name) }));
    else if (item.id === "stall_row") parts.push(t.plural(mine.length, { one: "{count} stall row", other: "{count} stall rows" }, { count: formatNumber(mine.length) }));
    else if (item.id === "crack") parts.push(t("{amount} ft of cracks", { amount: formatNumber(value) }));
    else if (item.geometry === "line") parts.push(t("{amount} ft of {item}", { amount: formatNumber(value), item: phraseName(item.name) }));
    else parts.push(countPhrase(item, value));
  }
  if (!parts.length && totalSqft > 0) return t("{amount} sq ft measured", { amount: formatNumber(totalSqft) });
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
  if (q.asphalt_sqft > 0) add("asphalt", t("Asphalt"), t("{amount} sq ft", { amount: formatNumber(q.asphalt_sqft) }));
  if (has("stall_row")) {
    const stalls = sections.filter((s) => s.item === "stall_row").reduce((total, s) => total + stallsAlong(Number(s.value)), 0);
    add("stall_row", t("Stall rows"), t("{rows} · {stalls}", {
      rows: formatNumber(shapesOf(sections, "stall_row")),
      stalls: t.plural(stalls, { one: "{count} stall", other: "{count} stalls" }, { count: formatNumber(stalls) }),
    }));
  }
  if (q.ada_stalls > 0) add("ada_stall", t("ADA stalls"), formatNumber(q.ada_stalls));
  if (q.crack_ft > 0) add("crack", t("Cracks"), t("{amount} ft", { amount: formatNumber(q.crack_ft) }));
  if (q.stripe_ft > 0) rows.push({ label: t("Striping", { context: "paving fact" }), value: t("{amount} ft", { amount: formatNumber(q.stripe_ft) }) });
  for (const item of PAVING_ITEMS) {
    if (done.has(item.id) || !has(item.id)) continue;
    const value = sections.filter((s) => s.item === item.id && s.kind !== "Cutout").reduce((total, s) => total + Number(s.value), 0);
    // The painted lines are in the striping above; a count is a count.
    if (english(item.group) === "Striping" && item.geometry === "line" && item.id !== "crosswalk" && item.id !== "stop_bar") continue;
    add(item.id, t(item.name), item.geometry === "area" ? t("{amount} sq ft", { amount: formatNumber(value) }) : item.geometry === "line" ? t("{amount} ft", { amount: formatNumber(value) }) : formatNumber(value));
  }
  return rows;
}

/** An item's short plural in the list row's second line. English keeps the row's old short words. */
function measuredName(item: PavingItem): string {
  if (item.id === "stall_row") return t("stall rows");
  if (item.id === "ada_stall") return t("ADA stalls");
  return phraseName(item.name);
}

/** A short line for a takeoff in the list: "26,380 sq ft · 47 stalls", and what else it marks. */
export function measuredLine(sections: readonly Section[], totalSqft: number): { lead: string; sub: string } {
  const q = pavingQuantities(sections);
  const area = q.asphalt_sqft || q.overlay_sqft || q.gravel_sqft || q.concrete_sqft || totalSqft;
  const lead = [area > 0 && t("{amount} sq ft", { amount: formatNumber(area) }), q.stalls > 0 && t.plural(q.stalls, { one: "{count} stall", other: "{count} stalls" }, { count: formatNumber(q.stalls) })].filter(Boolean).join(" · ");
  const names = PAVING_ITEMS.filter((item) => item.id !== "asphalt" && item.id !== "stall" && sections.some((s) => s.item === item.id && s.kind !== "Cutout")).map(measuredName);
  const extra = names.length - 3;
  return {
    lead: lead || t("Measured"),
    sub: names.slice(0, 3).join(", ") + (extra > 0 ? ` ${t("and {count} more", { count: extra })}` : ""),
  };
}

/** Whole days from `today` to `date` (YYYY-MM-DD); negative once it's past. */
export function daysUntil(date: string, today: string): number {
  return Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
}
