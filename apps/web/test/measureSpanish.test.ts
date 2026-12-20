/**
 * Measure in Spanish (milestone 4a): generated names, grouped takeoff rows, sizes and pitch
 * validation translate, while the English names drawings were saved with stay available for reopening them.
 */
import { pitchProblem } from "@crewtavo/core/geo";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { setLanguageChoice, setLocale, translator } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { pavingItem } from "@crewtavo/core/paving";
import { companyStorageFull, personStorageFull } from "@crewtavo/core/storage";
import { afterEach, describe, expect, it } from "vitest";
import { generatedBuildingName, labelForSave, localizedBuildingName } from "../src/features/measure/buildingNames";
import { imageryCredit } from "../src/features/measure/imagery";
import { localizedMeasuredLabel } from "../src/features/measure/generatedLabels";
import { localizedMeasurementTitle, measurementTitleForSave } from "../src/features/measure/measurementTitle";
import { defaultNames, englishDefaultNames, formatShapeValue } from "../src/features/measure/MeasureMap";
import { scaleLabel } from "../src/features/measure/planAlign";
import { groupRows } from "../src/features/measure/TakeoffList";
import { uploadPlanFile } from "../src/features/plans/plans";
import { pitchIsFlat, pitchWords } from "../src/features/roofing/flow/page";
import { notAdded, reportStorageFull } from "../src/features/settings/storage";
import { ApiError } from "../src/lib/errors";
import { getToasts } from "../src/lib/toast";

installSpanish();

afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

describe("Measure in Spanish", () => {
  it("makes generated names in Spanish, and the same names in English for drawings saved before Spanish", () => {
    setLanguageChoice(true);
    const shapes = [
      { id: "a", kind: "Area" as const, itemName: pavingItem("asphalt")!.name },
      { id: "e", kind: "Length" as const, edge: "eave" },
      { id: "c", kind: "Cutout" as const },
    ];
    expect(defaultNames(shapes, translator("es"))).toEqual({ a: "Asfalto 1", e: "Alero 1", c: "Recorte 1" });
    expect(englishDefaultNames(shapes)).toEqual({ a: "Asphalt 1", e: "Eave 1", c: "Cutout 1" });
  });

  it("saves Measure's generated title in English and shows it localized, while named measurements stay as typed", () => {
    setLanguageChoice(true);
    expect(measurementTitleForSave("Medición", true)).toBe("Measurement");
    expect(measurementTitleForSave("", false)).toBe("Measurement");
    expect(measurementTitleForSave("1482 Ridgeview Dr", false)).toBe("1482 Ridgeview Dr");
    expect(localizedMeasurementTitle("Measurement", translator("es"))).toBe("Medición");
    expect(localizedMeasurementTitle("Front roof", translator("es"))).toBe("Front roof");
    expect(localizedMeasurementTitle("Measurement", translator("en"))).toBe("Measurement");
    expect(localizedMeasurementTitle("Roof measurements from a report", translator("es"))).toBe("Medidas del techo de un reporte");
    expect(localizedMeasurementTitle("Roof measurements from a report", translator("en"))).toBe("Roof measurements from a report");
    setLocale("es");
    expect(localizedMeasuredLabel("Roof (from a report)")).toBe("Techo (de un reporte)");
    setLocale("en");
    expect(localizedMeasuredLabel("Roof (from a report)")).toBe("Roof (from a report)");
  });

  it("knows a flat roof from its saved pitch, not from the word it is shown in", () => {
    setLanguageChoice(true);
    const roof = { roof_pitch: "0/12", sections: [] };
    expect(pitchWords(roof)).toBe("flat");
    expect(pitchIsFlat(roof)).toBe(true);
    setLocale("es");
    expect(pitchWords(roof)).toBe("plano");
    expect(pitchIsFlat(roof)).toBe(true);
    const mixed = { roof_pitch: null, sections: [{ kind: "Area", pitch: "0/12" }, { kind: "Area", pitch: "6/12" }] };
    expect(pitchWords(mixed)).toBe("plano y 6/12");
    expect(pitchIsFlat(mixed)).toBe(false);
  });

  it("writes imagery credits in the language asked for, so saved credits can stay English", () => {
    setLanguageChoice(true);
    expect(imageryCredit("street", translator("es"))).toBe("Datos del mapa © OpenStreetMap contributors · © OpenMapTiles · OpenFreeMap");
    expect(imageryCredit("street", translator("en"))).toBe("Map data © OpenStreetMap contributors · © OpenMapTiles · OpenFreeMap");
    expect(imageryCredit("state:VA", translator("es"))).toBe("Imágenes cortesía del Commonwealth of Virginia (VGIN)");
  });

  it("recognizes generated building names without mistaking typed words for them", () => {
    setLanguageChoice(true);
    expect(generatedBuildingName("Building")).toBe("Building");
    expect(generatedBuildingName("Building 2")).toBe("Building 2");
    expect(generatedBuildingName("Building 0")).toBeNull();
    expect(generatedBuildingName("Building office")).toBeNull();
    expect(localizedBuildingName("Building", translator("es"))).toBe("Edificio");
    expect(localizedBuildingName("Building 2", translator("es"))).toBe("Edificio 2");
    expect(localizedBuildingName("Building 2", translator("en"))).toBe("Building 2");
    expect(labelForSave("Edificio", "Building", "Cutout 1")).toBe("Building");
    expect(labelForSave("Casa del norte", undefined, "Cutout 1")).toBe("Casa del norte");
    expect(labelForSave("", undefined, "Cutout 1")).toBe("Cutout 1");
  });

  it("groups a takeoff in Spanish with the same quantities", () => {
    setLanguageChoice(true);
    setLocale("es");
    const rows = [
      { id: "a", kind: "Area" as const, value: 1000 },
      { id: "b", kind: "Area" as const, value: 500 },
      { id: "c", kind: "Length" as const, value: 40 },
      { id: "d", kind: "Length" as const, value: 30 },
      { id: "e", kind: "Count" as const, value: 1 },
      { id: "f", kind: "Cutout" as const, value: 200 },
    ];
    const groups = groupRows(rows, { a: "asphalt", c: "crack" }, {}, false, "sqft");
    expect(groups.map((g) => [g.title, g.total ?? ""])).toEqual([
      ["Pavimento", ""],
      ["Sellado asfáltico y reparación", ""],
      ["Áreas", "500 pies²"],
      ["Recorte", "−200 pies²"],
      ["Líneas", "30 pies"],
      ["Conteos", "1"],
    ]);
  });

  it("reads fal.ai's English failure reasons in Spanish, and leaves them English for English readers", () => {
    setLanguageChoice(true);
    expect(translateError("es", "fal.ai is busy right now. Try again in a minute.")).toBe("fal.ai está ocupado ahora mismo. Inténtalo en un minuto.");
    expect(translateError("es", "fal.ai couldn't read the map picture. Zoom in a little and try again.")).toBe("fal.ai no pudo leer la imagen del mapa. Acerca el mapa un poco e inténtalo de nuevo.");
    expect(translateError("es", "fal.ai couldn't check the key right now (error 503). Try again in a minute.")).toBe("fal.ai no pudo comprobar la clave ahora mismo (error 503). Inténtalo en un minuto.");
    expect(translateError("es", "Google has no roof data for this location. Measure the pitch on site.")).toBe("Google no tiene datos del techo de este lugar. Mide la inclinación en el sitio.");
    expect(translateError("es", "Roof insights isn't turned on yet. Ask whoever set up Crewtavo to add it.")).toBe("Esa función todavía no está activada. Pídele a quien configuró Crewtavo que la active.");
    expect(translateError("en", "fal.ai is busy right now. Try again in a minute.")).toBe("fal.ai is busy right now. Try again in a minute.");
    expect(translateError("es", "a reason no table knows")).toBe("a reason no table knows");
  });

  it("keeps the English sizes and plan scale word for word with the choice on", () => {
    setLanguageChoice(true);
    setLocale("en");
    expect(formatShapeValue("Area", 1200)).toBe("1,200 sq ft");
    expect(formatShapeValue("Area", 44_000)).toBe("44,000 sq ft · 1.01 ac");
    expect(formatShapeValue("Cutout", 200)).toBe("−200 sq ft");
    expect(formatShapeValue("Length", 40.5)).toBe("40.5 ft");
    expect(scaleLabel(30)).toBe("1 in = 30 ft");
    expect(scaleLabel(8.25)).toBe("1 in = 8.3 ft");
  });

  it("writes map sizes and pitch validation in Spanish", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(formatShapeValue("Area", 1200)).toBe("1,200 pies²");
    expect(formatShapeValue("Cutout", 200)).toBe("−200 pies²");
    expect(formatShapeValue("Length", 40.5)).toBe("40.5 pies");
    const summary = { sections: [{ feature_id: "f1", label: "Porch", kind: "Area", value: 100, unit: "sqft", pitch: "steep" }] };
    expect(pitchProblem(summary as never, "6/12", translator("es"))).toBe("La inclinación de Porch debe escribirse como 7/12.");
    expect(pitchProblem(summary as never, "steep", translator("es"))).toBe("La inclinación del techo debe escribirse como 7/12.");
  });

  it("writes plan upload and storage-full problems in Spanish", async () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(notAdded(["Site plan.pdf", "Bid.docx"])).toBe("No se agregaron Site plan.pdf ni Bid.docx.");
    expect(notAdded(["Site plan.pdf", "Bid.docx", "Walkthrough.mp4", "Specs.pdf"], "copied")).toBe("No se copiaron Site plan.pdf, Bid.docx ni 2 archivos más.");

    const big = Object.defineProperty(new File(["x"], "big.pdf"), "size", { value: 201 * 1024 * 1024 });
    await expect(uploadPlanFile("company", big, () => undefined).promise).rejects.toThrow("big.pdf pesa más de 200 MB.");
    await expect(uploadPlanFile("company", new File([], "empty.pdf"), () => undefined).promise).rejects.toThrow("empty.pdf está vacío.");

    const full = companyStorageFull(44.6e9, 45e9, 600e6);
    expect(translateError("es", full)).toBe("Este archivo de 600 MB no cabe: ya se usan 44.6 GB del límite de almacenamiento de 45 GB. El dueño o un administrador puede aumentarlo en Configuración → Almacenamiento, o vaciar la Papelera.");
    expect(translateError("es", personStorageFull(9.8e9, 10e9, 600e6))).toBe("Este archivo de 600 MB no cabe en tu almacenamiento: ya usaste 9.8 GB de tu límite de 10 GB. Pídele a un dueño que lo aumente, o mueve archivos viejos a la Papelera.");
    expect(translateError("es", "Connect Crewtavo to Railway first, in Settings → Web address. Then try again.")).toBe("Primero conecta Crewtavo con Railway, en Configuración → Dirección web. Luego inténtalo de nuevo.");
    expect(translateError("es", "Railway answered with an error (503). Crewtavo tries again in a few minutes.")).toBe("Railway respondió con un error (503). Crewtavo lo intenta de nuevo en unos minutos.");

    expect(reportStorageFull(new ApiError(full, 507), { title: notAdded(["Site plan.pdf"]), manages: true, open: () => undefined })).toBe(true);
    expect(getToasts().at(-1)).toMatchObject({
      title: "No se agregó Site plan.pdf.",
      description: "Este archivo de 600 MB no cabe: ya se usan 44.6 GB del límite de almacenamiento de 45 GB. El dueño o un administrador puede aumentarlo en Configuración → Almacenamiento, o vaciar la Papelera.",
    });
    expect(getToasts().at(-1)?.action?.label).toBe("Abrir Almacenamiento");
  });
});
