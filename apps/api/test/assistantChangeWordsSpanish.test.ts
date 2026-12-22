/**
 * The words of Tavo's changes and of the reasons a message wasn't sent, in Spanish with language choice on,
 * and unchanged in English: every change a tool can ask about has its name in core (held to the API's own
 * changeLabel), each fallback reason has its Spanish, a Quo or Twilio answer built from a value is read, and
 * a request's "Asked for" line reads right. Spanish only appears for a request that asks for it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { ASSISTANT_CHANGE_LABELS } from "@crewtavo/core/assistantWords";
import { setLanguageChoice, translator } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { TOOLS as SHARED_TOOLS } from "../src/assistant-tools";
import { chatFileTools } from "../src/assistant-tools/chatFiles";
import { workTools } from "../src/assistant-tools/chatWork";
import { changeLabel } from "../src/services/assistantChat";

const TOOLS: Record<string, { area?: string }> = { ...SHARED_TOOLS, ...chatFileTools, ...workTools };

installSpanish();
afterEach(() => setLanguageChoice(false));

describe("the name of a change on Tavo's card", () => {
  it("is core's, for every tool that changes something, the same words the API writes", () => {
    for (const [tool, label] of Object.entries(ASSISTANT_CHANGE_LABELS)) expect(changeLabel(tool), tool).toBe(label);
    for (const [tool, def] of Object.entries(TOOLS)) if (def.area) expect(ASSISTANT_CHANGE_LABELS[tool], tool).toBeTruthy();
  });

  it("has its Spanish, each one different from the English", () => {
    setLanguageChoice(true);
    const es = translator("es");
    for (const label of Object.values(ASSISTANT_CHANGE_LABELS)) expect(es(label), label).not.toBe(label);
    expect(es(changeLabel("create_visit"))).toBe("Programar una visita");
  });

  it("stays English with language choice off", () => {
    expect(translator("es")(changeLabel("create_visit"))).toBe("Schedule a visit");
  });
});

describe("why a message wasn't sent", () => {
  const reasons: Array<[string, string]> = [
    ["The notice wasn't sent.", "No se envió el aviso."],
    ["The copy of the agreement wasn't sent.", "No se envió la copia del acuerdo."],
    ["It wasn't sent", "No se envió"],
    ["The email didn't go out.", "El correo no salió."],
    ["The text didn't go out.", "El texto no salió."],
    ["Couldn't sign in to the mail server.", "No se pudo iniciar sesión en el servidor de correo."],
    ["Quo answered 500.", "Quo respondió 500."],
    ["Google didn't accept that sign-in. Use an app password (16 letters), not your regular password, and check the email address.", "Google no aceptó ese inicio de sesión. Usa una contraseña de aplicación (16 letras), no tu contraseña normal, y revisa el correo electrónico."],
  ];

  it("reads in Spanish in a request for it", () => {
    setLanguageChoice(true);
    for (const [english, spanish] of reasons) expect(translateError("es", english), english).toBe(spanish);
  });

  it("reads Microsoft's and Twilio's reasons, with the number filled in, in Spanish", () => {
    setLanguageChoice(true);
    expect(translateError("es", "Microsoft has turned off password sign-in for sending from this mailbox. Ask your Microsoft 365 admin to turn on Authenticated SMTP for it, or connect a Gmail or Zoho mailbox instead.")).toMatch(/^Microsoft desactivó/);
    const twilio = translateError("es", "+15551234567 isn't a number in this Twilio account. Copy it from Phone Numbers → Active numbers in Twilio.");
    expect(twilio).toMatch(/^\+15551234567 no es un número de esta cuenta de Twilio/);
  });

  it("is as before in English", () => {
    for (const [english] of reasons) expect(translateError("en", english)).toBe(english);
  });
});

describe("a request made on the booking page", () => {
  it("reads 'Pidió para el' with its date in Spanish", () => {
    setLanguageChoice(true);
    expect(translator("es")("Asked for {when}", { when: "jue 19 dic" })).toBe("Pidió para el jue 19 dic");
    expect(translator("en")("Asked for {when}", { when: "Thu Dec 19" })).toBe("Asked for Thu Dec 19");
  });
});
