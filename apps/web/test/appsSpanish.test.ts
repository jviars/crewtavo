/**
 * The Apps screens in Spanish: the list of apps and the page for one app. With the language switch
 * on, an app's tagline, a line of its page and the server's own words (what Crewtavo tells an owner
 * of a Stripe change, a sign-in that went wrong) read in Spanish; with it off, everything is English.
 */
import { setLanguageChoice, setLocale, t, translator } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { APP_INFO, categoryName } from "../src/features/apps/catalog";
import { onSpanishScreen } from "../src/lib/i18n";

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

const spanish = () => {
  setLanguageChoice(true);
  setLocale("es");
};

describe("the Apps screens in Spanish", () => {
  it("are Spanish screens", () => {
    expect(onSpanishScreen("/apps")).toBe(true);
    expect(onSpanishScreen("/apps/stripe")).toBe(true);
  });

  it("read an app's tagline and a line of its page in Spanish, and in English with the switch off", () => {
    const stripe = APP_INFO.stripe!;
    expect(t(stripe.tagline)).toBe("Invoices, payments and deposits, in step with Stripe");
    expect(t("{app} uninstalled", { app: "Roofing" })).toBe("Roofing uninstalled");
    expect(categoryName("Payments")).toBe("Payments");
    spanish();
    expect(t(stripe.tagline)).toBe("Facturas, pagos y depósitos, sincronizados con Stripe");
    expect(t("{app} uninstalled", { app: "Techos" })).toContain("Techos");
    expect(t("{app} uninstalled", { app: "Techos" })).not.toBe("Techos uninstalled");
  });

  it("read the server's errors and owner notes in Spanish for a Spanish reader, English for the rest", () => {
    expect(translateError("en", "Connect Stripe first.")).toBe("Connect Stripe first.");
    expect(translator("es")("Stripe was connected")).toBe("Stripe was connected");
    spanish();
    expect(translateError("es", "Connect Stripe first.")).toBe("Primero conecta Stripe.");
    expect(translator("es")("Stripe was connected")).toBe("Stripe se conectó");
    expect(translator("es")("Connect {app} first.", { app: "Twilio" })).toBe("Primero conecta Twilio.");
    expect(translateError("es", "Sign-in was cancelled.")).toBe("Se canceló el inicio de sesión.");
  });
});
