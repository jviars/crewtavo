/** The campaign OK card: when it replaces the usual approval, and what each send's lines say. */
import { describe, expect, it } from "vitest";
import { allCampaignSends, isCampaignSend, sendDetail, sendTitle } from "../src/features/assistant/CampaignApproval";
import type { ChatChange } from "@crewtavo/core/assistantChat";

const change = (tool: string, input: Record<string, unknown> = {}): ChatChange =>
  ({ id: "c1", tool, input, summary: null, details: [], state: "waiting" }) as unknown as ChatChange;

describe("which changes are campaign sends", () => {
  it("the three send tools are, anything else isn't", () => {
    expect(isCampaignSend("send_campaign_post")).toBe(true);
    expect(isCampaignSend("send_campaign_postcards")).toBe(true);
    expect(isCampaignSend("send_campaign_email")).toBe(true);
    expect(isCampaignSend("create_social_post")).toBe(false);
  });
  it("the card is the campaign's only when every waiting change is a send", () => {
    expect(allCampaignSends([change("send_campaign_post"), change("send_campaign_email")])).toBe(true);
    expect(allCampaignSends([change("send_campaign_post"), change("put_campaign_piece")])).toBe(false);
    expect(allCampaignSends([])).toBe(false);
  });
});

describe("a send's title on the card", () => {
  it("a post is its networks, never the tool's name", () => {
    const title = sendTitle(change("send_campaign_post", { networks: ["facebook", "instagram"] }), undefined);
    expect(title).toContain("Facebook");
    expect(title).toContain("Instagram");
    expect(title).not.toContain("send_campaign_post");
  });
  it("postcards are the live count and the size as the mockup writes it", () => {
    expect(sendTitle(change("send_campaign_postcards", { expected_count: 61, size: "6x9" }), undefined)).toBe("61 postcards, 6×9");
    expect(sendTitle(change("send_campaign_postcards", { expected_count: 61, size: "6x9" }), { postcards: { count: 58, no_address: [], opted_out: 0 } })).toBe("58 postcards, 6×9");
  });
  it("an email is its live audience count, falling back to the subject before the facts answer", () => {
    expect(sendTitle(change("send_campaign_email", { subject: "Spring" }), { email: { count: 42, opted_out: 0, no_email: 0 } })).toBe("Email to 42 clients");
    expect(sendTitle(change("send_campaign_email", { subject: "Spring" }), undefined)).toContain("Spring");
  });
});

describe("a send's own line under the title", () => {
  it("a post says when it posts", () => {
    expect(sendDetail(change("send_campaign_post", { networks: ["facebook"] }), undefined)).toContain("now");
    expect(sendDetail(change("send_campaign_post", { networks: ["facebook"], scheduled_at: "2027-03-01T14:00:00Z" }), undefined)).not.toContain("now.");
  });
  it("postcards carry the Lob price words and the missing-address count", () => {
    const line = sendDetail(change("send_campaign_postcards", {}), { postcards: { count: 61, no_address: ["A", "B", "C"], opted_out: 0 } });
    expect(line).toContain("price per card is in your Lob account");
    expect(line).toContain("3 clients have no mailing address");
  });
  it("postcards with everyone mailable say so", () => {
    expect(sendDetail(change("send_campaign_postcards", {}), { postcards: { count: 5, no_address: [], opted_out: 0 } })).toContain("Everyone in the audience can be mailed to.");
  });
  it("an email says what is added and who is left off", () => {
    const line = sendDetail(change("send_campaign_email", {}), { email: { count: 58, opted_out: 6, no_email: 2 } });
    expect(line).toContain("unsubscribe link and address added");
    expect(line).toContain("6 who opted out of marketing are left off");
  });
});
