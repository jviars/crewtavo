/**
 * The sums and shapes behind Finance's tabs (finance/figures.ts) and the pieces that draw them
 * (finance/parts.tsx): an axis's round steps, the dates under a chart, a line that never overshoots,
 * jobs by margin band and where the target falls, payments by how long they took, the change on the
 * period before, the words under what was collected, labels that keep out of each other's way, and
 * the bars, rows and table as they render with nothing, one row or many.
 */
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { bandCounts, bandOf, bandUnder, beforeWords, changeOf, collectedWords, dayTicks, lateTone, monotonePath, monthSpan, niceTicks, placeLabels, targetAt, waitGroups, wholeShares } from "@/features/finance/figures";
import { FigureTable, MarginBar, SplitRows } from "@/features/finance/parts";

const html = (el: ReturnType<typeof h>) => renderToStaticMarkup(h(MemoryRouter, null, el));

describe("an axis's steps", () => {
  it("rounds to 1, 2, 2.5 or 5 of a power of ten and reaches the top", () => {
    expect(niceTicks(186_323)).toEqual([0, 50_000, 100_000, 150_000, 200_000]);
    expect(niceTicks(18)).toEqual([0, 5, 10, 15, 20]);
    expect(niceTicks(0.4)).toEqual([0, 0.1, 0.2, 0.3, 0.4]);
    // Nothing yet: still a scale to draw against.
    expect(niceTicks(0).at(-1)).toBeGreaterThan(0);
  });

  it("counts jobs in whole steps", () => {
    expect(niceTicks(1, 2, true)).toEqual([0, 1, 2]);
    expect(niceTicks(6, 2, true)).toEqual([0, 5, 10]);
    expect(niceTicks(18, 2, true)).toEqual([0, 10, 20]);
  });
});

describe("the dates under a chart", () => {
  it("spreads up to seven days across the range, first and last included", () => {
    const ticks = dayTicks("2026-09-14", "2026-12-12");
    expect(ticks).toHaveLength(7);
    expect(ticks[0]).toMatchObject({ day: "2026-09-14", month: false });
    expect(ticks.at(-1)).toMatchObject({ day: "2026-12-12" });
    expect(ticks.every((t, i) => i === 0 || t.x > ticks[i - 1]!.x)).toBe(true);
    expect(dayTicks("2026-12-12", "2026-12-12")).toEqual([{ x: 0.5, day: "2026-12-12", month: false }]);
    expect(dayTicks("2026-12-06", "2026-12-12").map((t) => t.day)).toHaveLength(7);
  });

  it("names the months of a long range by their first days", () => {
    const year = dayTicks("2026-01-01", "2026-12-31");
    expect(year.every((t) => t.month && t.day.endsWith("-01"))).toBe(true);
    expect(year[0]!.day).toBe("2026-01-01");
    expect(year.length).toBeLessThanOrEqual(7);
    expect(dayTicks("2026-01-15", "2026-07-15")[0]!.day).toBe("2026-02-01");
  });
});

describe("a smooth line", () => {
  it("passes through each point and doesn't bend past a flat stretch", () => {
    const d = monotonePath([[0, 100], [10, 50], [20, 50], [30, 0]]);
    expect(d.startsWith("M0 100")).toBe(true);
    expect(d).toContain(" 10 50");
    expect(d).toContain(" 20 50");
    expect(d.endsWith(" 30 0")).toBe(true);
    // Between the two equal points the controls stay on the line: nothing dips below or above it.
    const flat = d.split("C")[2]!.trim().split(" ").map(Number);
    expect(flat[1]).toBe(50);
    expect(flat[3]).toBe(50);
    expect(monotonePath([])).toBe("");
    expect(monotonePath([[5, 5]])).toBe("M5 5");
  });
});

describe("jobs by margin", () => {
  it("puts a loss in its own band, then tens to 50%, then 50% and over", () => {
    expect([-13, 0, 9.9, 10, 29, 30, 49, 50, 100].map(bandOf)).toEqual([0, 1, 1, 2, 3, 4, 5, 6, 6]);
    expect(bandCounts([-13, 5, 12, 15, null, 45, 80])).toEqual([1, 1, 2, 0, 0, 1, 1]);
    expect(bandCounts([])).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it("marks the target between bands, and the bands wholly under it", () => {
    expect(targetAt(30)).toBe(4);
    expect(targetAt(35)).toBe(4.5);
    expect(targetAt(0)).toBe(1);
    expect(targetAt(80)).toBe(6);
    expect([0, 1, 2, 3, 4, 5, 6].map((b) => bandUnder(b, 30))).toEqual([false, true, true, true, false, false, false]);
    expect(bandUnder(2, null)).toBe(false);
  });
});

describe("time to get paid", () => {
  it("groups what came in by how many days after the invoice, each a share of all of it", () => {
    const groups = waitGroups([{ days: 0, amount: 100 }, { days: 7, amount: 100 }, { days: 8, amount: 50 }, { days: 61, amount: 50 }]);
    expect(groups.map((g) => [g.key, g.amount, g.count])).toEqual([["week", 200, 2], ["month", 50, 1], ["two", 0, 0], ["more", 50, 1]]);
    expect(groups[0]!.share).toBeCloseTo(2 / 3);
    expect(waitGroups([]).every((g) => g.share === 0)).toBe(true);
  });

  it("rounds shares to whole percents that add up to 100", () => {
    expect(wholeShares([1, 1, 1])).toEqual([34, 33, 33]);
    expect(wholeShares([0.58, 0.31, 0.09, 0.02])).toEqual([58, 31, 9, 2]);
    expect(wholeShares([0, 0])).toEqual([0, 0]);
  });
});

describe("words", () => {
  it("compares with the same length of time before", () => {
    expect(beforeWords(90)).toBe("the 90 days before");
    expect(beforeWords(1)).toBe("the day before");
    expect(changeOf(196_480, 166_510)).toEqual({ dir: "up", text: "18%" });
    expect(changeOf(80, 100)).toEqual({ dir: "down", text: "20%" });
    expect(changeOf(100, 100)).toEqual({ dir: "flat", text: "Same" });
    expect(changeOf(2400, 100)).toEqual({ dir: "up", text: "24×" });
    expect(changeOf(50, 0)).toBeNull();
  });

  it("says how late reads, amber to 30 days and red past it", () => {
    expect(lateTone(7)).toBe("warning");
    expect(lateTone(30)).toBe("warning");
    expect(lateTone(31)).toBe("danger");
  });

  it("heads a column of weeks with the months it spans", () => {
    expect(monthSpan("2026-09-14", "2026-12-12")).toBe("Sep – Dec");
    expect(monthSpan("2026-12-01", "2026-12-31")).toBe("December");
  });

  it("says what was collected from, how it was paid and how long invoices took", () => {
    expect(collectedWords({ payments: 214, refunds: 2, top: { method: "card", share: 0.62 }, wait: 9.2 })).toBe("from 214 payments, less 2 refunds. Cards brought in 62% of it, and an invoice was paid 9 days after it went out, on average.");
    expect(collectedWords({ payments: 1, refunds: 0, top: { method: "check", share: 1 }, wait: null })).toBe("from 1 payment. Checks brought in all of it.");
    expect(collectedWords({ payments: 3, refunds: 0, top: null, wait: 1 })).toBe("from 3 payments. An invoice was paid 1 day after it went out, on average.");
    expect(collectedWords({ payments: 0, refunds: 0, top: null, wait: null })).toBe("No payments came in.");
  });
});

describe("labels on a scatter", () => {
  it("puts each to the right of its dot, else the left, else above or below, and leaves one with no room unlabeled", () => {
    const dot = (x: number, y: number) => ({ x, y, r: 7, w: 80, h: 16 });
    const [a, b, c] = placeLabels([dot(20, 50), dot(380, 50), dot(200, 50)], { w: 400, h: 100 });
    expect(a).toMatchObject({ anchor: "start", x: 32 });
    expect(b).toMatchObject({ anchor: "end", x: 368 });
    // Between them, right and left are taken by the others' labels: it goes above.
    expect(c).not.toBeNull();
    expect(c!.y).toBeLessThan(50);
    const crowded = placeLabels([dot(50, 8), dot(60, 8), dot(70, 8)], { w: 140, h: 16 });
    expect(crowded.filter((l) => l === null).length).toBeGreaterThan(0);
  });

  it("keeps clear of what's blocked (the target's own label)", () => {
    const [free] = placeLabels([{ x: 20, y: 50, r: 7, w: 80, h: 16 }], { w: 400, h: 100 }, [{ x: 20, y: 40, w: 120, h: 20 }]);
    expect(free!.anchor === "end" || free!.y !== 50).toBe(true);
  });
});

describe("the pieces", () => {
  it("draws a total in parts with each part's share, the aside ones (refunds) quiet and out of the bar", () => {
    const out = html(h(SplitRows, { label: "Paid", parts: [
      { key: "card", label: "Card", count: 3, value: 600, color: "var(--invoice)" },
      { key: "cash", label: "Cash", count: 1, value: 200, color: "grey" },
      { key: "check", label: "Check", value: 0, color: "orange" },
      { key: "refunded", label: "Refunded", count: 1, value: -40, color: "grey", aside: true },
    ] }));
    expect(out).toContain("75%");
    expect(out).toContain("25%");
    expect(out.match(/<i /g)).toHaveLength(2);
    expect(out).toContain("-$40");
    expect(html(h(SplitRows, { label: "Paid", parts: [], empty: "No payments in this period" }))).toContain("No payments in this period");
  });

  it("draws a margin against the target: amber under it, red at a loss, quiet with no revenue", () => {
    expect(html(h(MarginBar, { margin: 22, target: 30 }))).toContain('data-tone="under"');
    expect(html(h(MarginBar, { margin: -13, target: 30 }))).toContain('data-tone="loss"');
    expect(html(h(MarginBar, { margin: 45, target: 30 }))).not.toContain("data-tone");
    expect(html(h(MarginBar, { margin: null, target: 30 }))).toContain("None");
  });

  it("shows the rows that matter first with Show all, and every row with nothing to narrow", () => {
    const rows = Array.from({ length: 14 }, (_, i) => ({ id: `j${i}`, margin: i * 5 }));
    const columns = [{ key: "id", label: "Job", value: (r: (typeof rows)[number]) => r.id }, { key: "margin", label: "Margin", num: true, value: (r: (typeof rows)[number]) => r.margin }];
    const focused = html(h(FigureTable<(typeof rows)[number]>, { rows, columns, rowKey: (r) => r.id, filename: "jobs", initialSort: { key: "margin", desc: false }, label: "Jobs", focus: { rows: rows.slice(0, 3), words: "The 3 under your 30% target" } }));
    expect(focused.match(/<tr>/g)).toHaveLength(1 + 3);
    expect(focused).toContain("The 3 under your 30% target");
    expect(focused).toContain("Show all 14");
    expect(focused).toContain("Download");
    const plain = html(h(FigureTable<(typeof rows)[number]>, { rows: rows.slice(0, 4), columns, rowKey: (r) => r.id, filename: "jobs", initialSort: { key: "margin", desc: true }, label: "Jobs", foot: "Lowest margin first" }));
    expect(plain.match(/<tr>/g)).toHaveLength(1 + 4);
    expect(plain).not.toContain("Show all");
    expect(html(h(FigureTable<(typeof rows)[number]>, { rows: [], columns, rowKey: (r) => r.id, filename: "jobs", initialSort: { key: "margin", desc: true }, label: "Jobs", empty: "No jobs finished in these 90 days" }))).toContain("No jobs finished in these 90 days");
  });
});
