/**
 * The line a new request's notification gets for a time its client picked online ("Booked online for Tue, Nov 3, 10:00 to 11:00 AM."),
 * read in Spanish whichever way the business's country writes the time (core slots.ts bookingSpan); the English is untouched.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { setLanguageChoice, translator } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";
import { translateNotice } from "../src/i18n/patterns";
import { askedTimeLine } from "../src/slots";

beforeAll(() => installSpanish());
afterEach(() => setLanguageChoice(false));

const body = (line: string | null) => translateNotice(translator("es").locale, { kind: "request", title: "New request from Ana Ortiz", body: line }).body;
const line = (country: string | null, zone: string, from: string, to: string | null, status = "assessment_scheduled") =>
  askedTimeLine({ status, asked_starts_at: from, asked_ends_at: to }, zone, country)!.replace(/[\u202f\u00a0]/g, " ");

describe("a booked or asked-for time, in Spanish", () => {
  it("reads the way each country writes it", () => {
    setLanguageChoice(true);
    const cases: Array<[string, string, string]> = [
      ["US", "America/New_York", "Reservada en línea para el mar, 3 de nov, 10:00 a 11:00 a.m."],
      ["CA", "America/Toronto", "Reservada en línea para el mar, 3 de nov, 10:00 a 11:00 a.m."],
      ["GB", "Europe/London", "Reservada en línea para el mar, 3 de nov, 3:00 p.m. a 4:00 p.m."],
      ["IE", "Europe/Dublin", "Reservada en línea para el mar, 3 de nov, 3:00 p.m. a 4:00 p.m."],
      ["AU", "Australia/Sydney", "Reservada en línea para el mié, 4 de nov, 2:00 a 3:00 a.m."],
      ["NZ", "Pacific/Auckland", "Reservada en línea para el mié, 4 de nov, 4:00 a 5:00 a.m."],
      ["IN", "Asia/Kolkata", "Reservada en línea para el mar, 3 de nov, 8:30 a 9:30 p.m."],
    ];
    for (const [country, zone, expected] of cases) {
      const english = line(country, zone, "2026-11-03T15:00:00Z", "2026-11-03T16:00:00Z");
      expect(body(english), english).toBe(expected);
      const asked = line(country, zone, "2026-11-03T15:00:00Z", "2026-11-03T16:00:00Z", "new");
      expect(body(asked), asked).toBe(expected.replace("Reservada en línea para el", "Pidió para el") + " Espera tu visto bueno.");
    }
  });

  it("keeps a start with no AM or PM of its own as it is, and a lone start", () => {
    setLanguageChoice(true);
    expect(body(line("US", "America/New_York", "2026-11-03T18:00:00Z", "2026-11-03T19:00:00Z"))).toBe("Reservada en línea para el mar, 3 de nov, 1:00 a 2:00 p.m.");
    expect(body(line("US", "America/New_York", "2026-11-03T15:00:00Z", null, "new"))).toBe("Pidió para el mar, 3 de nov, 10:00 a.m. Espera tu visto bueno.");
  });

  it("is never read while Spanish is off, and a line that is not one stays as written", () => {
    const english = line("US", "America/New_York", "2026-11-03T15:00:00Z", "2026-11-03T16:00:00Z");
    expect(body(english)).toBe(english);
    setLanguageChoice(true);
    expect(body("Booked online for next Tuesday.")).toBe("Booked online for next Tuesday.");
  });
});
