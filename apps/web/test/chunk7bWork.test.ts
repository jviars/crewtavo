/**
 * Milestone 7b's how-work-runs settings in Spanish: custom fields, checklist templates and weather
 * rules. The record and type words translate where they're shown, the checklist meta line counts its
 * items as elementos and hides with the right gender, a service or a kind of work comes off a list
 * without the personal a people get, the rule lines read in Spanish with the business's own item
 * names passing through, the database's refusals have their Spanish, and English stays as it was.
 */
import { setLanguageChoice, setLocale, translator } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { weatherRuleSummary } from "@crewtavo/core/weather";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

const spanish = () => {
  setLanguageChoice(true);
  setLocale("es");
};

describe("custom fields in Spanish", () => {
  it("translates the record and type words, English unchanged", () => {
    const en = translator("en");
    expect(en("Fields on {records}", { records: "clients" })).toBe("Fields on clients");
    spanish();
    const t = translator("es");
    expect(t("Fields on {records}", { records: "clientes" })).toBe("Campos de clientes");
    expect(t("Fields on {records}", { records: "cotizaciones" })).toBe("Campos de cotizaciones");
    expect(t("No fields on {records} yet", { records: "trabajos" })).toBe("Aún no hay campos de trabajos");
    expect(t("Yes or no")).toBe("Sí o no");
    expect(t("{type}: {choices}", { type: "Opción", choices: "Rojo, Verde" })).toBe("Opción: Rojo, Verde");
  });

  it("says what a value that doesn't fit its field is, the field's own label as typed", () => {
    spanish();
    expect(translateError("es", "Gate code needs a number.")).toBe("Gate code necesita un número.");
    expect(translateError("es", "Color is one of: Red, Green.")).toBe("Color es una de estas: Red, Green.");
    expect(translateError("es", "Alarm is yes or no.")).toBe("Alarm es sí o no.");
    expect(translateError("es", 'There\'s no custom field "gate_code".')).toBe('No hay un campo personalizado "gate_code".');
    expect(translateError("en", "Gate code needs a number.")).toBe("Gate code needs a number.");
  });
});

describe("checklists in Spanish", () => {
  it("counts a template's items as elementos, never the print sheet's partidas", () => {
    spanish();
    const t = translator("es");
    expect(t.plural(1, { one: "{count} item", other: "{count} items" }, { context: "checklist" })).toBe("1 elemento");
    expect(t.plural(5, { one: "{count} item", other: "{count} items" }, { context: "checklist" })).toBe("5 elementos");
    // The print sheet's own "items" keep theirs.
    expect(t.plural(5, { one: "{count} item", other: "{count} items" })).toBe("5 partidas");
    setLocale("en");
    const en = translator("en");
    expect(en.plural(1, { one: "{count} item", other: "{count} items" }, { context: "checklist" })).toBe("1 item");
    expect(en.plural(3, { one: "{count} item", other: "{count} items" }, { context: "checklist" })).toBe("3 items");
  });

  it("hides a checklist with the feminine, as a list is", () => {
    spanish();
    const t = translator("es");
    expect(t("hidden", { context: "checklist" })).toBe("oculta");
    expect(t("every job")).toBe("cada trabajo");
    expect(t("Work completed as described")).toBe("Trabajo completado según lo descrito");
    expect(t("{title} (draft: crews can't see it)", { title: "Ladder safety" })).toBe("Ladder safety (borrador: las cuadrillas no pueden verla)");
  });

  it("takes a service off a list without the personal a people get", () => {
    spanish();
    const t = translator("es");
    expect(t("Remove {name}", { name: "Bo" })).toBe("Quitar a Bo");
    expect(t("Remove {name}", { name: "Power washing", context: "service" })).toBe("Quitar Power washing");
    setLocale("en");
    const en = translator("en");
    expect(en("Remove {name}", { name: "Power washing", context: "service" })).toBe("Remove Power washing");
  });
});

describe("weather rules in Spanish", () => {
  it("rebuilds a rule line in Spanish, the item's own name as typed", () => {
    // The canonical English core generates (saved in settings, compared there).
    const rule = { applies_to: "Sealcoat", max_rain_pct: 50, requires_dry_hours: 24 };
    expect(weatherRuleSummary(rule)).toBe("Sealcoat: at most 50% rain, 24 dry hours after");
    spanish();
    const t = translator("es");
    // The pieces the display rebuilds it from (features/paving/weatherText.ts).
    expect(t("at most {pct}% rain", { pct: 50 })).toBe("máximo 50% de lluvia");
    expect(t.plural(24, { one: "{count} dry hours after", other: "{count} dry hours after" })).toBe("24 horas sin lluvia después");
    expect(t.plural(1, { one: "{count} dry hours after", other: "{count} dry hours after" })).toBe("1 hora sin lluvia después");
    expect(t("{subject}: {limits}", { subject: "Sealcoat", limits: "máximo 50% de lluvia" })).toBe("Sealcoat: máximo 50% de lluvia");
    expect(t("Every job")).toBe("Todos los trabajos");
  });

  it("names the forecast sources as the Snow app already does", () => {
    spanish();
    const t = translator("es");
    expect(t("US National Weather Service")).toBe("Servicio Nacional de Meteorología de EE. UU.");
    expect(t("Open-Meteo (non-commercial)")).toBe("Open-Meteo (no comercial)");
    expect(t("Forecasts now come from {source}", { source: "Open-Meteo" })).toBe("Los pronósticos ahora vienen de Open-Meteo");
    setLocale("en");
    const en = translator("en");
    expect(en("Forecasts now come from {source}", { source: "Open-Meteo" })).toBe("Forecasts now come from Open-Meteo");
  });

  it("translates the database's refusals, English unchanged", () => {
    spanish();
    expect(translateError("es", "Weather rules are a list of up to 50.")).toBe("Las reglas del clima son una lista de hasta 50.");
    expect(translateError("es", "Each weather rule is a set of limits.")).toBe("Cada regla del clima es un juego de límites.");
    expect(translateError("es", "Your role can't change weather rules.")).toBe("Tu rol no puede cambiar las reglas del clima.");
    expect(translateError("es", "That checklist wasn't found.")).toBe("No se encontró esa lista.");
    expect(translateError("en", "Weather rules are a list of up to 50.")).toBe("Weather rules are a list of up to 50.");
  });

  it("words the one-of choice error without agreeing with the field's gender", () => {
    spanish();
    expect(translateError("es", "Notes is 1000 characters at most.")).toBe("Notes puede tener máximo 1000 caracteres.");
  });
});
