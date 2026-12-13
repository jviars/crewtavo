import { PRESETS, presetServiceKey } from "@crewtavo/core";
import { describe, expect, it } from "vitest";

describe("preset service keys", () => {
  it("makes a stable key rather than matching the service's English name as written", () => {
    expect(presetServiceKey("Architectural shingle roof")).toBe("architectural-shingle-roof");
    expect(presetServiceKey("Tear-off, second layer")).toBe("tear-off-second-layer");
    expect(presetServiceKey("Hourly cleaning, per cleaner")).toBe("hourly-cleaning-per-cleaner");
  });

  it("uses a key written on the service, so a translated preset name can keep the same one", () => {
    expect(presetServiceKey({ name: "Techo de tejas arquitectónicas", key: "architectural-shingle-roof" })).toBe("architectural-shingle-roof");
  });

  it("is unique inside each preset", () => {
    for (const preset of Object.values(PRESETS)) {
      const keys = preset.services.map((s) => presetServiceKey(s));
      expect(new Set(keys).size, preset.id).toBe(keys.length);
    }
  });
});
