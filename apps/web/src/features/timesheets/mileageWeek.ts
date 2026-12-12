/**
 * Timesheets → Mileage's figures for a week (Timesheets-Mileage.dc.html): business distance split
 * between company trucks (a trip with a truck from Equipment) and people's own cars (one without),
 * personal distance, each day's business distance in those two parts, and each person's. Kept apart
 * from the screen so it's tested on its own (test/timesheetGrid.test.ts).
 */
import { roundDistance } from "@crewtavo/core/mileage";

/** What the figures need of a trip. */
export interface WeekTrip {
  user_id: string;
  trip_on: string;
  purpose: "business" | "personal";
  distance: number;
  equipment_id: string | null;
}

export interface PersonMiles {
  userId: string;
  /** Business distance in a company truck, and in their own car. */
  truck: number;
  own: number;
  personal: number;
  trips: number;
}

export interface MileageWeek {
  business: number;
  /** Business distance in people's own cars: what's paid back where the business pays mileage back. */
  own: number;
  truck: number;
  personal: number;
  trips: number;
  /** Each day of `days`, business distance in trucks and own cars. */
  perDay: Array<{ truck: number; own: number }>;
  /** Everyone with a trip, most business distance first. */
  people: PersonMiles[];
}

export function mileageWeek(trips: readonly WeekTrip[], days: readonly string[]): MileageWeek {
  const people = new Map<string, PersonMiles>();
  const perDay = days.map(() => ({ truck: 0, own: 0 }));
  let own = 0;
  let truck = 0;
  let personal = 0;
  for (const t of trips) {
    const p = people.get(t.user_id) ?? { userId: t.user_id, truck: 0, own: 0, personal: 0, trips: 0 };
    people.set(t.user_id, p);
    p.trips += 1;
    if (t.purpose === "personal") {
      p.personal += t.distance;
      personal += t.distance;
      continue;
    }
    const day = perDay[days.indexOf(t.trip_on)];
    if (t.equipment_id) {
      p.truck += t.distance;
      truck += t.distance;
      if (day) day.truck += t.distance;
    } else {
      p.own += t.distance;
      own += t.distance;
      if (day) day.own += t.distance;
    }
  }
  const round = (p: PersonMiles) => ({ ...p, truck: roundDistance(p.truck), own: roundDistance(p.own), personal: roundDistance(p.personal) });
  return {
    business: roundDistance(own + truck),
    own: roundDistance(own),
    truck: roundDistance(truck),
    personal: roundDistance(personal),
    trips: trips.length,
    perDay: perDay.map((d) => ({ truck: roundDistance(d.truck), own: roundDistance(d.own) })),
    people: [...people.values()].map(round).sort((a, b) => b.truck + b.own - (a.truck + a.own) || b.personal - a.personal),
  };
}

/**
 * The top of a chart's scale for a largest value: the next of 1, 2, 2.5 and 5 times a power of ten
 * at or above it (250 for 203, 200 for 105), so its half-way line is a round number too.
 */
export function axisTop(max: number): number {
  if (!(max > 0)) return 10;
  const power = 10 ** Math.floor(Math.log10(max));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * power >= max)!;
  return Math.max(10, step * power);
}
