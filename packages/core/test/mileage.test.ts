import { describe, expect, it } from "vitest";
import { carriedMileage, distanceUnit, IRS_STANDARD_RATE, mileageAmount, mileageSettings, paidBack, periodMileage, tripFromStops, tripProblem, type TripLike } from "../src/mileage";
import { paySummary } from "../src/pay";

describe("mileage", () => {
  it("is in miles where roads are signed in miles, kilometres elsewhere", () => {
    expect(distanceUnit("US")).toBe("mi");
    expect(distanceUnit("gb")).toBe("mi");
    expect(distanceUnit("CA")).toBe("km");
    expect(distanceUnit("AU")).toBe("km");
    expect(distanceUnit(null)).toBe("mi");
  });

  it("defaults to the IRS's rate in miles, and to none in kilometres", () => {
    expect(IRS_STANDARD_RATE.rate).toBe(0.76);
    expect(mileageSettings({}, "US")).toEqual({ reimburse: false, rate: 0.76 });
    expect(mileageSettings({ mileage: { reimburse: true, rate: 0.7 } }, "US")).toEqual({ reimburse: true, rate: 0.7 });
    expect(mileageSettings({ mileage: { reimburse: true } }, "CA")).toEqual({ reimburse: true, rate: null });
    expect(mileageSettings({ mileage: { reimburse: "yes", rate: -1 } }, "US")).toEqual({ reimburse: false, rate: 0.76 });
  });

  it("pays back business trips in someone's own car, not a company truck's or a personal one", () => {
    expect(paidBack({ purpose: "business", equipment_id: null })).toBe(true);
    expect(paidBack({ purpose: "business", equipment_id: "truck" })).toBe(false);
    expect(paidBack({ purpose: "personal", equipment_id: null })).toBe(false);
    expect(mileageAmount(23.4, 0.76)).toBe(17.78);
    expect(mileageAmount(10, null)).toBe(0);
  });

  it("counts a period's trips once: its own days, not one paid back with another period", () => {
    const trip = (extra: Partial<TripLike>): TripLike => ({ user_id: "a", trip_on: "2026-12-08", purpose: "business", distance: 10, equipment_id: null, pay_period_id: null, ...extra });
    const trips = [
      trip({}),
      trip({ distance: "5.25" }),
      trip({ trip_on: "2026-12-20" }),
      trip({ equipment_id: "truck" }),
      trip({ purpose: "personal" }),
      trip({ pay_period_id: "other" }),
      trip({ user_id: "b", pay_period_id: "this", trip_on: "2026-11-30" }),
    ];
    expect(Object.fromEntries(periodMileage(trips, "2026-12-07", "2026-12-13", "this"))).toEqual({ a: 15.3, b: 10 });
    expect(Object.fromEntries(periodMileage(trips, "2026-12-07", "2026-12-13", null))).toEqual({ a: 15.3 });
  });

  it("pays a trip logged for a day already paid back with the period its pay-back day is in", () => {
    const trip = (extra: Partial<TripLike>): TripLike => ({ user_id: "a", trip_on: "2026-12-15", purpose: "business", distance: 10, equipment_id: null, pay_period_id: null, ...extra });
    // Driven Dec 16, logged after Dec 14–20 was paid: the database put its pay-back on Dec 21.
    const late = trip({ trip_on: "2026-12-16", pay_on: "2026-12-21", distance: 12.5 });
    const trips = [trip({ pay_period_id: "week1" }), late, trip({ trip_on: "2026-12-22", distance: 4 })];
    // The week it was driven in doesn't count it: 10 paid back with it, nothing more.
    expect(Object.fromEntries(periodMileage(trips, "2026-12-14", "2026-12-20", "week1"))).toEqual({ a: 10 });
    expect(carriedMileage(trips, "2026-12-14", "2026-12-20", "week1")).toBe(0);
    // The next week does, with its own 4: 16.5, of which 12.5 was driven before it.
    expect(Object.fromEntries(periodMileage(trips, "2026-12-21", "2026-12-27", null))).toEqual({ a: 16.5 });
    expect(carriedMileage(trips, "2026-12-21", "2026-12-27", null)).toBe(12.5);
    // And still once it's paid back with that week.
    const paid = trips.map((t) => (t === trips[0] ? t : { ...t, pay_period_id: "week2" }));
    expect(Object.fromEntries(periodMileage(paid, "2026-12-21", "2026-12-27", "week2"))).toEqual({ a: 16.5 });
    expect(carriedMileage(paid, "2026-12-21", "2026-12-27", "week2")).toBe(12.5);
  });

  it("works a day's visits out from the shop, in order, and back", () => {
    // About a mile north, then about a mile east: 1.3 times the straight lines.
    const shop = { lat: 40, lng: -86 };
    const stops = [
      { id: "v1", title: "12 Oak St", at: { lat: 40.01449, lng: -86 } },
      { id: "v2", title: "No address", at: null },
      { id: "v3", title: "3 Elm Rd", at: { lat: 40.01449, lng: -85.98108 } },
    ];
    const there = tripFromStops(shop, stops, { returnToShop: false, unit: "mi" });
    expect(there.distance).toBeCloseTo(2.6, 1);
    expect(there.stops.map((s) => s.visit_id)).toEqual(["v1", "v3"]);
    expect(there.missing).toEqual(["No address"]);
    expect(there).toMatchObject({ fromShop: true, toShop: false });
    const back = tripFromStops(shop, stops, { returnToShop: true, unit: "km" });
    expect(back.distance).toBeGreaterThan(there.distance * 1.609 * 1.5);
    expect(back.toShop).toBe(true);
    expect(tripFromStops(null, stops, { returnToShop: true, unit: "mi" }).distance).toBeCloseTo(1.3, 1);
    expect(tripFromStops(shop, [], { returnToShop: true, unit: "mi" })).toMatchObject({ distance: 0, fromShop: false, toShop: false });
  });

  it("says what's wrong with a trip before it's saved", () => {
    expect(tripProblem({ method: "odometer", start_odometer: 100, end_odometer: 162.5 })).toBeNull();
    expect(tripProblem({ method: "odometer", start_odometer: 100, end_odometer: 90 })).toMatch(/more than the start/);
    expect(tripProblem({ method: "odometer", start_odometer: 100, end_odometer: null })).toMatch(/start and at the end/);
    expect(tripProblem({ method: "odometer", start_odometer: 100, end_odometer: 3000 })).toMatch(/2,000/);
    expect(tripProblem({ method: "typed", distance: 0 })).toMatch(/how far/);
    expect(tripProblem({ method: "visits", distance: 12.5 })).toBeNull();
  });

  it("adds what's paid back to a pay period's lines, apart from pay", () => {
    const entries = [{ id: "e1", user_id: "a", started_at: "2026-12-08T13:00:00Z", ended_at: "2026-12-08T21:00:00Z", category: "visit", approved_at: "2026-12-09T00:00:00Z" }];
    const summary = paySummary(entries, () => 20, (id) => id.toUpperCase(), "America/New_York", "paid", [], { mileage: new Map([["a", 23.4], ["b", 10]]), mileageRate: 0.76 });
    expect(summary.people.map((p) => [p.name, p.amount, p.mileage_distance, p.mileage_amount, p.total])).toEqual([
      ["A", 160, 23.4, 17.78, 177.78],
      ["B", 0, 10, 7.6, 7.6],
    ]);
    expect(summary).toMatchObject({ amount: 160, mileage_distance: 33.4, mileage_amount: 25.38, total: 185.38 });
    // Marked paid: what the line recorded.
    const paid = paySummary(entries, () => 20, (id) => id, "America/New_York", "paid", [], {
      mileage: new Map([["a", 50]]),
      mileageRate: 1,
      paidLines: [{ user_id: "a", hours: 8, overtime_hours: 0, break_hours: 0, amount: 160, piece_amount: 0, mileage_distance: 23.4, mileage_amount: 17.78 }],
    });
    expect(paid.people[0]).toMatchObject({ mileage_distance: 23.4, mileage_amount: 17.78, total: 177.78 });
  });
});
