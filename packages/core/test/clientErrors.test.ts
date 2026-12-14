/**
 * Milestone 1 of the Spanish work: the errors a client or a crew member can still meet. A client is
 * spoken to with usted (translateError's `client` flag), the team with tú, and English is untouched.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setLanguageChoice } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";
import { translateError } from "../src/i18n/patterns";

beforeAll(() => {
  installSpanish();
  setLanguageChoice(true);
});
afterAll(() => setLanguageChoice(false));

const NO_MONEY = "This copy of the link leaves out invoices and payments. Open the invoice in Crewtavo instead.";

// What a client meets, and what the team meets when it reads the same sentence.
const CLIENT: Array<[english: string, usted: string]> = [
  ["Invoice not found.", "No se encontró la factura."],
  ["Autopay isn't available right now. Contact us to set it up.", "El pago automático no está disponible ahora. Contáctenos para configurarlo."],
  ["A tip has to be at least $0.50.", "La propina debe ser de al menos $0.50."],
  ["That code starts on March 5.", "Ese código empieza el 5 de marzo."],
  ["That code expired on December 14, 2026.", "Ese código venció el 14 de diciembre de 2026."],
  ["Promo codes can only be added before an invoice is paid.", "Los códigos promocionales solo se pueden agregar antes de que se pague la factura."],
  ["You already have a booking from this form.", "Ya tiene una reserva de este formulario."],
  ["That day is full now.", "Ese día ya está lleno."],
  ["Add your initials where the terms ask for them.", "Faltan las iniciales donde los términos las piden."],
];

// What a crew member meets.
const CREW: Array<[english: string, tu: string]> = [
  ["That's a lot of messages at once. Wait a moment, then send it again.", "Son muchos mensajes a la vez. Espera un momento y envíalo de nuevo."],
  ["Pick a time in the next year to send it", "Elige una hora dentro del próximo año para enviarlo"],
  ["This visit is already on invoice #1042. Add the work to that invoice, or put it on another visit", "Esta visita ya está en la factura #1042. Agrega el trabajo a esa factura o ponlo en otra visita"],
  ["Ask the office to move this visit back a step.", "Pídele a la oficina que regrese esta visita un paso."],
  ["This time is in a pay period that's been marked paid. Take back the paid mark first (Timesheets → Pay).", "Este tiempo está en un período de pago que ya se marcó como pagado. Primero quita esa marca (Hojas de horas → Pago)."],
  ["Truck 2 is turned off. Turn it back on to add parts to it.", "El lugar Truck 2 está desactivado. Vuelve a activarlo para agregarle partes."],
  ["Enter how many Mulch bags (more than none).", "Escribe la cantidad de Mulch bags (más de cero)."],
  ["Only JPEG and PNG photos can be posted. Save this one as a JPEG and add it again.", "Solo se pueden publicar fotos JPEG y PNG. Guarda esta como JPEG y agrégala de nuevo."],
  ["Nobody asked you about that day.", "Nadie te preguntó por ese día."],
];

describe("what a client can meet", () => {
  it.each(CLIENT)("tells a client, with usted: %s", (english, usted) => {
    expect(translateError("es", english, true)).toBe(usted);
  });

  it("gives the team and a client their own voice for the same sentence", () => {
    expect(translateError("es", NO_MONEY)).toBe("Esta copia del enlace no incluye facturas ni pagos. Abre la factura en Crewtavo.");
    expect(translateError("es", NO_MONEY, true)).toBe("Esta copia del enlace no incluye facturas ni pagos. Pídale a la empresa el enlace completo.");
  });

  it("reads a sentence with no client version the same for a client as for the team", () => {
    for (const [english, usted] of CLIENT) expect(translateError("es", english)).toBe(usted);
  });
});

describe("what a crew member can meet", () => {
  it.each(CREW)("tells the crew, with tú: %s", (english, tu) => {
    expect(translateError("es", english)).toBe(tu);
  });
});

describe("English readers", () => {
  it("get every message as it was written", () => {
    for (const [english] of [...CLIENT, ...CREW]) {
      expect(translateError("en", english)).toBe(english);
      expect(translateError("en", english, true)).toBe(english);
    }
    expect(translateError("en", NO_MONEY)).toBe(NO_MONEY);
    expect(translateError("en", NO_MONEY, true)).toBe(NO_MONEY);
  });
});
