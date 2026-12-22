/**
 * The assistant's marketing tools (assistant-tools/marketing.ts), against a stand-in Data API: a
 * client isn't asked for a review again without the person saying so, a list says how many there are
 * in all, and figures that couldn't be read are an error rather than nothing.
 */
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reviews = vi.hoisted(() => ({ asked: [] as Array<Record<string, unknown>> }));
vi.mock("../src/services/reviews", async (original) => ({
  ...(await original<typeof import("../src/services/reviews")>()),
  sendReviewRequest: async (_env: unknown, _admin: unknown, args: Record<string, unknown>) => {
    reviews.asked.push(args);
    return { sent: true, link: "", detail: "Sent", id: "rr-1" };
  },
}));
const { marketingTools } = await import("../src/assistant-tools/marketing");
const { sendReviewRequest } = await vi.importActual<typeof import("../src/services/reviews")>("../src/services/reviews");
const { adminClient } = await import("../src/lib/supabase");
type ToolContext = import("../src/assistant-tools/tool").ToolContext;

const CO = "00000000-0000-4000-8000-0000000000a1";
const CLIENT = "00000000-0000-4000-8000-0000000000d1";
const CAMPAIGN = "00000000-0000-4000-8000-0000000000e1";

let answers: Record<string, () => Response>;
let asked: Array<{ path: string; query: URLSearchParams }>;
/** A page of rows out of `total`, as PostgREST answers a counted read. */
const paged = (rows: unknown[], from: number, total: number) => () => Response.json(rows, { status: 206, headers: { "content-range": `${rows.length ? `${from}-${from + rows.length - 1}` : "*"}/${total}` } });
const broken = () => Response.json({ code: "57014", message: "canceling statement due to statement timeout" }, { status: 500 });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T15:00:00Z"));
  reviews.asked.length = 0;
  asked = [];
  answers = {
    companies: () => Response.json({ settings: {} }),
    clients: () => Response.json({ id: CLIENT, display_name: "Ana Reyes", email: "ana@example.com" }),
    "rpc/last_review_ask": () => Response.json("2026-11-20T03:00:00Z"),
    "rpc/marketing_summary": () => Response.json({ sent: 4 }),
    "rpc/review_stats": () => Response.json({ asked: 2 }),
    "rpc/campaign_results": () => Response.json([]),
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const path = url.pathname.replace("/rest/v1/", "");
    asked.push({ path, query: url.searchParams });
    return answers[path]?.() ?? Response.json([]);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const ctx = (over: Partial<ToolContext> = {}) =>
  ({
    db: createClient("http://127.0.0.1:8080", "sb_publishable_test"),
    env: { SUPABASE_URL: "http://127.0.0.1:8080", SUPABASE_SECRET_KEY: "sb_secret_test", APP_URL: "https://ops.example.com" },
    companyId: CO, userId: "user-1", role: "office", permissions: ["marketing"], timezone: "America/New_York", ...over,
  }) as unknown as ToolContext;
const query = (path: string) => asked.find((a) => a.path === path)!.query;

describe("request_review", () => {
  const tool = marketingTools.request_review;
  const args = (over: object = {}) => tool.input.parse({ client_id: CLIENT, ...over });

  it("makes no card for a client asked in the last 6 months, and says when they were", async () => {
    // 10 PM on November 19 in New York.
    await expect(tool.pin!(ctx(), args())).rejects.toThrow("Ana Reyes was already asked for a review on Nov 19, 2026. Ask them again only if the person wants that (ask_again).");
    answers["rpc/last_review_ask"] = () => Response.json("2026-05-01T15:00:00Z");
    expect(await tool.pin!(ctx(), args())).toEqual({});
    answers["rpc/last_review_ask"] = () => Response.json(null);
    expect(await tool.pin!(ctx(), args())).toEqual({});
  });

  it("has the ask itself hold to the 6 months, for an assistant from outside", async () => {
    await tool.run(ctx(), args());
    expect(reviews.asked[0]).toMatchObject({ automatic: false, skipIfRecentDays: 182 });
  });

  it("is refused by the ask itself with the reason, not counted as sent, and by the database when two ask at once", async () => {
    answers.companies = () => Response.json({ name: "Ridge Paving", timezone: "America/New_York", settings: { marketing: { enabled: true }, review_url: "https://g.page/r/ridge/review" } });
    const ask = () => sendReviewRequest(ctx().env, adminClient(ctx().env), { companyId: CO, client: { id: CLIENT, display_name: "Ana Reyes" } as never, channel: "link", baseUrl: "https://ops.example.com", automatic: false, skipIfRecentDays: 182, createdBy: "user-1" });
    await expect(ask()).rejects.toThrow("Ana Reyes was already asked for a review on Nov 19, 2026.");
    expect(asked.some((a) => a.path === "rpc/begin_review_request")).toBe(false);
    answers["rpc/last_review_ask"] = () => Response.json(null);
    answers["rpc/begin_review_request"] = () => Response.json(null);
    await expect(ask()).rejects.toThrow("Ana Reyes was asked for a review just now.");
  });

  it("goes ahead when the person wants them asked again, and for a link to share", async () => {
    for (const over of [{ ask_again: true }, { channel: "link" }]) {
      expect(await tool.pin!(ctx(), args(over))).toEqual({});
      await tool.run(ctx(), args(over));
    }
    expect(reviews.asked.map((a) => a.skipIfRecentDays)).toEqual([undefined, undefined]);
    expect(asked.some((a) => a.path === "rpc/last_review_ask")).toBe(false);
  });

  it("doesn't look up when someone was asked, with the server's key, for a role that can't ask", async () => {
    await expect(tool.pin!(ctx({ role: "crew_lead" }), args())).rejects.toThrow("Your role in Crewtavo doesn't allow that.");
    expect(asked).toEqual([]);
  });
});

describe("marketing figures", () => {
  it("are an error when they can't be read, not missing", async () => {
    const { marketing_summary: summary, list_campaigns: campaigns } = marketingTools;
    expect(await summary.run(ctx(), summary.input.parse({}))).toMatchObject({ summary: { sent: 4 }, reviews: { asked: 2 } });
    answers["rpc/review_stats"] = broken;
    await expect(summary.run(ctx(), summary.input.parse({}))).rejects.toThrow();
    answers["rpc/campaign_results"] = broken;
    await expect(campaigns.run(ctx(), campaigns.input.parse({}))).rejects.toThrow();
  });

  it("say which campaigns are texts, and give one text campaign's words", async () => {
    const tool = marketingTools.list_campaigns;
    await tool.run(ctx(), tool.input.parse({}));
    expect(query("campaigns").get("select")).toMatch(/\bchannels\b/);
    asked = [];
    answers.campaigns = () => Response.json({ id: CAMPAIGN, channels: ["sms"], sms_body: "Spring cleanup?" });
    expect(await tool.run(ctx(), tool.input.parse({ campaign_id: CAMPAIGN }))).toMatchObject({ campaign: { sms_body: "Spring cleanup?" } });
    expect(query("campaigns").get("select")).toMatch(/\bsms_body\b/);
  });
});

describe("a long list", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `row-${i}` }));

  it("of reviews says how many there are in all and where the next page starts, and can be one client's", async () => {
    const tool = marketingTools.list_reviews;
    answers.reviews = paged(rows(25), 0, 31);
    expect(await tool.run(ctx(), tool.input.parse({ unanswered: true }))).toMatchObject({ total: 31, next_offset: 25, reviews: rows(25) });
    answers.reviews = paged(rows(6), 25, 31);
    asked = [];
    expect(await tool.run(ctx(), tool.input.parse({ offset: 25, client_id: CLIENT }))).toMatchObject({ total: 31, next_offset: null });
    const page = query("reviews");
    expect([page.get("offset"), page.get("limit"), page.get("client_id"), page.get("order")]).toEqual(["25", "25", `eq.${CLIENT}`, "posted_at.desc,id.asc"]);
  });

  it("of social posts too", async () => {
    const tool = marketingTools.list_social_posts;
    answers.social_posts = paged(rows(25), 25, 60);
    expect(await tool.run(ctx(), tool.input.parse({ list: "past", offset: 25 }))).toMatchObject({ total: 60, next_offset: 50, posts: rows(25) });
    expect([query("social_posts").get("offset"), query("social_posts").get("limit")]).toEqual(["25", "25"]);
  });
});
