/**
 * The paving list and project pages' own helpers (Trade-Paving-* boards): the money over the list
 * (strip.ts), the lot drawn from a takeoff's shapes (sketch.ts), the words a takeoff reads as
 * (words.ts) and the days a signed job could go down (schedule.ts).
 */
import type { Section } from "@crewtavo/core/geo";
import { describe, expect, it } from "vitest";
import { crewFor, jobDays, milesBetween, nextWorkdays, pickDay, planDays, riskWord } from "../src/features/paving/schedule";
import { featuresOf, fitSketch, inside, pathOf, stallTicks } from "../src/features/paving/sketch";
import { leftToBill, moneyStrip, stillOwed, type StripRow } from "../src/features/paving/strip";
import { daysUntil, measuredLine, siteFacts, takeoffWords } from "../src/features/paving/words";

const line = { id: "l" };
const row = (status: string, total: number, extra: Partial<StripRow["quote"]> = {}): StripRow => ({ quote: { status, title: `${status} lot`, total, lines: [line], ...extra } });

describe("the money over the paving list", () => {
  const rows = [
    row("draft", 0, { lines: [] }),
    row("draft", 1000),
    row("sent", 2000),
    row("changes_requested", 500),
    row("approved", 3000),
    row("converted", 4000, { jobs: [{ status: "active" }] }),
    row("converted", 5000, { jobs: [{ status: "requires_invoicing", invoices: [{ status: "paid", total: 1000, balance_due: 0 }] }] }),
    row("converted", 6000, { jobs: [{ status: "completed", invoices: [{ status: "sent", total: 6000, balance_due: 2500 }] }] }),
  ];
  const cols = moneyStrip(rows, (r) => r.quote.total);
  const col = (key: string) => cols.find((c) => c.key === key)!;

  it("counts what's being priced and never sums it", () => {
    expect(col("priced")).toMatchObject({ amount: null, count: 1 });
  });
  it("sums what's out for signing, changes asked for included, and says how many", () => {
    expect(col("signing")).toMatchObject({ amount: 3500, count: 3 });
    expect(col("signing").note).toBe("3 projects · 1 with changes asked for");
  });
  it("sums what's signed and in work, naming the one to schedule", () => {
    expect(col("signed")).toMatchObject({ amount: 7000, count: 2 });
    expect(col("signed").note).toBe("2 projects · approved lot to schedule");
  });
  it("puts what's left to bill on a finished job, less what's billed, under To invoice", () => {
    expect(col("invoice")).toMatchObject({ amount: 4000, count: 1 });
  });
  it("adds waiting to be paid only when something is", () => {
    expect(col("unpaid")).toMatchObject({ amount: 2500, count: 1 });
    expect(moneyStrip(rows.slice(0, 5), (r) => r.quote.total).map((c) => c.key)).toEqual(["priced", "signing", "signed", "invoice"]);
  });
  it("leaves voided and draft invoices out of what's billed and owed", () => {
    const r = row("converted", 1000, { jobs: [{ status: "requires_invoicing", invoices: [{ status: "void", total: 1000, balance_due: 1000 }, { status: "draft", total: 300, balance_due: 300 }] }] });
    expect(leftToBill(r)).toBe(1000);
    expect(stillOwed(r)).toBe(0);
  });
});

/** A lot 100 ft by 50 ft with a stall row along its top and a crack: the shapes Measure saves. */
const FT = 1 / 364000;
const lot = {
  type: "FeatureCollection",
  features: [
    { type: "Feature", id: "lot", geometry: { type: "Polygon", coordinates: [[[0, 0], [100 * FT, 0], [100 * FT, 50 * FT], [0, 50 * FT], [0, 0]]] }, properties: { item: "asphalt" } },
    { type: "Feature", id: "row", geometry: { type: "LineString", coordinates: [[5 * FT, 45 * FT], [95 * FT, 45 * FT]] }, properties: { item: "stall_row" } },
    { type: "Feature", id: "crack", geometry: { type: "LineString", coordinates: [[10 * FT, 20 * FT], [60 * FT, 25 * FT]] }, properties: { item: "crack" } },
    { type: "Feature", id: "ada", geometry: { type: "Point", coordinates: [8 * FT, 40 * FT] }, properties: { item: "ada_stall" } },
  ],
};

describe("the lot drawn from a takeoff's shapes", () => {
  it("reads the shapes from a saved drawing, and nothing from anything else", () => {
    expect(featuresOf(lot)).toHaveLength(4);
    expect(featuresOf(null)).toEqual([]);
    expect(featuresOf({ type: "Feature" })).toEqual([]);
  });
  it("fits the lot inside the picture with the areas first", () => {
    const fit = fitSketch(featuresOf(lot), 320, 220)!;
    expect(fit.shapes[0]!.kind).toBe("area");
    for (const s of fit.shapes) {
      const pts = s.kind === "point" ? [s.at] : s.kind === "area" ? s.rings.flat() : s.points;
      for (const [x, y] of pts) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(320);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(220);
      }
    }
  });
  it("draws nothing when there's nothing to draw", () => {
    expect(fitSketch([], 320, 220)).toBeNull();
  });
  it("ticks a stall row off on the lot's side of the line, one tick per stall line", () => {
    const fit = fitSketch(featuresOf(lot), 320, 220)!;
    const area = fit.shapes.find((s) => s.kind === "area")!;
    const rowShape = fit.shapes.find((s) => s.kind === "line" && s.item === "stall_row")!;
    if (area.kind !== "area" || rowShape.kind !== "line") throw new Error("shapes");
    const ticks = stallTicks(rowShape.points, 90, fit.scale, [area.rings[0]!]);
    expect(ticks.length).toBeGreaterThan(5);
    for (const [, end] of ticks) expect(inside(end, area.rings[0]!)).toBe(true);
  });
  it("writes a path an SVG draws", () => {
    expect(pathOf([[0, 0], [10, 0], [10, 5]], true)).toBe("M0 0L10 0L10 5Z");
  });
});

const sections = [
  { item: "asphalt", kind: "Area", value: 26380, unit: "sq ft" },
  { item: "stall_row", kind: "Length", value: 210, unit: "ft" },
  { item: "stall_row", kind: "Length", value: 200, unit: "ft" },
  { item: "ada_stall", kind: "Count", value: 1, unit: "ea" },
  { item: "ada_stall", kind: "Count", value: 1, unit: "ea" },
  { item: "crack", kind: "Length", value: 126, unit: "ft" },
] as unknown as Section[];

describe("what a takeoff reads as", () => {
  it("says what was drawn in one line", () => {
    const words = takeoffWords(sections, 26380);
    expect(words).toContain("26,380 sq ft of asphalt");
    expect(words).toContain("126 ft of cracks");
    expect(words).toContain("2 stall rows");
    expect(words).toContain("2 ADA stalls");
  });
  it("lists the site's facts with the stalls a row holds", () => {
    const facts = siteFacts(sections);
    expect(facts[0]).toEqual({ label: "Asphalt", value: "26,380 sq ft" });
    expect(facts.find((f) => f.label === "Stall rows")?.value).toMatch(/^2 · \d+ stalls$/);
    expect(facts.find((f) => f.label === "Cracks")?.value).toBe("126 ft");
  });
  it("leads the list's row with the area and the stalls", () => {
    expect(measuredLine(sections, 26380).lead).toMatch(/^26,380 sq ft · \d+ stalls$/);
    expect(measuredLine([], 0).lead).toBe("Measured");
  });
  it("counts the days until a date, and past it", () => {
    expect(daysUntil("2026-12-20", "2026-12-12")).toBe(8);
    expect(daysUntil("2026-12-10", "2026-12-12")).toBe(-2);
  });
});

describe("the days a signed job could go down", () => {
  it("lists the next working days after today", () => {
    // Dec 12, 2026 is a Saturday; Monday to Friday work.
    expect(nextWorkdays("2026-12-12", [1, 2, 3, 4, 5], 3)).toEqual(["2026-12-14", "2026-12-15", "2026-12-16"]);
    expect(nextWorkdays("2026-12-12", [], 2)).toEqual(["2026-12-13", "2026-12-14"]);
  });
  it("offers only the days the business works, weekdays when it never picked", () => {
    expect(jobDays({ working_hours: { start: "07:00", end: "17:30" } })).toEqual([1, 2, 3, 4, 5]);
    expect(jobDays({ working_hours: { days: [1, 2, 3, 4, 5, 6] } })).toEqual([1, 2, 3, 4, 5, 6]);
    // From Saturday, Dec 12: the next working days skip the Sunday.
    expect(nextWorkdays("2026-12-12", jobDays({}), 6)).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21"]);
  });
  it("measures the miles between the shop and the lot", () => {
    expect(milesBetween({ lat: 37, lng: -79.9 }, { lat: 37, lng: -79.9 })).toBe(0);
    expect(milesBetween({ lat: 37, lng: -79.9 }, { lat: 37.1449, lng: -79.9 })).toBeCloseTo(10, 0);
  });
  it("picks the crew named for the work, else the first", () => {
    const crews = [{ id: "p", name: "Paving crew" }, { id: "s", name: "Sealcoat crew" }];
    expect(crewFor(crews, ["Sealcoat", "Line striping"])?.id).toBe("s");
    expect(crewFor(crews, ["Mobilization"])?.id).toBe("p");
    expect(crewFor([], ["Sealcoat"])).toBeNull();
  });
  it("marks a day booked, too cold or good, and offers the first good one the forecast reaches", () => {
    const dates = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"];
    const outlook = [
      { date: "2026-12-14", temp_min_f: 55, temp_max_f: 70, rain_chance_pct: 0 },
      { date: "2026-12-15", temp_min_f: 40, temp_max_f: 48, rain_chance_pct: 0 },
      { date: "2026-12-16", temp_min_f: 56, temp_max_f: 72, rain_chance_pct: 5 },
    ];
    const rules = [{ min_temp_f: 50 }];
    const days = planDays(dates, new Map([["2026-12-14", [{ title: "Clubhouse lot" }]]]), outlook, rules);
    // A card's note stays a few short words; what's booked is in its bookings.
    expect(days.map((d) => d.note)).toEqual(["Booked", "Too cold", "Warm, crew free", "Crew free"]);
    expect(days[0]!.bookings).toEqual([{ title: "Clubhouse lot" }]);
    expect(days.map((d) => d.good)).toEqual([false, false, true, true]);
    expect(pickDay(days)).toBe("2026-12-16");
    // Past the forecast, the first day the crew is free.
    expect(pickDay(days.filter((d) => d.date !== "2026-12-16"))).toBe("2026-12-17");
    expect(pickDay([])).toBeNull();
  });
  it("words each risk the way a day card says it", () => {
    expect(riskWord("low of 40°F is below 50°F")).toBe("Too cold");
    expect(riskWord("high of 95°F is above 90°F")).toBe("Too hot");
    expect(riskWord("rain 60% during the 24 dry hours after (dry time)")).toBe("Rain in the dry time");
  });
});
