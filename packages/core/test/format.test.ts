import { afterEach, describe, expect, it } from "vitest";
import { setLanguageChoice } from "../src/i18n";
import { formatter } from "../src/format";

const space = (text: string) => text.replace(/\s/g, " ");

afterEach(() => setLanguageChoice(false));

describe("the shared formatter", () => {
  it("writes US English money, dates, times and numbers as the pages do", () => {
    const f = formatter("en", { country: "US", currency: "USD" });
    expect(f.money(1234.5)).toBe("$1,235");
    expect(f.moneyCents(1234.5)).toBe("$1,234.50");
    expect(f.moneyCompact(9_870)).toBe("$9.9K");
    expect(f.moneyCompact(711)).toBe("$711");
    expect(f.number(12345.678, 2)).toBe("12,345.68");
    expect(f.day("2026-10-15")).toBe("Thu, Oct 15");
    expect(f.date("2026-10-15")).toBe("Oct 15, 2026");
    expect(space(f.time("2026-10-15T13:20:00Z", "America/New_York"))).toBe("9:20 AM");
    expect(space(f.dateTime("2026-10-15T13:20:00Z", "America/New_York"))).toBe("Thu, Oct 15, 9:20 AM");
  });

  it("writes Spanish with es-US: US money and numbers, Spanish words, only while language choice is on", () => {
    expect(formatter("es", { country: "US" }).day("2026-10-15")).toBe("Thu, Oct 15");
    setLanguageChoice(true);
    const f = formatter("es", { country: "US", currency: "USD" });
    expect(f.moneyCents(1234.5)).toBe("$1,234.50");
    expect(f.number(12345.6, 1)).toBe("12,345.6");
    expect(f.day("2026-10-15")).toBe("jue, 15 de oct");
    expect(f.date("2026-10-15")).toBe("15 oct 2026");
    expect(space(f.time("2026-10-15T13:20:00Z", "America/New_York"))).toBe("9:20 a.m.");
    expect(space(f.dateTime("2026-10-15T13:20:00Z", "America/New_York"))).toBe("jue, 15 de oct, 9:20 a.m.");
  });

  it("lets the business's country write English dates and times its way", () => {
    const gb = formatter("en", { country: "GB", currency: "GBP" });
    expect(gb.date("2026-10-15")).toBe("15 Oct 2026");
    expect(gb.time("2026-10-15T13:20:00Z", "Europe/London")).toBe("14:20");
    expect(gb.clock(7)).toBe("07:00");
    expect(gb.moneyCents(1234.5)).toBe("£1,234.50");
    const ca = formatter("en", { country: "CA", currency: "CAD" });
    expect(space(ca.time("2026-10-15T13:20:00Z", "America/Toronto"))).toBe("9:20 a.m.");
    expect(ca.clock(13, 30)).toBe("1:30 p.m.");
  });

  it("writes clock labels and durations compactly, in the language", () => {
    const en = formatter("en", { country: "US" });
    setLanguageChoice(true);
    const es = formatter("es", { country: "US" });
    expect(en.clock(7)).toBe("7 AM");
    expect(en.clock(13, 30)).toBe("1:30 PM");
    expect(en.clock(13, 0, { minutes: true })).toBe("1:00 PM");
    expect(es.clock(13, 30)).toBe("1:30 p.m.");
    expect(en.duration(65 * 60_000)).toBe("1h 05m");
    expect(en.duration(7 * 60_000)).toBe("7m");
    expect(es.duration(65 * 60_000)).toBe("1h 05min");
    expect(es.duration(7 * 60_000)).toBe("7min");
  });

  it("names weekdays and months in the language", () => {
    const en = formatter("en");
    setLanguageChoice(true);
    const es = formatter("es");
    expect([en.weekday(1), en.weekday(1, "short"), en.month(4), en.month(4, "short")]).toEqual(["Monday", "Mon", "April", "Apr"]);
    expect([es.weekday(1), es.weekday(1, "short"), es.month(4), es.month(4, "short")]).toEqual(["lunes", "lun", "abril", "abr"]);
  });

  it("falls back to US dollars and English rather than throwing for bad input", () => {
    expect(formatter("en", { currency: "NOPE" }).moneyCents(12.5)).toBe("$12.50");
    expect(formatter("fr" as never).locale).toBe("en");
    expect(formatter("en").date("not a date")).toBe("");
  });
});
