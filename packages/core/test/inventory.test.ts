import { describe, expect, it } from "vitest";
import { isLow, moveSign, orderTotal, restockNeed, stillToCome } from "../src/inventory";

describe("restock levels", () => {
  it("orders nothing until a part is below its minimum", () => {
    expect(restockNeed({ min_quantity: 5, max_quantity: 8 }, 5)).toBe(0);
    expect(restockNeed({ min_quantity: 5, max_quantity: 8 }, 4)).toBe(4);
  });
  it("fills up to the maximum, or the minimum when there's none", () => {
    expect(restockNeed({ min_quantity: 5, max_quantity: null }, 2)).toBe(3);
  });
  it("counts what's on its way", () => {
    expect(restockNeed({ min_quantity: 5, max_quantity: 8 }, 3, 4)).toBe(0);
    expect(restockNeed({ min_quantity: 5, max_quantity: 8 }, 1, 2)).toBe(5);
  });
  it("fills a truck that's below zero back up to its level", () => {
    expect(restockNeed({ min_quantity: 2, max_quantity: 4 }, -2)).toBe(6);
    expect(isLow({ min_quantity: 2, max_quantity: 4 }, -2)).toBe(true);
    expect(isLow(null, -2)).toBe(false);
  });
});

describe("orders", () => {
  it("add up their lines, to the cent", () => {
    expect(orderTotal([{ quantity: 12, unit_cost: 11.75 }, { quantity: 6, unit_cost: 8.4 }, { quantity: 1, unit_cost: null }])).toBe(191.4);
  });
  it("say what's still to come, never less than none", () => {
    expect(stillToCome(12, 8)).toBe(4);
    expect(stillToCome(6, 7)).toBe(0);
    expect(stillToCome(0.3, 0.1)).toBe(0.2);
  });
});

describe("moves", () => {
  it("read from a location's side", () => {
    expect(moveSign({ from_location_id: "shop", to_location_id: "van" }, "van")).toBe(1);
    expect(moveSign({ from_location_id: "shop", to_location_id: "van" }, "shop")).toBe(-1);
  });
});
