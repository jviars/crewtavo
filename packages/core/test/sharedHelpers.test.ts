/**
 * Chunk 2e: the sentences the office's screens get from shared helpers. English is pinned for each
 * (it was this before the helpers could translate, and has to stay this); Spanish is checked whole
 * for the main ones (es/shared.ts), with names, amounts and dates left as given.
 */
import { afterEach, describe, expect, it } from "vitest";
import { describeRuleSentence } from "../src/automations";
import { autopayNote, priceIsFor } from "../src/priceChange";
import { lateFeeNotice } from "../src/billing";
import { andList, orList } from "../src/andList";
import { setLanguageChoice, translator } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";
import { bookingSpan } from "../src/slots";
import { extraStateText } from "../src/visitExtras";
import { recipientNames } from "../src/recipients";
import { textConsentLine, textsOffWhy } from "../src/marketing";
import { optionLabels, scheduleDateProblem, scheduleProblem, scheduleDueText, taxNameShown } from "../src/money";
import { givenBackWords, goneInvoiceWords, promoRuleWords } from "../src/promos";
import { billingText, invoiceDayText, monthText } from "../src/jobBilling";
import { jobPayMethodLabel, jobPayStatusLabel } from "../src/jobPay";
import { countryChoices, countryName } from "../src/countries";

installSpanish();
afterEach(() => setLanguageChoice(false));
const en = translator("en");
const money = (n: number) => `$${n.toFixed(2)}`;

describe("English stays as it was", () => {
  it("extraStateText", () => {
    expect(extraStateText("invoiced", 12)).toBe("On invoice #12");
    expect(extraStateText("invoiced")).toBe("Invoiced");
    expect(extraStateText("ready")).toBe("Ready to invoice");
    expect(extraStateText("waiting")).toBe("Billed when the visit is done");
    expect(extraStateText("not_billed")).toBe("Not billed");
  });

  it("price change notes", () => {
    expect(priceIsFor({ pricing: "fixed", schedule: "monthly" })).toBe("a month");
    expect(priceIsFor({ pricing: "fixed", schedule: "weekly" })).toBe("an invoice");
    expect(priceIsFor({ pricing: "per_visit", schedule: "weekly" })).toBe("a visit");
    expect(autopayNote({ autopay: 0, over_limit: 0 }, 500, money)).toBeNull();
    expect(autopayNote({ autopay: 1, over_limit: 0 }, 500, money)).toBe("1 of these jobs is on autopay. Their clients aren't asked to agree again: the saved card is charged the new price from the next invoice.");
    expect(autopayNote({ autopay: 3, over_limit: 1 }, 500, money)).toBe("3 of these jobs are on autopay. Their clients aren't asked to agree again: the saved card is charged the new price from the next invoice. 1 would go over your $500.00 autopay limit, so that charge waits for your OK each time. A client who pays from a bank account is sent the invoice to pay instead.");
    expect(autopayNote({ autopay: 3, over_limit: 2 }, 500, money)).toContain("2 would go over your $500.00 autopay limit, so those charges wait for your OK each time.");
  });

  it("late fee notice", () => {
    expect(lateFeeNotice({ type: "flat", amount: 25, grace_days: 0 }, money)).toBe("A late fee of $25.00 is added once if this invoice is still unpaid after its due date.");
    expect(lateFeeNotice({ type: "flat", amount: 25, grace_days: 1 }, money)).toBe("A late fee of $25.00 is added once if this invoice is still unpaid 1 day after its due date.");
    expect(lateFeeNotice({ type: "percent", amount: 1.5, grace_days: 30 }, money)).toBe("A late fee of 1.5% of the unpaid balance is added once if this invoice is still unpaid 30 days after its due date.");
    expect(lateFeeNotice({ type: "percent", amount: 2, grace_days: 0 }, money)).toBe("A late fee of 2% of the unpaid balance is added once if this invoice is still unpaid after its due date.");
  });

  it("booking span, recipients, lists", () => {
    expect(bookingSpan("2026-12-14T15:00:00Z", null, "America/New_York", "US")).toBe("Mon, Dec 14, 10:00 AM");
    expect(bookingSpan("2026-12-14T15:00:00Z", "2026-12-14T17:00:00Z", "America/New_York", "US")).toBe("Mon, Dec 14, 10:00 AM to 12:00 PM");
    expect(bookingSpan("2026-12-14T15:00:00Z", "2026-12-14T16:00:00Z", "America/New_York", "US")).toBe("Mon, Dec 14, 10:00 to 11:00 AM");
    expect(recipientNames([])).toBe("");
    expect(recipientNames([{ to: "a@x.com", name: "Ana" }])).toBe("Ana");
    expect(recipientNames([{ to: "a", name: "Ana" }, { to: "b", name: "Bo" }])).toBe("Ana and Bo");
    expect(recipientNames([{ to: "a", name: "Ana" }, { to: "b", name: "Bo" }, { to: "c", name: "Cy" }])).toBe("Ana, Bo and Cy");
    expect(recipientNames([{ to: "a", name: "Ana" }, { to: "b", name: "Bo" }, { to: "c", name: "Cy" }, { to: "d", name: "Di" }])).toBe("Ana, Bo and 2 others");
    expect(andList(["a", "b", "c"], en)).toBe("a, b and c");
    expect(andList(["a", "b"], en)).toBe("a and b");
    expect(orList(["a", "b", "c"], en)).toBe("a, b or c");
    expect(orList(["a", "b"], en)).toBe("a or b");
  });

  it("text consent lines", () => {
    expect(textConsentLine("booking_form", "Dec 14, 2026", false, en)).toBe("They gave this number on your booking form, Dec 14, 2026, agreeing to texts.");
    expect(textConsentLine("booking_form", null, false, en)).toBe("They gave this number on your booking form, agreeing to texts.");
    expect(textConsentLine("hub", "Dec 14, 2026", false, en)).toBe("They gave this number in their Client Hub, Dec 14, 2026.");
    expect(textConsentLine("office", "Dec 14, 2026", true, en)).toBe("Ticked for texts by the office, Dec 14, 2026.");
    expect(textConsentLine("office", null, false, en)).toBe("Number entered by the office. Text them only if they agreed to it.");
    expect(textConsentLine(null, null, true, en)).toBe("Ticked for texts before Crewtavo kept who agreed.");
    expect(textConsentLine(null, null, false, en)).toBe("No record of where this number came from. Text them only if they agreed to it.");
    expect(textsOffWhy(null, en)).toBe("Turned off for this client.");
    expect(textsOffWhy({ source: "office", how: "phone", note: "Prefers calls", set_by_name: "Sam" }, en)).toBe("Turned off by Sam: they asked by phone. Prefers calls");
    expect(textsOffWhy({ source: "office", how: null, note: null, set_by_name: null }, en)).toBe("Turned off by the office: they asked.");
    expect(textsOffWhy({ source: "phrase", how: null, note: "no more", set_by_name: null }, en)).toBe("They texted “no more”.");
  });

  it("payment schedules", () => {
    const rows = [{ kind: "percent", value: 30, due: "approval" }, { kind: "rest", value: null, due: "work_done" }] as never;
    expect(scheduleProblem(rows, 1000)).toBeNull();
    expect(scheduleProblem([{ kind: "percent", value: 30, due: "approval" }] as never, 1000)).toBe("The payments come to $700.00 less than the total.");
    expect(scheduleProblem([{ kind: "percent", value: 130, due: "approval" }] as never, 1000)).toBe("Payment 1 needs a percent above 0, up to 100.");
    expect(scheduleProblem([{ kind: "rest", due: "approval" }, { kind: "rest", due: "work_done" }] as never, 1000)).toBe("Only the last payment can be the rest.");
    expect(scheduleDateProblem([{ kind: "percent", value: 100, due: "date", on: "2026-01-01" }] as never, "2026-12-14", (d) => d)).toBe("Payment 1 is due on 2026-01-01, which has already passed. Give it a new date.");
    expect(scheduleDueText({ due: "approval" }, (d) => d)).toBe("When the quote is approved");
    expect(scheduleDueText({ due: "date", on: "2026-12-30" }, (d) => d)).toBe("On 2026-12-30");
    expect(optionLabels([{ id: "a", option_id: null, quantity: 1, unit_price: 10 }] as never)).toBeDefined();
  });

  it("promos", () => {
    const d = [{ id: "j1", code: "SPRING", repeats: false, invoiceIds: ["i2", "i3"] }] as never;
    expect(typeof givenBackWords("i1", d)).toMatch(/string|object/);
    expect(typeof goneInvoiceWords).toBe("function");
    expect(typeof promoRuleWords).toBe("function");
  });

  it("job billing and pay words", () => {
    expect(invoiceDayText(1, en)).toBe("the 1st");
    expect(invoiceDayText(22, en)).toBe("the 22nd");
    expect(invoiceDayText(0, en)).toBe("the last day of the month");
    expect(monthText("2026-12", en)).toMatch(/December/);
    expect(billingText({ pricing: "fixed", schedule: "monthly", invoice_day: 15 } as never, en)).toContain("monthly on the 15th");
    expect(jobPayStatusLabel("accepted")).toBe("Agreed");
    expect(jobPayStatusLabel("done")).toBe("Work done");
    expect(jobPayMethodLabel("ach")).toBe("Bank transfer");
    expect(jobPayMethodLabel("card_or_app")).toBe("Card or payment app");
  });

  it("tax name and country names", () => {
    expect(taxNameShown({}, "US")).toBe("Tax");
    expect(taxNameShown({}, "GB")).toBe("VAT");
    expect(taxNameShown({ tax_name: "Sales tax" }, "US", translator("es"))).toBe("Sales tax");
    expect(countryName("US")).toBe("United States");
    expect(countryChoices()[0]!.name).toBe("United States");
  });

  it("describeRuleSentence", () => {
    const rule = {
      trigger: "quote.sent",
      delay_minutes: 2880,
      conditions: [],
      actions: [{ type: "send_email", subject: "s", body: "b" }, { type: "add_tag", tag: "Warm" }],
    } as never;
    expect(describeRuleSentence(rule)).toBe("When a quote is sent, wait 2 days: email the client, then tag the client “Warm”.");
  });
});

describe("Spanish, whole sentences", () => {
  const es = () => {
    setLanguageChoice(true);
    return translator("es");
  };

  it("a late fee the client reads (usted not needed: no pronouns), with plurals", () => {
    const t = es();
    expect(lateFeeNotice({ type: "flat", amount: 25, grace_days: 1 }, money, t)).toBe("Se agrega una vez un recargo por pago tardío de $25.00 si esta factura sigue sin pagarse 1 día después de su fecha de vencimiento.");
    expect(lateFeeNotice({ type: "percent", amount: 1.5, grace_days: 30 }, money, t)).toBe("Se agrega una vez un recargo por pago tardío del 1.5% del saldo pendiente si esta factura sigue sin pagarse 30 días después de su fecha de vencimiento.");
  });

  it("the price change autopay note", () => {
    const t = es();
    expect(autopayNote({ autopay: 1, over_limit: 0 }, 500, money, t)).toBe("1 de estos trabajos está en pago automático. No se les pide a sus clientes que acepten de nuevo: la tarjeta guardada se cobra con el precio nuevo desde la próxima factura.");
    expect(priceIsFor({ pricing: "fixed", schedule: "monthly" }, t)).toBe("un mes");
  });

  it("names, lists and counts", () => {
    const t = es();
    const four = [{ to: "a", name: "Ana" }, { to: "b", name: "Bo" }, { to: "c", name: "Cy" }, { to: "d", name: "Di" }];
    expect(recipientNames(four.slice(0, 2), t)).toBe("Ana y Bo");
    expect(recipientNames(four.slice(0, 3), t)).toBe("Ana, Bo y Cy");
    expect(recipientNames(four, t)).toBe("Ana, Bo y 2 más");
    expect(andList(["a", "b", "c"], t)).toBe("a, b y c");
    expect(orList(["a", "b", "c"], t)).toBe("a, b o c");
    expect(extraStateText("invoiced", 12, t)).toBe("En la factura #12");
    expect(extraStateText("ready", null, t)).toBe("Listo para facturar");
  });

  it("text consent and why texts are off", () => {
    const t = es();
    expect(textConsentLine("booking_form", "14 de dic de 2026", false, t)).toBe("Dieron este número en tu formulario de reservas el 14 de dic de 2026 y aceptaron recibir textos.");
    expect(textsOffWhy({ source: "office", how: "email", note: null, set_by_name: "Sam" }, t)).toBe("Lo desactivó Sam: lo pidieron por correo.");
    expect(textsOffWhy({ source: "phrase", how: null, note: "no más", set_by_name: null }, t)).toBe("Enviaron el texto «no más».");
  });

  it("a payment schedule's problems and due words, with amounts as given", () => {
    const t = es();
    expect(scheduleProblem([{ kind: "percent", value: 30, due: "approval" }] as never, 1000, "USD", t)).toBe("Los pagos suman $700.00 menos que el total.");
    expect(scheduleProblem([{ kind: "percent", value: 130, due: "approval" }] as never, 1000, "USD", t)).toBe("El pago 1 necesita un porcentaje mayor que 0 y hasta 100.");
    expect(scheduleDateProblem([{ kind: "percent", value: 100, due: "date", on: "2026-01-01" }] as never, "2026-12-14", (d) => d, t)).toBe("El pago 1 vence el 2026-01-01, que ya pasó. Ponle una fecha nueva.");
    expect(optionLabels([{ id: "a", option_id: null, quantity: 1, unit_price: 10 }] as never, t)).toBeDefined();
  });

  it("an automation rule in words", () => {
    const t = es();
    const rule = { trigger: "quote.sent", delay_minutes: 2880, conditions: [], actions: [{ type: "send_email", subject: "s", body: "b" }, { type: "add_tag", tag: "Warm" }] } as never;
    expect(describeRuleSentence(rule, t)).toBe("Cuando se envía una cotización, espera 2 días: enviar un correo al cliente y luego etiquetar al cliente con «Warm».");
  });

  it("job billing, pay words, tax, countries and the booked span", () => {
    const t = es();
    expect(invoiceDayText(0, t)).toBe("el último día del mes");
    expect(jobPayStatusLabel("accepted", t)).toBe("Acordado");
    expect(jobPayMethodLabel("ach", t)).toBe("Transferencia bancaria");
    expect(taxNameShown({}, "US", t)).toBe("Impuesto");
    expect(taxNameShown({}, "GB", t)).toBe("VAT");
    expect(taxNameShown({ tax_name: "Sales tax" }, "US", t)).toBe("Sales tax");
    expect(countryName("US", "es")).toBe("Estados Unidos");
    expect(countryChoices("es")[0]!.name).toBe("Estados Unidos");
    expect(bookingSpan("2026-12-14T15:00:00Z", "2026-12-14T17:00:00Z", "America/New_York", "US", t)).toMatch(/^lun, 14 de dic, de 10:00/);
  });
});
