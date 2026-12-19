/**
 * Equipment's own Spanish: kinds, intervals, due words and paperwork read in Spanish with their
 * plurals right, and English stays exactly as it was.
 */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { describeInterval, documentLabel, dueSummary, formatMeter, kindLabel, renewalChoices } from "@crewtavo/core/equipment";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

describe("equipment in Spanish", () => {
  it("names a machine's kind in Spanish, with English unchanged", () => {
    expect(kindLabel("truck")).toBe("Truck or vehicle");
    expect(kindLabel("mower")).toBe("Mower");
    setLanguageChoice(true);
    setLocale("es");
    expect(kindLabel("truck")).toBe("Camioneta o vehículo");
    expect(kindLabel("mower")).toBe("Podadora");
  });

  it("describes an interval in Spanish: one unit, several, and a meter reading", () => {
    expect(describeInterval({ every_count: 1, every_unit: "year" }, "hours")).toBe("Every year");
    expect(describeInterval({ every_count: 6, every_unit: "month" }, "none")).toBe("Every 6 months");
    setLanguageChoice(true);
    setLocale("es");
    expect(describeInterval({ every_count: 1, every_unit: "year" }, "hours")).toBe("Cada año");
    expect(describeInterval({ every_count: 6, every_unit: "month" }, "none")).toBe("Cada 6 meses");
    expect(describeInterval({ every_count: 2, every_unit: "week" }, "none")).toBe("Cada 2 semanas");
    expect(describeInterval({}, "none")).toBe("Sin programa");
  });

  it("writes meter readings with the mile and hour plurals", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(formatMeter(1, "miles")).toContain("milla");
    expect(formatMeter(5000, "miles")).toContain("millas");
    expect(formatMeter(1, "hours")).toContain("hora");
    expect(formatMeter(250, "hours")).toContain("horas");
  });

  it("says when maintenance is due in Spanish, keeping the field app's own words", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(dueSummary({ state: "overdue", days_left: -3, meter_left: null, meter: "none" })).toBe("3 días de atraso");
    expect(dueSummary({ state: "due_soon", days_left: 0, meter_left: null, meter: "none" })).toBe("Toca hoy");
    expect(dueSummary({ state: "due_soon", days_left: 1, meter_left: null, meter: "none" })).toBe("Toca mañana");
  });

  it("names the paperwork kinds in Spanish, and an other's own name stays as typed", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(documentLabel("registration")).toBe("Registro");
    expect(documentLabel("insurance")).toBe("Seguro");
    expect(documentLabel("other", "Fire extinguisher")).toBe("Fire extinguisher");
    setLocale("en");
    expect(documentLabel("registration")).toBe("Registration");
  });

  it("offers the renewal lengths in Spanish, keeping the dates themselves intact", () => {
    const choices = renewalChoices("registration", "2026-03-31", "2026-01-15");
    expect(choices.length).toBeGreaterThan(0);
    setLanguageChoice(true);
    setLocale("es");
    const spanish = renewalChoices("registration", "2026-03-31", "2026-01-15");
    expect(spanish.map((c) => c.date)).toEqual(choices.map((c) => c.date));
    expect(spanish.some((c) => c.label === "Un año a partir de este mes" || c.label === "1 año")).toBe(true);
  });
});
