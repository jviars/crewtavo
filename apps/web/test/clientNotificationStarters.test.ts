import { STARTER_MESSAGES } from "@crewtavo/core/automationStarters";
import { describe, expect, it } from "vitest";
import { CLIENT_NOTIFICATIONS } from "../src/features/settings/clientNotifications";

/**
 * A starter put back from Settings → Client notifications (clientNotifications.ts) must read exactly
 * as the one the database installs (core automationStarters.ts), or its Spanish would never match
 * and "Add Spanish versions" would skip it.
 */
describe("the client notification recipes", () => {
  it("say what the starter messages say, word for word", () => {
    const sent = CLIENT_NOTIFICATIONS.flatMap((n) => n.recipe.actions).filter((a) => a.type === "send_email" || a.type === "send_sms");
    expect(sent.length).toBeGreaterThan(5);
    for (const action of sent) {
      const match = STARTER_MESSAGES.find((m) => m.type === action.type && m.body === action.body && (m.type !== "send_email" || (action.type === "send_email" && m.subject === action.subject)));
      expect(match, String(action.body).slice(0, 60)).toBeDefined();
    }
  });
});
