/**
 * The map an AI answer may write in a fenced ```map block: JSON that names visits and clients'
 * properties by id, in order. Where each one is comes from the records themselves, read as the person
 * looking (GET /assistant/places), so a map can't show a place the AI made up or one they may not see.
 */

export interface AnswerMapStop {
  kind: "visit" | "property";
  id: string;
  /** What the answer calls it: "7:00 AM, Stone base". */
  label: string;
}

export interface AnswerMapSpec {
  title?: string;
  stops: AnswerMapStop[];
  /** The stops are driven in this order, so the route can be opened in a maps app. */
  route: boolean;
}

/** A place as the API answers it: the visit or property, where it is and what it opens. */
export interface AnswerPlace {
  id: string;
  line1: string | null;
  line2: string | null;
  city: string | null;
  region: string | null;
  postal_code: string | null;
  lat: number | null;
  lng: number | null;
  /** The address typed on a visit that isn't at a client's property. */
  text: string | null;
  href: string;
}

export const MOST_MAP_STOPS = 50;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const short = (value: unknown, most: number) => (typeof value === "string" && value.trim() && value.length <= most ? value.trim() : null);

/** Reads a map block, or returns null when it isn't one Crewtavo can draw. */
export function parseAnswerMap(code: string): AnswerMapSpec | null {
  let raw: unknown;
  try {
    raw = JSON.parse(code);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const spec = raw as Record<string, unknown>;
  if (!Array.isArray(spec.stops) || !spec.stops.length || spec.stops.length > MOST_MAP_STOPS) return null;
  const stops: AnswerMapStop[] = [];
  for (const each of spec.stops as unknown[]) {
    if (!each || typeof each !== "object" || Array.isArray(each)) return null;
    const stop = each as Record<string, unknown>;
    const kind = stop.visit !== undefined ? "visit" : "property";
    const id = stop[kind];
    const label = short(stop.label, 140);
    if (typeof id !== "string" || !ID.test(id) || !label) return null;
    stops.push({ kind, id: id.toLowerCase(), label });
  }
  const title = short(spec.title, 90);
  return { ...(title ? { title } : {}), stops, route: spec.route === true };
}
