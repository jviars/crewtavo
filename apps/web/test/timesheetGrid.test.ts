/**
 * The arithmetic behind Timesheets' new screens (Timesheets-Hours and -Mileage.dc.html): each day's
 * bar across the working day (weekHours.ts), the line under each person's week, which days fold away,
 * a week's mileage split between company trucks and people's own cars (mileageWeek.ts), and what a
 * person's pay is made of on Pay (payCsv.ts).
 */
import { describe, expect, it } from "vitest";
import { axisTop, mileageWeek, type WeekTrip } from "../src/features/timesheets/mileageWeek";
import { payParts } from "../src/features/timesheets/payCsv";
import { dayWindow, daySegments, daysLabel, entryHours, firstToOpen, foldedDays, personWeek, WORKDAY, weekNote, weekScale, type GridEntry, type PersonWeek } from "../src/features/timesheets/weekHours";

const DAY = Date.parse("2026-12-07T05:00:00Z"); // Monday's midnight in New York
const at = (h: number) => new Date(DAY + h * 3_600_000).toISOString();
const entry = (over: Partial<GridEntry> & { start: number; end: number | null }): GridEntry => ({
  id: `e${over.start}`, user_id: "u1", category: "visit", approved_at: null, auto_stopped_at: null,
  ...over, started_at: at(over.start), ended_at: over.end == null ? null : at(over.end),
});

describe("each day's bar", () => {
  it("covers 6 AM to 6 PM unless someone's time falls outside it, then the whole hours around it", () => {
    expect(dayWindow([])).toEqual(WORKDAY);
    expect(dayWindow([{ start: 7, end: 15.5 }])).toEqual({ from: 6, to: 18 });
    expect(dayWindow([{ start: 5.67, end: 12 }, { start: 13, end: 19.25 }])).toEqual({ from: 5, to: 20 });
    // Never past either midnight.
    expect(dayWindow([{ start: 23, end: 26 }])).toEqual({ from: 6, to: 24 });
  });

  it("draws each entry as a share of the window, breaks striped, a running one up to now", () => {
    const now = DAY + 14 * 3_600_000;
    const segs = daySegments([entry({ start: 12, end: 12.5, category: "break" }), entry({ start: 6, end: 12 }), entry({ start: 12.5, end: null })], DAY, { from: 6, to: 18 }, now);
    expect(segs.map((s) => [s.category, s.left, s.width, s.rest, s.running])).toEqual([
      ["visit", 0, 0.5, false, false],
      ["break", 0.5, 0.5 / 12, true, false],
      ["visit", 6.5 / 12, 1.5 / 12, false, true],
    ]);
  });

  it("clips an entry to the window and marks a clock Crewtavo stopped until it's approved", () => {
    const [seg] = daySegments([entry({ start: 4, end: 8, auto_stopped_at: at(8) })], DAY, { from: 6, to: 18 }, DAY);
    expect(seg).toMatchObject({ left: 0, width: 2 / 12, stopped: true });
    const [approved] = daySegments([entry({ start: 4, end: 8, auto_stopped_at: at(8), approved_at: at(9) })], DAY, { from: 6, to: 18 }, DAY);
    expect(approved!.stopped).toBe(false);
  });

  it("measures an entry from its day's midnight, never ending before it starts", () => {
    expect(entryHours({ started_at: at(7.5), ended_at: at(16) }, DAY, DAY)).toEqual({ start: 7.5, end: 16 });
    expect(entryHours({ started_at: at(9), ended_at: null }, DAY, DAY)).toEqual({ start: 9, end: 9 });
  });
});

describe("someone's week", () => {
  const entries = [
    { ...entry({ start: 7, end: 12, approved_at: at(20) }), day: 0, paid: 5 },
    { ...entry({ start: 12, end: 12.5, category: "break", approved_at: at(20) }), day: 0, paid: 0 },
    { ...entry({ start: 24 + 7, end: 24 + 16 }), day: 1, paid: 9 },
    { ...entry({ start: 48 + 7, end: 48 + 9, auto_stopped_at: at(48 + 9) }), day: 2, paid: 2 },
    { ...entry({ start: 72 + 7, end: null }), day: 3, paid: 1 },
  ];
  const w = personWeek(entries, (e) => e.day, (e) => e.paid, () => 0.5);

  it("adds up each day's paid hours, what's approved, the unpaid breaks and what's left to see to", () => {
    expect(w).toEqual({ days: [5, 9, 2, 1, 0, 0, 0], total: 17, approved: 5, unpaid: 0.5, pending: 2, check: 1, running: true });
  });

  it("says first an end time to check, then hours over 40, then what's to approve", () => {
    expect(weekNote(w)).toEqual({ tone: "check", count: 1 });
    const base: PersonWeek = { days: [], total: 44.75, approved: 0, unpaid: 0, pending: 3, check: 0, running: false };
    expect(weekNote(base)).toEqual({ tone: "over", hours: 4.75 });
    expect(weekNote({ ...base, total: 32 })).toEqual({ tone: "wait", count: 3 });
    expect(weekNote({ ...base, total: 32, pending: 0 })).toEqual({ tone: "ok" });
    expect(weekNote({ ...base, total: 32, pending: 0, running: true })).toEqual({ tone: "none" });
    expect(weekNote({ ...base, total: 0, pending: 0 })).toEqual({ tone: "none" });
  });

  it("puts 40 hours at 40/48 of the week's bar, stretching for more", () => {
    expect(weekScale(12)).toBe(48);
    expect(weekScale(48)).toBe(48);
    expect(weekScale(50.5)).toBe(52);
  });

  it("opens someone with time to see to first", () => {
    const weeks = new Map<string, PersonWeek>([
      ["a", { ...w, check: 0, pending: 0 }],
      ["b", { ...w, check: 0, pending: 2 }],
    ]);
    expect(firstToOpen(["a", "b"], weeks)).toBe("b");
    expect(firstToOpen(["a"], weeks)).toBe("a");
    expect(firstToOpen([], weeks)).toBeNull();
  });
});

describe("the days that fold away", () => {
  const ok = { approved_at: "x", ended_at: "y" };
  it("are the days with every entry approved and ended, and nothing deleted on them", () => {
    const days = [
      { index: 0, name: "Mon", entries: [ok, ok], deleted: 0 },
      { index: 1, name: "Tue", entries: [ok], deleted: 0 },
      { index: 2, name: "Wed", entries: [ok, { approved_at: null, ended_at: "y" }], deleted: 0 },
      { index: 3, name: "Thu", entries: [ok], deleted: 1 },
      { index: 4, name: "Fri", entries: [], deleted: 0 },
      { index: 5, name: "Sat", entries: [{ approved_at: "x", ended_at: null }], deleted: 0 },
    ];
    expect(foldedDays(days).map((d) => d.name)).toEqual(["Mon", "Tue"]);
  });

  it("are named as a run, a list or one day", () => {
    expect(daysLabel([{ index: 0, name: "Mon" }, { index: 1, name: "Tue" }, { index: 2, name: "Wed" }])).toBe("Mon – Wed");
    expect(daysLabel([{ index: 0, name: "Mon" }, { index: 2, name: "Wed" }])).toBe("Mon, Wed");
    expect(daysLabel([{ index: 3, name: "Thu" }])).toBe("Thu");
    expect(daysLabel([])).toBe("");
  });
});

describe("a week's mileage", () => {
  const days = ["2026-12-07", "2026-12-08", "2026-12-09"];
  const trip = (user_id: string, trip_on: string, distance: number, over: Partial<WeekTrip> = {}): WeekTrip => ({ user_id, trip_on, distance, purpose: "business", equipment_id: null, ...over });
  const w = mileageWeek([
    trip("marcus", "2026-12-07", 52, { equipment_id: "truck" }),
    trip("marcus", "2026-12-08", 39.4, { equipment_id: "truck" }),
    trip("luis", "2026-12-07", 18.4),
    trip("luis", "2026-12-09", 27.6),
    trip("dana", "2026-12-08", 6, { purpose: "personal" }),
    trip("dana", "2026-12-08", 31.2),
  ], days);

  it("splits business distance between company trucks and people's own cars, personal apart", () => {
    expect(w).toMatchObject({ business: 168.6, truck: 91.4, own: 77.2, personal: 6, trips: 6 });
  });

  it("gives each day's business distance in its two parts, personal trips left out", () => {
    expect(w.perDay).toEqual([{ truck: 52, own: 18.4 }, { truck: 39.4, own: 31.2 }, { truck: 0, own: 27.6 }]);
  });

  it("lists everyone with a trip, most business distance first", () => {
    expect(w.people.map((p) => [p.userId, p.truck, p.own, p.personal, p.trips])).toEqual([
      ["marcus", 91.4, 0, 0, 2],
      ["luis", 0, 46, 0, 2],
      ["dana", 0, 31.2, 6, 2],
    ]);
  });

  it("tops the chart's scale at a round number with a round half-way line", () => {
    expect(axisTop(0)).toBe(10);
    expect(axisTop(7)).toBe(10);
    expect(axisTop(105.1)).toBe(200);
    expect(axisTop(203)).toBe(250);
    expect(axisTop(240)).toBe(250);
    expect(axisTop(420)).toBe(500);
  });
});

describe("what someone's pay is made of", () => {
  it("is only the parts that come to something, in a set order", () => {
    expect(payParts({ hourly_amount: 2265, piece_amount: 820, commission_amount: 0, mileage_amount: 154 })).toEqual([
      { key: "hourly", value: 2265 },
      { key: "piece", value: 820 },
      { key: "mileage", value: 154 },
    ]);
    // A clawed-back commission isn't drawn as a part (its words say it).
    expect(payParts({ hourly_amount: 0, piece_amount: 0, commission_amount: -40, mileage_amount: 0 })).toEqual([]);
  });
});
