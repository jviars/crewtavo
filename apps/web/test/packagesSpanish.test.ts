/**
 * The roofing package cards and the notes around them in Spanish (tú: the roofer and the office read
 * them) while language choice is on, and the same English as always while it is off.
 */
import { STARTER_NOTE } from "@crewtavo/core/contracts";
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { copyName, exampleWarrantyNote, packageExtras, packagePriceLine, squarePrice, unitPrice } from "../src/features/roofing/data";
import { canonicalTierWord, documentTierWord } from "../src/features/documents/build";
import { supplierUnitAmount, supplierUnitName } from "../src/features/materials/data";
import { invoiceKindText } from "../src/features/invoices/kind";
import { uploadReasonText } from "../src/features/roofing/estimate/data";
import { generatedRoofingNoteText, leftOutNoteText, leftOutReasonText, rangeAgreedNoteText } from "../src/features/roofing/flow/leftOut";
import { siteVisitWhen } from "../src/features/roofing/flow/model";
import { roofingQuoteTitleText } from "../src/features/roofing/quoteTitle";
import { amountText, lineSource, quantityText } from "../src/features/roofing/estimate/rows";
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
    expect(documentTierWord("Good", t)).toBe("Bueno");
    expect(canonicalTierWord("Bueno", t)).toBe("Good");
    expect(canonicalTierWord("Básico", t)).toBe("Básico");
    expect(copyName("Architectural shingle")).toBe("Architectural shingle (copy)");
    expect(packageExtras({ ...pkg, highlights: ["a", "b"], items: [], is_default: false }, true)).toBe("2 puntos destacados");
    expect(packageExtras({ ...pkg, highlights: [], items: [], is_default: false }, true)).toBe("Sin agregados rápidos");
    expect(invoiceKindText("deposit")).toBe("Anticipo");
    expect(invoiceKindText("progress")).toBe("Avance");
    expect(invoiceKindText("retainage")).toBe("Retención");
    expect(invoiceKindText("visits")).toBe("Visitas");
    expect(invoiceKindText("standard")).toBeNull();
    expect(invoiceKindText("something-new")).toBeNull();
    expect(uploadReasonText(new Error("You don't have permission to upload here."))).toBe("No tienes permiso para subir archivos aquí.");
  });

  it("writes a booked site visit's time in Spanish on the office screen", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(siteVisitWhen({ scheduled_on: "2026-10-27", starts_at: "2026-10-27T14:00:00Z", ends_at: "2026-10-27T15:00:00Z" }, "America/New_York", "US")).toBe("mar, 27 de oct, de 10:00 a 11:00 a.m.");
    setLocale("en");
    expect(siteVisitWhen({ scheduled_on: "2026-10-27", starts_at: "2026-10-27T14:00:00Z", ends_at: "2026-10-27T15:00:00Z" }, "America/New_York", "US")).toBe("Tue, Oct 27, 10:00 to 11:00 AM");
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

  it("reads a generated left-off reason in Spanish, and keeps it byte-for-byte in English", () => {
    const reason = "No eaves or rakes marked on the roof";
    setLocale("en");
    expect(leftOutReasonText(reason)).toBe(reason);
    setLanguageChoice(true);
    setLocale("es");
    expect(leftOutReasonText(reason)).toBe("No se marcaron aleros ni remates de frontón en el techo");
    // Ridges, hips and valleys are feminine in Spanish; the fixed sentence avoids gender agreement.
    expect(leftOutReasonText("No ridges, hips or valleys marked on the roof")).toBe("No se marcaron cumbreras, limatesas ni limahoyas en el techo");
    const note = `Left off this estimate:\n• Drip edge: ${reason}. Shown to the homeowner as not included.`;
    expect(leftOutNoteText(note)).toBe("Lo que este estimado no incluye:\n• Drip edge: No se marcaron aleros ni remates de frontón en el techo. Se muestra al cliente en “No incluye”.");
    const agreed = "Dana Whitfield said yes to the range ($18,300 to $21,050), leaning toward Architectural shingle, marked by Mike Torres.\nShe asked about the dog.";
    expect(rangeAgreedNoteText(agreed)).toBe("Dana Whitfield dijo que sí al rango ($18,300 a $21,050), con preferencia por Architectural shingle, marcado por Mike Torres.\nShe asked about the dog.");
    expect(rangeAgreedNoteText("The homeowner said yes to the range ($18,300 to $21,050), marked by the office.")).toBe("El cliente dijo que sí al rango ($18,300 a $21,050), marcado por la oficina.");
    expect(generatedRoofingNoteText("A note someone typed")).toBe("A note someone typed");
    setLocale("en");
    expect(leftOutNoteText(note)).toBe(note);
    expect(rangeAgreedNoteText(agreed)).toBe(agreed);
    setLocale("es");
  });


  it("keeps measured-line kinds independent of the language, and writes measured units in Spanish", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(lineSource({ name: "Drip edge", service_id: null, formula: "eave_ft + rake_ft" }, new Set())).toBe("edges");
    expect(lineSource({ name: "Ridge cap", service_id: null, formula: "ridge_ft + hip_ft" }, new Set())).toBe("ridge");
    expect(amountText(29.6, "sq")).toBe("29.6 cuadrados");
    expect(amountText(219, "ft")).toBe("219 pies");
    expect(amountText(1250, "sq ft")).toBe("1,250 pies²");
    expect(amountText(1, "ea")).toBe("1 unidad");
    expect(amountText(3, "")).toBe("3 unidades");
    expect(unitPrice(3.5, "ft", FORMAT)).toBe("$3.50 / pie");
    expect(unitPrice(95, "sheet", FORMAT)).toBe("$95 / hoja");
    expect(unitPrice(650, "sq", FORMAT)).toBe("$650 / cuadrado");
    expect(quantityText(24.2, "square")).toBe("24.2 cuadrados");
    expect(supplierUnitName("Bundle")).toBe("bulto");
    expect(supplierUnitAmount("Bundle", 3)).toBe("bultos");
    expect(supplierUnitAmount("Roll", 1)).toBe("rollo");
    expect(supplierUnitName("ABC's own unit")).toBe("abc's own unit");
    expect(supplierUnitAmount("ABC's own unit", 3)).toBe("abc's own unit");
    expect(roofingQuoteTitleText("Roof estimate")).toBe("Estimado de techo");
    expect(roofingQuoteTitleText("Roof at 12 Oak St")).toBe("Techo de 12 Oak St");
    expect(roofingQuoteTitleText("Smith roof")).toBe("Smith roof");
  });

  it("stay the same English as always in English", () => {
    setLocale("en");
    expect(squarePrice({ unit: "square", unit_price: 560 }, FORMAT)).toBe("$560 a square");
    expect(unitPrice(3.5, "ft", FORMAT)).toBe("$3.50 / ft");
    expect(supplierUnitAmount("Bundle", 3)).toBe("bundles");
    expect(canonicalTierWord("Good", t)).toBe("Good");
    expect(roofingQuoteTitleText("Roof at 12 Oak St")).toBe("Roof at 12 Oak St");
    expect(packageExtras(pkg, true)).toBe("1 highlight · 2 quick adds · Default");
    expect(invoiceKindText("deposit")).toBe("Deposit");
    expect(invoiceKindText("progress")).toBe("Progress");
    expect(uploadReasonText(new Error("You don't have permission to upload here."))).toBe("You don't have permission to upload here.");
    expect(t(STARTER_NOTE)).toBe(STARTER_NOTE);
  });
});
