import { PRESETS } from "@crewtavo/core/presets";
import { setLanguageChoice } from "@crewtavo/core/i18n";
import { describe, expect, it } from "vitest";
import { sampleLines } from "../src/features/setup/QuotePreview";
import { groupMinutes, minutesLeft, railwayHanded, setupGroups, setupSteps, stepAfterTerms } from "../src/features/setup/SetupProgress";

describe("setting Crewtavo up, counted as one", () => {
  it("starts a new instance with its owner's language, account and key file", () => {
    expect(setupSteps({ singleCompany: true, platform: "compose" })).toEqual(["language", "owner", "keys", "name", "trade", "terms"]);
  });

  it("asks no language while nobody may choose one", () => {
    setLanguageChoice(false);
    try {
      expect(setupSteps({ singleCompany: true, platform: "compose" })).toEqual(["owner", "keys", "name", "trade", "terms"]);
      expect(setupSteps({ singleCompany: false, platform: "server" })).toEqual(["name", "trade", "terms"]);
    } finally {
      setLanguageChoice(true);
    }
  });

  it("ends on Railway with connecting it and a web address", () => {
    expect(setupSteps({ singleCompany: true, platform: "railway" })).toEqual(["language", "owner", "keys", "name", "trade", "terms", "railway", "address"]);
  });

  it("has no Connect Railway step when crewtavo.com connected Railway while it deployed", () => {
    const steps = setupSteps({ singleCompany: true, platform: "railway" }, true);
    expect(steps).toEqual(["language", "owner", "keys", "name", "trade", "terms", "address"]);
    // The token waits for the business, then was used for it: the same count from first screen to last.
    expect([railwayHanded({ railwayToken: "held" }), railwayHanded({ railwayToken: "used" })]).toEqual([true, true]);
    // A Crewtavo deployed from Railway's own page wants one and never got it; an older one doesn't say.
    expect([railwayHanded({ railwayToken: "wanted" }), railwayHanded({ railwayToken: null }), railwayHanded({}), railwayHanded(undefined)]).toEqual([false, false, false, false]);
    // Off Railway there's no step for it either way.
    expect(setupSteps({ singleCompany: true, platform: "compose" }, true)).toEqual(["language", "owner", "keys", "name", "trade", "terms"]);
  });

  it("is only the language and the business where there's no first owner to set up", () => {
    expect(setupSteps({ singleCompany: false, platform: "server" })).toEqual(["language", "name", "trade", "terms"]);
    expect(setupSteps(undefined)).toEqual(["language", "name", "trade", "terms"]);
  });
});

describe("how long setting up has left", () => {
  const all = setupSteps({ singleCompany: true, platform: "railway" });

  it("counts down from the first step to the last, never below a minute", () => {
    const left = all.map((step) => minutesLeft(all, step));
    expect(left).toEqual([...left].sort((a, b) => b - a));
    expect(left[0]).toBe(5);
    expect(minutesLeft(all, "address")).toBe(1);
    expect(minutesLeft(all, null)).toBe(1);
  });

  it("gives each group on the road ahead whole minutes that add up to the start", () => {
    expect([groupMinutes(["language", "owner", "keys"]), groupMinutes(["name", "trade", "terms"]), groupMinutes(["railway", "address"])]).toEqual([1, 1, 2]);
  });

  it("is a minute shorter with Railway connected already, and the road ahead says it is", () => {
    const handed = setupSteps({ singleCompany: true, platform: "railway" }, true);
    expect(minutesLeft(handed, "owner")).toBe(3);
    const server = setupGroups(handed).at(-1)!;
    expect(server.steps).toEqual(["address"]);
    expect(groupMinutes(server.steps)).toBe(1);
    expect(server.text).toMatch(/^Railway is already connected/);
    // Asked to connect it, the road ahead still says to.
    expect(setupGroups(all).at(-1)!.text).toMatch(/^Connect Railway/);
    // No group is drawn for steps a deployment doesn't have.
    expect(setupGroups(setupSteps({ singleCompany: false, platform: "server" })).map((g) => g.label)).toEqual(["You", "Your business"]);
  });
});

describe("what follows the business being made", () => {
  it("is Connect Railway on Railway, and the web address when Railway was connected while it deployed", () => {
    expect(stepAfterTerms(setupSteps({ singleCompany: true, platform: "railway" }))).toBe("railway");
    expect(stepAfterTerms(setupSteps({ singleCompany: true, platform: "railway" }, true))).toBe("address");
  });

  it("is nothing anywhere else: setup ends there", () => {
    expect(stepAfterTerms(setupSteps({ singleCompany: true, platform: "compose" }))).toBeNull();
    expect(stepAfterTerms(setupSteps(undefined))).toBeNull();
  });
});

describe("the sample quote beside setup", () => {
  it("shows four of the trade's own services, one of each kind, none billed by the hour or a fee", () => {
    expect(sampleLines(PRESETS.lawn_exterior!).map((l) => l.name)).toEqual(["Weekly mow", "Fertilizer application", "Core aeration", "Overseeding"]);
    for (const preset of Object.values(PRESETS)) {
      for (const line of sampleLines(preset)) {
        expect(line.service.unit).not.toBe("hr");
        expect(line.service.unit_price).toBeGreaterThan(0);
        expect(line.name).not.toMatch(/\bfee\b|trip charge/i);
      }
    }
  });

  it("sizes areas and lengths by their price, so a patch is small and sealcoat is a lot", () => {
    const qty = Object.fromEntries(sampleLines(PRESETS.paving!).map((l) => [l.name, l.qty]));
    expect(qty["Sealcoat"]).toBe(1200);
    expect(qty["Asphalt patch"]).toBe(120);
  });
});
