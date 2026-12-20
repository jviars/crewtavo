/** Snow's own Spanish: weather sentences keep their articles and one-o'clock forms right, with English unchanged. */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import type { PlaceWeather } from "@crewtavo/core/weather";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { snowStory, whenInSentence } from "../src/features/snow/SnowWeather";
import { readDepths } from "../src/features/snow/SnowPrices";
import { snowClockText } from "../src/features/snow/snowData";
import { standingOf } from "../src/features/snow/storm";
import { setCountry } from "../src/lib/format";
import { t } from "../src/lib/i18n";

type Hour = PlaceWeather["hours"][number];
const hour = (time: string, snow_in: number): Hour => ({ time, night: true, temp_f: 24, sky: snow_in ? "snow" : "clear", snow_in, rain_chance_pct: null, wind_mph: null, gust_mph: null });
const hours = [hour("2026-12-15T18:00", 0), hour("2026-12-15T19:00", 0.2), hour("2026-12-16T01:00", 0.8), hour("2026-12-16T13:00", 0.1)];

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
  setCountry(null);
});

describe("snow weather in Spanish", () => {
  it("writes a day and time as words a whole sentence can use, with la for one o'clock", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(whenInSentence(hours[1]!)).toBe("martes a las 7 p.m.");
    expect(whenInSentence(hours[2]!)).toBe("miércoles a la 1 a.m.");
    setLocale("en");
    expect(whenInSentence(hours[1]!)).toBe("Tue 7 PM");
  });

  it("writes a promised time through the shared clock, so one o'clock keeps la", () => {
    setLanguageChoice(true);
    setLocale("es");
    setCountry({ country: "GB" });
    const time = snowClockText("01:00:00", "GB");
    expect(time).toBe("1 a.m.");
    expect(t("Clear by {time}", { time })).toBe("Despejar antes de la 1 a.m.");
    expect(snowClockText("13:30:00", "GB")).toBe("1:30 p.m.");
  });

  it("keeps the depth rows' validation natural for a depth and for a storm price, with English unchanged", () => {
    const rows = [{ upTo: "", value: "1" }, { upTo: "", value: "2" }];
    expect(() => readDepths(rows, "depth", "Only the last depth can be left without a depth.")).toThrow("Only the last depth can be left without a depth.");
    expect(() => readDepths(rows, "storm price", "Only the last storm price can be left without a depth.")).toThrow("Only the last storm price can be left without a depth.");
    setLanguageChoice(true);
    setLocale("es");
    expect(() => readDepths(rows, t("depth", { context: "snow" }), t("Only the last depth can be left without a depth."))).toThrow("Solo la última cantidad puede quedar sin límite.");
    expect(() => readDepths(rows, t("storm price"), t("Only the last storm price can be left without a depth."))).toThrow("Solo el último precio por tormenta puede quedar sin límite de pulgadas.");
  });

  it("writes how far below a trigger a forecast is without making one inch plural", () => {
    const site = { paused: false, located: true, rules: { trigger_in: 2 }, told: false };
    expect(standingOf(site, 1, 0).note).toBe("1 in short");
    setLanguageChoice(true);
    setLocale("es");
    expect(standingOf(site, 1, 0).note).toBe("a 1 pulg del límite");
  });

  it("uses the snow sentence's own until, not the team-chat one", () => {
    expect(t("until {time}", { time: "Thu, Dec 18, 6:00 PM", context: "snow" })).toBe("until Thu, Dec 18, 6:00 PM");
    setLanguageChoice(true);
    setLocale("es");
    expect(t("until {time}", { time: "jue, 18 dic, 6:00 p.m.", context: "snow" })).toBe("hasta el jue, 18 dic, 6:00 p.m.");
  });

  it("puts del and el where the snow story's prepositions need them, and leaves English exactly as it was", () => {
    expect(snowStory(hours)).toBe("Snow starts around Tue 7 PM, heaviest around Wed 1 AM at 0.8 in an hour. About 1.1 in by Wed 1 PM.");
    setLanguageChoice(true);
    setLocale("es");
    expect(snowStory(hours)).toBe("La nieve empieza alrededor del martes a las 7 p.m., con lo más fuerte alrededor del miércoles a la 1 a.m. a razón de 0.8 pulg por hora. Cerca de 1.1 pulg para el miércoles a la 1 p.m.");
  });
});
