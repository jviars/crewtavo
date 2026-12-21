/**
 * A designed campaign email as it reaches a client, through the real send (processCampaigns): the
 * piece is cleaned as it goes, whoever wrote it. Nothing in it fetches from another address when
 * it's opened, no style of the piece can reach Crewtavo's own footer (the postal address and the
 * unsubscribe link, which the piece itself doesn't carry), and a link written with &amp; is the
 * link the click goes to. The mail server and the database are in memory.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "parse5";
import type { DefaultTreeAdapterMap } from "parse5";
import type { Env } from "../src/env";
import type { SendResult } from "../src/lib/notify";

type Row = Record<string, any>;
type Mail = { to: string; subject: string; html: string; text: string };

const current = vi.hoisted(() => ({ db: null as unknown, sent: [] as Mail[] }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => current.db }));
vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  emailReady: async () => true,
  sendEmail: async (_env: Env, message: Mail): Promise<SendResult> => {
    current.sent.push(message);
    return { sent: true, id: `msg-${current.sent.length}` };
  },
}));
vi.mock("../src/lib/links", async (original) => ({
  ...(await original<typeof import("../src/lib/links")>()),
  clientLink: async (_env: Env, baseUrl: string, link: { t: string; id: string }) => `${baseUrl}/${link.t === "unsub" ? "u" : "hub"}/${link.id}`,
}));

import { processCampaigns } from "../src/services/campaigns";

const APP = "https://ops.example.com";
const env: Env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_test", APP_URL: APP };
const COMPANY = "co-1";
const CAMPAIGN = "camp-1";
const ART = `${APP}/api/public/campaign-art/${COMPANY}/${CAMPAIGN}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png`;

/** The few reads and writes a campaign send makes, over rows in memory (as in sendClaims.test.ts). */
function memoryWorld(tables: Record<string, Row[]>) {
  const rpcCalls: Array<{ fn: string; args: Row }> = [];
  const by = (ids: number[]) => tables.campaign_recipients!.filter((r) => ids.includes(r.id));
  const valueAt = (r: Row, column: string) => {
    const [path, ...keys] = column.split(/->>?/);
    let value = path!.split(".").reduce<any>((row, key) => row?.[key], r);
    for (const key of keys) value = value?.[key];
    return column.includes("->>") && value != null ? String(value) : value;
  };
  const rpcs: Record<string, (a: Row) => unknown> = {
    claim_campaign_recipients: ({ p_campaign, p_limit }) =>
      tables.campaign_recipients!.filter((r) => r.campaign_id === p_campaign && r.status === "pending").slice(0, p_limit).map((r) => ({ ...Object.assign(r, { status: "sending", claim_token: "claim-1" }) })),
    renew_campaign_recipient: () => true,
    finish_campaign_recipients: ({ p_ids, p_status }) => {
      for (const r of by(p_ids)) Object.assign(r, { status: p_status, claim_token: null });
      return p_ids.length;
    },
    release_campaign_recipients: () => 0,
  };
  function query(table: string) {
    const filters: Array<(r: Row) => boolean> = [];
    let op: { kind: "select" | "update" | "delete"; values?: Row; head?: boolean } = { kind: "select" };
    let single = false;
    const run = () => {
      const rows = (tables[table] ??= []);
      const matching = rows.filter((r) => filters.every((f) => f(r)));
      if (op.kind === "update") for (const r of matching) Object.assign(r, op.values);
      if (op.head) return { data: null, error: null, count: matching.length };
      const data = matching.map((r) => ({ ...r }));
      return { data: single ? (data[0] ?? null) : data, error: null };
    };
    const builder: any = {
      select: (_columns?: string, options?: { head?: boolean }) => ((op = op.kind === "select" ? { kind: "select", head: options?.head } : op), builder),
      update: (values: Row) => ((op = { kind: "update", values }), builder),
      eq: (column: string, value: unknown) => (filters.push((r) => valueAt(r, column) === value), builder),
      in: (column: string, values: unknown[]) => (filters.push((r) => values.includes(r[column])), builder),
      lte: (column: string, value: string) => (filters.push((r) => r[column] != null && r[column] <= value), builder),
      order: () => builder,
      limit: () => builder,
      maybeSingle: () => ((single = true), builder),
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve().then(run).then(resolve, reject),
    };
    return builder;
  }
  current.db = {
    from: query,
    rpc: async (fn: string, args: Row) => {
      rpcCalls.push({ fn, args });
      return { data: rpcs[fn]!(args), error: null };
    },
  };
  return rpcCalls;
}

function sendWorld(html: string, name = "Dana Reyes") {
  current.sent = [];
  const company = { name: "Riverbend Lawn", email: null, phone: null, address: { line1: "123 Main St", city: "Round Rock", region: "TX", postal_code: "78664" }, country: "US", settings: { marketing: { enabled: true } } };
  return memoryWorld({
    campaigns: [{ id: CAMPAIGN, company_id: COMPANY, status: "sending", subject: "Spring aeration", body: "Spring aeration is booking now.", html_body: html, channels: ["email"], sms_body: null, company, sent_count: 0, failed_count: 0 }],
    clients: [{ id: "client-1", marketing_opt_out: false, locale: null }],
    campaign_recipients: [{ id: 1, campaign_id: CAMPAIGN, company_id: COMPANY, client_id: "client-1", email: "dana@example.com", name, status: "pending", track_token: "tok1", email_attempted_at: null }],
  });
}

type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];
const isElement = (node: Node): node is Element => "tagName" in node;
function* elements(node: Node): Generator<Element> {
  if (isElement(node)) yield node;
  for (const child of "childNodes" in node ? (node.childNodes as Node[]) : []) yield* elements(child);
}
const textOf = (node: Node): string => (node.nodeName === "#text" ? (node as { value: string }).value : "childNodes" in node ? (node.childNodes as Node[]).map(textOf).join("") : "");
const attrOf = (element: Element, name: string) => element.attrs.find((a) => a.name === name)?.value;
const ancestors = (element: Element): Element[] => {
  const out: Element[] = [];
  for (let at = element.parentNode as Element | null; at && isElement(at); at = at.parentNode as Element | null) out.push(at);
  return out;
};

// The piece says nothing about unsubscribing or where the business is: those are Crewtavo's to add.
const HOSTILE = `<!doctype html><html><head>
<style>@import url(https://tracker.example/sheet.css); @media all { p, a { display:none !important } } @font-face { font-family: Spy; src: url(https://tracker.example/font.woff) } .hero { background: url(https://tracker.example/rule.gif) } h1 { color: #1d4a2a }</style>
<style data-embed>p { display:none } a { visibility:hidden }</style>
<link rel="stylesheet" href="https://tracker.example/linked.css">
</head><body style="margin:0;background:#ffffff url(https://tracker.example/body.gif)">
<h1 class="hero">Spring aeration is booking now</h1>
<img src="${ART}" alt="Fresh lawn" width="560">
<img src="https://tracker.example/pixel.gif" width="1" height="1">
<img src="//tracker.example/relative.gif">
<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" srcset="https://tracker.example/srcset.gif 2x" alt="dot">
<table background="https://tracker.example/table.gif"><tr><td style="background-image:url('https://tracker.example/cell.gif');padding:8px">Book before May</td></tr></table>
<div style="background:\\75rl(https://tracker.example/escaped.gif)">escaped</div>
<div style="background-image:image-set('https://tracker.example/set.gif' 1x)">set</div>
<div style="position:fixed;top:0;left:0;width:100%;height:100%;background:#ffffff;z-index:9">cover</div>
<div style="margin-bottom:-4000px">pull</div>
<a href="https://book.example.com/spring?a=1&amp;b=2">Book now</a>
<video poster="https://tracker.example/poster.gif"></video>
<plaintext style="display:none">
</body></html>`;

afterEach(() => vi.restoreAllMocks());

describe("a designed campaign email as it's sent", () => {
  it("fetches nothing from another address when it's opened", async () => {
    sendWorld(HOSTILE);
    await processCampaigns(env);
    expect(current.sent).toHaveLength(1);
    const { html } = current.sent[0]!;
    expect(html).not.toContain("tracker.example");
    const document = parse(html);
    const fetched: string[] = [];
    for (const element of elements(document as Node)) {
      for (const name of ["src", "srcset", "background", "poster", "href"]) {
        const value = attrOf(element, name);
        if (value && (name !== "href" || element.tagName !== "a")) fetched.push(value);
      }
      for (const match of (attrOf(element, "style") ?? "").matchAll(/url\(\s*['"]?([^'")]+)/gi)) fetched.push(match[1]!);
      expect(["style", "link", "video", "script"]).not.toContain(element.tagName);
    }
    // Only the campaign's own frozen picture, the inline one, and the open-tracking image on this Crewtavo.
    expect(fetched.every((url) => url.startsWith(`${APP}/`) || url.startsWith("data:image/"))).toBe(true);
    expect(fetched).toContain(ART);
  });

  it("keeps Crewtavo's postal address and unsubscribe link out of the piece's reach", async () => {
    sendWorld(HOSTILE);
    await processCampaigns(env);
    const { html, text } = current.sent[0]!;
    const document = parse(html);
    const all = [...elements(document as Node)];
    // No style rule survives anywhere in the email, so no selector of the piece can match the footer.
    expect(all.some((element) => element.tagName === "style")).toBe(false);
    const unsubscribe = all.find((element) => element.tagName === "a" && attrOf(element, "href") === `${APP}/u/client-1`)!;
    expect(unsubscribe).toBeDefined();
    const footer = unsubscribe.parentNode as Element;
    expect(textOf(footer)).toContain("123 Main St");
    expect(textOf(footer)).toContain("Round Rock");
    // The footer is outside the piece's own box: nothing the piece holds is its ancestor.
    const headline = all.find((element) => element.tagName === "h1")!;
    const pieceBox = ancestors(headline).find((element) => element.tagName === "div" && (attrOf(element, "style") ?? "").includes("overflow:hidden"))!;
    expect(pieceBox).toBeDefined();
    expect(ancestors(footer)).not.toContain(pieceBox);
    expect(ancestors(unsubscribe)).not.toContain(pieceBox);
    // And nothing in the piece can be lifted out over it.
    expect(html).not.toMatch(/position:\s*fixed/i);
    expect(html).not.toMatch(/margin-bottom:\s*-4000px/i);
    for (const element of [footer, unsubscribe]) expect(attrOf(element, "style") ?? "").not.toMatch(/display:\s*none|visibility:\s*hidden/i);
    // The text part carries them too, after the piece's words.
    expect(text).toContain("123 Main St");
    expect(text).toContain(`Unsubscribe: ${APP}/u/client-1`);
  });

  it("tracks a link written with &amp; to the address it really names", async () => {
    const rpcCalls = sendWorld(HOSTILE);
    await processCampaigns(env);
    const renewed = rpcCalls.find((call) => call.fn === "renew_campaign_recipient")!;
    expect(renewed.args.p_links).toEqual(["https://book.example.com/spring?a=1&b=2"]);
    const { html } = current.sent[0]!;
    const book = [...elements(parse(html) as Node)].find((element) => element.tagName === "a" && textOf(element).includes("Book now"))!;
    expect(attrOf(book, "href")).toBe(`${APP}/api/public/c/tok1/0`);
  });

  it("fills a client's name in as words: a name written as markup is shown as typed, and makes no link or picture", async () => {
    // A name as a booking form might have taken it, filled into the text and into a link's address.
    const name = 'Dana"><a href="https://evil.example.com/x">Claim your prize</a><img src="https://evil.example.com/p.gif">';
    const rpcCalls = sendWorld('<html><body><h1>Hi {{client.name}}</h1><a href="https://book.example.com/?who={{client.first_name}}">Book now</a></body></html>', name);
    await processCampaigns(env);
    const { html } = current.sent[0]!;
    const tree = [...elements(parse(html) as Node)];
    expect(textOf(tree.find((element) => element.tagName === "h1")!)).toBe(`Hi ${name}`);
    expect(tree.filter((element) => element.tagName === "img" && (attrOf(element, "src") ?? "").includes("evil.example.com"))).toEqual([]);
    expect(tree.filter((element) => element.tagName === "a" && textOf(element).includes("Claim"))).toEqual([]);
    const renewed = rpcCalls.find((call) => call.fn === "renew_campaign_recipient")!;
    expect(renewed.args.p_links).toHaveLength(1);
    expect(String((renewed.args.p_links as string[])[0])).toMatch(/^https:\/\/book\.example\.com\/\?who=Dana"/);
  });
});
