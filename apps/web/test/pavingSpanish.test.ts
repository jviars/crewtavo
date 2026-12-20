/**
 * Paving's generated and fixed words in Spanish: calculator setup names, generated project titles,
 * weather rules, takeoff quantities and standard units. Typed business text stays as typed, and
 * English output stays byte-for-byte the same.
 */
import type { Section } from "@crewtavo/core/geo";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setLanguageChoice, setLocale, t } from "@crewtavo/core/i18n";
import { PAVING_CALCULATOR_ES } from "@crewtavo/core/paving";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { calcText, canonicalCalcText } from "../src/features/paving/calculator";
import { pavingQuoteTitleForSave, pavingQuoteTitleText } from "../src/features/paving/quoteTitle";
import { shopForecastText } from "../src/features/paving/ProjectParts";
import { riskWord } from "../src/features/paving/schedule";
import { weatherRisksText, weatherRiskText, weatherRuleText } from "../src/features/paving/weatherText";
import { measuredLine, siteFacts, takeoffWords } from "../src/features/paving/words";
import { unitWords } from "../src/features/paving/WorksheetPage";
import { LineSummary, type Line } from "../src/features/quotes/LineItems";
import { priceUnit, quantityUnit } from "../src/lib/units";

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

const spanish = () => {
  setLanguageChoice(true);
  setLocale("es");
};

const sections = [
  { item: "asphalt", kind: "Area", value: 26380, unit: "sq ft" },
  { item: "stall_row", kind: "Length", value: 210, unit: "ft" },
  { item: "stall_row", kind: "Length", value: 200, unit: "ft" },
  { item: "ada_stall", kind: "Count", value: 1, unit: "ea" },
  { item: "ada_stall", kind: "Count", value: 1, unit: "ea" },
  { item: "crack", kind: "Length", value: 126, unit: "ft" },
  { item: "stripe_white", kind: "Length", value: 800, unit: "ft" },
] as unknown as Section[];

describe("paving in Spanish", () => {
  it("translates standard units in quantities, and leaves English and typed units exactly as saved", () => {
    expect(quantityUnit("sq ft", 2)).toBe("sq ft");
    expect(quantityUnit("LF", 2)).toBe("LF");
    expect(quantityUnit("bucket", 2)).toBe("bucket");
    spanish();
    expect(quantityUnit("sq ft", 1)).toBe("pie²");
    expect(quantityUnit("sq ft", 2)).toBe("pies²");
    expect(quantityUnit("ft", 1)).toBe("pie");
    expect(quantityUnit("LF", 2)).toBe("pies");
    expect(quantityUnit("ton", 1)).toBe("tonelada");
    expect(quantityUnit("ton", 3)).toBe("toneladas");
    expect(quantityUnit("ea", 1)).toBe("pieza");
    expect(quantityUnit("ea", 3)).toBe("piezas");
    expect(quantityUnit("job", 1)).toBe("trabajo");
    expect(quantityUnit("job", 2)).toBe("trabajos");
    expect(quantityUnit("bucket", 3)).toBe("bucket");
    expect(priceUnit("tons")).toBe("tonelada");
    expect(priceUnit("days")).toBe("día");
    expect(priceUnit("each")).toBe("pieza");
    expect(priceUnit("bucket")).toBe("bucket");
    setLocale("en");
    expect(unitWords("ton", 1)).toBe("tons");
    expect(unitWords("ea", 1)).toBe("");
    spanish();
    expect(unitWords("ton", 1)).toBe("tonelada");
    expect(unitWords("ea", 2)).toBe("piezas");
  });

  it("translates the calculator's standard names, and canonicalizes only those translations before saving", () => {
    spanish();
    for (const group of [PAVING_CALCULATOR_ES.items, PAVING_CALCULATOR_ES.sections, PAVING_CALCULATOR_ES.choices, PAVING_CALCULATOR_ES.jobs]) {
      for (const [english, spanish] of Object.entries(group)) expect(calcText(english), english).toBe(spanish);
    }
    expect(calcText("Paving")).toBe(PAVING_CALCULATOR_ES.words.paving);
    expect(calcText("Item")).toBe(PAVING_CALCULATOR_ES.words.item);
    expect(calcText("Other")).toBe(PAVING_CALCULATOR_ES.words.other);
    expect(calcText("Materials")).toBe(PAVING_CALCULATOR_ES.words.materials);
    expect(calcText("Job")).toBe(PAVING_CALCULATOR_ES.words.job);
    expect(calcText("Surface mix")).toBe("Surface mix");
    expect(canonicalCalcText("Asfalto de capa de rodadura")).toBe("Top coat asphalt");
    expect(canonicalCalcText("Pavimentación")).toBe("Paving");
    expect(canonicalCalcText("Pavimento")).toBe("Pavimento");
    expect(canonicalCalcText("Surface mix")).toBe("Surface mix");
  });

  it("reads generated project titles in Spanish and saves calculator titles in the setup's language", () => {
    spanish();
    expect(pavingQuoteTitleText("Paving takeoff")).toBe("Medición de pavimento");
    expect(pavingQuoteTitleText("Paving at 12 Main St")).toBe("Pavimentación en 12 Main St");
    expect(pavingQuoteTitleText("Mill and overlay at 12 Main St")).toBe("Fresado y sobrecapa en 12 Main St");
    expect(pavingQuoteTitleText("Paving")).toBe("Pavimentación");
    expect(pavingQuoteTitleText("Smith lot")).toBe("Smith lot");
    expect(pavingQuoteTitleText("Surface mix at 12 Main St")).toBe("Surface mix at 12 Main St");
    expect(pavingQuoteTitleForSave("Fresado y sobrecapa", "12 Main St", "es")).toBe("Fresado y sobrecapa en 12 Main St");
    expect(pavingQuoteTitleForSave("Mill and overlay", "12 Main St", null)).toBe("Mill and overlay at 12 Main St");
    setLocale("en");
    expect(pavingQuoteTitleText("Paving at 12 Main St")).toBe("Paving at 12 Main St");
  });

  it("rebuilds core-generated weather rules and risks in Spanish, leaving typed service names alone", () => {
    spanish();
    expect(weatherRuleText({ work: "asphalt", min_temp_f: 40, max_temp_f: 90, max_rain_pct: 50, max_wind_mph: 20, requires_dry_hours: 24 })).toBe(
      "Asfalto en caliente (calculadora de pavimentación): máximo 50% de lluvia, de 40°F a 90°F, viento de hasta 20 mph, 24 horas sin lluvia después",
    );
    expect(weatherRiskText("Hot-mix asphalt (paving calculator): low of 42°F is below 45°F")).toBe("Asfalto en caliente (calculadora de pavimentación): la mínima de 42°F está por debajo de 45°F");
    expect(weatherRiskText("Sealcoat: 80% chance of rain")).toBe("Sealcoat: 80% de probabilidad de lluvia");
    expect(weatherRiskText("rain likely on 2026-10-15 during the 24-hour dry time")).toBe("probable lluvia el jue, 15 de oct durante el tiempo de secado de 24 horas");
    expect(weatherRuleText({ work: "asphalt", requires_dry_hours: 1 })).toBe("Asfalto en caliente (calculadora de pavimentación): 1 hora sin lluvia después");
    expect(weatherRiskText("rain likely on 2026-10-15 during the 1-hour dry time")).toBe("probable lluvia el jue, 15 de oct durante el tiempo de secado de 1 hora");
    expect(weatherRisksText("Sealcoat: 80% chance of rain; wind up to 24 mph")).toBe("Sealcoat: 80% de probabilidad de lluvia; viento de hasta 24 mph");
    expect(riskWord("low of 42°F is below 45°F")).toBe("Demasiado frío");
    expect(shopForecastText(0.8)).toBe("el pronóstico de tu taller, a menos de una milla del lote");
    expect(shopForecastText(1.2)).toBe("el pronóstico de tu taller, a 1 milla del lote");
    expect(shopForecastText(2)).toBe("el pronóstico de tu taller, a 2 millas del lote");
    setLocale("en");
    expect(shopForecastText(1.2)).toBe("the forecast at your shop, 1 mile from the lot");
    expect(weatherRiskText("Hot-mix asphalt (paving calculator): low of 42°F is below 45°F")).toBe("Hot-mix asphalt (paving calculator): low of 42°F is below 45°F");
    expect(weatherRuleText({ work: "asphalt", requires_dry_hours: 1 })).toBe("Hot-mix asphalt (paving calculator): 1 dry hours after");
  });

  it("reads a generated quote line in Spanish in the office's line list, without touching typed text or English", () => {
    const generated: Line = {
      id: "line-1",
      name: "Mill and overlay",
      description: '12,000 sq ft (1,333 sq yd). Top coat asphalt, 2" deep: 147 tons.',
      quantity: 1,
      unit: "job",
      unit_price: 12000,
      taxable: true,
      sort: 0,
    };
    spanish();
    const html = renderToStaticMarkup(h(LineSummary, { line: generated, withOptions: false, shared: false, addOn: null }));
    expect(html).toContain("Fresado y sobrecapa");
    expect(html).toContain("12,000 pies² (1,333 yardas²). Asfalto de capa de rodadura, 2 pulg de espesor: 147 toneladas.");
    expect(html).toContain("trabajo");
    expect(html).not.toContain(">Mill and overlay<");

    const typedHtml = renderToStaticMarkup(h(LineSummary, { line: { ...generated, name: "Surface mix", description: "Front entrance only" }, withOptions: false, shared: false, addOn: null }));
    expect(typedHtml).toContain("Surface mix");
    expect(typedHtml).toContain("Front entrance only");

    setLocale("en");
    const english = renderToStaticMarkup(h(LineSummary, { line: generated, withOptions: false, shared: false, addOn: null }));
    expect(english).toContain("Mill and overlay");
    expect(english.replaceAll("&quot;", '"')).toContain('12,000 sq ft (1,333 sq yd). Top coat asphalt, 2" deep: 147 tons.');
    expect(english).toContain(">job<");
  });

  it("says what a takeoff measured in Spanish", () => {
    spanish();
    const words = takeoffWords(sections, 26380);
    expect(words).toContain("26,380 pies² de asfalto");
    expect(words).toContain("126 pies de grietas");
    expect(words).toContain("2 filas de cajones");
    expect(words).toContain("2 cajones ADA");
    const facts = siteFacts(sections);
    expect(facts[0]).toEqual({ label: "Asfalto", value: "26,380 pies²" });
    expect(facts.find((f) => f.label === "Filas de cajones")?.value).toMatch(/^2 · \d+ cajones$/);
    expect(facts.find((f) => f.label === "Líneas")?.value).toMatch(/\bpies$/);
    expect(measuredLine(sections, 26380).lead).toMatch(/^26,380 pies² · \d+ cajones$/);
    expect(t("Takeoff", { context: "paving" })).toBe("Medición");
    expect(t("takeoff sheet")).toBe("hoja de cantidades");
    setLocale("en");
    expect(takeoffWords(sections, 26380)).toContain("26,380 sq ft of asphalt");
    const manyStalls = [{ item: "stall", kind: "Count", value: 1234, unit: "ea" }] as unknown as Section[];
    expect(takeoffWords(manyStalls)).toBe("1,234 stalls");
    expect(measuredLine(manyStalls, 0).lead).toBe("1,234 stalls");
  });
});
