/**
 * "When it can go down", the schedule step of a signed paving project (Trade-Paving-Signed): the
 * next days the business works, each with the crew's bookings and, when there's a forecast near the
 * lot, whether the weather suits the work by the business's own weather rules (core weatherRisks).
 * The first day that does both is the one offered. Pure, so it's tested on its own.
 */
import { weatherRisks, type DayOutlook, type WeatherRule } from "@crewtavo/core/weather";
import { daysOff } from "@crewtavo/core/slots";
import { addDaysIso } from "@/lib/format";
import { t } from "@/lib/i18n";

/** The next `count` days after `today` that are working days (0 Sunday … 6 Saturday). */
export function nextWorkdays(today: string, days: readonly number[], count: number): string[] {
  const out: string[] = [];
  const working = days.length ? days : [0, 1, 2, 3, 4, 5, 6];
  for (let i = 1; out.length < count && i <= 60; i++) {
    const d = addDaysIso(today, i);
    if (working.includes(new Date(`${d}T12:00:00Z`).getUTCDay())) out.push(d);
  }
  return out;
}

/**
 * The days of the week a crew's job can go down (0 Sunday to 6): the ones the business picked to
 * work (Settings → Company), the same as a multi-day booking (core slots daysOff); a business that
 * never picked works weekdays here, as it does there.
 */
export const jobDays = (settings: unknown) => [0, 1, 2, 3, 4, 5, 6].filter((d) => !daysOff(settings).includes(d));

/** Miles between two points on the map. */
export function milesBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** How near the shop must be for its forecast to stand for the lot's. */
export const NEAR_MILES = 20;

/**
 * The crew for the work: the one whose name shares a word with the work on the estimate (a
 * "Sealcoat crew" for sealcoating), else the first. Null without crews.
 */
export function crewFor<C extends { id: string; name: string }>(crews: readonly C[], work: readonly string[]): C | null {
  const words = new Set(work.flatMap((w) => w.toLowerCase().match(/[a-z]{4,}/g) ?? []).map(stem));
  const named = crews.find((c) => (c.name.toLowerCase().match(/[a-z]{4,}/g) ?? []).some((w) => w !== "crew" && words.has(stem(w))));
  return named ?? crews[0] ?? null;
}
/** "sealcoating", "sealcoat" and "sealcoats" are one word here. */
const stem = (w: string) => w.replace(/(ing|ers|er|es|s)$/, "");

export interface Booking { title: string }
export interface DayPlan {
  date: string;
  /** The crew's visits that day. */
  bookings: Booking[];
  /** The day's forecast, when there is one. */
  weather: { sky: string; high: number | null; low: number | null; rain: number | null } | null;
  /** Why the weather doesn't suit the work, by the rules; empty when it does or there's no forecast. */
  risks: string[];
  /** Free and, where there's a forecast, the weather suits it. */
  good: boolean;
  /** In a few short words: "Warm and dry, crew free", "Too cold", "Booked". What's booked is in `bookings`. */
  note: string;
}

/** A risk from core weatherRisks in two or three words. */
export function riskWord(risk: string): string {
  // weatherRisks is canonical English here; the short office words are what translate.
  if (/below/.test(risk)) return t("Too cold");
  if (/above/.test(risk)) return t("Too hot");
  if (/dry time/.test(risk)) return t("Rain in the dry time");
  if (/rain/.test(risk)) return t("Rain likely");
  if (/wind/.test(risk)) return t("Too windy");
  return t("Weather");
}

/** Each day's plan, from the crew's bookings (`crew` is its name) and the forecast (null: none for the lot). */
export function planDays(dates: readonly string[], bookings: ReadonlyMap<string, Booking[]>, outlook: readonly DayOutlook[] | null, rules: readonly WeatherRule[]): DayPlan[] {
  const byDate = new Map((outlook ?? []).map((d) => [d.date, d]));
  const checks = { warm: rules.some((r) => r.min_temp_f != null), dry: rules.some((r) => r.max_rain_pct != null || r.requires_dry_hours) };
  return dates.map((date) => {
    const day = byDate.get(date) ?? null;
    const booked = bookings.get(date) ?? [];
    const risks = day && rules.length ? weatherRisks([...rules], date, [...(outlook ?? [])]) : [];
    const weatherOk = !risks.length;
    // A day card is narrow: its note stays a few short words, and what's booked goes in its title.
    const note = booked.length
      ? t("Booked")
      : !weatherOk
        ? riskWord(risks[0]!)
        : day && checks.warm && checks.dry
          ? t("Warm and dry, crew free")
          : day && checks.warm
            ? t("Warm, crew free")
            : day && checks.dry
              ? t("Dry, crew free")
              : t("Crew free");
    return {
      date,
      bookings: booked,
      weather: day ? { sky: (day as { sky?: string }).sky ?? "", high: day.temp_max_f, low: day.temp_min_f, rain: day.rain_chance_pct } : null,
      risks,
      good: !booked.length && weatherOk,
      note,
    };
  });
}

/**
 * The day offered: the first good one the forecast reaches; past the forecast, the first with the
 * crew free (the weather there isn't known, so it isn't called good); else none.
 */
export const pickDay = (days: readonly DayPlan[]) => (days.find((d) => d.good && d.weather) ?? days.find((d) => d.good))?.date ?? null;
