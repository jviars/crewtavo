/**
 * The settings panels on an app's page in Spanish (chunk 7c): website forms and careers, website
 * analytics, the website editor, an app's own keys, Ollama, Drive, Marketing, team chat and the AI
 * choice, plus the website editor's and Railway's sentences from the server. Each panel's lines read
 * in Spanish with the switch on and exactly as they were with it off; another company's own words
 * (Turnstile, Custom Code, Client ID) stay as that company's screens show them, and what people
 * copy (_gotcha, an address, a header) is untouched.
 */
import { setLanguageChoice, setLocale, t, translator } from "@crewtavo/core/i18n";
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

describe("the panels' lines", () => {
  const lines: Array<[panel: string, english: string, spanish: string, params?: Record<string, string | number>]> = [
    ["WebsiteFormsPanel", "Keep bots out", "Mantener fuera a los bots"],
    ["WebsiteFormsPanel", "Taking messages", "Recibiendo mensajes"],
    ["WebsiteFormsPanel", "Get a new address for {name}?", "¿Obtener una dirección nueva para Contacto?", { name: "Contacto" }],
    ["AppKeysCard", "Remove your {provider} app keys?", "¿Quitar las claves de tu aplicación de Intuit?", { provider: "Intuit" }],
    ["AppKeysCard", "Stored encrypted on your server and never shown again", "Se guarda cifrado en tu servidor y no se vuelve a mostrar"],
    ["AnalyticsPanel", "Put this line on your website", "Pon esta línea en tu sitio web"],
    ["AnalyticsPanel", "Installed on {host}", "Instalado en greenlawn.com", { host: "greenlawn.com" }],
    ["WebsitePanel", "Change address", "Cambiar la dirección"],
    ["OllamaPanel", "Where Ollama runs", "Dónde se ejecuta Ollama"],
    ["OllamaPanel", "Saved: {label}.", "Guardado: Mi servidor.", { label: "Mi servidor" }],
    ["MarketingPanel", "Marketing is on", "Marketing está activado"],
    ["DrivePanel", "{percent}% of the storage limit used", "80% del límite de almacenamiento usado", { percent: 80 }],
    ["AiPanels", "Crewtavo's AI uses {service} now", "La IA de Crewtavo ahora usa ChatGPT", { service: "ChatGPT" }],
    ["TeamChatPanel", "Uninstall team chat?", "¿Desinstalar el chat del equipo?"],
  ];

  it.each(lines)("%s: %s", (_panel, english, es, params) => {
    expect(t(english, params)).toBe(english.replace(/\{(\w+)\}/g, (_m, key: string) => String(params?.[key])));
    spanish();
    expect(t(english, params)).toBe(es);
  });

  it("keeps the English while the switch is off, even for someone whose profile says Spanish", () => {
    expect(translator("es")("Keep bots out")).toBe("Keep bots out");
    expect(translator("es")("Where Ollama runs")).toBe("Where Ollama runs");
    expect(translateError("es", "Couldn't reach your website. Check the address, or try again in a few minutes.")).toBe("Couldn't reach your website. Check the address, or try again in a few minutes.");
    setLanguageChoice(true);
    expect(translator("es")("Keep bots out")).toBe("Mantener fuera a los bots");
  });
});

describe("sentences with markup and values", () => {
  it("keeps the tags and names a sentence draws around", () => {
    const text = "In <link>Cloudflare</link>, open Turnstile, add a widget for your website's address, and copy its two keys here. They're used for all your forms. The secret key is tested with Cloudflare before anything is saved. The site key can't be tested, so copy it carefully: a wrong one shows an error on your website where the check should be.";
    expect(t(text)).toBe(text);
    spanish();
    const es = t(text);
    expect(es).toContain("<link>Cloudflare</link>");
    expect(es).toContain("Turnstile");
    expect(es).toContain("widget");
    expect(es).not.toBe(text);
  });

  it("leaves another company's own words in English inside Spanish steps", () => {
    spanish();
    const wix = t("Click <strong>+ Add Custom Code</strong> at the top right and paste the line. Name it Crewtavo.");
    expect(wix).toContain("<strong>+ Add Custom Code</strong>");
    expect(wix).toMatch(/^Haz clic/);
    const intuit = t("Copy the production <strong>Client ID</strong> and <strong>Client Secret</strong> from <strong>Keys and credentials</strong>, and paste them below.");
    expect(intuit).toContain("<strong>Client ID</strong>");
    expect(intuit).toContain("<strong>Keys and credentials</strong>");
  });

  it("leaves what people copy exactly as it is", () => {
    spanish();
    const forms = t("Every form already has a hidden field that only bots fill in (the {gotcha} line in the form to paste), and a limit on how many messages one visitor, or everyone together, can send in an hour.", { gotcha: "_gotcha" });
    expect(forms).toContain("_gotcha");
    const paste = t("Paste the line for GoDaddy below into <strong>Custom Code</strong>. On each other page, change {home} to that page's address, like {services}.", { home: 'data-page="/"', services: '"/services"' });
    expect(paste).toContain('data-page="/"');
    expect(paste).toContain('"/services"');
  });

  it("counts what came without the check, with the verb agreeing", () => {
    const missed = (n: number, count: string) => t.plural(n, { one: "{count} came without it since it was turned on.", other: "{count} came without it since it was turned on." }, { count });
    expect(missed(1, "1 message")).toBe("1 message came without it since it was turned on.");
    expect(missed(3, "3 messages")).toBe("3 messages came without it since it was turned on.");
    spanish();
    expect(t.plural(1, { one: "{count} message", other: "{count} messages" }, { count: 1 })).toBe("1 mensaje");
    expect(t.plural(3, { one: "{count} message", other: "{count} messages" }, { count: 3 })).toBe("3 mensajes");
    expect(missed(1, "1 mensaje")).toBe("1 mensaje llegó sin ella desde que se activó.");
    expect(missed(3, "3 mensajes")).toBe("3 mensajes llegaron sin ella desde que se activó.");
  });

  it("says 'the line' or 'the lines' the way the bot check's lines are counted", () => {
    const line = (n: number) => t.plural(n, { one: "the line", other: "the lines" });
    expect(line(1)).toBe("the line");
    expect(line(2)).toBe("the lines");
    spanish();
    expect(line(1)).toBe("la línea");
    expect(line(2)).toBe("las líneas");
  });
});

describe("the server's sentences", () => {
  it("translates the website editor's address problems and keeps English as it was", () => {
    const text = "Couldn't reach your website. Check the address, or try again in a few minutes.";
    expect(translateError("en", text)).toBe(text);
    spanish();
    expect(translateError("es", text)).toBe("No se pudo llegar a tu sitio web. Revisa la dirección o intenta de nuevo en unos minutos.");
    expect(translateError("es", "Your website's editor isn't on a secure (https://) address, so it can't open inside Crewtavo.")).toBe("El editor de tu sitio web no está en una dirección segura (https://), así que no puede abrirse dentro de Crewtavo.");
  });

  it("translates the ones with an address or a status in them", () => {
    spanish();
    expect(translateError("es", "Nothing at greenlawn.com/admin. If your editor isn't at /admin, type its whole address, like greenlawn.com/cms.")).toBe("No hay nada en greenlawn.com/admin. Si tu editor no está en /admin, escribe su dirección completa, como greenlawn.com/cms.");
    expect(translateError("es", "Your website answered with an error (502). Try again in a few minutes.")).toBe("Tu sitio web respondió con un error (502). Intenta de nuevo en unos minutos.");
    expect(translateError("es", "Couldn't find greenlawn.test. Check the spelling of your website's address.")).toBe("No se encontró greenlawn.test. Revisa cómo está escrita la dirección de tu sitio web.");
  });

  it("translates Railway's sign-in problems, with the provider's own words left as they are", () => {
    spanish();
    expect(translateError("es", "Railway didn't let Crewtavo sign in for you (invalid_client). Use a project token instead.")).toBe("Railway no dejó que Crewtavo iniciara sesión por ti (invalid_client). Usa un token de proyecto en su lugar.");
    expect(translateError("es", "Railway didn't accept the sign-in. Try logging in with Railway again.")).toBe("Railway no aceptó el inicio de sesión. Intenta iniciar sesión con Railway de nuevo.");
    expect(translateError("es", "Crewtavo's Railway sign-in ran out. Log in with Railway again.")).toBe("El inicio de sesión de Crewtavo en Railway venció. Inicia sesión con Railway de nuevo.");
    expect(translateError("es", "Railway can't use crew.example.com: Domain is already in use")).toBe("Railway no puede usar crew.example.com: Domain is already in use");
  });
});
