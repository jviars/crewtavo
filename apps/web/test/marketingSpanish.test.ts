/**
 * Milestone 6b's own Spanish: the reputation loop. The ask rules' timing and descriptions read in
 * Spanish, the referral credit lines compose with their invoices, what a client is told speaks with
 * usted, the answers a manual or automatic ask gets (written in the API) translate by shape, and
 * English stays exactly as it was.
 */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { askDescription, askTiming, creditLine, creditText, friendOfferLine, referrerLine, type CreditReferral } from "@crewtavo/core/marketing";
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

describe("review ask rules in Spanish", () => {
  it("says when a rule goes out, English unchanged", () => {
    expect(askTiming("after_job", "job.completed", 1440)).toBe("Goes out a day after a job is completed.");
    expect(askTiming("after_job", "invoice.paid", 0)).toBe("Goes out as soon as an invoice is paid in full.");
    spanish();
    expect(askTiming("after_job", "job.completed", 1440)).toBe("Sale un día después de que se completa un trabajo.");
    expect(askTiming("after_job", "invoice.paid", 0)).toBe("Sale en cuanto se paga una factura por completo.");
    expect(askTiming("after_job", "visit.completed", 2880)).toBe("Sale 2 días después de que se completa una visita.");
  });

  it("describes the rule the form writes, in the language of whoever saves it", () => {
    expect(askDescription("after_job", "job.completed", 1440)).toBe("Sends your review link a day after a job is completed.");
    spanish();
    expect(askDescription("after_job", "job.completed", 1440)).toBe("Envía tu enlace de reseñas un día después de que se completa un trabajo.");
    expect(askDescription("after_job", "invoice.paid", 120)).toBe("Envía tu enlace de reseñas 2 horas después de que se paga una factura por completo, excepto anticipos y trabajo recurrente.");
  });
});

describe("referral credits in Spanish", () => {
  const referral = (over: Partial<CreditReferral>): CreditReferral => ({
    status: "won",
    reward_status: "earned",
    reward_kind: "amount",
    reward_value: 50,
    reward_amount: 50,
    given_amount: 0,
    no_reward_reason: null,
    auto_apply: true,
    ...over,
  });

  it("composes the credit line with its invoices, English unchanged", () => {
    const parts = creditLine(referral({ reward_status: "applied" }), [{ amount: 50, invoice: { id: "i1", number: 1042 } }]);
    expect(creditText(parts)).toBe("$50 credit on invoice #1042");
    spanish();
    const es = creditLine(referral({ reward_status: "applied" }), [{ amount: 50, invoice: { id: "i1", number: 1042 } }]);
    expect(creditText(es)).toBe("crédito de $50 en la factura #1042");
    expect(es.some((p) => typeof p === "object" && "invoice" in p)).toBe(true);
  });

  it("joins several invoices with the list's and", () => {
    spanish();
    const parts = creditLine(referral({ reward_status: "applied" }), [
      { amount: 30, invoice: { id: "i1", number: 1042 } },
      { amount: 20, invoice: { id: "i2", number: 1043 } },
    ]);
    expect(creditText(parts)).toBe("crédito de $50 en las facturas #1042 y #1043");
  });

  it("says why there's no credit", () => {
    expect(creditText(creditLine(referral({ reward_status: "none", no_reward_reason: "self" }), []))).toBe("No credit: they referred themselves");
    spanish();
    expect(creditText(creditLine(referral({ reward_status: "none", no_reward_reason: "self" }), []))).toBe("Sin crédito: se refirieron a sí mismos");
    expect(creditText(creditLine(referral({ reward_status: "none", no_reward_reason: "already_client" }), []))).toBe("Sin crédito: ya eran clientes");
  });

  it("tells the client what they get with usted", () => {
    expect(referrerLine({ kind: "amount", value: 50 })).toBe("You'll get a $50 credit on your next invoice once they pay their first one.");
    spanish();
    expect(referrerLine({ kind: "amount", value: 50 })).toBe("Recibirá un crédito de $50 en su próxima factura cuando esa persona pague su primera factura.");
    expect(referrerLine({ kind: "percent", value: 10 })).toBe("Recibirá el 10% de su primer trabajo de vuelta como crédito en su próxima factura.");
    expect(friendOfferLine("10% off your first service")).toBe("Para sus amigos: “10% off your first service”");
  });
});

describe("ask answers in Spanish", () => {
  it("translates what a manual ask answers, names as typed", () => {
    expect(translateError("es", "María asked not to get review requests. You can change that on their page.")).toBe("María pidió no recibir solicitudes de reseña. Puedes cambiarlo en su página.");
    expect(translateError("es", "María unsubscribed from marketing, so they aren't asked for referrals.")).toBe("María canceló la suscripción al marketing, así que no se le piden referidos.");
    expect(translateError("es", "The text wasn't sent.")).toBe("No se envió el mensaje de texto.");
  });

  it("translates what an automatic ask's run records", () => {
    expect(translateError("es", "Asked for a review by text and email")).toBe("Se pidió una reseña por texto y correo");
    expect(translateError("es", "Already asked in the last 6 months")).toBe("Ya se le pidió en los últimos 6 meses");
    expect(translateError("es", "Already asked for referrals in the last 90 days")).toBe("Ya se le pidieron referidos en los últimos 90 días");
    expect(translateError("es", "José already left a Google review")).toBe("José ya dejó una reseña de Google");
  });

  it("leaves English untouched", () => {
    expect(translateError("en", "Asked for a review by text")).toBe("Asked for a review by text");
  });
});
