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

  it("says why Railway refused a web address, for Crewtavo's own and for a website", () => {
    expect(
      translateError("es", "Railway didn't let Crewtavo add app.greenlawn.com. Add it in Railway yourself: open the crewtavo service, then Settings → Networking → Custom Domain. Crewtavo picks it up from there and does the rest."),
    ).toBe("Railway no dejó que Crewtavo agregara app.greenlawn.com. Agrégalo tú en Railway: abre el servicio crewtavo, luego Settings → Networking → Custom Domain. Crewtavo lo toma desde ahí y hace el resto.");
    expect(
      translateError("es", "Railway didn't let Crewtavo add www.greenlawn.com. Add it in Railway yourself: open the website's service in Railway, then Settings → Networking → Custom Domain. Crewtavo picks it up from there and does the rest."),
    ).toBe("Railway no dejó que Crewtavo agregara www.greenlawn.com. Agrégalo tú en Railway: abre el servicio del sitio web en Railway, luego Settings → Networking → Custom Domain. Crewtavo lo toma desde ahí y hace el resto.");
  });

  it("has the Railway refusals the website upload and the return from Railway can give", () => {
    expect(translateError("es", "Crewtavo can't tell which Railway project it's in.")).toBe("Crewtavo no puede saber en qué proyecto de Railway está.");
    expect(translateError("es", "Crewtavo can't tell which Railway project it's in. Add the address by hand instead.")).toBe(
      "Crewtavo no puede saber en qué proyecto de Railway está. Agrega la dirección a mano.",
    );
    expect(translateError("es", "That return address isn't inside Crewtavo.")).toBe("Esa dirección de regreso no está dentro de Crewtavo.");
  });

  it("says a file that isn't the business's own was refused", () => {
    expect(translateError("es", "A file the website uses isn't one of this business's own (secret.jpg).")).toBe("Un archivo que el sitio web usa no es de este negocio (secret.jpg).");
  });
});
