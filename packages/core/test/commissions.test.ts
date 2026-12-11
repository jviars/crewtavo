import { describe, expect, it } from "vitest";
import { commissionRuleFor, commissionStatement, commissionStatementCsv, entryMath, ratesText, shareText, type CommissionEntry, type CommissionRule } from "../src/commissions";
import { paySummary } from "../src/pay";

const SAM = "sam";
const ANN = "ann";
const rules: CommissionRule[] = [
  { basis: "sold", user_id: null, role: "estimator", category: null, percent: 5 },
  { basis: "sold", user_id: SAM, role: null, category: "Mowing", percent: 8 },
  { basis: "paid", user_id: null, role: "field_crew", category: null, percent: 10 },
  { basis: "paid", user_id: null, role: "field_crew", category: "install", percent: 12 },
  { basis: "paid", user_id: ANN, role: null, category: "Install", percent: 20 },
];

describe("which rate applies", () => {
  it("is the most particular: the person's for the category, the person's, the level's for the category, the level's", () => {
    expect(commissionRuleFor(rules, { user_id: SAM, role: "estimator" }, "sold", "mowing")?.percent).toBe(8);
    expect(commissionRuleFor(rules, { user_id: SAM, role: "estimator" }, "sold", "Install")?.percent).toBe(5);
    expect(commissionRuleFor(rules, { user_id: ANN, role: "field_crew" }, "paid", "INSTALL ")?.percent).toBe(20);
    expect(commissionRuleFor(rules, { user_id: "ben", role: "field_crew" }, "paid", "Install")?.percent).toBe(12);
    expect(commissionRuleFor(rules, { user_id: "ben", role: "field_crew" }, "paid", null)?.percent).toBe(10);
  });

  it("is none for a level with no rate, or a sub, whatever the rules say", () => {
    expect(commissionRuleFor(rules, { user_id: "oli", role: "office" }, "sold")).toBeNull();
    expect(commissionRuleFor([...rules, { basis: "paid", user_id: "sid", role: null, category: null, percent: 10 }], { user_id: "sid", role: "subcontractor" }, "paid")).toBeNull();
  });

  it("says a person's rates in a few words", () => {
    expect(ratesText(rules, { user_id: SAM, role: "estimator" })).toBe("5% of sold work, 8% on Mowing");
    expect(ratesText(rules, { user_id: ANN, role: "field_crew" })).toBe("10% of paid work, 20% on Install");
    expect(ratesText(rules, { user_id: "oli", role: "office" })).toBe("");
  });
});

const line = (id: string, amount: number, earned_on: string, extra: Partial<CommissionEntry> = {}): CommissionEntry => ({
  id, user_id: ANN, basis: "paid", event: amount < 0 ? "refund" : "paid", label: "Invoice #501 · Dana Diaz", category: "Mowing", base: amount * 15, share: 2 / 3, percent: 10, amount, earned_on, ...extra,
});

describe("a person's statement for a period", () => {
  // A $300 payment (2/3 of 10% of $200 mowing, 2/3 of 20% of $100 install), then a $150 refund.
  const entries = [
    line("e3", -6.67, "2026-10-17", { base: -100 }),
    line("e1", 13.33, "2026-10-16", { base: 200 }),
    line("e2", 13.33, "2026-10-16", { base: 100, percent: 20, category: "Install" }),
    line("e4", -6.67, "2026-10-17", { base: -50, percent: 20, category: "Install" }),
    line("e5", 40, "2026-10-13", { basis: "sold", event: "sold", label: "Quote #101 · Dana Diaz", category: null, base: 800, share: 1, percent: 5 }),
  ];

  it("lists each entry by day, with what was earned and what was taken back", () => {
    const s = commissionStatement(entries);
    expect(s.lines.map((l) => l.id)).toEqual(["e5", "e1", "e2", "e3", "e4"]);
    expect(s).toMatchObject({ sold: 40, paid: 26.66, taken_back: -13.34, total: 53.32 });
  });

  it("says how each was worked out", () => {
    const money = (n: number) => `$${n.toFixed(2)}`;
    expect(entryMath(entries[1]!, money)).toBe("10% of 2/3 of $200.00");
    expect(entryMath(entries[4]!, money)).toBe("5% of $800.00");
    expect(shareText(0.333333)).toBe("1/3 of");
    expect(shareText(0.4375)).toBe("43.8% of");
  });

  it("downloads as a spreadsheet with its total", () => {
    const rows = commissionStatementCsv(commissionStatement(entries), "Ann Crew").split("\r\n");
    expect(rows[0]).toBe("Person,Date,For,What,Kind,Category,Of,Share,Rate,Commission");
    expect(rows[1]).toBe("Ann Crew,2026-10-13,Quote #101 · Dana Diaz,Quote won,Sold work,,800.00,1,5,40.00");
    expect(rows[4]).toBe("Ann Crew,2026-10-17,Invoice #501 · Dana Diaz,Refund,Paid work,Mowing,-100.00,0.666667,10,-6.67");
    expect(rows.at(-1)).toBe("Ann Crew,,Total,,,,,,,53.32");
  });
});

describe("commission in a pay period", () => {
  const entry = (user_id: string, hours: number) => ({ id: `${user_id}-${hours}`, user_id, started_at: "2026-10-13T12:00:00Z", ended_at: new Date(Date.parse("2026-10-13T12:00:00Z") + hours * 3_600_000).toISOString(), category: "visit", approved_at: "2026-10-14T00:00:00Z" });
  const nameOf = (id: string) => ({ ann: "Ann Crew", sam: "Sam Sales" })[id] ?? id;

  it("joins hourly and piece pay, and someone with only commission is in the period", () => {
    const s = paySummary([entry(ANN, 8)], () => 20, nameOf, "America/New_York", "paid", [{ user_id: ANN, total: 100 }], { commission: [{ user_id: ANN, total: 26.66 }, { user_id: SAM, total: 42.5 }] });
    expect(s.people.map((p) => [p.name, p.hourly_amount, p.piece_amount, p.commission_amount, p.amount])).toEqual([
      ["Ann Crew", 160, 100, 26.66, 286.66],
      ["Sam Sales", 0, 0, 42.5, 42.5],
    ]);
    expect(s).toMatchObject({ commission_amount: 69.16, amount: 329.16 });
  });

  it("takes back from the period's pay when a refund took back more than was earned", () => {
    const s = paySummary([entry(ANN, 8)], () => 20, nameOf, "America/New_York", "paid", [], { commission: [{ user_id: ANN, total: -6.67 }] });
    expect(s.people[0]).toMatchObject({ hourly_amount: 160, commission_amount: -6.67, amount: 153.33 });
  });

  it("shows someone marked paid what the line recorded, commission included", () => {
    const s = paySummary([entry(ANN, 8)], () => 20, nameOf, "America/New_York", "paid", [], {
      commission: [{ user_id: ANN, total: 99 }],
      paidLines: [{ user_id: ANN, hours: 8, overtime_hours: 0, break_hours: 0, amount: 210, piece_amount: 0, commission_amount: 50 }],
    });
    expect(s.people[0]).toMatchObject({ hourly_amount: 160, commission_amount: 50, amount: 210 });
  });

  it("is pay, with mileage paid back on top of it, not in it", () => {
    const s = paySummary([entry(ANN, 8)], () => 20, nameOf, "America/New_York", "paid", [{ user_id: ANN, total: 100 }], {
      commission: [{ user_id: ANN, total: 26.66 }, { user_id: SAM, total: 42.5 }],
      mileage: new Map([[ANN, 23.4], [SAM, 10]]),
      mileageRate: 0.76,
    });
    expect(s.people.map((p) => [p.name, p.commission_amount, p.amount, p.mileage_amount, p.total])).toEqual([
      ["Ann Crew", 26.66, 286.66, 17.78, 304.44],
      ["Sam Sales", 42.5, 42.5, 7.6, 50.1],
    ]);
    expect(s).toMatchObject({ commission_amount: 69.16, amount: 329.16, mileage_amount: 25.38, total: 354.54 });
    // Marked paid: what the line recorded, both of them.
    const paid = paySummary([entry(ANN, 8)], () => 20, nameOf, "America/New_York", "paid", [], {
      commission: [{ user_id: ANN, total: 99 }],
      mileage: new Map([[ANN, 50]]),
      mileageRate: 0.76,
      paidLines: [{ user_id: ANN, hours: 8, overtime_hours: 0, break_hours: 0, amount: 210, piece_amount: 0, commission_amount: 50, mileage_distance: 23.4, mileage_amount: 17.78 }],
    });
    expect(paid.people[0]).toMatchObject({ hourly_amount: 160, commission_amount: 50, amount: 210, mileage_distance: 23.4, mileage_amount: 17.78, total: 227.78 });
  });
});
