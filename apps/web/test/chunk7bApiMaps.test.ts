/**
 * Milestone 7b's connections settings in Spanish: API keys and webhooks, and the map imagery keys.
 * What a key may do composes in Spanish with the areas' own names, the webhook events and deliveries
 * read in Spanish, the imagery instructions have their Spanish with Esri's and Google's own screen
 * names kept in English inside them, and English stays exactly as it was.
 */
import { apiAreaLabel, describeApiKeyAccess, webhookEventLabel } from "@crewtavo/core/api";
import { setLanguageChoice, setLocale, translator } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateError } from "@crewtavo/core/i18n/patterns";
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

describe("what an API key may do, in Spanish", () => {
  it("sums up the access, English unchanged", () => {
    expect(describeApiKeyAccess({ level: "read", areas: [] })).toBe("Read only");
    expect(describeApiKeyAccess({ level: "full", areas: [] })).toBe("Reads and adds everything");
    expect(describeApiKeyAccess({ level: "areas", areas: ["clients", "invoices"] })).toBe("Reads everything, adds clients and properties, invoices and payments");
    spanish();
    expect(describeApiKeyAccess({ level: "read", areas: [] })).toBe("Solo lectura");
    expect(describeApiKeyAccess({ level: "full", areas: [] })).toBe("Lee y agrega todo");
    expect(describeApiKeyAccess({ level: "areas", areas: ["clients", "invoices"] })).toBe("Lee todo, agrega clientes y propiedades, facturas y pagos");
  });

  it("names the areas, English unchanged", () => {
    expect(apiAreaLabel("clients")).toBe("Clients and properties");
    expect(apiAreaLabel("records")).toBe("Requests");
    spanish();
    expect(apiAreaLabel("clients")).toBe("Clientes y propiedades");
    expect(apiAreaLabel("records")).toBe("Solicitudes");
    expect(apiAreaLabel("schedule")).toBe("Visitas");
    expect(apiAreaLabel("jobs")).toBe("Trabajos");
  });
});

describe("webhook events and deliveries in Spanish", () => {
  it("names the events as what happened, English unchanged", () => {
    expect(webhookEventLabel("client.created")).toBe("Client added");
    expect(webhookEventLabel("webhook.test")).toBe("Test event");
    expect(webhookEventLabel("some.unknown")).toBe("some.unknown");
    spanish();
    expect(webhookEventLabel("client.created")).toBe("Cliente agregado");
    expect(webhookEventLabel("request.created")).toBe("Solicitud recibida");
    expect(webhookEventLabel("quote.approved")).toBe("Cotización aprobada");
    expect(webhookEventLabel("visit.completed")).toBe("Visita terminada");
    expect(webhookEventLabel("invoice.paid")).toBe("Factura pagada por completo");
    expect(webhookEventLabel("payment.refunded")).toBe("Pago reembolsado");
    expect(webhookEventLabel("webhook.test")).toBe("Evento de prueba");
    expect(webhookEventLabel("some.unknown")).toBe("some.unknown");
  });

  it("reads the endpoint problems and the delivery states", () => {
    spanish();
    const t = translator("es");
    expect(t("Turned off{when}: it answered 410 Gone, which Zapier does once a Zap is off. Turn it back on once it's ready.", { when: " hace 2 días" })).toBe("Desactivado hace 2 días: respondió 410 Gone, que es lo que Zapier hace cuando un Zap está apagado. Vuélvelo a activar cuando esté listo.");
    expect(t("The last try failed{detail}. Crewtavo keeps trying.", { detail: "" })).toBe("El último intento falló. Crewtavo lo sigue intentando.");
    expect(t("The last {count} tries failed{detail}. Crewtavo keeps trying.", { count: 3, detail: ": connect EHOSTUNREACH" })).toBe("Los últimos 3 intentos fallaron: connect EHOSTUNREACH. Crewtavo lo sigue intentando.");
    expect(t("Will try again")).toBe("Lo intentará de nuevo");
    expect(t("sent by hand")).toBe("enviado a mano");
    expect(t("next try {when}", { when: "en 4 min" })).toBe("próximo intento en 4 min");
  });

  it("counts events and chosen ones with their plurals where they have them", () => {
    spanish();
    const t = translator("es");
    expect(t("{count} events", { count: 4 })).toBe("4 eventos");
    expect(t("{count} tries", { count: 3 })).toBe("3 intentos");
    expect(t.plural(1, { one: "{count} chosen", other: "{count} chosen" })).toBe("1 elegido");
    expect(t.plural(5, { one: "{count} chosen", other: "{count} chosen" })).toBe("5 elegidos");
  });
});

describe("the keys' and webhooks' own words in Spanish", () => {
  it("composes the key's meta and dialogs", () => {
    spanish();
    const t = translator("es");
    expect(t("Last used {when}", { when: "hace 3 días" })).toBe("Último uso hace 3 días");
    expect(t("Made {when} by {person}", { when: "hace 2 semanas", person: "Ana" })).toBe("Creada hace 2 semanas por Ana");
    expect(t("Revoke {name}?", { name: "Zapier" })).toBe("¿Revocar Zapier?");
    expect(t("{name}'s key", { name: "Zapier" })).toBe("La clave de Zapier");
    expect(t("Key copied")).toBe("Clave copiada");
    expect(t("Copy it now and paste it into your tool. You won't see it again: Crewtavo keeps only a fingerprint of it.")).toBe("Cópiala ahora y pégala en tu herramienta. No la volverás a ver: Crewtavo solo guarda una huella de ella.");
  });

  it("composes the webhook dialogs", () => {
    spanish();
    const t = translator("es");
    expect(t("Delete the webhook to {url}?", { url: "https://hooks.zapier.com/x" })).toBe("¿Eliminar el webhook a https://hooks.zapier.com/x?");
    expect(t("Resend {type}", { type: "Evento de prueba" })).toBe("Reenviar Evento de prueba");
    expect(t("Test event delivered ({status})", { status: 200 })).toBe("Evento de prueba entregado (200)");
    expect(t("Open {url}", { url: "https://example.com" })).toBe("Abrir https://example.com");
  });
});

describe("the maps settings in Spanish", () => {
  it("reads the choices and the team's map", () => {
    spanish();
    const t = translator("es");
    expect(t("{name} (recommended)", { name: "Automático" })).toBe("Automático (recomendado)");
    expect(t("{name} (add a key below)", { name: "Google satélite" })).toBe("Google satélite (agrega una clave abajo)");
    expect(t("What Measure opens on")).toBe("Con qué se abre Medir");
    expect(t("Free imagery, nothing to set up")).toBe("Imágenes gratis, nada que configurar");
    expect(t("With your Google key below, {auto} starts on Google satellite (the picture saved with a drawing still uses free imagery, as Google's terms ask).", { auto: "Automático" })).toBe("Con tu clave de Google abajo, Automático empieza con Google satélite (la foto que se guarda con un dibujo sigue usando las imágenes gratis, como piden los términos de Google).");
  });

  it("keeps Esri's and Google's own screen names in English inside the steps", () => {
    spanish();
    const t = translator("es");
    expect(t("In the dashboard, open <one>Developer credentials</one>, then <two>New developer credential</two> and choose <three>API key credentials</three>.")).toBe("En el panel, abre <one>Developer credentials</one>, luego <two>New developer credential</two> y elige <three>API key credentials</three>.");
    expect(t("Under <one>APIs & Services</one>, enable the <two>Map Tiles API</two>. For address suggestions from Google too, also enable <three>Places API (New)</three>; for a lawn's slope outside the US, the <four>Maps JavaScript API</four> and the <five>Elevation API</five>.")).toContain("Map Tiles API");
    expect(t("Make a free account at <link>ArcGIS Location Platform</link>.")).toBe("Crea una cuenta gratis en <link>ArcGIS Location Platform</link>.");
  });

  it("says whose terms the Google maps come under, as Google's own Spanish titles", () => {
    spanish();
    const t = translator("es");
    expect(t("Google Maps features and content in Crewtavo are subject to the <terms>Google Maps/Google Earth Additional Terms of Service</terms> and the <privacy>Google Privacy Policy</privacy>.")).toBe("Las funciones y el contenido de Google Maps en Crewtavo están sujetos a los <terms>Términos del Servicio Adicionales de Google Maps/Google Earth</terms> y a la <privacy>Política de Privacidad de Google</privacy>.");
  });

  it("reads the key cards and their states", () => {
    spanish();
    const t = translator("es");
    expect(t("Working · key ending {ending}", { ending: "x4Yz" })).toBe("Funcionando · clave terminada en x4Yz");
    expect(t("Set up by whoever installed Crewtavo")).toBe("Configurada por quien instaló Crewtavo");
    expect(t("{title} key", { title: "Google satélite" })).toBe("Clave de Google satélite");
    expect(t("Remove the {title} key?", { title: "Esri World Imagery" })).toBe("¿Quitar la clave de Esri World Imagery?");
    expect(t("{provider} imagery is ready", { provider: "Google" })).toBe("Las imágenes de Google están listas");
  });
});

describe("the server's answers in Spanish", () => {
  it("translates the api and webhook errors by their shape, English passing through untranslated when no shape matches", () => {
    expect(translateError("es", "That key isn't here. It may have been revoked already.")).toBe("Esa clave ya no está. Puede que ya haya sido revocada.");
    expect(translateError("es", "Choose at least one event.")).toBe("Elige al menos un evento.");
    expect(translateError("es", "Not sent: 10.0.0.4 is on a private network.")).toBe("No enviado: 10.0.0.4 está en una red privada.");
    expect(translateError("es", "connect EHOSTUNREACH 203.0.113.10:443")).toBe("connect EHOSTUNREACH 203.0.113.10:443");
  });
});
