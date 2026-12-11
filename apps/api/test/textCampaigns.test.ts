/**
 * Text campaigns (services/campaigns.ts): who is texted when the text goes (consent, STOP, their
 * number), quiet hours in the company's time zone, batches at about one a second, a busy provider,
 * Stop, what each text says and where it's kept; and Send's checks (the limit, the count the office
 * confirmed, an assistant). The database's side is supabase/tests/text_campaigns_test.sql.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STOP_LINE } from "@crewtavo/core/marketing";
import type { Env } from "../src/env";
import type { SendResult } from "../src/lib/notify";
import { processCampaigns, startCampaign, TEXT_BATCH, TEXT_SPACING_MS } from "../src/services/campaigns";

type Row = Record<string, any>;
interface Text { to: string; body: string; at: number }

const current = vi.hoisted(() => ({
  db: null as unknown,
  smsReady: true,
  emailReady: true,
  texter: null as unknown as (message: { to: string; body: string }) => Promise<SendResult>,
  refused: [] as Array<{ to: string; code?: number }>,
}));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => current.db }));
vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  emailReady: async () => current.emailReady,
  smsReady: async () => current.smsReady,
  sendEmail: async () => ({ sent: true, id: "email-1" }),
  sendSms: (_env: Env, message: { to: string; body: string }) => current.texter(message),
}));
vi.mock("../src/lib/links", async (original) => ({
  ...(await original<typeof import("../src/lib/links")>()),
  clientLink: async (_env: Env, baseUrl: string, link: { t: string; id: string }) => `${baseUrl}/hub/${link.t}-${link.id}`,
}));
vi.mock("../src/services/textsOff", async (original) => ({
  ...(await original<typeof import("../src/services/textsOff")>()),
  noteRefusedText: async (_admin: unknown, _client: unknown, to: string, result: SendResult) => {
    if (!result.sent) current.refused.push({ to, code: result.code });
  },
}));

const env: Env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_test", APP_URL: "https://ops.example.com" };
const CLAIM_MS = 5 * 60_000;
const keyOf = (phone: string | null | undefined) => (phone ?? "").replace(/\D/g, "").slice(-10);

/** The parts of supabase-js the campaign code uses, over rows in memory, as sendClaims.test.ts has them, with each claim's channel. */
function memoryDb(tables: Record<string, Row[]>, rpcResults: Record<string, Row[]> = {}) {
  const now = () => Date.now();
  let claims = 0;
  let ids = 1000;
  const by = (table: string, list: number[]) => tables[table]!.filter((r) => list.includes(r.id));
  const expired = (r: Row) => r.locked_until !== null && r.locked_until < now();
  const valueAt = (r: Row, column: string) => {
    const [path, ...keys] = column.split(/->>?/);
    let value = path!.split(".").reduce<any>((row, key) => row?.[key], r);
    for (const key of keys) value = value?.[key];
    return column.includes("->>") && value != null ? String(value) : value;
  };
  const rpcs: Record<string, (a: Row) => unknown> = {
    claim_campaign_recipients: ({ p_campaign, p_limit, p_channel }) => {
      const token = `claim-${++claims}`;
      return tables.campaign_recipients!
        .filter((r) => r.campaign_id === p_campaign && (!p_channel || (r.channel ?? "email") === p_channel) && (r.status === "pending" || (r.status === "sending" && expired(r))))
        .sort((a, b) => a.id - b.id)
        .slice(0, p_limit)
        .map((r) => ({ ...Object.assign(r, { status: "sending", locked_until: now() + CLAIM_MS, claim_token: token }) }));
    },
    renew_campaign_recipient: ({ p_id, p_token, p_links }) => {
      const r = by("campaign_recipients", [p_id]).find((x) => x.status === "sending" && x.claim_token === p_token);
      if (r) Object.assign(r, { locked_until: now() + CLAIM_MS, links: p_links ?? r.links });
      return Boolean(r);
    },
    finish_campaign_recipients: ({ p_token, p_ids, p_status, p_error }) => {
      const rows = by("campaign_recipients", p_ids).filter((r) => r.claim_token === p_token && ["sending", "skipped"].includes(r.status));
      for (const r of rows) Object.assign(r, { status: p_status, error: p_status === "sent" ? null : p_error, sent_at: p_status === "sent" ? now() : r.sent_at, locked_until: null, claim_token: null });
      return rows.length;
    },
    release_campaign_recipients: ({ p_token, p_ids }) => {
      const rows = by("campaign_recipients", p_ids).filter((r) => r.status === "sending" && r.claim_token === p_token);
      for (const r of rows) Object.assign(r, { status: "pending", locked_until: null, claim_token: null });
      return rows.length;
    },
  };

  function query(table: string) {
    const filters: Array<(r: Row) => boolean> = [];
    let op: { kind: "select" | "update" | "insert" | "upsert"; values?: Row | Row[]; head?: boolean; returning?: boolean } = { kind: "select" };
    let single = false;
    let limit = Infinity;
    const run = () => {
      const rows = (tables[table] ??= []);
      if (op.kind === "insert" || op.kind === "upsert") {
        const added: Row[] = [op.values as Row | Row[]].flat().map((r) => ({ id: table === "campaign_recipients" ? ++ids : `${table}-${++ids}`, ...r }));
        if (table === "campaign_recipients") {
          const clash = added.find((r) => r.channel === "sms" && rows.some((x) => x.campaign_id === r.campaign_id && x.channel === "sms" && keyOf(x.phone) === keyOf(r.phone)));
          if (clash) return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint \"campaign_recipients_text_unique\"" } };
        }
        rows.push(...added);
        const data = added.map((r) => ({ ...r }));
        return { data: op.returning ? (single ? data[0] : data) : null, error: null };
      }
      const matching = rows.filter((r) => filters.every((f) => f(r))).slice(0, limit);
      if (op.kind === "update") {
        for (const r of matching) Object.assign(r, op.values);
        return { data: op.returning ? matching.map((r) => ({ ...r })) : null, error: null };
      }
      if (op.head) return { data: null, error: null, count: matching.length };
      const data = matching.map((r) => ({ ...r }));
      return { data: single ? (data[0] ?? null) : data, error: null };
    };
    const builder: any = {
      select: (_columns?: string, options?: { head?: boolean }) => ((op = op.kind === "select" ? { kind: "select", head: options?.head } : { ...op, returning: true }), builder),
      update: (values: Row) => ((op = { kind: "update", values }), builder),
      insert: (values: Row | Row[]) => ((op = { kind: "insert", values }), builder),
      upsert: (values: Row | Row[]) => ((op = { kind: "upsert", values }), builder),
      eq: (column: string, value: unknown) => (filters.push((r) => valueAt(r, column) === value), builder),
      in: (column: string, values: unknown[]) => (filters.push((r) => values.includes(r[column])), builder),
      lte: (column: string, value: string) => (filters.push((r) => r[column] != null && r[column] <= value), builder),
      is: (column: string, value: null) => (filters.push((r) => (r[column] ?? null) === value), builder),
      order: () => builder,
      limit: (n: number) => ((limit = n), builder),
      maybeSingle: () => ((single = true), builder),
      single: () => ((single = true), builder),
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve().then(run).then(resolve, reject),
    };
    return builder;
  }

  current.db = {
    from: query,
    rpc: async (fn: string, args: Row) => {
      await Promise.resolve();
      if (rpcResults[fn]) return { data: rpcResults[fn], error: null };
      return { data: rpcs[fn]!(args), error: null };
    },
  };
  return current.db as never;
}

/** A texting service that takes a moment and remembers what it was given, and when. */
function texter(answer: (message: { to: string; body: string }, n: number) => SendResult = (_m, n) => ({ sent: true, id: `SM${n}` })) {
  const texts: Text[] = [];
  current.texter = async (message) => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const result = answer(message, texts.length + 1);
    if (result.sent) texts.push({ ...message, at: Date.now() });
    return result;
  };
  return texts;
}

const company = { name: "Tidewater Mowing", email: null, phone: "540-555-0100", address: {}, country: "US", timezone: "America/New_York", settings: { marketing: { enabled: true } } };
const agreed = "2026-09-01T12:00:00Z";

function textTables(people: number, campaign: Row = {}): Record<"companies" | "campaigns" | "clients" | "campaign_recipients" | "sms_stops" | "sms_told" | "messages", Row[]> {
  return {
    companies: [{ id: "co-1", ...company }],
    campaigns: [{ id: "camp-1", company_id: "co-1", status: "sending", subject: "", body: "", channels: ["sms"], sms_body: "Hi {{client.first_name}}, spring mowing spots are open. Grab yours: {{link}}", company, sent_count: 0, failed_count: 0, finished_at: null, ...campaign }],
    clients: Array.from({ length: people }, (_, i) => ({ id: `client-${i + 1}`, phone: `540-555-${String(1000 + i + 1)}`, marketing_opt_out: false, sms_opt_out_at: null, marketing_texts_at: agreed })),
    campaign_recipients: Array.from({ length: people }, (_, i) => ({
      id: i + 1, campaign_id: "camp-1", company_id: "co-1", client_id: `client-${i + 1}`, channel: "sms", email: null, phone: `540-555-${String(1000 + i + 1)}`, name: `Pat Person${i + 1}`,
      link_token: `Tok${String(i + 1).padStart(9, "0")}`, links: [], status: "pending", error: null, sent_at: null, locked_until: null, claim_token: null, message_id: null,
    })),
    sms_stops: [] as Row[],
    sms_told: [] as Row[],
    messages: [] as Row[],
  };
}

beforeEach(() => {
  // 11am in New York.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: new Date("2026-10-19T15:00:00Z") });
  current.smsReady = true;
  current.emailReady = true;
  current.refused = [];
});
afterEach(() => vi.useRealTimers());

async function run(options: { campaignId?: string } = {}) {
  const done = processCampaigns(env, options);
  await vi.runAllTimersAsync();
  return done;
}

describe("sending a campaign's texts", () => {
  it("texts only those who may still be texted when it goes", async () => {
    const tables = textTables(6);
    memoryDb(tables);
    const texts = texter();
    // Since the audience was taken: 2 unsubscribed, 3 texted STOP, 4's agreement was taken off, 5 changed number, 6 had texts turned off.
    Object.assign(tables.clients[1]!, { marketing_opt_out: true });
    tables.sms_stops.push({ company_id: "co-1", phone_key: keyOf("540-555-1003") });
    Object.assign(tables.clients[3]!, { marketing_texts_at: null });
    Object.assign(tables.clients[4]!, { phone: "540-555-9999" });
    Object.assign(tables.clients[5]!, { sms_opt_out_at: "2026-10-18T12:00:00Z" });

    const result = await run();
    expect(texts.map((t) => t.to)).toEqual(["540-555-1001"]);
    expect(result).toMatchObject({ sent: 1, skipped: 5 });
    expect(tables.campaign_recipients.map((r) => [r.status, r.error])).toEqual([
      ["sent", null],
      ["skipped", "Unsubscribed"],
      ["skipped", "Texts are off"],
      ["skipped", "Their agreement to marketing texts was taken off"],
      ["skipped", "Their number changed"],
      ["skipped", "Texts are off"],
    ]);
    expect(tables.campaigns[0]).toMatchObject({ status: "sent", sent_count: 1 });
  });

  it("names the business, says how to stop, and links through the short tracked link", async () => {
    const tables = textTables(1);
    memoryDb(tables);
    const texts = texter();
    await run();
    expect(texts[0]!.body).toBe(`Tidewater Mowing: Hi Pat, spring mowing spots are open. Grab yours: https://ops.example.com/api/public/t/Tok000000001\n\n${STOP_LINE}`);
    // The link goes to their Client Hub, and only there.
    expect(tables.campaign_recipients[0]!.links).toEqual(["https://ops.example.com/hub/client-client-1"]);
    // On their timeline, with the link as no link, where the texting service's report finds it.
    const kept = tables.messages[0]!;
    expect(kept).toMatchObject({ client_id: "client-1", channel: "sms", direction: "out", external_id: "SM1", related_type: "campaign", related_id: "camp-1", recipients: [{ to: "540-555-1001", name: "Pat Person1", id: "SM1" }] });
    expect(kept.body).toContain("Grab yours: [Client Hub link]");
    expect(tables.campaign_recipients[0]!.message_id).toBe(kept.id);
    // Told how to stop, so their next ordinary text doesn't repeat it.
    expect(tables.sms_told).toEqual([expect.objectContaining({ company_id: "co-1", phone_key: "5405551001" })]);
  });

  it("waits through quiet hours in the company's time zone while its emails go", async () => {
    vi.setSystemTime(new Date("2026-10-20T02:30:00Z")); // 10:30pm in New York
    const tables = textTables(2, { channels: ["email", "sms"], subject: "Spring", body: "Spring spots are open, book today." });
    tables.clients.push({ id: "client-9", marketing_opt_out: false });
    tables.campaign_recipients.push({ id: 9, campaign_id: "camp-1", company_id: "co-1", client_id: "client-9", channel: "email", email: "nine@example.com", phone: null, name: "Nine", status: "pending", error: null, sent_at: null, locked_until: null, claim_token: null, track_token: "t-9" });
    Object.assign(tables.companies[0]!, { address: { line1: "1 Main St", city: "Leesburg", region: "VA", postal_code: "20175" } });
    Object.assign(tables.campaigns[0]!.company, { address: { line1: "1 Main St", city: "Leesburg", region: "VA", postal_code: "20175" } });
    memoryDb(tables);
    const texts = texter();

    const night = await run();
    expect(texts).toHaveLength(0);
    expect(night).toMatchObject({ sent: 1, waiting: 1 });
    expect(tables.campaign_recipients.filter((r) => r.channel === "sms").every((r) => r.status === "pending")).toBe(true);
    expect(tables.campaigns[0]!.status).toBe("sending");

    vi.setSystemTime(new Date("2026-10-20T12:00:00Z")); // 8am in New York
    await run();
    expect(texts).toHaveLength(2);
    expect(tables.campaigns[0]!.status).toBe("sent");
  });

  it("goes in batches, about one a second", async () => {
    const tables = textTables(TEXT_BATCH + 5);
    memoryDb(tables);
    const texts = texter();
    const first = await run();
    expect(first.sent).toBe(TEXT_BATCH);
    const gaps = texts.slice(1).map((t, i) => t.at - texts[i]!.at);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(TEXT_SPACING_MS);
    expect(tables.campaigns[0]!.status).toBe("sending");
    const second = await run();
    expect(second.sent).toBe(5);
    expect(new Set(texts.map((t) => t.to)).size).toBe(TEXT_BATCH + 5);
    expect(tables.campaigns[0]).toMatchObject({ status: "sent", sent_count: TEXT_BATCH + 5 });
  });

  it("puts the rest back when the texting service says too many at once", async () => {
    const tables = textTables(4);
    memoryDb(tables);
    let busy = true;
    const texts = texter((message, n) => (message.to === "540-555-1002" && busy ? { sent: false, status: 429, reason: "Too many requests" } : { sent: true, id: `SM${n}` }));
    await run();
    expect(texts.map((t) => t.to)).toEqual(["540-555-1001"]);
    expect(tables.campaign_recipients.slice(1).map((r) => r.status)).toEqual(["pending", "pending", "pending"]);
    expect(tables.campaign_recipients[1]!.text_attempted_at).toBeNull(); // it didn't go, so it may go again
    busy = false;
    await run();
    expect(texts.map((t) => t.to)).toEqual(["540-555-1001", "540-555-1002", "540-555-1003", "540-555-1004"]);
  });

  it("never texts anyone twice when a run stopped before recording how its texts went", async () => {
    const tables = textTables(3);
    // A run whose results weren't saved (the database didn't answer): its texts went, its rows stay claimed.
    memoryDb(tables, { finish_campaign_recipients: [] });
    const texts = texter();
    await run();
    expect(texts.map((t) => t.to)).toEqual(["540-555-1001", "540-555-1002", "540-555-1003"]);
    expect(tables.campaign_recipients.map((r) => r.status)).toEqual(["sending", "sending", "sending"]);
    // One wasn't kept on the timeline either.
    tables.campaign_recipients[2]!.message_id = null;

    // Once the claim runs out, the next run picks them up and records them without texting again.
    vi.setSystemTime(Date.now() + CLAIM_MS + 1000);
    memoryDb(tables);
    await run();
    expect(texts).toHaveLength(3);
    expect(tables.campaign_recipients.map((r) => [r.status, r.error])).toEqual([
      ["sent", null],
      ["sent", null],
      ["failed", "It may have gone, but how it went wasn't recorded, so it isn't texted again."],
    ]);
  });

  it("records a refused text as failed, and tells the stop list about a number that texted STOP", async () => {
    const tables = textTables(2);
    memoryDb(tables);
    texter((message, n) => (message.to === "540-555-1001" ? { sent: false, code: 21610, reason: "Attempt to send to unsubscribed recipient" } : { sent: true, id: `SM${n}` }));
    await run();
    expect(tables.campaign_recipients[0]).toMatchObject({ status: "failed", error: "Attempt to send to unsubscribed recipient" });
    expect(current.refused).toEqual([{ to: "540-555-1001", code: 21610 }]);
    expect(tables.campaigns[0]).toMatchObject({ status: "sent", sent_count: 1, failed_count: 1 });
  });

  it("stops where it is when the office stops it", async () => {
    const tables = textTables(5);
    memoryDb(tables);
    texter((_message, n) => {
      if (n === 2) tables.campaigns[0]!.status = "cancelled";
      return { sent: true, id: `SM${n}` };
    });
    await run();
    expect(tables.campaign_recipients.map((r) => r.status)).toEqual(["sent", "sent", "skipped", "skipped", "skipped"]);
  });

  it("fails each text when texting isn't set up, instead of leaving them waiting", async () => {
    current.smsReady = false;
    const tables = textTables(2);
    memoryDb(tables);
    const texts = texter();
    await run();
    expect(texts).toHaveLength(0);
    expect(tables.campaign_recipients.map((r) => [r.status, r.error])).toEqual([["failed", "Texting isn't set up."], ["failed", "Texting isn't set up."]]);
  });
});

describe("Send for a campaign that texts", () => {
  const draft = { id: "camp-1", company_id: "co-1", kind: "one_off", status: "draft", name: "Spring", subject: "", body: "", audience: {}, scheduled_at: null, channels: ["sms"], sms_body: "Spring spots are open: {{link}}", sms_limit: 500 };
  const people = (n: number) => Array.from({ length: n }, (_, i) => ({ client_id: `client-${i + 1}`, display_name: `Pat Person${i + 1}`, phone: `540-555-${1000 + i + 1}` }));
  function setup(audience: Row[], campaign: Row = {}) {
    const tables = { companies: [{ id: "co-1", ...company }], campaigns: [{ ...draft, ...campaign }], campaign_recipients: [] as Row[] };
    const db = memoryDb(tables, { campaign_text_audience: audience, campaign_audience: [] });
    return { tables, db };
  }

  it("takes a text row for each client the text audience has, with a short link each, once the count is confirmed", async () => {
    const { tables, db } = setup(people(3));
    const result = await startCampaign(env, db, "co-1", "camp-1", undefined, { texts: 3 });
    expect(result).toMatchObject({ status: "sending", recipients: 3, texts: 3, emails: 0 });
    expect(tables.campaign_recipients.map((r) => [r.channel, r.phone, r.email ?? null])).toEqual([["sms", "540-555-1001", null], ["sms", "540-555-1002", null], ["sms", "540-555-1003", null]]);
    expect(tables.campaign_recipients.every((r) => /^[0-9A-Za-z]{12}$/.test(r.link_token))).toBe(true);
    expect(new Set(tables.campaign_recipients.map((r) => r.link_token)).size).toBe(3);
    expect(tables.campaigns[0]).toMatchObject({ status: "sending", recipients_count: 3 });
  });

  it("is refused when the audience changed since the office saw the count", async () => {
    const { tables, db } = setup(people(4));
    await expect(startCampaign(env, db, "co-1", "camp-1", undefined, { texts: 3 })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("would now text 4 clients") });
    await expect(startCampaign(env, db, "co-1", "camp-1")).rejects.toMatchObject({ status: 409 });
    expect(tables.campaign_recipients).toHaveLength(0);
    expect(tables.campaigns[0]!.status).toBe("draft");
  });

  it("is refused over the campaign's limit", async () => {
    const { tables, db } = setup(people(3), { sms_limit: 2 });
    await expect(startCampaign(env, db, "co-1", "camp-1", undefined, { texts: 3 })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("over this campaign's limit of 2") });
    expect(tables.campaign_recipients).toHaveLength(0);
  });

  it("can't be sent by an AI assistant", async () => {
    const { db } = setup(people(1));
    await expect(startCampaign(env, db, "co-1", "camp-1", undefined, { assistant: true, texts: 1 })).rejects.toMatchObject({ status: 403 });
  });

  it("needs texting set up, and someone who can be texted", async () => {
    current.smsReady = false;
    await expect(startCampaign(env, setup(people(1)).db, "co-1", "camp-1", undefined, { texts: 1 })).rejects.toMatchObject({ status: 501 });
    current.smsReady = true;
    await expect(startCampaign(env, setup([]).db, "co-1", "camp-1", undefined, { texts: 0 })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("agreed in writing") });
  });

  it("isn't sent twice when Send is pressed twice", async () => {
    const { db } = setup(people(2));
    const [a, b] = await Promise.allSettled([startCampaign(env, db, "co-1", "camp-1", undefined, { texts: 2 }), startCampaign(env, db, "co-1", "camp-1", undefined, { texts: 2 })]);
    expect([a.status, b.status].sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("says when texts wait for 8am", async () => {
    vi.setSystemTime(new Date("2026-10-20T02:30:00Z")); // 10:30pm in New York
    const { db } = setup(people(1));
    const result = await startCampaign(env, db, "co-1", "camp-1", undefined, { texts: 1 });
    expect(result.texts_wait_until).toBe("2026-10-20T12:00:00.000Z");
  });

  it("won't send a text with a merge field texts don't fill in", async () => {
    const { db } = setup(people(1), { sms_body: "Hi {{client.email}}, spots are open" });
    await expect(startCampaign(env, db, "co-1", "camp-1", undefined, { texts: 1 })).rejects.toMatchObject({ status: 400, message: "The text has a merge field texts don't fill in." });
  });
});
