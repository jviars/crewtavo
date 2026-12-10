import { describe, expect, it } from "vitest";
import { crewFit, groupIds, inArea, inZone, postalKey, rankCrews, visitHours, zonesAt, type Zone } from "../src/dispatch";

// A square around downtown Indianapolis, with a hole in the middle, and the zips north of it.
const square: Zone = {
  id: "z1",
  name: "Downtown",
  zips: [],
  area: {
    type: "Polygon",
    coordinates: [
      [[-86.2, 39.7], [-86.1, 39.7], [-86.1, 39.8], [-86.2, 39.8], [-86.2, 39.7]],
      [[-86.16, 39.74], [-86.14, 39.74], [-86.14, 39.76], [-86.16, 39.76], [-86.16, 39.74]],
    ],
  },
};
const north: Zone = { id: "z2", name: "North", zips: ["46220", "4624"], area: null };
const far: Zone = { id: "z3", name: "Far", zips: [], area: { type: "MultiPolygon", coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]], [[[10, 10], [11, 10], [11, 11], [10, 10]]]] } };

describe("zones", () => {
  it("keeps codes as the database does", () => {
    expect(postalKey("46201-1234")).toBe("46201");
    expect(postalKey("k1a 0b6")).toBe("K1A0B6");
    expect(postalKey(null)).toBe("");
  });
  it("finds a spot inside what's drawn, but not in its hole, and in any part of a multipolygon", () => {
    expect(inArea({ lat: 39.72, lng: -86.18 }, square.area)).toBe(true);
    expect(inArea({ lat: 39.75, lng: -86.15 }, square.area)).toBe(false);
    expect(inArea({ lat: 39.9, lng: -86.18 }, square.area)).toBe(false);
    expect(inArea({ lat: 10.2, lng: 10.8 }, far.area)).toBe(true);
    expect(inArea({ lat: 10.2, lng: 10.8 }, null)).toBe(false);
  });
  it("matches a code, or the start of one, and can't tell with neither a spot nor a code", () => {
    expect(inZone(north, { postal_code: "46220-0001" })).toBe(true);
    expect(inZone(north, { postal_code: "46240" })).toBe(true);
    expect(inZone(north, { postal_code: "46201" })).toBe(false);
    expect(inZone(north, { lat: 39.72, lng: -86.18 })).toBe(false);
    expect(inZone(square, { lat: 39.72, lng: -86.18, postal_code: "46201" })).toBe(true);
    expect(inZone(square, {})).toBeNull();
    expect(zonesAt([square, north, far], { lat: 39.72, lng: -86.18, postal_code: "46220" }).map((z) => z.name)).toEqual(["Downtown", "North"]);
  });
});

describe("a crew's fit for a visit", () => {
  const zones = [square, north];
  const base = {
    place: { lat: 39.72, lng: -86.18, postal_code: "46204" },
    zones,
    crewZones: groupIds([{ crew: "c1", zone: "z1" }, { crew: "c2", zone: "z2" }], (r) => r.crew, (r) => r.zone),
    needs: ["irrigation"],
    crewSkills: new Map([["c2", ["irrigation"]]]),
    people: [] as string[],
    skillsOf: new Map([["ray", ["irrigation"]]]),
    day: [{ id: "v1", hours: 6 }],
    hours: 1.5,
  };
  it("fits a crew in the zone, with the skill among its people, and room in its day", () => {
    const fit = crewFit({ ...base, crew: { id: "c1", name: "Crew 1", capacity_hours: "8" }, people: ["ray"] });
    expect(fit).toMatchObject({ zones: ["Downtown"], in_zone: true, missing: [], hours: 7.5, visits: 2, capacity_hours: 8, over_hours: false, problems: 0 });
  });
  it("says what's wrong: outside its zones, a skill nobody on it has, and over its day", () => {
    const fit = crewFit({ ...base, crew: { id: "c1", name: "Crew 1", capacity_hours: 7, capacity_visits: 1 }, place: { postal_code: "46220" } });
    expect(fit).toMatchObject({ in_zone: false, missing: ["irrigation"], over_hours: true, over_visits: true, problems: 3 });
  });
  it("counts a crew's own skill, and a crew with no zones works anywhere", () => {
    expect(crewFit({ ...base, crew: { id: "c2", name: "Crew 2" } })).toMatchObject({ in_zone: false, missing: [], problems: 1 });
    expect(crewFit({ ...base, crew: { id: "c3", name: "Crew 3" } })).toMatchObject({ zones: [], in_zone: null, missing: ["irrigation"], problems: 1 });
  });
  it("ranks crews that fit first, then in the zone, then with room left", () => {
    const fits = [
      crewFit({ ...base, crew: { id: "c3", name: "Crew 3", capacity_hours: 8 }, needs: [] }),
      crewFit({ ...base, crew: { id: "c1", name: "Crew 1", capacity_hours: 8 }, needs: [] }),
      crewFit({ ...base, crew: { id: "c2", name: "Crew 2" }, needs: [] }),
      crewFit({ ...base, crew: { id: "c4", name: "Crew 4", capacity_hours: 20 }, needs: [], day: [] }),
    ];
    const names: Record<string, string> = { c1: "Crew 1", c2: "Crew 2", c3: "Crew 3", c4: "Crew 4" };
    expect(rankCrews(fits, (id) => names[id]!).map((f) => f.crew_id)).toEqual(["c1", "c4", "c3", "c2"]);
  });
  it("takes a visit's length from its times, else its job's usual length, else an hour", () => {
    expect(visitHours({ starts_at: "2026-12-10T13:00:00Z", ends_at: "2026-12-10T15:30:00Z" })).toBe(2.5);
    expect(visitHours({ job: { visit_duration_min: 45 } })).toBe(0.75);
    expect(visitHours({})).toBe(1);
  });
});
