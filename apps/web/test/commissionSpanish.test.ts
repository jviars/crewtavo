/**
 * Commission's own Spanish: rates and the ledger read in Spanish on screen, while the downloaded
 * statement stays English in any language, and the type-to-confirm word is the one the person sees.
 */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { commissionEventLabel, commissionStatement, commissionStatementCsv, entryMath, ratesText, type CommissionEntry } from "@crewtavo/core/commissions";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { TYPE_DELETE, TYPE_EMPTY } from "../src/components/ui/Confirm";
import { t } from "../src/lib/i18n";

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

const entry = (over: Partial<CommissionEntry>): CommissionEntry => ({
  id: over.id ?? "e1",
  user_id: "u1",
  basis: "paid",
  event: "paid",
  label: "Invoice #104",
  category: null,
  base: 200,
  share: 1,
  percent: 10,
  amount: 20,
  earned_on: "2026-12-01",
  ...over,
});

describe("commission in Spanish", () => {
  it("reads a person's rates in Spanish, with the category the business typed left as it is", () => {
    const rules = [
      { basis: "sold", user_id: "u1", role: null, category: null, percent: 5 },
      { basis: "sold", user_id: "u1", role: null, category: "Mowing", percent: 8 },
    ];
    expect(ratesText(rules, { user_id: "u1", role: "office" })).toBe("5% of sold work, 8% on Mowing");
    setLanguageChoice(true);
    setLocale("es");
    expect(ratesText(rules, { user_id: "u1", role: "office" })).toBe("5% del trabajo vendido, 8% en Mowing");
  });

  it("writes an entry's math with the share inside the sentence", () => {
    const money = (n: number) => `$${n.toFixed(2)}`;
    expect(entryMath({ base: 200, share: 0.5, percent: 10 }, money)).toBe("10% of 1/2 of $200.00");
    setLanguageChoice(true);
    setLocale("es");
    expect(entryMath({ base: 200, share: 0.5, percent: 10 }, money)).toBe("10% de 1/2 de $200.00");
    expect(entryMath({ base: 200, share: 1, percent: 10 }, money)).toBe("10% de $200.00");
  });

  it("keeps the downloaded statement English in a Spanish session, with no context marks in it", () => {
    const statement = commissionStatement([entry({ id: "e1" }), entry({ id: "e2", event: "refund", amount: -20, earned_on: "2026-12-02" })]);
    setLanguageChoice(true);
    setLocale("es");
    const csv = commissionStatementCsv(statement, "Sam");
    expect(csv).toContain("Refund");
    expect(csv).toContain("Paid work");
    expect(csv).not.toContain("Reembolso");
    expect(csv).not.toContain("trabajo pagado");
    // The msg() context mark never leaks into a cell.
    expect(csv).not.toContain("\u0004");
    expect(csv).not.toContain("event");
  });

  it("reads the same event in Spanish on screen", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(t(commissionEventLabel("refund"))).toBe("Reembolso");
    expect(t(commissionEventLabel("sold"))).toBe("Cotización ganada");
    setLocale("en");
    expect(t(commissionEventLabel("refund"))).toBe("Refund");
  });
});

describe("the word a type-to-confirm asks for", () => {
  it("is English in English and Spanish in Spanish, so the person types what they see", () => {
    expect(t(TYPE_DELETE)).toBe("delete");
    expect(t(TYPE_EMPTY)).toBe("empty");
    setLanguageChoice(true);
    setLocale("es");
    expect(t(TYPE_DELETE)).toBe("eliminar");
    expect(t(TYPE_EMPTY)).toBe("vaciar");
  });
});
