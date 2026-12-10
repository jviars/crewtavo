import { describe, expect, it } from "vitest";
import {
  API_AREAS,
  API_RESOURCES,
  apiAreaLabel,
  apiKeyMayCreate,
  apiKeyRefusal,
  describeApiKeyAccess,
  isWebhookEvent,
  parseWebhookSignature,
  toApiKeyAccess,
  WEBHOOK_EVENT_TYPES,
  webhookEventLabel,
  type ApiKeyAccess,
} from "../src/api";

describe("API keys", () => {
  it("read a stored level as what it allows, and areas with none as read only", () => {
    expect(toApiKeyAccess({ level: "full", areas: ["clients"] })).toEqual({ level: "full", areas: [] });
    expect(toApiKeyAccess({ level: "areas", areas: ["clients", "payroll", "records"] })).toEqual({ level: "areas", areas: ["clients", "records"] });
    expect(toApiKeyAccess({ level: "areas", areas: [] })).toEqual({ level: "read", areas: [] });
    expect(toApiKeyAccess({ level: "anything" })).toEqual({ level: "read", areas: [] });
    expect(toApiKeyAccess(null)).toEqual({ level: "read", areas: [] });
  });

  it("add only where they may: payments with invoices, visits with the schedule", () => {
    const read: ApiKeyAccess = { level: "read", areas: [] };
    const money: ApiKeyAccess = { level: "areas", areas: ["invoices"] };
    const everything: ApiKeyAccess = { level: "full", areas: [] };
    for (const r of API_RESOURCES) {
      expect(apiKeyMayCreate(read, r.key)).toBe(false);
      expect(apiKeyMayCreate(everything, r.key)).toBe(true);
    }
    expect(apiKeyMayCreate(money, "payments")).toBe(true);
    expect(apiKeyMayCreate(money, "invoices")).toBe(true);
    expect(apiKeyMayCreate(money, "clients")).toBe(false);
    expect(apiKeyMayCreate({ level: "areas", areas: ["schedule"] }, "visits")).toBe(true);
    // Every kind of record is in an area a key can be given.
    for (const r of API_RESOURCES) expect(API_AREAS).toContain(r.area);
  });

  it("are described in a few words", () => {
    expect(describeApiKeyAccess({ level: "read", areas: [] })).toBe("Read only");
    expect(describeApiKeyAccess({ level: "full", areas: [] })).toBe("Reads and adds everything");
    expect(describeApiKeyAccess({ level: "areas", areas: ["records", "schedule"] })).toBe("Reads everything, adds requests, visits");
    for (const a of API_AREAS) expect(apiAreaLabel(a)).toMatch(/^[A-Z]/);
    expect(apiKeyRefusal("payments")).toMatch(/can't add payments/);
  });
});

describe("webhook events", () => {
  it("are the ones the brief asked for, each with words", () => {
    for (const type of ["client.created", "request.created", "quote.sent", "quote.approved", "job.created", "visit.completed", "invoice.sent", "invoice.paid", "payment.received"]) {
      expect(isWebhookEvent(type)).toBe(true);
    }
    expect(isWebhookEvent("webhook.test")).toBe(false);
    for (const type of WEBHOOK_EVENT_TYPES) expect(webhookEventLabel(type)).not.toBe(type);
    expect(webhookEventLabel("webhook.test")).toBe("Test event");
  });

  it("are signed with a timestamp and one or more v1 signatures", () => {
    const hex = "a".repeat(64);
    expect(parseWebhookSignature(`t=1765000000,v1=${hex}`)).toEqual({ timestamp: 1765000000, signatures: [hex] });
    expect(parseWebhookSignature(`t=1765000000, v1=${hex}, v1=${"b".repeat(64)}`)?.signatures).toHaveLength(2);
    expect(parseWebhookSignature(`v1=${hex}`)).toBeNull();
    expect(parseWebhookSignature("t=1765000000,v1=short")).toBeNull();
    expect(parseWebhookSignature(undefined)).toBeNull();
  });
});
