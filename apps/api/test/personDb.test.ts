/** The columns the test database's signed-in client refuses are the ones the schema doesn't grant (fixtures/personDb.ts). */
import { expect, it } from "vitest";
import { refusedColumns } from "./fixtures/personDb";

it("refuses what people aren't given, however deep it's asked for", () => {
  expect(refusedColumns("visits", "id, title, job:jobs!inner(id, number)")).toEqual([]);
  expect(refusedColumns("visits", "id, price")).toEqual(["visits.price"]);
  expect(refusedColumns("jobs", "id, visits(id, price), entries:time_entries(id, labor_rate)")).toEqual(["visits.price", "time_entries.labor_rate"]);
});
