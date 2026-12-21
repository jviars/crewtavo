/**
 * What a website publish, refresh or address change can say, in Spanish. The sentences are thrown
 * deep in services/assistantWebsites.ts and integrations/railway.ts and shown through the error table
 * (the Publish sheet's inMyLanguage, and the API's own answers), so each one is read here by the same
 * translateError the app uses.
 */
import { describe, expect, it } from "vitest";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateError } from "@crewtavo/core/i18n/patterns";

installSpanish();

describe("website publishing in Spanish", () => {
  it("says why a publish a restart cut off didn't go out", () => {
    expect(translateError("es", "This publish stopped partway, most likely because Crewtavo restarted while it was going out.")).toBe(
      "Esta publicación se detuvo a medias, probablemente porque Crewtavo se reinició mientras salía.",
    );
  });

  it("says a file that isn't the business's own was refused", () => {
    expect(translateError("es", "A file the website uses isn't one of this business's own (secret.jpg).")).toBe("Un archivo que el sitio web usa no es de este negocio (secret.jpg).");
  });
});
