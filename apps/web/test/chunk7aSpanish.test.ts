/**
 * Milestone 7a's own Spanish: the web address, hosting, storage, backups and data settings. The
 * DNS steps fill their records in in Spanish, the Jobber import's counts agree with their nouns,
 * the server's warnings and errors translate by shape, and English stays exactly as it was.
 */
import { setLanguageChoice, setLocale, translator } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateError, translateNotice } from "@crewtavo/core/i18n/patterns";
import { DNS_PROVIDERS, fillStep, providerNote } from "@crewtavo/core/dns";
import { fitJobberTotal, jobberLineItems } from "@crewtavo/core/jobberImport";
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

const cloudflare = DNS_PROVIDERS.find((p) => p.id === "cloudflare")!;

describe("the DNS provider steps in Spanish", () => {
  it("fills a step's record in after translating, English unchanged", () => {
    const step = cloudflare.steps[2]!;
    const record = { type: "CNAME", host: "crm", value: "abc123.railway.app" };
    expect(fillStep(step, record)).toBe("Type crm as the Name and abc123.railway.app as the Target (Content for TXT).");
    spanish();
    expect(fillStep(step, record)).toBe("Escribe crm en Name y abc123.railway.app en Target (Content para TXT).");
  });

  it("stands in for a value only Railway shows", () => {
    const step = cloudflare.steps[2]!;
    const record = { type: "CNAME", host: "crm", value: null };
    expect(fillStep(step, record)).toBe("Type crm as the Name and the value Railway shows as the Target (Content for TXT).");
    spanish();
    expect(fillStep(step, record)).toBe("Escribe crm en Name y el valor que Railway muestra en Target (Content para TXT).");
  });

  it("words a provider's note for where Crewtavo runs, English unchanged", () => {
    expect(providerNote(cloudflare, "railway")).toBe("Keep the record DNS only (grey cloud), not Proxied (orange cloud). Railway sets up the HTTPS certificate itself, and the orange cloud needs extra SSL settings to work with it.");
    expect(providerNote(cloudflare, "server")).toBe("Keep the record DNS only (grey cloud), not Proxied (orange cloud). Your server sets up the HTTPS certificate itself, and the orange cloud needs extra SSL settings to work with it.");
    spanish();
    expect(providerNote(cloudflare, "railway")).toBe("Mantén el registro en DNS only (nube gris), no en Proxied (nube naranja). Railway configura el certificado HTTPS por sí solo, y la nube naranja necesita configuración extra de SSL para trabajar con él.");
  });
});

describe("the Jobber import's counts in Spanish", () => {
  it("agrees each count with its noun", () => {
    spanish();
    const t = translator("es");
    expect(t.plural(1, { one: "{count} quote", other: "{count} quotes" })).toBe("1 cotización");
    expect(t.plural(3, { one: "{count} quote", other: "{count} quotes" })).toBe("3 cotizaciones");
    expect(t.plural(1, { one: "{count} invoice", other: "{count} invoices" })).toBe("1 factura");
    expect(t.plural(2, { one: "{count} job", other: "{count} jobs" })).toBe("2 trabajos");
    expect(t.plural(2, { one: "{count} recurring job", other: "{count} recurring jobs" })).toBe("2 trabajos recurrentes");
    expect(t.plural(2, { one: "{count} row", other: "{count} rows" })).toBe("2 filas");
    expect(t.plural(1, { one: "{count} new client", other: "{count} new clients" })).toBe("1 cliente nuevo");
    setLocale("en");
    const en = translator("en");
    expect(en.plural(3, { one: "{count} quote", other: "{count} quotes" })).toBe("3 quotes");
  });

  it("genders the left-out reasons by what they count, English unchanged", () => {
    const en = translator("en");
    expect(en.plural(2, { one: "{count} converted", other: "{count} converted" })).toBe("2 converted");
    spanish();
    const t = translator("es");
    // Converted, archived, lost, void, bad debt and paid count quotes and invoices (feminine);
    // closed and ended count jobs (masculine).
    expect(t.plural(2, { one: "{count} converted", other: "{count} converted" })).toBe("2 convertidas");
    expect(t.plural(1, { one: "{count} archived", other: "{count} archived" })).toBe("1 archivada");
    expect(t.plural(3, { one: "{count} paid", other: "{count} paid" })).toBe("3 pagadas");
    expect(t.plural(2, { one: "{count} bad debt", other: "{count} bad debt" })).toBe("2 incobrables");
    expect(t.plural(2, { one: "{count} closed", other: "{count} closed" })).toBe("2 cerrados");
    expect(t.plural(1, { one: "{count} ended", other: "{count} ended" })).toBe("1 terminado");
  });

  it("writes the imported lines' details, English unchanged", () => {
    const lines = jobberLineItems("Mulch (3, $100.00)");
    expect(lines?.[0]).toMatchObject({ name: "Mulch", description: "Quantity 3" });
    spanish();
    expect(jobberLineItems("Mulch (3, $100.00)")?.[0]).toMatchObject({ description: "Cantidad 3" });
  });

  it("writes the tax line carried over from Jobber, English unchanged", () => {
    const fitted = fitJobberTotal([{ name: "Mowing", description: null, quantity: 1, unit_price: 100, taxable: false }], { total: 105, taxPercent: 8, taxAmount: 5, name: "x" });
    expect(fitted.lines.at(-1)).toMatchObject({ name: "Tax", description: "Charged in Jobber" });
    spanish();
    const es = fitJobberTotal([{ name: "Mowing", description: null, quantity: 1, unit_price: 100, taxable: false }], { total: 105, taxPercent: 8, taxAmount: 5, name: "x" });
    expect(es.lines.at(-1)).toMatchObject({ name: "Impuesto", description: "Cobrado en Jobber" });
  });
});

describe("the server's 7a sentences in Spanish", () => {
  it("translates the DNS check's hints by shape", () => {
    expect(translateError("es", "crm.example.com points to other.host.com. Change its value to abc123.railway.app.")).toBe("crm.example.com apunta a other.host.com. Cambia su valor a abc123.railway.app.");
    expect(translateError("es", "There's an A record for crm. Delete it, then add the CNAME record.")).toBe("Ya hay un registro A para crm. Elimínalo y luego agrega el registro CNAME.");
    expect(translateError("es", "It went in as crm.example.com.example.com: GoDaddy adds example.com by itself, so the Name should be just crm.")).toBe("Quedó como crm.example.com.example.com: GoDaddy agrega example.com por su cuenta, así que en Name va solo crm.");
  });

  it("translates the address screen's problems and errors by shape", () => {
    expect(translateError("es", "That's a Railway address. Use a domain your business owns, like crm.yourbusiness.com.")).toBe("Esa es una dirección de Railway. Usa un dominio que le pertenezca a tu negocio, como crm.tunegocio.com.");
    expect(translateError("es", "GoDaddy can't point example.com itself at Railway. Use a name under it instead, like crm.example.com.")).toBe("GoDaddy no puede apuntar example.com directamente a Railway. Usa mejor un nombre dentro de él, como crm.example.com.");
    expect(translateError("es", "Crewtavo is switching to crm.example.com right now. Wait a few minutes, then try again.")).toBe("Crewtavo está cambiando a crm.example.com ahora mismo. Espera unos minutos y luego inténtalo de nuevo.");
  });

  it("translates the hosting warnings by shape, inline and on the bell", () => {
    expect(translateError("es", "Your Railway trial ends in about 3 days")).toBe("Tu prueba de Railway termina en aproximadamente 3 días");
    expect(translateError("es", "Photos and files storage is 92% full")).toBe("El almacenamiento de las fotos y los archivos tiene el 92% ocupado");
    expect(translateError("es", "Crewtavo's storage is 80% full")).toBe("El almacenamiento de Crewtavo tiene el 80% ocupado");
    const notice = translateNotice("es", {
      kind: "hosting",
      title: "Your Railway trial credit is almost used up",
      body: "About $0.42 of the $5 is left. Crewtavo stops when it runs out, so choose Railway's Hobby plan before then.",
    });
    expect(notice.title).toBe("El crédito de tu prueba de Railway está casi agotado");
    expect(notice.body).toBe("Quedan unos $0.42 de los $5. Crewtavo se detiene cuando se acaben, así que elige el plan Hobby de Railway antes de eso.");
  });

  it("translates the backup warnings on the bell, with the date rewritten", () => {
    const notice = translateNotice("es", {
      kind: "hosting",
      title: "Last night's database backup didn't work",
      body: "pg_dump ran out of time Crewtavo tries again tomorrow night. Your last good backup is from October 6. Settings → Your data has Back up now.",
    });
    expect(notice.title).toBe("El respaldo de la base de datos de anoche no funcionó");
    expect(notice.body).toBe("pg_dump ran out of time Crewtavo lo intenta de nuevo mañana en la noche. Tu último respaldo bueno es del 6 de octubre. Configuración → Tus datos tiene Respaldar ahora.");
  });

  it("translates the video refusals and the move errors by shape", () => {
    expect(translateError("es", "Only the office can add videos to Drive and plan files here. Add photos instead, or ask the office to add the video.")).toBe("Solo la oficina puede agregar videos a Drive y a los archivos de planos aquí. Agrega fotos en su lugar, o pídele a la oficina que agregue el video.");
    expect(translateError("es", "Files are already moving. Settings → Hosting shows how far along it is.")).toBe("Los archivos ya se están moviendo. Configuración → Alojamiento muestra el avance.");
  });

  it("translates the new-address notice on the bell", () => {
    const notice = translateNotice("es", { kind: "info", title: "Crewtavo is now at crm.greenlawn.com", body: "Links in emails, quotes and invoices use https://crm.greenlawn.com from now on." });
    expect(notice.title).toBe("Crewtavo ahora está en crm.greenlawn.com");
    expect(notice.body).toBe("Los enlaces en correos, cotizaciones y facturas usan https://crm.greenlawn.com de ahora en adelante.");
  });
});
