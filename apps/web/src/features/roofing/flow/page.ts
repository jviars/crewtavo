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
import { andList } from "@crewtavo/core/andList";
import { edgeLengths, type RoofEdge } from "@crewtavo/core/geo";
import { toCents } from "@crewtavo/core/money";
import { isReportRoof, ROOF_EDGE_COLORS, savedRoofingQuantities, STEEP_RISE } from "@crewtavo/core/roofing";
import { formatMoney, formatMoneyCents, formatNumber } from "@/lib/format";
import { sectionsOf, type TakeoffRow } from "../../paving/data";
import { layersOf, roofServiceKind } from "../data";
import { baseFormula, baseName } from "../estimate/rows";
import { t } from "@/lib/i18n";
import { localizedOnSiteReason } from "./onSiteReason";

// ---------------------------------------------------------------------------------------------
// The roof as measured
// ---------------------------------------------------------------------------------------------

const roofPitches = (takeoff: Pick<TakeoffRow, "roof_pitch" | "sections">) => [...new Set(sectionsOf(takeoff as TakeoffRow).filter((s) => s.kind === "Area").map((s) => s.pitch || takeoff.roof_pitch || "").filter(Boolean))];

/** "6/12", "6/12 and 10/12", or "flat": every pitch on the roof. */
export function pitchWords(takeoff: Pick<TakeoffRow, "roof_pitch" | "sections">): string | null {
  const flat = () => t("flat", { context: "roof-in-sentence" });
  const pitches = roofPitches(takeoff);
  if (!pitches.length) return takeoff.roof_pitch ? (takeoff.roof_pitch === "0/12" ? flat() : takeoff.roof_pitch) : null;
  return andList(pitches.map((p) => (p === "0/12" ? flat() : p)), t);
}

/** Whether the roof's only pitch is flat, by its saved English pitch rather than the word it's shown in. */
export function pitchIsFlat(takeoff: Pick<TakeoffRow, "roof_pitch" | "sections">): boolean {
  const pitches = roofPitches(takeoff);
  return pitches.length ? pitches.length === 1 && pitches[0] === "0/12" : takeoff.roof_pitch === "0/12";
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
    { key: "ridge", label: t("Ridge and hips"), feet: edges.ridge + edges.hip, color: ROOF_EDGE_COLORS.ridge },
    { key: "valley", label: t("Valleys"), feet: edges.valley, color: ROOF_EDGE_COLORS.valley },
    { key: "eave", label: t("Eaves"), feet: edges.eave, color: ROOF_EDGE_COLORS.eave },
    { key: "rake", label: t("Rakes"), feet: edges.rake, color: ROOF_EDGE_COLORS.rake },
  ];
  return out.filter((e) => e.feet > 0);
}

/** How many layers of old roof the estimate tears off (its tear-off line's), or null without one. */
export function tearOffLayers(lines: ReadonlyArray<{ name: string; formula: string | null; preset_key?: string | null }>): number | null {
  const tear = lines.find((l) => l.formula && roofServiceKind(baseFormula(l.formula), baseName(l.name), l.preset_key) === "tearoff");
  return tear ? layersOf(tear.formula) : null;
}

/** The side column's facts about the roof, in the order a roofer reads them. Rows with nothing to say are left out. */
export function roofFacts(m: RoofMeasure, layers: number | null): Array<{ label: string; value: string }> {
  const ft = (n: number) => t("{amount} ft", { amount: formatNumber(n) });
  const rows: Array<{ label: string; value: string } | null> = [
    m.sqft != null ? { label: t("Roof"), value: t("{amount} sq ft", { amount: formatNumber(m.sqft) }) } : null,
    m.squares != null
      ? { label: t("Squares"), value: m.withWaste != null ? t("{squares} · {withWaste} with waste", { squares: formatNumber(m.squares, 1), withWaste: formatNumber(m.withWaste, 1) }) : formatNumber(m.squares, 1) }
      : null,
    m.pitch ? { label: t("Pitch"), value: m.pitch } : null,
    m.steep > 0 ? { label: t("Steep ({rise}/12 and up)", { rise: STEEP_RISE }), value: t("{amount} sq", { amount: formatNumber(m.steep, 1) }) } : null,
    layers ? { label: t("Layers to tear off"), value: String(layers) } : null,
    m.edges.ridge + m.edges.hip > 0 ? { label: t("Ridge and hips"), value: ft(m.edges.ridge + m.edges.hip) } : null,
    m.edges.valley > 0 ? { label: t("Valleys"), value: ft(m.edges.valley) } : null,
    m.edges.eave + m.edges.rake > 0 ? { label: t("Eaves and rakes"), value: ft(m.edges.eave + m.edges.rake) } : null,
  ];
  return rows.filter((r): r is { label: string; value: string } => r !== null);
}

/** The measure step's line: "2,640 sq ft, 8/12 and 10/12, from the roof report". */
export function measuredLine(m: RoofMeasure): string {
  const size = m.sqft != null ? t("{amount} sq ft", { amount: formatNumber(m.sqft) }) : m.squares != null ? t("{amount} squares", { amount: formatNumber(m.squares, 1) }) : t("Measured, no pitch yet");
  const pitch = m.pitch;
  const source = m.report ? t("from a roof report") : t("drawn on the aerial");
  return [size, pitch, source].filter(Boolean).join(", ");
}

// ---------------------------------------------------------------------------------------------
// The estimate in a line
// ---------------------------------------------------------------------------------------------

/** "Three", "Two": how many options, as the band says it. */
export const countWord = (n: number) => (n === 1 ? t("One", { context: "option count" }) : n === 2 ? t("Two", { context: "option count" }) : n === 3 ? t("Three", { context: "option count" }) : String(n));

/** "3 options, $23,673 to $44,737", "12 lines, $18,304", or null with nothing on it. */
export function estimateLine(prices: ReadonlyArray<{ total: number }>, optionCount: number, lineCount: number, subtotal: number): string | null {
  if (optionCount) {
    if (!prices.length) return t.plural(optionCount, { one: "{count} options, not priced yet", other: "{count} options, not priced yet" }, { count: optionCount });
    const totals = prices.map((p) => p.total).sort((a, b) => toCents(a) - toCents(b));
    const low = totals[0]!;
    const high = totals.at(-1)!;
    const price = toCents(low) === toCents(high) ? formatMoney(low) : t("{low} to {high}", { low: formatMoney(low), high: formatMoney(high) });
    return t.plural(optionCount, { one: "{count} options, {price}", other: "{count} options, {price}" }, { count: optionCount, price });
  }
  if (!lineCount) return null;
  return t.plural(lineCount, { one: "{count} line, {subtotal}", other: "{count} lines, {subtotal}" }, { count: lineCount, subtotal: formatMoney(subtotal) });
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
    const number = draft.number ?? "";
    const total = formatMoneyCents(Number(draft.total));
    if (draft.kind === "deposit") return t("Invoice #{number}, the deposit for {total}, is a draft: send it to {who}.", { number, total, who });
    if (draft.kind === "progress") return t("Invoice #{number}, a progress bill for {total}, is a draft: send it to {who}.", { number, total, who });
    return t("Invoice #{number} for {total}, is a draft: send it to {who}.", { number, total, who });
  }
  if (!live.length) return t("Bill the deposit now, and the rest once the roof is on.");
  const due = live.reduce((sum, i) => sum + Number(i.balance_due), 0);
  const billed = live.reduce((sum, i) => sum + Number(i.total), 0);
  if (due > 0) {
    return t("{billed} billed on {invoices}; {due} still to pay.", {
      billed: formatMoneyCents(billed),
      invoices: t.plural(live.length, { one: "one invoice", other: "{count} invoices" }, { count: live.length }),
      due: formatMoneyCents(due),
    });
  }
  return t("{billed} billed and paid. Bill the rest once the roof is on.", { billed: formatMoneyCents(billed) });
}

const range = (r: { low: number; high: number }) => t("{low} to {high}", { low: formatMoney(r.low), high: formatMoney(r.high) });
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The band's sentence and the quieter line under it. */
export function bandWords(f: BandFacts): { title: string; sub: string | null } {
  const who = f.who;
  const Who = cap(who);
  const rep = f.rep;
  if (f.state === "closed") return { title: t("This estimate is closed."), sub: t("Reopen it from the quote to pick it up again.") };
  switch (f.step) {
    case "takeoff":
      if (f.onSite) {
        const reason = f.onSite.reason ? localizedOnSiteReason(f.onSite.reason) : null;
        return {
          title: rep ? t("{rep} measures this roof on site.", { rep }) : t("This roof gets measured on site."),
          sub: reason
            ? t("Not from the air: {reason}. Once it's measured, draw it on the map or type in the numbers, and the estimate prices from it.", { reason })
            : t("Once it's measured, draw it on the map or type in the numbers, and the estimate prices from it."),
        };
      }
      return {
        title: t("Nothing measured yet. Measure the roof to price it."),
        sub: t("Draw it on the aerial, or type it in from a roof report; the estimate prices from its squares, pitch and edges."),
      };
    case "estimate":
      if (f.pricing) return { title: t("Pricing the roof from its package…"), sub: null };
      return {
        title: f.squares != null ? t("The roof is measured: {squares} squares. Pick what to price it as.", { squares: formatNumber(f.squares, 1) }) : t("The roof is measured. Pick what to price it as."),
        sub: t("One package, or two or three side by side as options; their lines go on from the measurements."),
      };
    case "range":
      if (f.state === "waiting" && f.rangeSent) {
        if (f.outdated && f.rangeNow) {
          return {
            title: t("The estimate changed since {who} got the range.", { who }),
            sub: f.sentOn
              ? t("Sent {date} at {sentRange}. Send it again and {who} sees {rangeNow}.", { date: f.sentOn, sentRange: range(f.rangeSent), who, rangeNow: range(f.rangeNow) })
              : t("Send it again and {who} sees {rangeNow}.", { who, rangeNow: range(f.rangeNow) }),
          };
        }
        return {
          title: t("{who} has the range: {range}.", { who: Who, range: range(f.rangeSent) }),
          sub: f.sentOn
            ? t("Sent {date}. When {who} says yes, you book the visit for the exact price.", { date: f.sentOn, who })
            : t("When {who} says yes, you book the visit for the exact price.", { who }),
        };
      }
      if (!f.rangeNow) return { title: t("Price the estimate, then send {who} the range.", { who }), sub: null };
      return f.optionCount >= 2
        ? {
            title: t("{count} options priced from the roof. Send {who} the range.", { count: countWord(f.optionCount), who }),
            sub: t("{who} sees {range} across the {count}, with each option's own range, and says yes to a visit for the exact price.", {
              who: Who,
              range: range(f.rangeNow),
              count: countWord(f.optionCount).toLowerCase(),
            }),
          }
        : {
            title: t("Priced from the roof. Send {who} the range.", { who }),
            sub: t("{who} sees {range} and says yes to a visit for the exact price.", { who: Who, range: range(f.rangeNow) }),
          };
    case "visit": {
      if (f.pricedOnSite) {
        return {
          title: t("{rep} set the price on site: {total}. Sign it with {who}.", { rep: rep ?? t("Your salesperson"), total: formatMoney(f.pricedOnSite.total), who }),
          sub: t("Priced {date}. Open the visit on the iPad to sign together, or send it to sign online.", { date: f.pricedOnSite.on }),
        };
      }
      if (f.state === "exact") {
        const signer = rep ?? t("whoever goes out");
        return {
          title: t("{who} has the exact price to sign online: {total}.", { who: Who, total: formatMoney(f.total) }),
          sub: f.exactSentOn
            ? t("Sent {date}. {who} can sign from the link, or {rep} signs with {homeowner} on the iPad.", { date: f.exactSentOn, who: Who, rep: signer, homeowner: who })
            : t("{who} can sign from the link, or {rep} signs with {homeowner} on the iPad.", { who: Who, rep: signer, homeowner: who }),
        };
      }
      const yes = f.chosen?.range
        ? t("{who} said yes to {range}", { who: Who, range: range(f.chosen.range) })
        : f.rangeSent
          ? t("{who} said yes to {range}", { who: Who, range: range(f.rangeSent) })
          : t("{who} said yes", { who: Who });
      if (f.visitAt) {
        return {
          title: rep ? t("{yes}. {rep} sees {who} {when}.", { yes, rep, who, when: f.visitAt }) : t("{yes}. The visit is {when}.", { yes, when: f.visitAt }),
          sub: f.chosen
            ? t("Open the visit on the iPad there: the estimate opens at {name}, ready to change on the roof and sign.", { name: f.chosen.name })
            : t("Open the visit on the iPad there: the estimate opens as it is, ready to change on the roof and sign."),
        };
      }
      return {
        title: t("{yes}. Book the visit.", { yes }),
        sub: rep ? t("Pick a time for {rep}; it goes on the schedule, and {who} is told when.", { rep, who }) : t("Pick a time; it goes on the schedule, and {who} is told when.", { who }),
      };
    }
    case "schedule":
      if (f.job) return { title: t("Job #{number} is made. Put it on a crew's day.", { number: f.job.number ?? "" }), sub: t("The crew app shows them the scope, checklist and photos.") };
      return {
        title: f.signedOn
          ? t("{who} signed for {total} {date}. Make it the crew's job.", { who: Who, total: formatMoney(f.total), date: f.signedOn })
          : t("{who} signed for {total}. Make it the crew's job.", { who: Who, total: formatMoney(f.total) }),
        sub: t("Every line comes along; then put it on the schedule."),
      };
    case "invoice":
      return {
        title: f.job ? t("Job #{number}: bill {who}.", { number: f.job.number ?? "", who }) : t("Bill {who}.", { who }),
        sub: f.invoices ? invoicesLine(f.invoices, who) : f.invoiceText,
      };
    case "done":
      return {
        title: t("Done: signed, built and paid."),
        sub: f.signedOn ? t("{who} signed for {total} {date}.", { who: Who, total: formatMoney(f.total), date: f.signedOn }) : t("{who} signed for {total}.", { who: Who, total: formatMoney(f.total) }),
      };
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
  const sq = f.squares != null ? t("{amount} sq", { amount: formatNumber(f.squares, 1) }) : null;
  const priced = f.optionCount
    ? t.plural(f.optionCount, { one: "{count} options", other: "{count} options" }, { count: f.optionCount })
    : f.lineCount
      ? t.plural(f.lineCount, { one: "{count} line", other: "{count} lines" }, { count: f.lineCount, context: "estimate" })
      : null;
  const notes: Record<string, string> = {};
  notes.takeoff = state("takeoff") === "later" ? t("The roof's squares and pitch") : [f.measuredOn, sq].filter(Boolean).join(" · ") || (f.onSite ? t("On site") : t("Not measured yet"));
  notes.estimate = state("estimate") === "done" ? (priced ?? t("Priced")) : state("estimate") === "now" ? t("Pick a package") : t("From a roof package");
  notes.range =
    state("range") === "later"
      ? t("{who} says yes to a range", { who: Who })
      : f.yesOn
        ? t("Yes on {date}", { date: f.yesOn })
        : f.sentOn
          ? t("Sent {date}", { date: f.sentOn })
          : state("range") === "now"
            ? (priced ? t("{priced}, not sent", { priced }) : t("Not sent yet"))
            : t("Skipped");
  notes.visit = state("visit") === "done" ? (f.signedOn ? t("Signed {date}", { date: f.signedOn }) : t("Signed")) : f.visitAt ? f.visitAt : state("visit") === "now" ? t("Not booked yet") : t("The exact price, on the roof");
  notes.schedule =
    state("schedule") === "later"
      ? t("A crew and a day")
      : f.job
        ? f.job.scheduled
          ? t("Job #{number}", { number: f.job.number ?? "" })
          : t("Job #{number}, not scheduled", { number: f.job.number ?? "" })
        : t("Make the job");
  notes.invoice = state("invoice") === "later" ? t("Deposit and the rest") : (f.invoiceText ?? t("Paid"));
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
  const who = homeowner?.trim().split(/\s+/)[0] || t("the homeowner");
  if (chosen.length >= 2) return t("{count} options: {who} sees each one's range, from the cheapest to the priciest", { count: chosen.length, who });
  if (chosen.length === 1) return t("{name}: {who} sees one range, then says yes to a visit", { name: chosen[0]!.name, who });
  return way === "aerial" ? t("No package yet: you'll price this roof by hand once it's drawn") : t("No package yet: you'll price this roof by hand");
}
