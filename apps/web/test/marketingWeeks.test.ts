import { describe, expect, it } from "vitest";
import { heroWords } from "../src/features/marketing/MarketingResults";
import { sourceColors } from "../src/features/marketing/LeadSources";
import { marketingHistory, marketingSince, moneyTicks, share, type MarketingDay } from "../src/features/marketing/marketingWeeks";

const day = (d: string, over: Partial<MarketingDay> = {}): MarketingDay => ({
  day: d, emails: 0, opened: 0, automated: 0, texts: 0, review_asks: 0, review_clicks: 0, referrals: 0, referrals_won: 0, campaign_paid: 0, referral_paid: 0, ...over,
});

describe("Marketing's weeks", () => {
  // A Friday: this week started Monday, Dec 7.
  const today = "2026-12-11";

  it("starts on the Monday twelve weeks before this one", () => {
    expect(marketingSince(today)).toBe("2026-09-14");
    expect(marketingSince("2026-12-07")).toBe("2026-09-14"); // a Monday is its own week's start
    expect(marketingSince("2026-12-13")).toBe("2026-09-14"); // and a Sunday is still that week
    expect(marketingSince(today, 2)).toBe("2026-11-30");
  });

  it("adds each day into its Monday-to-Sunday week, keeps quiet weeks, and totals it all", () => {
    const h = marketingHistory(
      [
        // Sums come from the database as strings.
        day("2026-09-14", { emails: "3", opened: "2", automated: "1", campaign_paid: "120.50" }),
        day("2026-09-20", { emails: 1, referrals: 1, referrals_won: 1, referral_paid: "300" }), // Sunday: still the first week
        day("2026-12-07", { review_asks: 4, review_clicks: 3, texts: 2, campaign_paid: 79.5 }),
        day("2026-09-13", { emails: 50, campaign_paid: 999 }), // before the first week
        day("2026-12-12", { emails: 50 }), // tomorrow: a clock a little ahead
      ],
      today,
    );
    expect(h.since).toBe("2026-09-14");
    expect(h.weeks).toHaveLength(13);
    expect(h.weeks[0]).toMatchObject({ from: "2026-09-14", campaign: 120.5, referral: 300 });
    expect(h.weeks[1]).toMatchObject({ from: "2026-09-21", campaign: 0, referral: 0 });
    expect(h.weeks[12]).toMatchObject({ from: "2026-12-07", campaign: 79.5, referral: 0 });
    expect(h.lines.emails).toEqual([4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(h.lines.asks[12]).toBe(4);
    expect(h.lines.texts[12]).toBe(2);
    expect(h.lines.referrals[0]).toBe(1);
    expect(h.totals).toEqual({ emails: 4, opened: 2, automated: 1, texts: 2, asks: 4, askOpens: 3, referrals: 1, won: 1, campaign: 200, referral: 300 });
  });

  it("has every week even with nothing at all", () => {
    const h = marketingHistory([], today);
    expect(h.weeks.every((w) => w.campaign === 0 && w.referral === 0)).toBe(true);
    expect(h.lines.emails).toEqual(new Array(13).fill(0));
  });

  it("rounds the money to cents, not to floating-point dust", () => {
    const h = marketingHistory([day("2026-12-08", { campaign_paid: 0.1 }), day("2026-12-09", { campaign_paid: 0.2 })], today);
    expect(h.weeks[12]!.campaign).toBe(0.3);
    expect(h.totals.campaign).toBe(0.3);
  });
});

describe("the money axis", () => {
  it("steps in round amounts, three or four under the tallest week", () => {
    expect(moneyTicks(4200)).toEqual({ step: 2000, top: 6000 });
    expect(moneyTicks(900)).toEqual({ step: 500, top: 1000 });
    expect(moneyTicks(12_345)).toEqual({ step: 5000, top: 15_000 });
    expect(moneyTicks(80)).toEqual({ step: 25, top: 100 });
  });

  it("still draws an axis when nothing's been paid", () => {
    expect(moneyTicks(0)).toEqual({ step: 50, top: 100 });
    expect(moneyTicks(Number.NaN)).toEqual({ step: 50, top: 100 });
  });
});

describe("the words under the total", () => {
  it("say where most of it came from, or what will show once something's paid", () => {
    expect(heroWords({ campaign: 300, referral: 5000 })).toMatch(/most of it from referrals/);
    expect(heroWords({ campaign: 5000, referral: 300 })).toMatch(/most of it from campaign emails/);
    expect(heroWords({ campaign: 300, referral: 0 })).toMatch(/campaign email/);
    expect(heroWords({ campaign: 0, referral: 300 })).toMatch(/referred/);
    expect(heroWords({ campaign: 0, referral: 0 })).toMatch(/^Nothing yet/);
  });

  it("give rates as whole percents, none sent as 0", () => {
    expect(share(2, 3)).toBe(67);
    expect(share(0, 0)).toBe(0);
  });
});

describe("the sources ring's colors", () => {
  it("gives the networks their brand's color, the usual ways their own, and the rest spares then gray", () => {
    expect(sourceColors(["Referral", "Phone", "Website form · Google", "Website form", "Facebook", "Bid", "Yard sign", "Postcard", "Everything else", "Not recorded"])).toEqual([
      "var(--mk-referral)", "var(--src-phone)", "var(--src-google)", "var(--src-web)", "var(--src-facebook)", "var(--src-bid)", "var(--src-sign)", "var(--src-mail)", "var(--src-other)", "var(--src-other)",
    ]);
    expect(sourceColors(["Home show", "Nextdoor", "Truck wrap", "Radio"])).toEqual(["var(--src-x1)", "var(--src-x2)", "var(--src-x3)", "var(--src-other)"]);
  });
});
