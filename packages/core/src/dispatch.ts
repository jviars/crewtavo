/**
 * Dispatch fit (supabase/migrations/20261211151000_dispatch_zones_skills.sql): whether a crew suits a
 * visit, by where it is (the crew's zones), what it needs (skills the job and its services need,
 * against the crew's and its people's), and how full the crew's day already is (its capacity in hours
 * or visits). The schedule warns with these and suggests the crews that fit; nothing here stops a
 * visit being scheduled.
 */
import { postalInArea } from "./forms";

/** A GeoJSON Polygon or MultiPolygon, as a zone drawn on the map is kept: longitude, then latitude. */
export interface ZoneArea {
  type: "Polygon" | "MultiPolygon";
  coordinates: number[][][] | number[][][][];
}

export interface Zone {
  id: string;
  name: string;
  /** Codes as the database keeps them (postalKey), or their first digits. */
  zips: readonly string[];
  area: ZoneArea | null;
}

/** Where a visit is: its property's spot on the map and its postal code, either of which may be missing. */
export interface Place {
  lat?: number | null;
  lng?: number | null;
  postal_code?: string | null;
}

/** "46201-1234" → "46201", "k1a 0b6" → "K1A0B6": the database's private.postal_key. */
export function postalKey(text: string | null | undefined): string {
  const us = /^\s*(\d{5})/.exec(text ?? "");
  return us ? us[1]! : (text ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Whether a point (lng, lat) is inside a ring, by counting the edges a line east of it crosses. */
function inRing(lng: number, lat: number, ring: readonly (readonly number[])[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as [number, number];
    const [xj, yj] = ring[j] as [number, number];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether a point is in a drawn area: inside a polygon's outline and none of its holes. */
export function inArea(point: { lat: number; lng: number }, area: ZoneArea | null | undefined): boolean {
  if (!area || !Array.isArray(area.coordinates)) return false;
  const polygons = (area.type === "MultiPolygon" ? area.coordinates : [area.coordinates]) as number[][][][];
  return polygons.some((rings) => Array.isArray(rings) && rings.length > 0 && inRing(point.lng, point.lat, rings[0]!) && !rings.slice(1).some((hole) => inRing(point.lng, point.lat, hole)));
}

/**
 * Whether a place is in a zone: inside what's drawn, or its code is one of the zone's (or starts with
 * one, as sales areas match). Null when the place has neither a spot on the map nor a code: nobody can say.
 */
export function inZone(zone: Zone, place: Place | null | undefined): boolean | null {
  const point = place?.lat != null && place?.lng != null ? { lat: place.lat, lng: place.lng } : null;
  const key = postalKey(place?.postal_code);
  if (!point && !key) return null;
  if (point && inArea(point, zone.area)) return true;
  return Boolean(key) && zone.zips.some((zip) => postalInArea(key, zip));
}

/** The zones a place is in. */
export const zonesAt = (zones: readonly Zone[], place: Place | null | undefined) => zones.filter((z) => inZone(z, place) === true);

export interface CrewCapacity {
  id: string;
  name: string;
  capacity_hours?: number | string | null;
  capacity_visits?: number | null;
}

/** A visit already on the crew's day, for how full it is: its length in hours. */
export interface DayVisit {
  id: string;
  hours: number;
}

/**
 * A visit's length in hours: its start and end, or for one at any time that day its job's usual
 * visit length (jobs.visit_duration_min), else an hour.
 */
export function visitHours(visit: { starts_at?: string | null; ends_at?: string | null; job?: { visit_duration_min?: number | null } | null }): number {
  if (visit.starts_at && visit.ends_at) return Math.max(0, (Date.parse(visit.ends_at) - Date.parse(visit.starts_at)) / 3_600_000);
  return (visit.job?.visit_duration_min ?? 60) / 60;
}

export interface CrewFit {
  crew_id: string;
  /** The crew's zones' names; none means it works anywhere. */
  zones: string[];
  /** In one of the crew's zones; null when it has none or the place can't be told. */
  in_zone: boolean | null;
  /** Skills the visit needs that neither the crew nor anyone on the visit has. */
  missing: string[];
  /** The crew's day with this visit on it. */
  hours: number;
  visits: number;
  capacity_hours: number | null;
  capacity_visits: number | null;
  over_hours: boolean;
  over_visits: boolean;
  /** How many of the three it fails: 0 fits. */
  problems: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * How a crew fits a visit. `people` are who'd be on it (the people picked, else the crew's own:
 * visitPeople), and `skillsOf` gives each person's skills. `day` is the crew's other visits that day
 * (not this one, nor cancelled ones), and `hours` this visit's length.
 */
export function crewFit(input: {
  crew: CrewCapacity;
  place: Place | null | undefined;
  zones: readonly Zone[];
  crewZones: ReadonlyMap<string, readonly string[]>;
  needs: readonly string[];
  crewSkills: ReadonlyMap<string, readonly string[]>;
  people: readonly string[];
  skillsOf: ReadonlyMap<string, readonly string[]>;
  day: readonly DayVisit[];
  hours: number;
}): CrewFit {
  const { crew } = input;
  const mine = (input.crewZones.get(crew.id) ?? []).map((id) => input.zones.find((z) => z.id === id)).filter((z): z is Zone => Boolean(z));
  const answers = mine.map((z) => inZone(z, input.place));
  const in_zone = !mine.length || answers.every((a) => a === null) ? null : answers.some((a) => a === true);
  const has = new Set([...(input.crewSkills.get(crew.id) ?? []), ...input.people.flatMap((p) => input.skillsOf.get(p) ?? [])]);
  const missing = [...new Set(input.needs)].filter((s) => !has.has(s));
  const hours = round1(input.day.reduce((s, v) => s + v.hours, 0) + input.hours);
  const visits = input.day.length + 1;
  const capacity_hours = crew.capacity_hours == null || crew.capacity_hours === "" ? null : Number(crew.capacity_hours);
  const capacity_visits = crew.capacity_visits ?? null;
  const over_hours = capacity_hours != null && hours > capacity_hours + 1e-9;
  const over_visits = capacity_visits != null && visits > capacity_visits;
  const problems = (in_zone === false ? 1 : 0) + (missing.length ? 1 : 0) + (over_hours || over_visits ? 1 : 0);
  return { crew_id: crew.id, zones: mine.map((z) => z.name), in_zone, missing, hours, visits, capacity_hours, capacity_visits, over_hours, over_visits, problems };
}

/**
 * The crews that suit a visit best first: those that fit, then those in its zone, then those with
 * the most room left in the day (by the share of their capacity used), then by name.
 */
export function rankCrews<T extends CrewFit>(fits: readonly T[], nameOf: (id: string) => string): T[] {
  const used = (f: CrewFit) => Math.max(f.capacity_hours ? f.hours / f.capacity_hours : 0, f.capacity_visits ? f.visits / f.capacity_visits : 0);
  const zoneRank = (f: CrewFit) => (f.in_zone === true ? 0 : f.in_zone === null ? 1 : 2);
  return [...fits].sort((a, b) => a.problems - b.problems || zoneRank(a) - zoneRank(b) || used(a) - used(b) || nameOf(a.crew_id).localeCompare(nameOf(b.crew_id)));
}

/** Map entries from rows: crew → its zones, person → their skills, and the like. */
export function groupIds<R>(rows: readonly R[] | null | undefined, key: (r: R) => string, value: (r: R) => string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of rows ?? []) out.set(key(r), [...(out.get(key(r)) ?? []), value(r)]);
  return out;
}
