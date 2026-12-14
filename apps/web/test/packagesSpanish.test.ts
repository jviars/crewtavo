/**
 * The roofing package cards and the notes around them in Spanish (tú: the roofer and the office read
 * them) while language choice is on, and the same English as always while it is off.
 */
import { STARTER_NOTE } from "@crewtavo/core/contracts";
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { exampleWarrantyNote, packageExtras, packagePriceLine, squarePrice } from "../src/features/roofing/data";
import { t } from "../src/lib/i18n";

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

const FORMAT = { whole: (n: number) => `$${n}`, cents: (n: number) => `$${n.toFixed(2)}` };
const pkg = { roof: null, items: [{ kind: "quick" }, { kind: "quick" }, { kind: "included" }], highlights: ["Ice shield"], is_default: true };

describe("the package cards in Spanish", () => {
  it("say a card's price line and extras in Spanish, with proper plurals", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(squarePrice({ unit: "square", unit_price: 560 }, FORMAT)).toBe("$560 por cuadrado");
    expect(packagePriceLine(pkg, true, FORMAT)).toBe("Aún no se eligió un techo");
    expect(packagePriceLine(pkg, false, FORMAT)).toBe("1 servicio");
    expect(packageExtras(pkg, true)).toBe("1 punto destacado · 2 agregados rápidos · Predeterminado");
    expect(packageExtras({ ...pkg, highlights: ["a", "b"], items: [], is_default: false }, true)).toBe("2 puntos destacados");
    expect(packageExtras({ ...pkg, highlights: [], items: [], is_default: false }, true)).toBe("Sin agregados rápidos");
  });

  it("say the example-wording note and the visit's toasts in Spanish, and leave the business's own words as typed", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(t(STARTER_NOTE)).toBe("Texto de ejemplo para empezar: pide a tu abogado que lo revise antes de usarlo.");
    // A package whose warranty is its own gets no note at all.
    expect(exampleWarrantyNote([{ name: "Cedar shake", warranty: "Lifetime on our work." }])).toBeNull();
    expect(t("{name} is already on the estimate.", { name: "Ridge vent" })).toBe("Ridge vent ya está en el estimado.");
    expect(t("Measure the roof first. The tear-off is worked out from it.")).toBe("Mide el techo primero. El retiro del techo viejo se calcula a partir de eso.");
    expect(t.plural(3, { one: "Photo added", other: "{count} photos added" }, { count: 3 })).toBe("3 fotos agregadas");
  });

  it("stay the same English as always in English", () => {
    setLocale("en");
    expect(squarePrice({ unit: "square", unit_price: 560 }, FORMAT)).toBe("$560 a square");
    expect(packageExtras(pkg, true)).toBe("1 highlight · 2 quick adds · Default");
    expect(t(STARTER_NOTE)).toBe(STARTER_NOTE);
  });
});
