import { describe, expect, it } from "vitest";
import type { DueRow, PaperRow } from "../src/features/equipment/equipmentData";
import {
  cleanReadings,
  comingDue,
  dueTicks,
  meterDueDate,
  meterWeeks,
  niceScale,
  upkeepByMachine,
  upkeepByYear,
  upkeepChange,
  usageRate,
  weeksTrend,
  type UpkeepCost,
} from "../src/features/equipment/equipmentFigures";

const today = "2026-12-12";

describe("how much a machine runs", () => {
  it("keeps one reading a day, and never one lower than the one before", () => {
    expect(cleanReadings([{ on: "2026-12-01", value: 100 }, { on: "2026-12-01", value: 120 }, { on: "2026-12-05", value: 90 }, { on: "2026-12-03", value: 130 }])).toEqual([
      { on: "2026-12-01", value: 120 },
      { on: "2026-12-03", value: 130 },
      { on: "2026-12-05", value: 130 },
    ]);
  });

  it("is a rate a day from the first reading to the last in the window", () => {
    const rate = usageRate([{ on: "2026-11-12", value: 1000 }, { on: "2026-12-12", value: 1900 }], today);
    expect(rate).toEqual({ perDay: 30, from: "2026-11-12", to: "2026-12-12" });
  });

  it("has no rate from one reading, readings under a week apart, or a meter that hasn't moved", () => {
    expect(usageRate([{ on: "2026-12-01", value: 1000 }], today)).toBeNull();
    expect(usageRate([{ on: "2026-12-08", value: 1000 }, { on: "2026-12-12", value: 1100 }], today)).toBeNull();
    expect(usageRate([{ on: "2026-11-01", value: 1000 }, { on: "2026-12-01", value: 1000 }], today)).toBeNull();
    // Older than the window: left out.
    expect(usageRate([{ on: "2026-01-01", value: 0 }, { on: "2026-02-01", value: 900 }], today)).toBeNull();
  });

  it("dates what's left of hours or miles from the last reading, never before today while some is left", () => {
    const usage = { perDay: 50, from: "2026-11-01", to: "2026-12-10" };
    expect(meterDueDate(500, usage, "2026-12-10", today)).toBe("2026-12-20");
    expect(meterDueDate(50, usage, "2026-12-01", today)).toBe(today);
    expect(meterDueDate(-100, usage, "2026-12-10", today)).toBe("2026-12-08");
  });
});

const plan = (over: Partial<DueRow>): DueRow =>
  ({
    plan_id: "p1",
    equipment_id: "e1",
    equipment_name: "Truck 2",
    equipment_status: "active",
    name: "Oil change",
    meter: "miles",
    every_meter: 4000,
    every_count: null,
    every_unit: null,
    last_done_on: "2026-10-20",
    next_due_on: null,
    days_left: null,
    meter_left: 1000,
    state: "ok",
    ...over,
  }) as DueRow;
const paper = (over: Partial<PaperRow>): PaperRow =>
  ({ id: "d1", equipment_id: "e1", equipment_name: "Truck 2", equipment_status: "active", kind: "registration", name: null, expires_on: "2026-12-30", days_left: 18, state: "due_soon", ...over }) as PaperRow;

describe("coming due", () => {
  const machines = new Map([["e1", { usage: { perDay: 100, from: "2026-11-01", to: "2026-12-10" }, readOn: "2026-12-10" }]]);

  it("dates hours and miles by the machine's rate and keeps only what's due in the weeks ahead", () => {
    const lines = comingDue([plan({}), plan({ plan_id: "p2", name: "Tires", meter_left: 20_000 })], [], machines, today);
    expect(lines.map((l) => [l.name, l.due, l.estimated])).toEqual([["Oil change", "2026-12-20", true]]);
  });

  it("takes the earlier of the meter's day and the plan's own date", () => {
    const [line] = comingDue([plan({ next_due_on: "2026-12-15", days_left: 3, state: "due_soon" })], [], machines, today);
    expect(line).toMatchObject({ due: "2026-12-15", estimated: false, tone: "warning" });
  });

  it("keeps what's overdue or due soon without a rate, undated, and leaves out what's retired", () => {
    const lines = comingDue([plan({ state: "overdue", meter_left: -200 }), plan({ plan_id: "p3", equipment_status: "retired", state: "overdue" })], [], new Map(), today);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ due: null, tone: "danger", words: "200 miles over" });
  });

  it("adds tags and inspections by their own names, soonest first", () => {
    const lines = comingDue([plan({})], [paper({ kind: "dot_inspection", expires_on: "2026-12-16", days_left: 4 })], machines, today, 56, () => "Runs out in 4 days");
    expect(lines.map((l) => [l.name, l.paper])).toEqual([["DOT annual inspection", true], ["Oil change", false]]);
  });

  it("marks today among the chart's dates", () => {
    const ticks = dueTicks(today);
    expect(ticks[0]).toEqual({ date: "2026-11-28" });
    expect(ticks[1]).toEqual({ date: today, now: true });
    expect(ticks.at(-1)?.date).toBe("2027-01-30");
  });
});

describe("upkeep", () => {
  const costs: UpkeepCost[] = [
    { equipment_id: "e1", amount: 400, incurred_on: "2025-03-01", repair: false },
    { equipment_id: "e1", amount: 600, incurred_on: "2025-11-01", repair: true },
    { equipment_id: "e1", amount: 300, incurred_on: "2026-02-01", repair: false },
    { equipment_id: "e1", amount: 900, incurred_on: "2026-12-01", repair: true },
    { equipment_id: "e2", amount: 50, incurred_on: "2026-06-01", repair: false },
  ];

  it("splits each machine's year into service and repairs", () => {
    const map = upkeepByMachine(costs, "2026-01-01", today);
    expect(map.get("e1")).toEqual({ service: 300, repairs: 900, total: 1200 });
    expect(map.get("e2")).toEqual({ service: 50, repairs: 0, total: 50 });
  });

  it("compares this year with last year by the same date", () => {
    expect(upkeepChange(costs, today)).toEqual({ now: 1250, then: 1000, change: 0.25 });
    expect(upkeepChange(costs.filter((c) => c.incurred_on >= "2026"), today).change).toBeNull();
  });

  it("has a year for each year since it was bought, empty ones too", () => {
    const years = upkeepByYear(costs.filter((c) => c.equipment_id === "e1"), today, "2024-05-01");
    expect(years.map((y) => [y.year, y.total])).toEqual([[2024, 0], [2025, 1000], [2026, 1200]]);
    expect(upkeepByYear([], today, null)).toEqual([]);
  });
});

describe("miles or hours each week", () => {
  const starts = ["2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07"];

  it("is the meter's rise across each week, between readings", () => {
    const weeks = meterWeeks([{ on: "2026-11-16", value: 0 }, { on: "2026-11-30", value: 1400 }, { on: "2026-12-10", value: 2400 }], starts, today);
    expect(weeks).toEqual([700, 700, 700, 300]);
  });

  it("knows nothing before the first reading or from fewer than two", () => {
    expect(meterWeeks([{ on: "2026-11-23", value: 0 }, { on: "2026-12-10", value: 1000 }], starts, today)[0]).toBeNull();
    expect(meterWeeks([{ on: "2026-11-23", value: 0 }], starts, today)).toEqual([null, null, null, null]);
  });

  it("compares the last four full weeks with the eight before", () => {
    const steady = [...Array(8).fill(100), ...Array(4).fill(100), 20];
    expect(weeksTrend(steady)).toBe("same");
    expect(weeksTrend([...Array(8).fill(100), ...Array(4).fill(60), 20])).toBe("fewer");
    expect(weeksTrend([...Array(8).fill(100), ...Array(4).fill(140), 20])).toBe("more");
    expect(weeksTrend([null, ...Array(11).fill(100), 20])).toBeNull();
    expect(weeksTrend([100, 100])).toBeNull();
  });

  it("rounds a chart's top so its middle line is a round figure", () => {
    expect(niceScale(760)).toEqual({ top: 800, step: 400 });
    expect(niceScale(1450)).toEqual({ top: 1600, step: 800 });
    expect(niceScale(0)).toEqual({ top: 0, step: 0 });
  });
});
