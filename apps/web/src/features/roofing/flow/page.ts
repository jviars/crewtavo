/**
 * The words on a roofing project's page (RoofingProjectPage; Trade-Roofing-Estimate and
 * Trade-Roofing-Visit on the design canvas), as plain functions the page and the tests share: the
 * roof as measured for the side column (its facts and its edges), the line under each step on the
 * track and in "The project", and the one sentence the band says where the project stands. Also the
 * line by a new roof estimate's Start (Trade-Roofing-New: paving/NewTakeoffDialog.tsx).
 *
 * Every figure comes from the project: nothing here is a sample. A step with nothing to say yet says
 * what it will be.
 */
import { edgeLengths, type RoofEdge } from "@crewtavo/core/geo";
import { toCents } from "@crewtavo/core/money";
import { isReportRoof, ROOF_EDGE_COLORS, savedRoofingQuantities, STEEP_RISE } from "@crewtavo/core/roofing";
import { formatMoney, formatMoneyCents, formatNumber } from "@/lib/format";
import { sectionsOf, type TakeoffRow } from "../../paving/data";
import { layersOf, roofServiceKind } from "../data";
import { baseFormula, baseName } from "../estimate/rows";

// ---------------------------------------------------------------------------------------------
// The roof as measured
// ---------------------------------------------------------------------------------------------

/** "6/12", "6/12 and 10/12", or "flat": every pitch on the roof. */
export function pitchWords(takeoff: Pick<TakeoffRow, "roof_pitch" | "sections">): string | null {
  const pitches = [...new Set(sectionsOf(takeoff as TakeoffRow).filter((s) => s.kind === "Area").map((s) => s.pitch || takeoff.roof_pitch || "").filter(Boolean))];
  if (!pitches.length) return takeoff.roof_pitch ? (takeoff.roof_pitch === "0/12" ? "flat" : takeoff.roof_pitch) : null;
  const words = pitches.map((p) => (p === "0/12" ? "flat" : p));
  return words.length < 3 ? words.join(" and ") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

export interface RoofMeasure {
  /** The roof's surface, in square feet; null before it has a pitch. */
  sqft: number | null;
  /** Squares of roof (no waste), and to order (with it). */
  squares: number | null;
  withWaste: number | null;
  wastePct: number;
  pitch: string | null;
  /** Squares at STEEP_RISE/12 and up. */
  steep: number;
  edges: Record<RoofEdge, number>;
  /** Typed in from a report (EagleView, Hover), not drawn on the map. */
  report: boolean;
}

export function roofMeasure(takeoff: TakeoffRow): RoofMeasure {
  const sections = sectionsOf(takeoff);
  const values = savedRoofingQuantities(sections, takeoff.roof_pitch, Number(takeoff.waste_pct));
  const pitched = takeoff.roofing_squares != null && values.roof_squares != null;
  return {
    sqft: pitched ? (values.roof_sqft ?? null) : null,
    squares: pitched ? values.roof_squares : null,
    withWaste: pitched ? (values.squares ?? null) : null,
    wastePct: Number(takeoff.waste_pct),
    pitch: pitchWords(takeoff),
    steep: values.steep_squares ?? 0,
    edges: edgeLengths({ sections }),
    report: isReportRoof(takeoff),
  };
}

/** The edges under the roof's picture, each in its color from the map: ridge and hips together, as a roofer counts them. */
export function edgeLegend(edges: Record<RoofEdge, number>): Array<{ key: string; label: string; feet: number; color: string }> {
  const out = [
    { key: "ridge", label: "Ridge and hips", feet: edges.ridge + edges.hip, color: ROOF_EDGE_COLORS.ridge },
    { key: "valley", label: "Valleys", feet: edges.valley, color: ROOF_EDGE_COLORS.valley },
    { key: "eave", label: "Eaves", feet: edges.eave, color: ROOF_EDGE_COLORS.eave },
    { key: "rake", label: "Rakes", feet: edges.rake, color: ROOF_EDGE_COLORS.rake },
  ];
  return out.filter((e) => e.feet > 0);
}

/** How many layers of old roof the estimate tears off (its tear-off line's), or null without one. */
export function tearOffLayers(lines: ReadonlyArray<{ name: string; formula: string | null }>): number | null {
  const tear = lines.find((l) => l.formula && roofServiceKind(baseFormula(l.formula), baseName(l.name)) === "tearoff");
  return tear ? layersOf(tear.formula) : null;
}

/** The side column's facts about the roof, in the order a roofer reads them. Rows with nothing to say are left out. */
export function roofFacts(m: RoofMeasure, layers: number | null): Array<{ label: string; value: string }> {
  const ft = (n: number) => `${formatNumber(n)} ft`;
  const rows: Array<{ label: string; value: string } | null> = [
    m.sqft != null ? { label: "Roof", value: `${formatNumber(m.sqft)} sq ft` } : null,
    m.squares != null ? { label: "Squares", value: m.withWaste != null ? `${formatNumber(m.squares, 1)} · ${formatNumber(m.withWaste, 1)} with waste` : formatNumber(m.squares, 1) } : null,
    m.pitch ? { label: "Pitch", value: m.pitch } : null,
    m.steep > 0 ? { label: `Steep (${STEEP_RISE}/12 and up)`, value: `${formatNumber(m.steep, 1)} sq` } : null,
    layers ? { label: "Layers to tear off", value: String(layers) } : null,
    m.edges.ridge + m.edges.hip > 0 ? { label: "Ridge and hips", value: ft(m.edges.ridge + m.edges.hip) } : null,
    m.edges.valley > 0 ? { label: "Valleys", value: ft(m.edges.valley) } : null,
    m.edges.eave + m.edges.rake > 0 ? { label: "Eaves and rakes", value: ft(m.edges.eave + m.edges.rake) } : null,
  ];
  return rows.filter((r): r is { label: string; value: string } => r !== null);
}

/** The measure step's line: "2,640 sq ft, 8/12 and 10/12, from the roof report". */
export function measuredLine(m: RoofMeasure): string {
  const size = m.sqft != null ? `${formatNumber(m.sqft)} sq ft` : m.squares != null ? `${formatNumber(m.squares, 1)} squares` : "Measured, no pitch yet";
  const pitch = m.pitch ? (m.pitch === "flat" ? "flat" : m.pitch) : null;
  return [size, pitch, m.report ? "from a roof report" : "drawn on the aerial"].filter(Boolean).join(", ");
}

// ---------------------------------------------------------------------------------------------
// The estimate in a line
// ---------------------------------------------------------------------------------------------

const COUNT_WORDS = ["", "One", "Two", "Three"];
/** "Three", "Two": how many options, as the band says it. */
export const countWord = (n: number) => COUNT_WORDS[n] ?? String(n);

/** "3 options, $23,673 to $44,737", "12 lines, $18,304", or null with nothing on it. */
export function estimateLine(prices: ReadonlyArray<{ total: number }>, optionCount: number, lineCount: number, subtotal: number): string | null {
  if (optionCount) {
    if (!prices.length) return `${optionCount} options, not priced yet`;
    const totals = prices.map((p) => p.total).sort((a, b) => toCents(a) - toCents(b));
    const low = totals[0]!;
    const high = totals.at(-1)!;
    return `${optionCount} options, ${toCents(low) === toCents(high) ? formatMoney(low) : `${formatMoney(low)} to ${formatMoney(high)}`}`;
  }
  if (!lineCount) return null;
  return `${lineCount} ${lineCount === 1 ? "line" : "lines"}, ${formatMoney(subtotal)}`;
}

// ---------------------------------------------------------------------------------------------
// Where it stands, in one sentence
// ---------------------------------------------------------------------------------------------

/** What the band reads: everything it needs, worked out by the page. */
export interface BandFacts {
  step: string;
  /** rangeState: unsent, waiting, accepted, exact, signed or closed. */
  state: string;
  /** The homeowner's first name, or "the homeowner". */
  who: string;
  /** Whoever goes out, by first name. */
  rep: string | null;
  measured: boolean;
  /** Squares on the roof, once measured. */
  squares: number | null;
  onSite: { reason: string | null } | null;
  /** Lines on the estimate. */
  priced: boolean;
  /** Being priced from its packages right now. */
  pricing: boolean;
  optionCount: number;
  /** The range as it would go out now, and the one sent. */
  rangeNow: { low: number; high: number } | null;
  rangeSent: { low: number; high: number } | null;
  /** The estimate changed since the range went out. */
  outdated: boolean;
  /** Day words (dayText): when it was sent, said yes to, priced, signed. */
  sentOn: string | null;
  yesOn: string | null;
  /** The option they're leaning toward or chose, with its own range. */
  chosen: { name: string; range: { low: number; high: number } | null } | null;
  /** When the visit is ("Tue, Dec 15, 9:00 AM"), once booked. */
  visitAt: string | null;
  pricedOnSite: { on: string; total: number } | null;
  exactSentOn: string | null;
  total: number;
  signedOn: string | null;
  job: { number: number | null; scheduled: boolean } | null;
  /** The invoice step's words (invoiceStatus). */
  invoiceText: string | null;
  /** The job's invoices (for the people who see them), for the band's line about them. */
  invoices?: BandInvoice[];
}

export interface BandInvoice { number: number | null; kind: string; status: string; total: number; balance_due: number }

/**
 * The invoice step's line under the band: a draft to send first, else what's still to pay, else
 * what to bill. "Invoice #1, the deposit for $6,000.00, is a draft: send it to Greg."
 */
export function invoicesLine(invoices: BandInvoice[], who: string): string {
  const live = invoices.filter((i) => i.status !== "void");
  const draft = live.find((i) => i.status === "draft");
  if (draft) {
    const what = draft.kind === "deposit" ? ", the deposit" : draft.kind === "progress" ? ", a progress bill" : "";
    return `Invoice #${draft.number ?? ""}${what} for ${formatMoneyCents(Number(draft.total))}, is a draft: send it to ${who}.`;
  }
  if (!live.length) return "Bill the deposit now, and the rest once the roof is on.";
  const due = live.reduce((sum, i) => sum + Number(i.balance_due), 0);
  const billed = live.reduce((sum, i) => sum + Number(i.total), 0);
  return due > 0
    ? `${formatMoneyCents(billed)} billed on ${live.length === 1 ? "one invoice" : `${live.length} invoices`}; ${formatMoneyCents(due)} still to pay.`
    : `${formatMoneyCents(billed)} billed and paid. Bill the rest once the roof is on.`;
}

const range = (r: { low: number; high: number }) => `${formatMoney(r.low)} to ${formatMoney(r.high)}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The band's sentence and the quieter line under it. */
export function bandWords(f: BandFacts): { title: string; sub: string | null } {
  const who = f.who;
  const Who = cap(who);
  const rep = f.rep;
  if (f.state === "closed") return { title: "This estimate is closed.", sub: "Reopen it from the quote to pick it up again." };
  switch (f.step) {
    case "takeoff":
      if (f.onSite) {
        return {
          title: rep ? `${rep} measures this roof on site.` : "This roof gets measured on site.",
          sub: `${f.onSite.reason ? `Not from the air: ${f.onSite.reason.replace(/[.!?]+$/, "")}. ` : ""}Once it's measured, draw it on the map or type in the numbers, and the estimate prices from it.`,
        };
      }
      return {
        title: "Nothing measured yet. Measure the roof to price it.",
        sub: "Draw it on the aerial, or type it in from a roof report; the estimate prices from its squares, pitch and edges.",
      };
    case "estimate":
      if (f.pricing) return { title: "Pricing the roof from its package…", sub: null };
      return {
        title: f.squares != null ? `The roof is measured: ${formatNumber(f.squares, 1)} squares. Pick what to price it as.` : "The roof is measured. Pick what to price it as.",
        sub: "One package, or two or three side by side as options; their lines go on from the measurements.",
      };
    case "range":
      if (f.state === "waiting" && f.rangeSent) {
        return f.outdated && f.rangeNow
          ? { title: `The estimate changed since ${who} got the range.`, sub: `${f.sentOn ? `Sent ${f.sentOn} at ${range(f.rangeSent)}. ` : ""}Send it again and ${who} sees ${range(f.rangeNow)}.` }
          : { title: `${Who} has the range: ${range(f.rangeSent)}.`, sub: `${f.sentOn ? `Sent ${f.sentOn}. ` : ""}When ${who} says yes, you book the visit for the exact price.` };
      }
      if (!f.rangeNow) return { title: `Price the estimate, then send ${who} the range.`, sub: null };
      return f.optionCount >= 2
        ? {
            title: `${countWord(f.optionCount)} options priced from the roof. Send ${who} the range.`,
            sub: `${Who} sees ${range(f.rangeNow)} across the ${countWord(f.optionCount).toLowerCase()}, with each option's own range, and says yes to a visit for the exact price.`,
          }
        : { title: `Priced from the roof. Send ${who} the range.`, sub: `${Who} sees ${range(f.rangeNow)} and says yes to a visit for the exact price.` };
    case "visit": {
      if (f.pricedOnSite) return { title: `${rep ?? "Your salesperson"} set the price on site: ${formatMoney(f.pricedOnSite.total)}. Sign it with ${who}.`, sub: `Priced ${f.pricedOnSite.on}. Open the visit on the iPad to sign together, or send it to sign online.` };
      if (f.state === "exact") return { title: `${Who} has the exact price to sign online: ${formatMoney(f.total)}.`, sub: `${f.exactSentOn ? `Sent ${f.exactSentOn}. ` : ""}${Who} can sign from the link, or ${rep ?? "whoever goes out"} signs with ${who} on the iPad.` };
      const yes = f.chosen?.range ? `${Who} said yes to ${range(f.chosen.range)}` : f.rangeSent ? `${Who} said yes to ${range(f.rangeSent)}` : `${Who} said yes`;
      if (f.visitAt) {
        return {
          title: `${yes}. ${rep ? `${rep} sees ${who}` : "The visit is"} ${f.visitAt}.`,
          sub: `Open the visit on the iPad there: the estimate opens ${f.chosen ? `at ${f.chosen.name}` : "as it is"}, ready to change on the roof and sign.`,
        };
      }
      return { title: `${yes}. Book the visit.`, sub: `Pick a time${rep ? ` for ${rep}` : ""}; it goes on the schedule, and ${who} is told when.` };
    }
    case "schedule":
      if (f.job) return { title: `Job #${f.job.number ?? ""} is made. Put it on a crew's day.`, sub: "The crew app shows them the scope, checklist and photos." };
      return { title: `${Who} signed for ${formatMoney(f.total)}${f.signedOn ? ` ${f.signedOn}` : ""}. Make it the crew's job.`, sub: "Every line comes along; then put it on the schedule." };
    case "invoice":
      return { title: f.job ? `Job #${f.job.number ?? ""}: bill ${who}.` : `Bill ${who}.`, sub: f.invoices ? invoicesLine(f.invoices, who) : f.invoiceText };
    case "done":
      return { title: "Done: signed, built and paid.", sub: `${Who} signed for ${formatMoney(f.total)}${f.signedOn ? ` ${f.signedOn}` : ""}.` };
    default:
      return { title: "", sub: null };
  }
}

// ---------------------------------------------------------------------------------------------
// The track's notes
// ---------------------------------------------------------------------------------------------

export interface TrackFacts {
  step: string;
  who: string;
  /** "Dec 2 · 29.6 sq" once measured. */
  measuredOn: string | null;
  squares: number | null;
  onSite: boolean;
  optionCount: number;
  lineCount: number;
  sentOn: string | null;
  yesOn: string | null;
  visitAt: string | null;
  signedOn: string | null;
  job: { number: number | null; scheduled: boolean } | null;
  invoiceText: string | null;
}

/** The note under each step on the track: once done, when and what it came to; the one it's at, how far; later, what it will be. */
export function trackNotes(f: TrackFacts): Record<string, string> {
  const order = ["takeoff", "estimate", "range", "visit", "schedule", "invoice"];
  const at = f.step === "done" ? order.length : order.indexOf(f.step);
  const state = (id: string) => (order.indexOf(id) < at ? "done" : order.indexOf(id) === at ? "now" : "later");
  const Who = cap(f.who);
  const sq = f.squares != null ? `${formatNumber(f.squares, 1)} sq` : null;
  const priced = f.optionCount ? `${f.optionCount} options` : f.lineCount ? `${f.lineCount} ${f.lineCount === 1 ? "line" : "lines"}` : null;
  const notes: Record<string, string> = {};
  notes.takeoff = state("takeoff") === "later" ? "The roof's squares and pitch" : [f.measuredOn, sq].filter(Boolean).join(" · ") || (f.onSite ? "On site" : "Not measured yet");
  notes.estimate = state("estimate") === "done" ? (priced ?? "Priced") : state("estimate") === "now" ? "Pick a package" : "From a roof package";
  notes.range =
    state("range") === "later"
      ? `${Who} says yes to a range`
      : f.yesOn
        ? `Yes on ${f.yesOn}`
        : f.sentOn
          ? `Sent ${f.sentOn}`
          : state("range") === "now"
            ? (priced ? `${priced}, not sent` : "Not sent yet")
            : "Skipped";
  notes.visit = state("visit") === "done" ? (f.signedOn ? `Signed ${f.signedOn}` : "Signed") : f.visitAt ? f.visitAt : state("visit") === "now" ? "Not booked yet" : "The exact price, on the roof";
  notes.schedule = state("schedule") === "later" ? "A crew and a day" : f.job ? `Job #${f.job.number ?? ""}${f.job.scheduled ? "" : ", not scheduled"}` : "Make the job";
  notes.invoice = state("invoice") === "later" ? "Deposit and the rest" : (f.invoiceText ?? "Paid");
  return notes;
}

// ---------------------------------------------------------------------------------------------
// A new roof estimate
// ---------------------------------------------------------------------------------------------

/** How a new roof estimate gets measured (paving/NewTakeoffDialog.tsx's "Measure it"). */
export type MeasureWay = "report" | "aerial" | "onsite";

/**
 * The line by a new roof estimate's Start: what the homeowner will see from the packages picked.
 * "3 options: Dana sees each one's range, from the cheapest to the priciest".
 */
export function offerLine(chosen: ReadonlyArray<{ name: string }>, homeowner: string | null, way: MeasureWay): string {
  const who = homeowner?.trim().split(/\s+/)[0] || "the homeowner";
  if (chosen.length >= 2) return `${chosen.length} options: ${who} sees each one's range, from the cheapest to the priciest`;
  if (chosen.length === 1) return `${chosen[0]!.name}: ${who} sees one range, then says yes to a visit`;
  return way === "aerial" ? "No package yet: you'll price this roof by hand once it's drawn" : "No package yet: you'll price this roof by hand";
}
