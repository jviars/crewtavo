/**
 * Text yourself a campaign's text (POST /campaigns/:id/test-text): it goes to your own mobile
 * number unless you give one, reads as the clients' will (the business's name first, the STOP line
 * last, [Test] in front), and isn't sent while texting isn't set up or the text has a merge field
 * texts don't fill in. PostgREST is a stand-in answering over fetch, and sending is mocked.
 */
import { STOP_LINE } from "@crewtavo/core/marketing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";

const ready = vi.hoisted(() => ({ sms: true }));
vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  smsReady: vi.fn(async () => ready.sms),
  sendSms: vi.fn(async () => ({ sent: true, id: "sms-1" })),
}));

const notify = await import("../src/lib/notify");
const { app } = await import("../src/app");
const sendSms = vi.mocked(notify.sendSms);

const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  APP_URL: "https://ops.example.com",
};
const CO = "00000000-0000-4000-8000-0000000000c1";
const USER = "00000000-0000-4000-8000-0000000000e1";
const CAMPAIGN = "00000000-0000-4000-8000-0000000000f1";
type Row = Record<string, any>;

/** The rate limiter's calls (rate_limit_hit), and what it answers: true while within the limit. */
const limiter = { calls: [] as Row[], within: true };

function serve(tables: Record<string, Row[]>) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/rest\/v1\//, "");
    if (path === "/auth/v1/user") return Response.json({ id: USER, aud: "authenticated", role: "authenticated" });
    if (path === "rpc/rate_limit_hit") {
      limiter.calls.push(JSON.parse(String(init?.body)));
      return Response.json(limiter.within);
    }
    if (path.startsWith("rpc/")) return Response.json(true);
    if ((init?.method ?? "GET").toUpperCase() !== "GET") return Response.json([]);
    let rows = tables[path] ?? [];
    for (const [column, filter] of url.searchParams) {
      if (!rows.some((r) => column in r)) continue;
      if (filter.startsWith("eq.")) rows = rows.filter((r) => String(r[column]) === filter.slice(3));
    }
    return Response.json(rows);
  });
}

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: USER, role: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600 })}.c2ln`;
const call = (body: unknown = {}) =>
  app.request(`/api/campaigns/${CAMPAIGN}/test-text`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "X-Company-Id": CO, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, env);

const draft = { id: CAMPAIGN, company_id: CO, kind: "one_off", status: "draft", name: "Spring", subject: "", body: "", audience: {}, scheduled_at: null, channels: ["sms"], sms_body: "Hi {{client.first_name}}, spring spots are open: {{link}}", sms_limit: 500 };
const world = (over: { campaign?: Row; phone?: string | null; stops?: Row[]; clients?: Row[] } = {}) => ({
  memberships: [{ role: "office", role_id: null, subcontractor_id: null }],
  companies: [{ id: CO, name: "Tidewater Mowing", phone: "540-555-0100", timezone: "America/New_York", settings: { marketing: { enabled: true } } }],
  campaigns: [{ ...draft, ...over.campaign }],
  profiles: [{ user_id: USER, full_name: "Mia Office", phone: over.phone === undefined ? "540-555-0142" : over.phone }],
  sms_stops: over.stops ?? [],
  clients: over.clients ?? [],
});

beforeEach(() => {
  ready.sms = true;
  limiter.calls = [];
  limiter.within = true;
  sendSms.mockClear().mockImplementation(async () => ({ sent: true, id: "sms-1" }));
});
afterEach(() => vi.unstubAllGlobals());

describe("a test text", () => {
  it("goes to your own mobile number, as the clients would read it, with its link going to Crewtavo", async () => {
    serve(world());
    const res = await call();
    expect([res.status, await res.json()]).toEqual([200, { sent: true, to: "540-555-0142" }]);
    expect(sendSms).toHaveBeenCalledTimes(1);
    const [, message, watched] = sendSms.mock.calls[0]!;
    expect(message).toEqual({ to: "540-555-0142", body: `[Test] Tidewater Mowing: Hi Mia, spring spots are open: https://ops.example.com\n\n${STOP_LINE}`, company: CO });
    // Someone is watching this one: it isn't counted toward the owners' "texts stopped going out" notice.
    expect(watched).toBeUndefined();
  });

  it("goes to another number when given one", async () => {
    serve(world({ phone: null }));
    expect(await (await call({ to: "(540) 555-0199" })).json()).toEqual({ sent: true, to: "(540) 555-0199" });
  });

  it("asks for a number when you have none", async () => {
    serve(world({ phone: null }));
    const res = await call();
    expect([res.status, await res.json()]).toEqual([400, { error: "Add your mobile number to text the test to." }]);
    expect(sendSms).not.toHaveBeenCalled();
  });

  it("isn't sent while texting isn't set up, or with a merge field texts don't fill in", async () => {
    ready.sms = false;
    serve(world());
    expect((await call()).status).toBe(501);
    ready.sms = true;
    serve(world({ campaign: { sms_body: "Hi {{client.email}}, spots are open" } }));
    expect(await (await call()).json()).toEqual({ error: "The text has a merge field texts don't fill in." });
    expect(sendSms).not.toHaveBeenCalled();
  });

  it("isn't sent to a number that asked not to be texted, whoever types it in", async () => {
    // The number texted STOP to this business.
    serve(world({ stops: [{ company_id: CO, phone_key: "5405550199" }] }));
    const stopped = await call({ to: "(540) 555-0199" });
    expect([stopped.status, await stopped.json()]).toEqual([400, { error: "(540) 555-0199 asked not to be texted, so Crewtavo can't text it." }]);
    // It's the phone of a client whose texts are off.
    serve(world({ clients: [{ id: "c1", company_id: CO, phone: "540.555.0188", sms_opt_out_at: "2026-12-01T15:00:00Z" }, { id: "c2", company_id: CO, phone: "540-555-0177", sms_opt_out_at: null }] }));
    expect((await call({ to: "+1 540 555 0188" })).status).toBe(400);
    expect(sendSms).not.toHaveBeenCalled();
    // A refused test isn't counted against the hour's tests, and another client's number still goes.
    expect(limiter.calls).toHaveLength(0);
    expect((await call({ to: "540-555-0177" })).status).toBe(200);
    expect(sendSms).toHaveBeenCalledTimes(1);
  });

  it("is held to 20 an hour for a company, and isn't sent when it can't be counted", async () => {
    serve(world());
    expect((await call()).status).toBe(200);
    expect(limiter.calls).toEqual([{ p_key: `test-text:${CO}`, p_max: 20, p_window_seconds: 3600 }]);
    sendSms.mockClear();
    limiter.within = false;
    const res = await call({ to: "(540) 555-0199" });
    expect([res.status, await res.json()]).toEqual([429, { error: "That's 20 test texts in an hour, which is the most Crewtavo sends. Try again in a little while." }]);
    expect(sendSms).not.toHaveBeenCalled();
  });

  it("says why when the texting service refuses it", async () => {
    sendSms.mockImplementation(async () => ({ sent: false, reason: "The 'To' number is not a valid phone number." }));
    serve(world());
    const res = await call();
    expect([res.status, await res.json()]).toEqual([502, { error: "The 'To' number is not a valid phone number." }]);
  });
});
