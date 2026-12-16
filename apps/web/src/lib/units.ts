/**
 * Standard price-list units as the reader's language writes them. A unit the business typed beyond
 * the standard ones is its own business text and stays as typed. English keeps the unit exactly as
 * the line has it; only Spanish display translates the standard words.
 */
import { msg, t } from "@/lib/i18n";

/** Whether a price list unit is the roofing square (100 sq ft of roof). */
export const isSquareUnit = (unit: string) => /^(sq|square|squares|roofing squares?)\.?$/i.test(unit.trim());

/** A unit as it reads after a price: "sq", "ft", "sheet". */
export function unitShort(unit: string): string {
  const u = unit.trim();
  if (isSquareUnit(u)) return "sq";
  if (/^(ft|feet|foot|lf|lin ft|linear ft|linear feet)\.?$/i.test(u)) return "ft";
  if (/^(sq ?yd|sy)\.?$/i.test(u)) return "sq yd"; // i18n-ignore: a canonical lookup key, not screen copy
  if (/^(sq ?ft|sf|sqft|square f(oo|ee)t)\.?$/i.test(u)) return "sq ft"; // i18n-ignore: a canonical lookup key, not screen copy
  return u.toLowerCase();
}

/** The units setup uses, as the price's language writes them. */
const PRICE_UNITS: Record<string, string> = {
  sq: msg("sq", "price unit"),
  ft: msg("ft", "price unit"),
  "sq ft": msg("sq ft", "price unit"),
  "sq yd": msg("sq yd", "price unit"),
  sheet: msg("sheet", "price unit"),
  sheets: msg("sheets", "price unit"),
  panel: msg("panel", "price unit"),
  panels: msg("panels", "price unit"),
  hr: msg("hr", "price unit"),
  hour: msg("hour", "price unit"),
  hours: msg("hours", "price unit"),
  gal: msg("gal", "price unit"),
  gallon: msg("gal", "price unit"),
  gallons: msg("gal", "price unit"),
  ton: msg("ton", "price unit"),
  tons: msg("tons", "price unit"),
  day: msg("day", "price unit"),
  days: msg("days", "price unit"),
  ea: msg("ea", "price unit"),
  each: msg("each", "price unit"),
  job: msg("job", "price unit"),
  jobs: msg("job", "price unit"),
};

/** A standard unit translated after a price; one the business typed otherwise stays as typed. */
export function priceUnit(unit: string): string {
  if (t.locale === "en") return unit;
  const short = unitShort(unit);
  return PRICE_UNITS[short] ? t(PRICE_UNITS[short]) : unit;
}

/** Standard units in quantities, singular and plural. */
const QUANTITY_UNITS: Record<string, { one: string; other: string }> = {
  sq: { one: msg("square", "quantity unit"), other: msg("squares", "quantity unit") },
  ft: { one: msg("foot", "quantity unit"), other: msg("feet", "quantity unit") },
  "sq ft": { one: msg("square foot", "quantity unit"), other: msg("square feet", "quantity unit") },
  "sq yd": { one: msg("square yard", "quantity unit"), other: msg("square yards", "quantity unit") },
  sheet: { one: msg("sheet", "quantity unit"), other: msg("sheets", "quantity unit") },
  sheets: { one: msg("sheet", "quantity unit"), other: msg("sheets", "quantity unit") },
  panel: { one: msg("panel", "quantity unit"), other: msg("panels", "quantity unit") },
  panels: { one: msg("panel", "quantity unit"), other: msg("panels", "quantity unit") },
  hr: { one: msg("hour", "quantity unit"), other: msg("hours", "quantity unit") },
  hour: { one: msg("hour", "quantity unit"), other: msg("hours", "quantity unit") },
  hours: { one: msg("hour", "quantity unit"), other: msg("hours", "quantity unit") },
  gal: { one: msg("gallon", "quantity unit"), other: msg("gallons", "quantity unit") },
  gallon: { one: msg("gallon", "quantity unit"), other: msg("gallons", "quantity unit") },
  gallons: { one: msg("gallon", "quantity unit"), other: msg("gallons", "quantity unit") },
  ton: { one: msg("ton", "quantity unit"), other: msg("tons", "quantity unit") },
  tons: { one: msg("ton", "quantity unit"), other: msg("tons", "quantity unit") },
  day: { one: msg("day", "quantity unit"), other: msg("days", "quantity unit") },
  days: { one: msg("day", "quantity unit"), other: msg("days", "quantity unit") },
  ea: { one: msg("piece", "quantity unit"), other: msg("pieces", "quantity unit") },
  each: { one: msg("piece", "quantity unit"), other: msg("pieces", "quantity unit") },
  job: { one: msg("job", "quantity unit"), other: msg("jobs", "quantity unit") },
  jobs: { one: msg("job", "quantity unit"), other: msg("jobs", "quantity unit") },
};

/** A quantity's standard unit in the reader's language; English and typed units stay exactly as saved. */
export function quantityUnit(unit: string, quantity: number): string {
  if (t.locale === "en") return unit;
  const forms = QUANTITY_UNITS[unitShort(unit)];
  return forms ? t(quantity === 1 ? forms.one : forms.other) : unit;
}
