/**
 * The words core's shared code builds, in Spanish for someone who reads it, and in today's English
 * for everyone else: a helper given no translator (or the English one) answers as it always has.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { apiAreaLabel, apiKeyRefusal, describeApiKeyAccess, webhookEventLabel, WEBHOOK_EVENTS } from "../src/api";
import { CHAT_COLORS, CHANNEL_PRESETS } from "../src/chat";
import { guideCodeEmail, guideInviteEmail } from "../src/guideShares";
import { forClients, msg, setLanguageChoice, translator } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";
import { translateError } from "../src/i18n/patterns";
import { PRICING_CHOICES } from "../src/jobBilling";
import { priceChangeOf } from "../src/priceChange";
import { parseRule } from "../src/recurrence";
import { REPORT_PRESETS } from "../src/reports";
import { defaultStorageLimit } from "../src/storage";
import { extraBillingHint } from "../src/visitExtras";

const es = translator("es");
const en = translator("en");

beforeAll(() => installSpanish());
afterEach(() => setLanguageChoice(false));

describe("with no translator, or with the choice of language off", () => {
  it("reads as it always has", () => {
    setLanguageChoice(true);
    expect(describeApiKeyAccess({ level: "full", areas: [] })).toBe("Reads and adds everything");
    expect(describeApiKeyAccess({ level: "areas", areas: ["clients", "records"] })).toBe("Reads everything, adds clients and properties, requests");
    expect(describeApiKeyAccess({ level: "read", areas: [] })).toBe("Read only");
    expect(apiAreaLabel("schedule")).toBe("Visits");
    expect(apiKeyRefusal("quotes")).toBe("This API key can't add quotes. An owner or admin can make a key that may, in Crewtavo under Settings → API and webhooks.");
    expect(webhookEventLabel("quote.sent")).toBe("Quote sent");
    expect(webhookEventLabel("webhook.test")).toBe("Test event");
    expect(extraBillingHint({ kind: "recurring", billing_mode: "per_visit", pricing: "per_visit", invoice_schedule: "after_visit" })).toBe("Billed once, on this visit's invoice.");
    expect(priceChangeOf({ direction: "up", kind: "percent", amount: "", round: "dollar" } as never)).toBe("Enter how much to change prices by.");
    expect(() => parseRule("INTERVAL=2")).toThrow("Recurrence rule needs a FREQ");
  });

  it("stays English when the choice is off, even asked in Spanish", () => {
    expect(guideCodeEmail({ companyName: "Acme", title: "Mowing", code: "123456" }, es).subject).toBe("Your code to open Mowing");
  });

  it("keeps the guide emails' English word for word", () => {
    expect(guideCodeEmail({ companyName: "Acme", title: "Mowing", code: "123456" })).toEqual({
      subject: "Your code to open Mowing",
      text: 'Here\'s your code to open "Mowing" from Acme:\n\n123456\n\nIt runs out in 15 minutes. If you didn\'t ask for it, ignore this email.\n\nThanks,\nAcme',
    });
    expect(guideInviteEmail({ companyName: "Acme", title: "Mowing", url: "https://x.test/g/1", by: "Ana", access: "restricted" }, en)).toEqual({
      subject: "Acme shared a guide with you: Mowing",
      text: "Ana at Acme shared a guide with you: Mowing.\n\nhttps://x.test/g/1\n\nWhen you open it, you'll be asked for this email address and sent a code, so only the people it was shared with can read it.",
    });
  });
});

describe("with Spanish turned on", () => {
  it("translates the labels of the lists, which stay English in the code", () => {
    setLanguageChoice(true);
    expect(es(CHAT_COLORS[0]!.label)).toBe("Ámbar");
    expect(es(CHANNEL_PRESETS[0]!.label)).toBe("Todo el equipo");
    expect(es(PRICING_CHOICES[0]!.label)).toBe("Por visita");
    expect(es(REPORT_PRESETS[0]!.label)).toBe("Este mes");
    expect(es(WEBHOOK_EVENTS[0]!.group)).toBe("Clientes y solicitudes");
    expect(es(msg("Not yet due"))).toBe("Aún no vence");
  });

  it("explains a job's extra and a price change", () => {
    setLanguageChoice(true);
    expect(extraBillingHint({ kind: "recurring", billing_mode: "per_visit", pricing: "per_visit", invoice_schedule: "after_visit" }, es)).toBe("Se cobra una sola vez, en la factura de esta visita.");
    expect(priceChangeOf({ direction: "up", kind: "percent", amount: "", round: "dollar" } as never, es)).toBe("Escribe cuánto cambiar los precios.");
    expect(() => parseRule("INTERVAL=2", es)).toThrow("La regla de repetición necesita un FREQ");
  });

  it("writes what a guide's reader gets in usted when the translator is the client's", () => {
    setLanguageChoice(true);
    expect(guideCodeEmail({ companyName: "Acme", title: "Mowing", code: "123456" }, es).subject).toBe("Tu código para abrir Mowing");
    expect(guideCodeEmail({ companyName: "Acme", title: "Mowing", code: "123456" }, forClients(es))).toEqual({
      subject: "Su código para abrir Mowing",
      text: "Este es su código para abrir «Mowing» de Acme:\n\n123456\n\nEl código vence en 15 minutos. Si usted no lo pidió, ignore este correo.\n\nGracias,\nAcme",
    });
    expect(guideInviteEmail({ companyName: "Acme", title: "Mowing", url: "https://x.test/g/1", by: "Ana", access: "anyone" }, forClients(es)).subject).toBe("Acme compartió una guía con usted: Mowing");
  });
});

describe("the default storage limit's basis, saved in English and read on Settings → Storage", () => {
  it("reads in Spanish there, and saves as it always has", () => {
    setLanguageChoice(true);
    const volume = defaultStorageLimit({ backend: "volume", volumeBytes: 5 * 1024 ** 3, plan: null }).basis!;
    const bucket = defaultStorageLimit({ backend: "bucket", volumeBytes: null, plan: "hobby" }).basis!;
    expect(volume).toMatch(/^\d+% of your .+ volume$/);
    expect(bucket).toBe("Railway Hobby bucket");
    expect(translateError("es", volume)).toMatch(/^\d+% de tu volumen de .+$/);
    expect(translateError("es", bucket)).not.toBe(bucket);
    expect(translateError("en", volume)).toBe(volume);
  });
});
