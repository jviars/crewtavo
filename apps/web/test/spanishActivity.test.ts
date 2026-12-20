/**
 * The bell's Activity tab and the command palette's search results read what the database wrote
 * ("Invoice #12 paid by…", "Invoice #12") in the app's language: Spanish once Spanish is on, and the
 * database's own English, exactly as written, otherwise.
 */
import { activityText, translateSearch } from "@crewtavo/core/i18n/patterns";
import { getLocale, setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => {
  setLanguageChoice(false);
  setLocale("en");
});

const FEED = [
  { verb: "invoice.paid", summary: "Invoice #12 paid by Ana Ortiz ($300.00)" },
  { verb: "membership.renewing", summary: "Ana Ortiz's Gold plan renews on December 14, 2026" },
  { verb: "visit.scheduled", summary: "Visit booked: Mow front (Ana Ortiz)" },
];
const RESULT = { kind: "invoice", id: "1", title: "Invoice #12", subtitle: "Ana Ortiz", number: 12 };

describe("activity and search results in the app's language", () => {
  installSpanish();

  it("shows English, as the database wrote it, while Spanish is off", () => {
    expect(getLocale()).toBe("en");
    for (const row of FEED) expect(activityText(getLocale(), row)).toBe(row.summary);
    expect(translateSearch(getLocale(), RESULT)).toBe(RESULT);
  });

  it("shows Spanish when Spanish is on", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(FEED.map((row) => activityText(getLocale(), row))).toEqual([
      "Factura #12 pagada por Ana Ortiz ($300.00)",
      "Ana Ortiz: la membresía Gold plan se renueva el 14 de diciembre de 2026",
      "Visita programada: Mow front (Ana Ortiz)",
    ]);
    expect(translateSearch(getLocale(), RESULT).title).toBe("Factura #12");
  });
});
