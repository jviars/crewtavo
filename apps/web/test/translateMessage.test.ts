/** Which language someone's words look like, to offer See translation under them (lib/translateMessage.tsx). */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { looksLike, noteToTranslate, otherLanguage } from "../src/lib/translateMessage";

afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

describe("a message's language", () => {
  it("is Spanish for a crew's and a client's everyday Spanish, a greeting alone included", () => {
    for (const words of ["Hola", "Gracias!", "Voy en camino, llego a las 3", "¿A qué hora vienen mañana?", "Ya terminamos la casa de los Reed", "Buenos días, necesito cambiar la cita", "Muchas gracias", "¿Cuánto cuesta?", "Perfecto, nos vemos"]) {
      expect(looksLike(words), words).toBe("es");
    }
  });

  it("is English for everyday English", () => {
    for (const words of ["Thanks!", "I'll be there at 3", "Can you mow the front lawn first?", "The gate code is on the job", "Running late, be there in 10", "See you Thursday", "Sure, Thursday morning works"]) {
      expect(looksLike(words), words).toBe("en");
    }
  });

  it("says nothing when the words don't tell: a name, OK, a number, a link, someone mentioned, two words that could be either", () => {
    for (const words of ["OK", "👍", "Marcus Reed", "2", "https://example.com/la-casa", "<@00000000-0000-4000-8000-0000000000b2>", "No", "Hay bales", "VA 23220", "Call José", "Ask Muñoz", "LA traffic", "En route", "Small favor", "Ok gracias"]) {
      expect(looksLike(words), words).toBeNull();
    }
  });

  it("offers a translation only of words in the language the reader isn't using", () => {
    expect(otherLanguage("Voy en camino")).toBe(true);
    expect(otherLanguage("On my way")).toBe(false);
    expect(otherLanguage(null)).toBe(false);
    setLanguageChoice(true);
    setLocale("es");
    expect(otherLanguage("On my way, be there at 3")).toBe(true);
    expect(otherLanguage("Voy en camino")).toBe(false);
  });

  it("offers one under an office's short notes to someone reading in Spanish, whose language can't be told", () => {
    expect(noteToTranslate("Lock gate after. Call Dana first")).toBe(false);
    expect(noteToTranslate("Cierra el portón al salir, por favor")).toBe(true);
    setLanguageChoice(true);
    setLocale("es");
    expect(noteToTranslate("Lock gate after. Call Dana first")).toBe(true);
    expect(noteToTranslate("Cierra el portón al salir, por favor")).toBe(false);
    for (const words of ["Dana Reed", "Lot 14", "804-555-0100"]) expect(noteToTranslate(words), words).toBe(false);
  });
});
