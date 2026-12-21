/** Settings' scheduled prompts: who may move each one's switch. */
import { describe, expect, it } from "vitest";
import { promptSwitch } from "../src/features/settings/AssistantTavoTools";

const row = (user_id: string, active: boolean) => ({ user_id, active });

describe("a scheduled prompt's switch", () => {
  it("its own person turns it on and off", () => {
    expect(promptSwitch(row("me", true), "me", false)).toBe(true);
    expect(promptSwitch(row("me", false), "me", false)).toBe(true);
  });
  it("an owner or admin only turns someone else's off: turned on, it would run their way with that person's access", () => {
    expect(promptSwitch(row("them", true), "me", true)).toBe(true);
    expect(promptSwitch(row("them", false), "me", true)).toBe(false);
  });
  it("anyone else doesn't move it", () => {
    expect(promptSwitch(row("them", true), "me", false)).toBe(false);
  });
});
