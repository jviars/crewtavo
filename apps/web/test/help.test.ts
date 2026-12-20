/**
 * Help beside the bell (components/shell/Help.tsx): each screen opens its own docs page, and Ask
 * Claude or ChatGPT sends the same prompt as the Ask buttons on crewtavo.com/docs. And Support
 * Crewtavo, beside it in the account menu, opens crewtavo.com's sponsor page.
 */
import { describe, expect, it } from "vitest";
import type { Role } from "@crewtavo/core/roles";
import { askUrl, docsPage, offersSponsor, sponsorPage } from "../src/components/shell/Help";

describe("docsPage", () => {
  it("finds the page for a screen, a record on it, and a Settings tab", () => {
    expect(docsPage("/", "")).toBe("getting-started/home-screen");
    expect(docsPage("/invoices/8c1d", "")).toBe("billing/invoices");
    expect(docsPage("/settings", "?tab=roles")).toBe("team/roles-and-permissions");
    expect(docsPage("/settings", "?tab=team")).toBe("getting-started/invite-your-team");
  });
  it("sends a sub to their own guide, and has none for a screen without a page", () => {
    expect(docsPage("/field/paperwork", "", true)).toBe("field/subcontractor-guide");
    expect(docsPage("/field", "")).toBe("field/your-day-in-the-field");
    expect(docsPage("/settings", "")).toBeNull();
    expect(docsPage("/license", "")).toBeNull();
  });
});

describe("askUrl", () => {
  it("attaches the page's Markdown, or the docs index when there's no page", () => {
    expect(decodeURIComponent(askUrl("claude", "billing/invoices", "late fees?"))).toBe(
      "https://claude.ai/new?q=Read https://crewtavo.com/docs/billing/invoices.md and help me with this question about Crewtavo: late fees?",
    );
    expect(askUrl("chatgpt", null, "a & b")).toBe(
      `https://chatgpt.com/?q=${encodeURIComponent("Read https://crewtavo.com/llms.txt and help me with this question about Crewtavo: a & b")}`,
    );
  });
});

describe("Support Crewtavo, in the account menu", () => {
  it("is offered to owners and admins, who chose Crewtavo and run it, and to nobody else", () => {
    const offered = (role: Role) => offersSponsor({ role });
    expect(offered("owner")).toBe(true);
    expect(offered("admin")).toBe(true);
    for (const role of ["office", "estimator", "crew_lead", "field_crew", "subcontractor"] as const) expect(offered(role)).toBe(false);
  });
  it("opens crewtavo.com's sponsor page in the app's language", () => {
    expect(sponsorPage("en")).toBe("https://crewtavo.com/sponsor/");
    expect(sponsorPage("es")).toBe("https://crewtavo.com/es/patrocinar/");
  });
});
