/**
 * The sample estimates the template builder previews and prints (Settings → Estimate template):
 * one per trade, written in English as sample business content of its own. They are the office's
 * preview filler, never a client's document, so they aren't translated with the documents'
 * fixed words.
 */
import { lineTotal, toCents } from "@crewtavo/core/money";
import type { DocumentData } from "./types";
import { getLocale, msg, t } from "@/lib/i18n";

function sample(lines: Array<[name: string, quantity: number, unit: string, price: number, description?: string]>, rest: Omit<DocumentData, "kind" | "lines" | "subtotal" | "discount" | "tax" | "total" | "number" | "date" | "validUntil">): DocumentData {
  const docLines = lines.map(([name, quantity, unit, unit_price, description]) => ({ name, description: description ?? null, quantity, unit, unit_price, total: lineTotal(quantity, unit_price) }));
  const subtotal = docLines.reduce((sum, l) => sum + toCents(l.total), 0) / 100;
  const today = new Date();
  const until = new Date(today.getTime() + 30 * 86_400_000);
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return { kind: "estimate", number: 1042, date: iso(today), validUntil: iso(until), lines: docLines, subtotal, discount: 0, tax: 0, total: subtotal, ...rest };
}

/** A believable roof estimate, for the live preview and "Print a sample". */
export const SAMPLE_DOCUMENT: DocumentData = sample(
  [
    [msg("Architectural shingle roof"), 24.2, "square", 560, msg("Installed, with 10% for waste")],
    [msg("Tear-off and disposal"), 22, "square", 85, msg("One layer")],
    [msg("Drip edge"), 210, "ft", 3.5, msg("Eaves and rakes")],
    [msg("Ridge cap"), 64, "ft", 9, msg("Ridges and hips")],
    [msg("Valley flashing"), 38, "ft", 8],
    [msg("Ridge vent"), 48, "ft", 9],
    [msg("Pipe boot"), 3, "ea", 45],
    ["Dumpster", 1, "ea", 450, msg("And cleanup")],
    [msg("Building permit"), 1, "ea", 250],
  ],
  { client: { name: msg("Alex Morgan"), lines: [msg("1482 Maple Ave"), msg("Springfield, IL 62704")] }, deposit: null },
);

/** A plain estimate for any other trade. */
export const SAMPLE_GENERAL_DOCUMENT: DocumentData = sample(
  [
    [msg("Labor, two-person crew"), 12, "hr", 95],
    ["Materials", 1, "ea", 860, msg("Everything the job needs, delivered")],
    [msg("Equipment rental"), 1, "ea", 180],
    [msg("Cleanup and haul away"), 1, "ea", 150],
  ],
  { client: { name: msg("Alex Morgan"), lines: [msg("1482 Maple Ave"), msg("Springfield, IL 62704")] }, deposit: null },
);

const SAMPLE_CLIENT = { client: { name: msg("Alex Morgan"), lines: [msg("1482 Maple Ave"), msg("Springfield, IL 62704")] }, deposit: null };

/** An estimate from each trade's price list (its preset), for the trades that have their own. */
export const TRADE_SAMPLES: Record<string, DocumentData> = {
  roofing_exteriors: SAMPLE_DOCUMENT,
  plumbing: sample([
    [msg("Water heater install, 50 gal gas"), 1, "ea", 1850, msg("Remove and haul away the old tank")],
    [msg("Shut-off valve replacement"), 1, "ea", 185],
    ["Labor", 1.5, "hr", 125, msg("Bring the gas line and venting up to code")],
    [msg("Plumbing permit"), 1, "ea", 125],
  ], SAMPLE_CLIENT),
  hvac: sample([
    [msg("Central AC install, 3 ton"), 1, "ea", 6500, msg("Matched coil, new pad and disconnect")],
    [msg("Smart thermostat install"), 1, "ea", 325],
    [msg("New duct run"), 2, "ea", 425],
    [msg("Comfort maintenance plan"), 12, "month", 19, msg("Two tune-ups a year")],
  ], SAMPLE_CLIENT),
  electrical: sample([
    [msg("Panel upgrade, 200 amp"), 1, "ea", 2850, msg("New panel, breakers and grounding")],
    [msg("Whole-home surge protector"), 1, "ea", 395],
    [msg("EV charger install, Level 2"), 1, "ea", 1150, msg("On its own 60-amp circuit")],
    [msg("Electrical permit"), 1, "ea", 150],
  ], SAMPLE_CLIENT),
  cleaning: sample([
    [msg("Deep clean"), 1, "visit", 325, msg("First visit, top to bottom")],
    [msg("Bi-weekly clean"), 2, "visit", 145, msg("Kitchen, bathrooms, dusting and floors")],
    [msg("Inside oven"), 1, "ea", 45],
    [msg("Inside fridge"), 1, "ea", 40],
  ], SAMPLE_CLIENT),
  pool_service: sample([
    [msg("Pool opening"), 1, "visit", 325, msg("Cover off, equipment started, water balanced")],
    [msg("Weekly pool service plan"), 3, "month", 165, msg("Chemicals included")],
    [msg("Filter cleaning"), 1, "ea", 125],
    [msg("Salt cell cleaning"), 1, "ea", 95],
  ], SAMPLE_CLIENT),
  pest_control: sample([
    [msg("Initial treatment"), 1, "visit", 199, msg("Inside and out")],
    [msg("Quarterly pest plan"), 12, "month", 45, msg("A visit every three months")],
    [msg("Termite inspection"), 1, "visit", 95],
    [msg("Rodent bait station"), 4, "ea", 45],
  ], SAMPLE_CLIENT),
  handyman: sample([
    [msg("TV wall mount"), 1, "ea", 149, msg("Wires hidden in a paintable cover")],
    [msg("Drywall patch, up to 1 ft"), 2, "ea", 150],
    [msg("Interior door install"), 1, "ea", 275],
    ["Labor", 2, "hr", 85, msg("The rest of your list")],
    [msg("Materials at cost"), 1, "lump sum", 120],
  ], SAMPLE_CLIENT),
  landscaping: sample([
    [msg("Landscape design plan"), 1, "ea", 750],
    [msg("Bed edging"), 120, "ft", 8],
    [msg("Shrub, 3 gal, planted"), 12, "ea", 65],
    [msg("Perennial, 1 gal, planted"), 24, "ea", 22],
    [msg("Mulch, installed"), 6, "cu yd", 95, msg("Shredded hardwood, 3 inches deep")],
    [msg("Paver patio"), 240, "sq ft", 22, msg("Base, pavers and polymeric sand")],
  ], SAMPLE_CLIENT),
};

/** The sample that looks like the business's own work. */
export const sampleDocument = (trade: string | null | undefined): DocumentData => {
  const doc = (trade && TRADE_SAMPLES[trade]) || SAMPLE_GENERAL_DOCUMENT;
  // The sample's words are English until they're shown: said in the language the page is in (English is the sample itself).
  if (getLocale() !== "es") return doc;
  return {
    ...doc,
    lines: doc.lines.map((l) => ({ ...l, name: t(l.name), description: l.description ? t(l.description) : l.description })),
    client: { ...doc.client, name: t(doc.client.name), lines: doc.client.lines.map((x) => t(x)) },
  };
};
