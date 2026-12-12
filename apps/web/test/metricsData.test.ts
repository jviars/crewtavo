/**
 * What Metrics' tabs work out from their rows (features/metrics/metricsData.ts): the change on the
 * period before, round axis steps, the unit of a chart's buckets, a square a day and its shades, each
 * weekday's average, and a period's quotes added up.
 */
import { describe, expect, it } from "vitest";
import { bandWords, bucketUnit, heatBands, heatTop, heatLevel, heatWeeks, listWords, niceTicks, percentChange, pointsChange, quoteTotals, rateWords, weekdayAverages } from "../src/features/metrics/metricsData";

describe("the change on the period before", () => {
  it("is a whole percent, good when it went the way that's better", () => {
    expect(percentChange(122, 100)).toEqual({ dir: "up", text: "22%", good: true });
    expect(percentChange(80, 100)).toEqual({ dir: "down", text: "20%", good: false });
    expect(percentChange(3, 4, "down")).toEqual({ dir: "down", text: "25%", good: true });
    expect(percentChange(5, 4, "neither")).toEqual({ dir: "up", text: "25%", good: null });
  });

  it("is nothing with nothing before it, never up 100%", () => {
    expect(percentChange(5, 0)).toBeNull();
    expect(percentChange(5, null)).toBeNull();
    expect(percentChange(0, 0)).toBeNull();
  });

  it("says the same when it rounds to nothing, and a multiple when it's huge", () => {
    expect(percentChange(1001, 1000)).toEqual({ dir: "same", text: "same", good: null });
    expect(percentChange(50, 2)?.text).toBe("25×");
  });

  it("counts a share's change in points", () => {
    expect(pointsChange(0.72, 0.69)).toEqual({ dir: "up", text: "3 pts", good: true });
    expect(pointsChange(0.5, 0.51)?.text).toBe("1 pt");
    expect(pointsChange(0.5, null)).toBeNull();
  });
});

describe("an axis", () => {
  it("puts three round steps under the tallest column", () => {
    expect(niceTicks(45_000)).toEqual({ step: 15_000, top: 45_000, ticks: [0, 15_000, 30_000, 45_000] });
    expect(niceTicks(170).ticks).toEqual([0, 60, 120, 180]);
    expect(niceTicks(5, true).ticks).toEqual([0, 2, 4, 6]);
  });

  it("draws only the zero line with nothing to show, no made-up steps", () => {
    expect(niceTicks(0).ticks).toEqual([0]);
  });

  it("knows a chart's buckets are days, weeks or months", () => {
    expect(bucketUnit([{ key: "2026-12-01", label: "", title: "", from: "2026-12-01", to: "2026-12-01" }])).toBe("day");
    expect(bucketUnit([{ key: "2026-11-30", label: "", title: "", from: "2026-11-30", to: "2026-12-06" }])).toBe("week");
    expect(bucketUnit([{ key: "2026-11", label: "", title: "", from: "2026-11-01", to: "2026-11-30" }])).toBe("month");
    expect(bucketUnit([])).toBe("day");
  });
});

describe("a square a day", () => {
  it("lays the range out in weeks from Monday, hiding the days outside it and those to come", () => {
    // Thursday Dec 3 to Wednesday Dec 16, on Friday Dec 11.
    const weeks = heatWeeks("2026-12-03", "2026-12-16", "2026-12-11", new Map([["2026-12-04", 3]]));
    expect(weeks.map((w) => w.monday)).toEqual(["2026-11-30", "2026-12-07"]);
    expect(weeks[0]!.days.map((d) => d.shown)).toEqual([false, false, false, true, true, true, true]);
    expect(weeks[0]!.days[4]).toEqual({ date: "2026-12-04", count: 3, shown: true });
    expect(weeks[1]!.days.map((d) => d.shown)).toEqual([true, true, true, true, true, false, false]);
  });

  it("shades in four bands by the busiest day, the top one open", () => {
    const bands = heatBands(5);
    expect(bands.map(bandWords)).toEqual(["1–2", "3", "4", "5 or more"]);
    expect([0, 1, 2, 3, 4, 5, 9].map((n) => heatLevel(n, bands))).toEqual([0, 1, 1, 2, 3, 4, 4]);
    expect(heatBands(2).map(bandWords)).toEqual(["1", "2 or more"]);
    expect(heatBands(0)).toEqual([]);
    expect(heatBands(40).map(bandWords)).toEqual(["1–10", "11–20", "21–30", "31 or more"]);
  });

  it("starts the darkest shade at a usual busy day, not one outlier", () => {
    expect(heatTop([2, 3, 5, 4, 3, 2, 4, 5, 3, 0, 0, 21])).toBe(5);
    expect(heatTop([0, 0])).toBe(0);
    expect(heatTop([7])).toBe(7);
  });

  it("averages each weekday over the days of the range so far", () => {
    // Monday Dec 7 to Sunday Dec 13, on Wednesday Dec 9: Monday 4, Tuesday 2, Wednesday nothing yet.
    const w = weekdayAverages("2026-12-07", "2026-12-13", "2026-12-09", new Map([["2026-12-07", 4], ["2026-12-08", 2]]));
    expect(w.averages.slice(0, 4).map((d) => [d.days, d.average])).toEqual([[1, 4], [1, 2], [1, 0], [0, 0]]);
    expect(w.weekdays).toBe(3);
    expect(w.weekdayDone).toBe(6);
  });
});

describe("a period's quotes", () => {
  it("adds up won, waiting and lost, and the days to approval", () => {
    const t = quoteTotals([
      { status: "approved", total: "1000", sent_at: "2026-12-01T12:00:00Z", approved_at: "2026-12-03T12:00:00Z" },
      { status: "converted", total: 500, sent_at: "2026-12-01T12:00:00Z", approved_at: "2026-12-05T12:00:00Z" },
      { status: "sent", total: 250, sent_at: "2026-12-02T12:00:00Z", approved_at: null },
      { status: "changes_requested", total: 100, sent_at: "2026-12-02T12:00:00Z", approved_at: null },
      { status: "lost", total: 900, sent_at: "2026-12-02T12:00:00Z", approved_at: null },
      { status: "archived", total: 40, sent_at: "2026-12-02T12:00:00Z", approved_at: null },
    ]);
    expect(t).toMatchObject({ sent: 6, sentValue: 2790, won: 2, wonValue: 1500, waiting: 2, waitingValue: 350, lost: 1, lostValue: 900, other: 1, approvalDays: 3 });
  });

  it("has no days to approval with nothing approved", () => {
    expect(quoteTotals([]).approvalDays).toBeNull();
  });
});

describe("words", () => {
  it("lists names and says how often", () => {
    expect(listWords(["Ana"])).toBe("Ana");
    expect(listWords(["Ana", "Ben"])).toBe("Ana and Ben");
    expect(listWords(["Ana", "Ben", "Cal"])).toBe("Ana, Ben and Cal");
    expect(rateWords(43, 90)).toBe("About 15 a month");
    expect(rateWords(6, 28)).toBe("About 2 a week");
    expect(rateWords(3, 7)).toBeNull();
  });
});
