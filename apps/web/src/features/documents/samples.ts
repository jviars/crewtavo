/**
 * The sample estimates the template builder previews and prints (Settings → Estimate template):
 * one per trade, written in English as sample business content of its own. They are the office's
 * preview filler, never a client's document, so they aren't translated with the documents'
 * fixed words.
 */
import { lineTotal, toCents } from "@crewtavo/core/money";
import type { DocumentData } from "./types";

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
    ["Architectural shingle roof", 24.2, "square", 560, "Installed, with 10% for waste"],
    ["Tear-off and disposal", 22, "square", 85, "One layer"],
    ["Drip edge", 210, "ft", 3.5, "Eaves and rakes"],
    ["Ridge cap", 64, "ft", 9, "Ridges and hips"],
    ["Valley flashing", 38, "ft", 8],
    ["Ridge vent", 48, "ft", 9],
    ["Pipe boot", 3, "ea", 45],
    ["Dumpster", 1, "ea", 450, "And cleanup"],
    ["Building permit", 1, "ea", 250],
  ],
  { client: { name: "Alex Morgan", lines: ["1482 Maple Ave", "Springfield, IL 62704"] }, deposit: null },
);

/** A plain estimate for any other trade. */
export const SAMPLE_GENERAL_DOCUMENT: DocumentData = sample(
  [
    ["Labor, two-person crew", 12, "hr", 95],
    ["Materials", 1, "ea", 860, "Everything the job needs, delivered"],
    ["Equipment rental", 1, "ea", 180],
    ["Cleanup and haul away", 1, "ea", 150],
  ],
  { client: { name: "Alex Morgan", lines: ["1482 Maple Ave", "Springfield, IL 62704"] }, deposit: null },
);

const SAMPLE_CLIENT = { client: { name: "Alex Morgan", lines: ["1482 Maple Ave", "Springfield, IL 62704"] }, deposit: null };

/** An estimate from each trade's price list (its preset), for the trades that have their own. */
export const TRADE_SAMPLES: Record<string, DocumentData> = {
  roofing_exteriors: SAMPLE_DOCUMENT,
  plumbing: sample([
    ["Water heater install, 50 gal gas", 1, "ea", 1850, "Remove and haul away the old tank"],
    ["Shut-off valve replacement", 1, "ea", 185],
    ["Labor", 1.5, "hr", 125, "Bring the gas line and venting up to code"],
    ["Plumbing permit", 1, "ea", 125],
  ], SAMPLE_CLIENT),
  hvac: sample([
    ["Central AC install, 3 ton", 1, "ea", 6500, "Matched coil, new pad and disconnect"],
    ["Smart thermostat install", 1, "ea", 325],
    ["New duct run", 2, "ea", 425],
    ["Comfort maintenance plan", 12, "month", 19, "Two tune-ups a year"],
  ], SAMPLE_CLIENT),
  electrical: sample([
    ["Panel upgrade, 200 amp", 1, "ea", 2850, "New panel, breakers and grounding"],
    ["Whole-home surge protector", 1, "ea", 395],
    ["EV charger install, Level 2", 1, "ea", 1150, "On its own 60-amp circuit"],
    ["Electrical permit", 1, "ea", 150],
  ], SAMPLE_CLIENT),
  cleaning: sample([
    ["Deep clean", 1, "visit", 325, "First visit, top to bottom"],
    ["Bi-weekly clean", 2, "visit", 145, "Kitchen, bathrooms, dusting and floors"],
    ["Inside oven", 1, "ea", 45],
    ["Inside fridge", 1, "ea", 40],
  ], SAMPLE_CLIENT),
  pool_service: sample([
    ["Pool opening", 1, "visit", 325, "Cover off, equipment started, water balanced"],
    ["Weekly pool service plan", 3, "month", 165, "Chemicals included"],
    ["Filter cleaning", 1, "ea", 125],
    ["Salt cell cleaning", 1, "ea", 95],
  ], SAMPLE_CLIENT),
  pest_control: sample([
    ["Initial treatment", 1, "visit", 199, "Inside and out"],
    ["Quarterly pest plan", 12, "month", 45, "A visit every three months"],
    ["Termite inspection", 1, "visit", 95],
    ["Rodent bait station", 4, "ea", 45],
  ], SAMPLE_CLIENT),
  handyman: sample([
    ["TV wall mount", 1, "ea", 149, "Wires hidden in a paintable cover"],
    ["Drywall patch, up to 1 ft", 2, "ea", 150],
    ["Interior door install", 1, "ea", 275],
    ["Labor", 2, "hr", 85, "The rest of your list"],
    ["Materials at cost", 1, "lump sum", 120],
  ], SAMPLE_CLIENT),
  landscaping: sample([
    ["Landscape design plan", 1, "ea", 750],
    ["Bed edging", 120, "ft", 8],
    ["Shrub, 3 gal, planted", 12, "ea", 65],
    ["Perennial, 1 gal, planted", 24, "ea", 22],
    ["Mulch, installed", 6, "cu yd", 95, "Shredded hardwood, 3 inches deep"],
    ["Paver patio", 240, "sq ft", 22, "Base, pavers and polymeric sand"],
  ], SAMPLE_CLIENT),
};

/** The sample that looks like the business's own work. */
export const sampleDocument = (trade: string | null | undefined) => (trade && TRADE_SAMPLES[trade]) || SAMPLE_GENERAL_DOCUMENT;
