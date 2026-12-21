/**
 * The calculator and map blocks an AI answer may write (answerCalculator.ts, answerMap.ts): data read
 * into a fixed shape, with sums the quotes' formula reader works out and places named by id only.
 */
import { describe, expect, it } from "vitest";
import { markdownAnswerParts, parseAnswerCalculator, parseAnswerMap, startingValues, workOut } from "../src";

const mulch = {
  title: "Mulch",
  inputs: [
    { key: "area", label: "Bed area", unit: "sq ft", value: 400, min: 0 },
    { key: "depth", label: "Depth", unit: "in", value: 3, step: 0.5 },
    { key: "price", label: "Mulch", options: [{ label: "Hardwood", value: 42 }, { label: "Cedar", value: 58 }] },
  ],
  results: [
    { key: "yards", label: "Cubic yards", formula: "ceil(area * depth / 12 / 27)", digits: 0 },
    { label: "Price", formula: "yards * price", format: "money" },
  ],
};
const calculator = (change: object = {}) => parseAnswerCalculator(JSON.stringify({ ...mulch, ...change }));

describe("a calculator in an answer", () => {
  it("works out each result from the boxes and the results above it", () => {
    const spec = calculator()!;
    expect(startingValues(spec)).toEqual({ area: 400, depth: 3, price: 42 });
    expect(workOut(spec, startingValues(spec))).toEqual([4, 168]);
    expect(workOut(spec, { area: 800, depth: 3, price: 58 })).toEqual([8, 464]);
  });

  it("leaves what can't be worked out yet, and what reads it, empty", () => {
    const spec = calculator({ results: [...mulch.results, { label: "Deposit", formula: "price / 2" }, { label: "Each", formula: "price / (area - area)" }] })!;
    expect(workOut(spec, { area: null, depth: 3, price: 42 })).toEqual([null, null, 21, null]);
  });

  it("is left as it came when a sum reads something it doesn't have, or isn't a sum", () => {
    const sum = (formula: string) => calculator({ results: [{ label: "Price", formula }] });
    expect(sum("area * 2")).not.toBeNull();
    for (const formula of ["area * waste", "yards * 2", "alert(1)", "area; price", "constructor", "area.constructor", "price['x']", "fetch(area)", ""]) expect(sum(formula), formula).toBeNull();
    // A result can't read itself or one below it.
    expect(calculator({ results: [{ key: "total", label: "Total", formula: "total + 1" }] })).toBeNull();
    expect(calculator({ results: [...mulch.results].reverse() })).toBeNull();
  });

  it("refuses names used twice, boxes with no label and values that aren't numbers", () => {
    expect(calculator({ inputs: [mulch.inputs[0], mulch.inputs[0]] })).toBeNull();
    expect(calculator({ inputs: [{ key: "__proto__", label: "Area", value: 1 }] })).toBeNull();
    expect(calculator({ inputs: [{ key: "area", value: 1 }] })).toBeNull();
    expect(calculator({ inputs: [{ key: "area", label: "Area", value: "400" }, ...mulch.inputs.slice(1)] })).toBeNull();
    expect(calculator({ inputs: [] })).toBeNull();
    expect(parseAnswerCalculator("not json")).toBeNull();
  });
});

describe("a map in an answer", () => {
  const id = "48bea154-c25a-4428-b046-b64e5d499948";
  const map = (stops: unknown[], more: object = {}) => parseAnswerMap(JSON.stringify({ stops, ...more }));

  it("names visits and properties by id, in order", () => {
    expect(map([{ visit: id, label: "7:00 AM, Stone base" }, { property: id.toUpperCase(), label: "Oak St lot" }], { title: "Monday's route", route: true })).toEqual({
      title: "Monday's route",
      route: true,
      stops: [{ kind: "visit", id, label: "7:00 AM, Stone base" }, { kind: "property", id, label: "Oak St lot" }],
    });
  });

  it("takes no place of the AI's own: coordinates, an address, or an id that isn't one", () => {
    expect(map([{ lat: 30.2, lng: -97.7, label: "Austin" }])).toBeNull();
    expect(map([{ address: "1 Main St", label: "Main St" }])).toBeNull();
    expect(map([{ visit: "1&properties=2", label: "One" }])).toBeNull();
    expect(map([{ visit: id }])).toBeNull();
    expect(map([])).toBeNull();
    // Coordinates beside an id are dropped.
    expect(map([{ visit: id, label: "One", lat: 1, lng: 2 }])!.stops).toEqual([{ kind: "visit", id, label: "One" }]);
  });
});

describe("a block still being written", () => {
  it("is marked open until its closing fence comes", () => {
    expect(markdownAnswerParts("```calculator\n{\"title\":")).toEqual([{ type: "code", language: "calculator", code: "{\"title\":", open: true }]);
    expect(markdownAnswerParts("```calculator\n{}\n```")).toEqual([{ type: "code", language: "calculator", code: "{}" }]);
  });
});
