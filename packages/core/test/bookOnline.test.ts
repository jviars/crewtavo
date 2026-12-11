import { describe, expect, it } from "vitest";
import { bookingPrice, bookingProblem, depositFor, measuredUnit, repeatWords, type BookableItem } from "../src/bookOnline";

const mowing: BookableItem = { id: "s-mow", name: "Weekly mowing", description: "Mow, trim and blow off", unit: "visit", unit_price: 45, taxable: true, every_weeks: 1 };
const cleanup: BookableItem = { id: "s-clean", name: "Spring cleanup", unit: "ea", unit_price: "120.00", taxable: true, every_weeks: null };
const trip: BookableItem = { id: "s-trip", name: "Trip charge", unit: "ea", unit_price: 5, taxable: false };

describe("booking a priced service online", () => {
  it("weekly mowing at $45 a visit with a $20 deposit: $45 now, $20 of it to book, $45 a visit after", () => {
    const price = bookingPrice([mowing], { taxRate: 0, deposit: { kind: "fixed", value: 20 } });
    expect(price).toMatchObject({ title: "Weekly mowing", every_weeks: 1, subtotal: 45, tax: 0, total: 45, per_visit: 45, deposit: 20, later: 25, minimum: 0 });
    expect(price.lines).toEqual([
      { service_id: "s-mow", name: "Weekly mowing", description: "Mow, trim and blow off", unit: "visit", unit_price: 45, taxable: true, every_weeks: 1, every_job: false },
    ]);
  });

  it("taxes what's taxed at the business's rate, and a one-time item is on the first visit only", () => {
    const price = bookingPrice([mowing, cleanup, { ...trip, id: "s-salt", name: "Salt", unit_price: 10 }], { taxRate: 0.06, deposit: { kind: "percent", value: 25 } });
    expect(price).toMatchObject({ title: "Weekly mowing", subtotal: 175, tax: 9.9, total: 184.9, per_visit: 47.7, deposit: 46.23, later: 138.67 });
  });

  it("adds the price list's every-job items, and tops a visit up to the minimum charge as its invoice will", () => {
    const price = bookingPrice([mowing], { everyJob: [trip], settings: { minimum_charge: 60 }, taxRate: 0.1 });
    expect(price.lines.map((l) => [l.name, l.every_job])).toEqual([["Weekly mowing", false], ["Trip charge", true]]);
    // $45 + $5 trip charge is $10 short of $60, taxed since the mowing is: $4.50 + $1 tax on the $10.
    expect(price).toMatchObject({ minimum: 10, subtotal: 60, tax: 5.5, total: 65.5, per_visit: 65.5, deposit: 0, later: 65.5 });
    // An every-job item picked as well is on once.
    expect(bookingPrice([cleanup, trip], { everyJob: [trip], taxRate: 0 }).lines.map((l) => l.name)).toEqual(["Spring cleanup", "Trip charge"]);
  });

  it("a one-off booking names what was picked and has no price a visit", () => {
    const price = bookingPrice([cleanup, trip], { taxRate: 0, deposit: { kind: "fixed", value: 500 } });
    expect(price).toMatchObject({ title: "Spring cleanup, Trip charge", every_weeks: null, per_visit: null, total: 125, deposit: 125, later: 0 });
  });

  it("deposits: a fixed amount up to the total, a percent to the cent, none for none", () => {
    expect(depositFor({ kind: "fixed", value: 20 }, 45)).toBe(20);
    expect(depositFor({ kind: "fixed", value: 80 }, 45)).toBe(45);
    expect(depositFor({ kind: "percent", value: 33 }, 100.01)).toBe(33);
    expect(depositFor({ kind: "percent", value: 150 }, 40)).toBe(40);
    expect(depositFor({ kind: "none", value: 20 }, 45)).toBe(0);
    expect(depositFor(null, 45)).toBe(0);
    // Never less than a card can be charged: 1% of $20 is raised to Stripe's 50 cents, and a total under that takes none.
    expect(depositFor({ kind: "percent", value: 1, least: 0.5 }, 20)).toBe(0.5);
    expect(depositFor({ kind: "fixed", value: 0.25, least: 0.5 }, 0.4)).toBe(0);
  });

  it("says what can't be booked together", () => {
    expect(bookingProblem([])).toMatch(/Pick what/);
    expect(bookingProblem([mowing, { ...mowing, id: "s-2", every_weeks: 2 }])).toMatch(/same schedule/);
    expect(bookingProblem([mowing, cleanup])).toBeNull();
    expect(repeatWords(1)).toBe("Every week");
    expect(repeatWords(2)).toBe("Every 2 weeks");
    expect(repeatWords(null)).toBeNull();
  });
});

describe("an item priced by a measure", () => {
  it("is known by its unit: one of a thing or a visit isn't one", () => {
    for (const unit of ["sq ft", "hr", "yd", "ton", "linear ft"]) expect(measuredUnit(unit)).toBe(unit);
    for (const unit of ["ea", "Each", "item", "job", "visit", "", " ", null, undefined]) expect(measuredUnit(unit)).toBeNull();
    expect(measuredUnit(" sq ft ")).toBe("sq ft");
  });

  it("is booked as one of its unit, at that price: the form asks for no quantity", () => {
    const tarAndChip: BookableItem = { id: "s-tar", name: "Tar and chip surface", unit: "sq ft", unit_price: 2.75, taxable: false };
    const price = bookingPrice([tarAndChip], { taxRate: 0 });
    expect(price.total).toBe(2.75);
    expect(price.lines[0]).toMatchObject({ unit: "sq ft", unit_price: 2.75 });
  });
});
