/**
 * Milestone 6c's own Spanish: campaigns, postcards, social, showcases, promo codes and the
 * subcontractors' screens. A once-per-job discount's note composes from its fragments in Spanish,
 * the automated campaigns describe their rules in the language of whoever reads them, the API's
 * errors translate by shape, and English stays exactly as it was.
 */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { jobDiscountWords, wordsText, type JobDiscount } from "@crewtavo/core/promos";
import { AUTOMATED_CAMPAIGNS, inactiveLabel } from "@crewtavo/core/campaigns";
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

const discount = (over: Partial<JobDiscount>): JobDiscount => ({
  key: "d1",
  billing: "once",
  placed: 2500,
  amount: 2500,
  left: 0,
  invoices: [{ id: "i1", number: 12, amount: 2500 }],
  name: "SPRING10",
  ...over,
});

describe("a once-per-job discount's note in Spanish", () => {
  it("composes where it went from the fragments, English unchanged", () => {
    const en = jobDiscountWords(discount({}));
    expect(wordsText(en.where!)).toBe("It's on invoice #12.");
    expect(en.rule).toBe("comes off the first invoice only.");
    spanish();
    const es = jobDiscountWords(discount({}));
    expect(wordsText(es.where!)).toBe("Está en la factura #12.");
    expect(es.rule).toBe("se descuenta solo de la primera factura.");
  });

  it("splits it across invoices with a remainder, in order", () => {
    const split = discount({ left: 1000, invoices: [{ id: "i1", number: 12, amount: 1000 }, { id: "i2", number: 13, amount: 500 }] });
    expect(wordsText(jobDiscountWords(split).where!)).toBe("$1,000.00 is on invoice #12, $500.00 on invoice #13, and $1,000.00 goes on the next invoice.");
    spanish();
    expect(wordsText(jobDiscountWords(split).where!)).toBe("$1,000.00 está en la factura #12, $500.00 en la factura #13, y $1,000.00 va en la próxima factura.");
  });

  it("waits for the next invoice when nothing is placed", () => {
    const waiting = discount({ left: 2500, invoices: [] });
    expect(wordsText(jobDiscountWords(waiting).where!)).toBe("It goes on the next invoice you make.");
    spanish();
    expect(wordsText(jobDiscountWords(waiting).where!)).toBe("Va en la próxima factura que hagas.");
  });
});

describe("the automated campaigns in Spanish", () => {
  it("describes their rules, English unchanged", () => {
    expect(AUTOMATED_CAMPAIGNS.reengage.ruleDescription(365)).toBe("Emails clients a year after their last visit, once each time they go quiet.");
    expect(AUTOMATED_CAMPAIGNS.win_back.ruleDescription(30)).toBe("Emails the client 30 days after a quote is marked lost, if it still is.");
    expect(AUTOMATED_CAMPAIGNS.close_quotes.ruleDescription(3)).toBe("Emails the client if they haven't answered a quote 3 days after you send it.");
    spanish();
    expect(AUTOMATED_CAMPAIGNS.reengage.ruleDescription(365)).toBe("Envía correo a clientes 1 año después de su última visita, una vez cada vez que desaparecen.");
    expect(AUTOMATED_CAMPAIGNS.win_back.ruleDescription(30)).toBe("Envía correo al cliente 30 días después de que una cotización se marca como perdida, si aún lo está.");
    expect(AUTOMATED_CAMPAIGNS.close_quotes.ruleDescription(1)).toBe("Envía correo al cliente si no ha respondido una cotización 1 día después de que la envías.");
  });

  it("names them and labels their waits", () => {
    expect(AUTOMATED_CAMPAIGNS.reengage.ruleName(365)).toBe("Re-engage past clients");
    expect(inactiveLabel(180)).toBe("180 days");
    spanish();
    expect(AUTOMATED_CAMPAIGNS.reengage.ruleName(365)).toBe("Reconectar con clientes anteriores");
    expect(inactiveLabel(180)).toBe("180 días");
    expect(inactiveLabel(30)).toBe("1 mes");
  });
});

describe("the API's 6c errors in Spanish", () => {
  it("translates the campaigns' and social posts' errors by shape", () => {
    expect(translateError("es", "This campaign has already been sent or scheduled.")).toBe("Esta campaña ya se envió o programó.");
    expect(translateError("es", "Pick up to 10 photos.")).toBe("Elige hasta 10 fotos.");
    expect(translateError("es", "That's 30 test texts in an hour, which is the most Crewtavo sends. Try again in a little while.")).toBe("Eso son 30 textos de prueba en una hora, lo máximo que Crewtavo envía. Intenta dentro de un rato.");
    expect(translateError("es", "Only drafts can be deleted.")).toBe("Solo los borradores se pueden eliminar.");
  });

  it("translates the subcontractors' errors by shape", () => {
    expect(translateError("es", "This sub is turned off. Turn them back on to send them a link.")).toBe("Este subcontratista está desactivado. Reactívalo para enviarle un enlace.");
    expect(translateError("es", "Subcontractor not found.")).toBe("No se encontró el subcontratista.");
    expect(translateError("es", "That's a lot of offers in an hour. Wait a while and try again.")).toBe("Son muchas ofertas en una hora. Espera un rato e intenta de nuevo.");
  });

  it("leaves what has no shape in English", () => {
    expect(translateError("es", "Some error nobody wrote yet.")).toBe("Some error nobody wrote yet.");
  });
});
