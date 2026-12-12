import { describe, expect, it } from "vitest";
import type { OnHand, Part, StockLocation, Target } from "../src/features/inventory/inventoryData";
import { cellState, columnsFor, restockPlan, stockRows, usedBetween, usedByWeek, type StockCell } from "../src/features/inventory/stockFigures";

const cell = (have: number, min: number | null, max: number | null = null): StockCell => ({ have, min, max, state: cellState(have, min) });
const cells = (entries: Record<string, StockCell>) => new Map(Object.entries(entries));

describe("a part's count in a place", () => {
  it("is out at none, low below its level, fine at it, and has no state with no level", () => {
    expect(cellState(0, 4)).toBe("out");
    expect(cellState(-1, 4)).toBe("out");
    expect(cellState(2, 4)).toBe("low");
    expect(cellState(4, 4)).toBe("ok");
    expect(cellState(3, null)).toBe("none");
  });
});

describe("the one thing to do about a part that's low", () => {
  it("is nothing when no place is below its level", () => {
    expect(restockPlan(cells({ shop: cell(10, 5, 20) }), undefined, true, "shop")).toBeNull();
  });

  it("waits when what's on order brings every place back to its level", () => {
    expect(restockPlan(cells({ shop: cell(10, 24, 30) }), { quantity: 14, arrives: "2026-12-14" }, true, "shop")).toEqual({ kind: "onOrder", quantity: 14, arrives: "2026-12-14" });
  });

  it("moves spare from a place with more than its top level", () => {
    const plan = restockPlan(cells({ t2: cell(3, 1, 2), t4: cell(0, 1, 2) }), undefined, true, "shop");
    expect(plan).toEqual({ kind: "move", quantity: 1, from: "t2", to: "t4" });
  });

  it("orders to the shop what fills every level, less what's on order, moving what the shop has to the place that's out first", () => {
    const plan = restockPlan(cells({ shop: cell(40, 120), t2: cell(6, 20), t3: cell(0, 20) }), undefined, true, "shop");
    expect(plan).toEqual({ kind: "order", quantity: 114, to: "shop", coming: 0, first: { quantity: 20, to: "t3" } });
    const more = restockPlan(cells({ shop: cell(4, 10, 20), t2: cell(0, 4, 6) }), { quantity: 5, arrives: null }, true, "shop");
    expect(more).toMatchObject({ kind: "order", quantity: 17, coming: 5 });
  });

  it("for someone who doesn't order, says how many short", () => {
    expect(restockPlan(cells({ shop: cell(2, 6) }), undefined, false, "shop")).toEqual({ kind: "short", quantity: 4 });
  });
});

const place = (id: string, name: string, truck = false, active = true) => ({ id, name, equipment_id: truck ? `eq-${id}` : null, active }) as StockLocation;
const part = (id: string, name: string, category: string | null = null) => ({ id, name, unit: "ea", category }) as Part;
const target = (location_id: string, service_id: string, min: number, max: number | null = null) => ({ location_id, service_id, min_quantity: min, max_quantity: max }) as Target;
const onHand = (location_id: string, service_id: string, quantity: number) => ({ location_id, service_id, quantity }) as OnHand;

describe("Running low's rows", () => {
  const locations = [place("t2", "Truck 2", true), place("shop", "Shop"), place("old", "Old van", true, false)];
  const parts = [part("salt", "Rock salt"), part("paint", "Line paint"), part("tips", "Paint tips"), part("tape", "Tape")];
  const targets = [target("shop", "salt", 120), target("t2", "salt", 20), target("shop", "paint", 4), target("shop", "tips", 6), target("shop", "tape", 2), target("old", "tape", 50)];
  const stock = [onHand("shop", "salt", 40), onHand("t2", "salt", 6), onHand("shop", "paint", 3), onHand("shop", "tips", 2), onHand("shop", "tape", 5), onHand("t2", "tape", 1)];

  const rows = stockRows({
    parts,
    locations,
    onHand: stock,
    targets,
    used: new Map([["salt", 212]]),
    usedBefore: new Map([["paint", 4]]),
    onOrder: new Map(),
    canOrder: true,
  });

  it("puts what's low first, most used first, and what hasn't been used lately after, with nothing to do", () => {
    expect(rows.map((r) => [r.part.name, r.low, r.quiet])).toEqual([
      ["Rock salt", true, false],
      ["Paint tips", true, false],
      ["Line paint", true, true],
      ["Tape", false, false],
    ]);
    expect(rows[2]!.action).toBeNull();
    expect(rows[0]!.action).toMatchObject({ kind: "order", to: "shop" });
  });

  it("leaves out places not in use, and shows some of a part where it has no level", () => {
    const tape = rows.find((r) => r.part.id === "tape")!;
    expect([...tape.cells.keys()].sort()).toEqual(["shop", "t2"]);
    expect(tape.cells.get("t2")).toEqual({ have: 1, min: null, max: null, state: "none" });
  });

  it("has a column for each place in the rows, the shop before trucks", () => {
    expect(columnsFor(rows, locations).map((l) => l.name)).toEqual(["Shop", "Truck 2"]);
    expect(columnsFor([], locations)).toEqual([]);
  });
});

describe("used each week", () => {
  const moves = [
    { service_id: "salt", quantity: 10, on: "2026-11-30" },
    { service_id: "salt", quantity: 5, on: "2026-12-08" },
    { service_id: "patch", quantity: 2, on: "2026-12-09" },
    { service_id: "rag", quantity: 3, on: "2026-12-09" },
    { service_id: "free", quantity: 1, on: "2026-12-09" },
    { service_id: "salt", quantity: 99, on: "2026-12-20" },
  ];
  const parts = new Map([["salt", { category: "Snow and ice" }], ["patch", { category: "Patching" }], ["rag", { category: null }], ["free", { category: "Patching" }]]);
  const costs = new Map<string, number | null>([["salt", 10], ["patch", 20], ["rag", 1]]);

  it("adds up what was used between two days", () => {
    expect(usedBetween(moves, "2026-12-01", "2026-12-12")).toEqual(new Map([["salt", 5], ["patch", 2], ["rag", 3], ["free", 1]]));
  });

  it("stacks each week at cost by what the parts are for, the rest together, and counts what has no cost", () => {
    const weekly = usedByWeek(moves, ["2026-11-30", "2026-12-07"], parts, costs, 1);
    expect(weekly.categories).toEqual(["Snow and ice", ""]);
    expect(weekly.weeks).toEqual([
      { start: "2026-11-30", values: [100, 0], total: 100 },
      { start: "2026-12-07", values: [50, 43], total: 93 },
    ]);
    expect(weekly.uncosted).toBe(1);
  });

  it("is empty with nothing used", () => {
    const weekly = usedByWeek([], ["2026-12-07"], parts, costs);
    expect(weekly.categories).toEqual([]);
    expect(weekly.weeks).toEqual([{ start: "2026-12-07", values: [], total: 0 }]);
  });
});
