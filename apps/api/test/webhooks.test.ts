/**
 * Webhooks (services/webhooks.ts) and Settings → API and webhooks (routes/apiSettings.ts): each
 * delivery signed so the Node example in docs/webhooks.md accepts it, its record kept so every try
 * sends the same, a failure's code and the start of its answer logged, redirects not followed, a
 * production build sending only to https addresses on the internet unless a private host is
 * allowed, and the owner's routes: keys and secrets shown once and stored hashed or sealed, behind
 * the person's password, a test event and Resend sent at once. A small receiving server stands in
 * for Zapier; the database is a stand-in (fixtures/apiDb.ts). Retry timing, turning an endpoint off
 * and who's told are the database's (supabase/tests/api_keys_webhooks_test.sql).
 */
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { parseWebhookSignature, WEBHOOK_SIGNATURE_HEADER } from "@crewtavo/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";
import { deliverWebhooks, logText, newWebhookSecret, openSecret, postWebhook, sealSecret, signWebhook, WEBHOOK_KEPT_CHARS, WEBHOOK_RUN_MS, webhookUrlProblem } from "../src/services/webhooks";
import { apiDb, type ApiDb } from "./fixtures/apiDb";

type Row = Record<string, any>;

const current = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<typeof import("../src/lib/supabase")>()),
  adminClient: () => current.db,
  userClient: () => current.db,
}));

// A development build, as `npm run dev:api` starts one: the receiver below is on this machine.
const env = {
  NODE_ENV: "development",
  SUPABASE_URL: "http://127.0.0.1:8080",
  SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  JWT_SECRET: "x".repeat(64),
} as unknown as Env;
const production = { ...env, NODE_ENV: "production" } as Env;
/** A server started with NODE_ENV left out, or set to something of its own. */
const unnamed = [{ ...env, NODE_ENV: undefined } as Env, { ...env, NODE_ENV: "staging" } as Env];

const CO = "0d000000-0000-4000-8000-000000000001";
const OWNER = "00000000-0000-4000-8000-0000000000aa";
const OFFICE = "00000000-0000-4000-8000-0000000000cc";
const PASSWORD = "correct horse battery";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// ---------------------------------------------------------------------------------------------
// A receiver: answers by path, and remembers what came.
// ---------------------------------------------------------------------------------------------

const received: Array<{ path: string; headers: IncomingHttpHeaders; body: string }> = [];
let server: Server;
let base: string;
beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push({ path: req.url ?? "", headers: req.headers, body });
      if (req.url === "/ok") return void res.writeHead(200, { "Content-Type": "application/json" }).end('{"status":"success"}');
      if (req.url === "/moved") return void res.writeHead(302, { Location: "https://hooks.example.com/new" }).end();
      if (req.url === "/gone") return void res.writeHead(410).end("Gone");
      // An answer Postgres won't keep as it is: a NUL character, and an emoji the log's length cuts in two.
      if (req.url === "/odd") return void res.writeHead(200, { "Content-Type": "text/plain" }).end(`a\0b${"x".repeat(WEBHOOK_KEPT_CHARS - 4)}😀 and more`);
      res.writeHead(500, { "Content-Type": "text/plain" }).end(`Something broke. ${"x".repeat(5000)}`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => void (received.length = 0));

// ---------------------------------------------------------------------------------------------
// The signature
// ---------------------------------------------------------------------------------------------

/** verifyCrewtavoSignature from docs/webhooks.md's Node example, run as a reader would copy it. */
function docsVerifier(): (rawBody: string, header: string, secret: string, toleranceSeconds?: number) => boolean {
  const docs = readFileSync(fileURLToPath(new URL("../../../docs/webhooks.md", import.meta.url)), "utf8");
  const block = [...docs.matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1]!).find((code) => code.includes("function verifyCrewtavoSignature"));
  if (!block) throw new Error("docs/webhooks.md has no verifyCrewtavoSignature example");
  return new Function("require", `${block}\nreturn verifyCrewtavoSignature;`)(createRequire(import.meta.url));
}

describe("signatures", () => {
  it("are HMAC-SHA256 of the timestamp and the body, with the endpoint's secret", async () => {
    const secret = newWebhookSecret();
    expect(secret).toMatch(/^whsec_[0-9a-f]{64}$/);
    const body = '{"id":"evt","type":"client.created"}';
    const header = await signWebhook(secret, 1765000000, body);
    expect(header).toBe(`t=1765000000,v1=${createHmac("sha256", secret).update(`1765000000.${body}`).digest("hex")}`);
    expect(parseWebhookSignature(header)).toEqual({ timestamp: 1765000000, signatures: [header.slice(header.indexOf("v1=") + 3)] });
    expect(parseWebhookSignature("t=abc,v1=xyz")).toBeNull();
  });

  it("pass the docs' Node example, which turns down a changed body, another secret or an old delivery", async () => {
    const verify = docsVerifier();
    const secret = newWebhookSecret();
    const body = '{"id":"evt","type":"invoice.paid"}';
    const now = Math.floor(Date.now() / 1000);
    expect(verify(body, await signWebhook(secret, now, body), secret)).toBe(true);
    expect(verify(body.replace("paid", "sent"), await signWebhook(secret, now, body), secret)).toBe(false);
    expect(verify(body, await signWebhook(newWebhookSecret(), now, body), secret)).toBe(false);
    expect(verify(body, await signWebhook(secret, now - 600, body), secret)).toBe(false);
    expect(verify(body, "", secret)).toBe(false);
  });

  it("are kept sealed, never as they are", async () => {
    const secret = newWebhookSecret();
    const sealed = await sealSecret(env, secret);
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain(secret.slice(6));
    expect(await openSecret(env, sealed)).toBe(secret);
  });
});

// ---------------------------------------------------------------------------------------------
// Where webhooks may go
// ---------------------------------------------------------------------------------------------

describe("addresses", () => {
  it("in a production build are https on the internet", () => {
    expect(webhookUrlProblem(production, "https://hooks.zapier.com/hooks/catch/123/abc/")).toBeNull();
    expect(webhookUrlProblem(production, "http://hooks.zapier.com/hooks/catch/123/abc/")).toMatch(/https/);
    for (const inside of ["https://127.0.0.1/hook", "https://localhost/hook", "https://10.0.0.5/hook", "https://169.254.169.254/latest", "https://n8n.internal/webhook/1", "https://[::1]/hook"]) {
      expect(webhookUrlProblem(production, inside), inside).toMatch(/private network/);
    }
    expect(webhookUrlProblem(production, "https://user:pw@hooks.example.com/x")).toMatch(/name and password/);
    expect(webhookUrlProblem(production, "hooks.zapier.com")).toMatch(/isn't a web address/);
    expect(webhookUrlProblem(production, "ftp://hooks.example.com/x")).toMatch(/https/);
  });

  it("may be a private host whoever runs Crewtavo allows, as n8n beside it", () => {
    const allowed = { ...production, CREWTAVO_WEBHOOK_PRIVATE_HOSTS: "n8n.internal, 10.0.0.5" } as Env;
    expect(webhookUrlProblem(allowed, "http://n8n.internal:5678/webhook/1")).toBeNull();
    expect(webhookUrlProblem(allowed, "https://10.0.0.5/hook")).toBeNull();
    expect(webhookUrlProblem(allowed, "https://10.0.0.6/hook")).toMatch(/CREWTAVO_WEBHOOK_PRIVATE_HOSTS to 10\.0\.0\.6/);
  });

  it("may be anything in a development build, so a receiver on this machine can be tried", () => {
    expect(webhookUrlProblem(env, "http://localhost:5678/webhook/1")).toBeNull();
    expect(webhookUrlProblem({ ...env, NODE_ENV: "test" } as Env, "http://localhost:5678/webhook/1")).toBeNull();
  });

  it("are held to the internet unless the build says it's a development one", () => {
    for (const server of unnamed) {
      expect(webhookUrlProblem(server, "https://hooks.zapier.com/hooks/catch/123/abc/")).toBeNull();
      expect(webhookUrlProblem(server, "http://localhost:5678/webhook/1")).toMatch(/private network/);
      expect(webhookUrlProblem(server, "https://169.254.169.254/latest")).toMatch(/private network/);
      expect(webhookUrlProblem(server, "http://hooks.zapier.com/hooks/catch/123/abc/")).toMatch(/https/);
      expect(webhookUrlProblem({ ...server, CREWTAVO_WEBHOOK_PRIVATE_HOSTS: "localhost" } as Env, "http://localhost:5678/webhook/1")).toBeNull();
    }
  });
});

describe("sending", () => {
  const headers = { "Content-Type": "application/json" };

  it("logs a success's answer", async () => {
    const sent = await postWebhook(env, `${base}/ok`, "{}", headers);
    expect(sent).toMatchObject({ ok: true, status: 200, body: '{"status":"success"}', error: null });
    expect(received).toHaveLength(1);
  });

  it("logs a failure's code and the start of its answer", async () => {
    const sent = await postWebhook(env, `${base}/fail`, "{}", headers);
    expect(sent).toMatchObject({ ok: false, status: 500, error: "The endpoint answered 500." });
    expect(sent.body).toHaveLength(WEBHOOK_KEPT_CHARS);
    expect(sent.body).toMatch(/^Something broke\./);
  });

  it("doesn't follow a redirect", async () => {
    const sent = await postWebhook(env, `${base}/moved`, "{}", headers);
    expect(sent).toMatchObject({ ok: false, status: 302 });
    expect(sent.error).toMatch(/Redirected to https:\/\/hooks\.example\.com\/new/);
    expect(received.map((r) => r.path)).toEqual(["/moved"]);
  });

  it("in a production build never reaches this server or its network", async () => {
    const http = await postWebhook(production, `${base}/ok`, "{}", headers);
    expect(http).toMatchObject({ ok: false, status: null, error: expect.stringMatching(/only to https/) });
    const loopback = await postWebhook(production, `${base.replace("http:", "https:")}/ok`, "{}", headers);
    expect(loopback).toMatchObject({ ok: false, status: null, error: "Not sent: 127.0.0.1 is on a private network." });
    expect(received).toHaveLength(0);
    // Unless it's allowed.
    const allowed = await postWebhook({ ...production, CREWTAVO_WEBHOOK_PRIVATE_HOSTS: "127.0.0.1" } as Env, `${base}/ok`, "{}", headers);
    expect(allowed).toMatchObject({ ok: true, status: 200 });
  });

  it("never reaches this server or its network from one that doesn't say it's a development build", async () => {
    for (const server of unnamed) {
      expect(await postWebhook(server, `${base}/ok`, "{}", headers)).toMatchObject({ ok: false, status: null, error: expect.stringMatching(/only to https/) });
      expect(await postWebhook(server, `${base.replace("http:", "https:")}/ok`, "{}", headers)).toMatchObject({ ok: false, status: null, error: "Not sent: 127.0.0.1 is on a private network." });
    }
    expect(received).toHaveLength(0);
  });

  it("keeps an answer as text the log can take: no NUL, no half of an emoji", async () => {
    const sent = await postWebhook(env, `${base}/odd`, "{}", headers);
    expect(sent).toMatchObject({ ok: true, status: 200 });
    expect(sent.body).toBe(`ab${"x".repeat(WEBHOOK_KEPT_CHARS - 4)}\ufffd`);
    expect(logText("a\0b\0")).toBe("ab");
    expect(logText("😀".slice(0, 1))).toBe("\ufffd");
    expect(logText("😀".slice(1))).toBe("\ufffd");
    expect(logText("Done 😀 ok")).toBe("Done 😀 ok");
    expect(logText(null)).toBeNull();
  });

  it("says so when nothing answers", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const sent = await postWebhook(env, `http://127.0.0.1:${port}/ok`, "{}", headers);
    expect(sent).toMatchObject({ ok: false, status: null, error: expect.stringMatching(/^Couldn't connect/) });
  });
});

// ---------------------------------------------------------------------------------------------
// The task: claimed deliveries sent, each endpoint's in turn
// ---------------------------------------------------------------------------------------------

describe("deliveries", () => {
  const SECRET = newWebhookSecret();
  const E_OK = id(201);
  const E_FAIL = id(202);
  const E_ODD = id(203);
  let db: ApiDb;
  let results: Row[];
  let turnOff: boolean;
  /** What each claim of a run hands out, in turn; nothing once they're gone. */
  let rounds: Row[][];
  const due = () => [
    { id: id(401), endpoint_id: E_OK, event_id: id(301) },
    { id: id(402), endpoint_id: E_FAIL, event_id: id(301) },
    { id: id(403), endpoint_id: E_FAIL, event_id: id(302) },
  ];
  /** Postgres takes no NUL in text, and no JSON with half of a surrogate pair. */
  const unstorable = (text: unknown) => typeof text === "string" && /\0|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text);

  beforeEach(async () => {
    results = [];
    turnOff = false;
    rounds = [due()];
    const sealed = await sealSecret(env, SECRET);
    db = apiDb(
      {
        webhook_endpoints: [
          { id: E_OK, company_id: CO, url: `${base}/ok`, secret: sealed },
          { id: E_FAIL, company_id: CO, url: `${base}/fail`, secret: sealed },
          { id: E_ODD, company_id: CO, url: `${base}/odd`, secret: sealed },
        ],
        webhook_events: [
          { id: id(301), company_id: CO, type: "client.created", object_type: "client", object_id: id(1), data: null, created_at: "2026-12-10T15:00:00Z" },
          { id: id(302), company_id: CO, type: "client.created", object_type: "client", object_id: id(2), data: null, created_at: "2026-12-10T15:01:00Z" },
        ],
        clients: [
          { id: id(1), company_id: CO, display_name: "Ann Lee", email: "ann@example.test", status: "active", tags: [], billing_address: {}, custom_fields: {}, properties: [], created_at: "2026-12-10T15:00:00Z", updated_at: "2026-12-10T15:00:00Z" },
        ],
      },
      {
        claim_webhook_deliveries: () => ({ data: rounds.shift() ?? [] }),
        webhook_delivery_result: (args) => {
          if (unstorable(args.p_body) || unstorable(args.p_error)) return { error: { message: "unsupported Unicode escape sequence" } };
          results.push(args);
          return { data: { status: args.p_ok ? "delivered" : "pending", turned_off: !args.p_ok && turnOff } };
        },
      },
    );
    current.db = db;
  });

  it("are signed, carry the record as the API shows it, and their results are recorded", async () => {
    const totals = await deliverWebhooks(env, { companyId: CO, limit: 20 });
    expect(db.calls.find((c) => c.fn === "claim_webhook_deliveries")!.args).toEqual({ p_limit: 20, p_company: CO });
    expect(totals).toEqual({ claimed: 3, delivered: 1, failed: 2, turned_off: 0 });

    const ok = received.find((r) => r.path === "/ok")!;
    expect(ok.headers["content-type"]).toBe("application/json");
    expect(ok.headers["user-agent"]).toMatch(/^Crewtavo-Webhooks\/1/);
    expect(ok.headers["crewtavo-event"]).toBe("client.created");
    expect(ok.headers["crewtavo-event-id"]).toBe(id(301));
    expect(ok.headers["crewtavo-delivery-id"]).toBe(id(401));
    expect(docsVerifier()(ok.body, String(ok.headers[WEBHOOK_SIGNATURE_HEADER.toLowerCase()]), SECRET)).toBe(true);
    const payload = JSON.parse(ok.body);
    expect(payload).toEqual({ id: id(301), type: "client.created", created_at: "2026-12-10T15:00:00Z", api_version: "v1", company_id: CO, data: expect.objectContaining({ object: "client", id: id(1), name: "Ann Lee" }) });

    // The client deleted before its event went: what it was, and that it's gone.
    const gone = received.find((r) => r.headers["crewtavo-event-id"] === id(302))!;
    expect(JSON.parse(gone.body).data).toEqual({ object: "client", id: id(2), deleted: true });

    expect(results.find((r) => r.p_delivery === id(401))).toMatchObject({ p_ok: true, p_status: 200, p_body: '{"status":"success"}', p_error: null });
    const failed = results.find((r) => r.p_delivery === id(402))!;
    expect(failed).toMatchObject({ p_ok: false, p_status: 500, p_error: "The endpoint answered 500." });
    expect(failed.p_body).toHaveLength(WEBHOOK_KEPT_CHARS);
  });

  it("send the record as it was the first time, on every try", async () => {
    await deliverWebhooks(env);
    expect(db.tables.webhook_events![0]!.data).toMatchObject({ name: "Ann Lee" });
    db.tables.clients![0]!.display_name = "Ann Lee-Park";
    received.length = 0;
    rounds = [due()];
    await deliverWebhooks(env);
    expect(JSON.parse(received.find((r) => r.path === "/ok")!.body).data.name).toBe("Ann Lee");
  });

  it("stop for an endpoint once it's turned off", async () => {
    turnOff = true;
    const totals = await deliverWebhooks(env);
    expect(totals).toMatchObject({ turned_off: 1 });
    // Its second delivery was dropped with it, not sent.
    expect(received.filter((r) => r.path === "/fail")).toHaveLength(1);
  });

  it("are recorded when the answer has a NUL or half an emoji in it, so they aren't sent again", async () => {
    rounds = [[{ id: id(404), endpoint_id: E_ODD, event_id: id(301) }]];
    const totals = await deliverWebhooks(env);
    expect(totals).toEqual({ claimed: 1, delivered: 1, failed: 0, turned_off: 0 });
    expect(results).toEqual([expect.objectContaining({ p_delivery: id(404), p_ok: true, p_status: 200, p_body: `ab${"x".repeat(WEBHOOK_KEPT_CHARS - 4)}\ufffd` })]);
  });

  it("go round again while they're getting through, so hundreds at once aren't held to five a minute", async () => {
    const more = (n: number) => ({ id: id(410 + n), endpoint_id: E_OK, event_id: id(301) });
    rounds = [[more(1), more(2)], [more(3), more(4)], [more(5)]];
    const totals = await deliverWebhooks(env);
    expect(totals).toEqual({ claimed: 5, delivered: 5, failed: 0, turned_off: 0 });
    expect(received.map((r) => r.headers["crewtavo-delivery-id"])).toEqual([1, 2, 3, 4, 5].map((n) => id(410 + n)));
    // The last claim found nothing left.
    expect(db.calls.filter((c) => c.fn === "claim_webhook_deliveries")).toHaveLength(4);
  });

  it("leave an endpoint that's failing for the next run: a round where nothing gets through is the last", async () => {
    rounds = [[{ id: id(402), endpoint_id: E_FAIL, event_id: id(301) }], [{ id: id(403), endpoint_id: E_FAIL, event_id: id(302) }]];
    const totals = await deliverWebhooks(env);
    expect(totals).toEqual({ claimed: 1, delivered: 0, failed: 1, turned_off: 0 });
    expect(rounds).toHaveLength(1);
  });

  it("stop claiming more once a run has had its time, so no claim runs out while its delivery waits", async () => {
    const more = (n: number) => ({ id: id(420 + n), endpoint_id: E_OK, event_id: id(301) });
    rounds = [[more(1)], [more(2)], [more(3)]];
    const now = vi.spyOn(Date, "now");
    try {
      const real = now.getMockImplementation() ?? (() => new Date().getTime());
      // The run's time is up during its second round.
      now.mockImplementation(() => real() + (rounds.length <= 1 ? WEBHOOK_RUN_MS : 0));
      const totals = await deliverWebhooks(env);
      expect(totals).toMatchObject({ claimed: 2, delivered: 2 });
      expect(rounds).toHaveLength(1);
    } finally {
      now.mockRestore();
    }
  });

  it("aren't sent with a secret the server can no longer open", async () => {
    db.tables.webhook_endpoints![0]!.secret = "v1.not-ours";
    await deliverWebhooks(env);
    expect(received.filter((r) => r.path === "/ok")).toHaveLength(0);
    expect(results.find((r) => r.p_delivery === id(401))).toMatchObject({ p_ok: false, p_status: null, p_error: expect.stringMatching(/Make a new secret/) });
  });
});

// ---------------------------------------------------------------------------------------------
// Settings → API and webhooks
// ---------------------------------------------------------------------------------------------

describe("Settings", () => {
  let db: ApiDb;
  const headers = (token = "owner") => ({ Authorization: `Bearer ${token}`, "X-Company-Id": CO, "Content-Type": "application/json" });
  const send = (method: string, path: string, body?: unknown, options: { token?: string; using?: Env } = {}) =>
    app.request(`/api${path}`, { method, headers: headers(options.token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, options.using ?? env);
  const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

  beforeEach(() => {
    db = apiDb(
      {
        companies: [{ id: CO, name: "Green Lawn", currency: "USD", timezone: "America/Chicago", country: "US" }],
        memberships: [
          { company_id: CO, user_id: OWNER, role: "owner", role_id: null, active: true, subcontractor_id: null },
          { company_id: CO, user_id: OFFICE, role: "office", role_id: null, active: true, subcontractor_id: null },
        ],
        profiles: [
          { user_id: OWNER, email: "pat@greenlawn.example", full_name: "Pat Owner" },
          { user_id: OFFICE, email: "sam@greenlawn.example", full_name: "Sam Office" },
        ],
      },
      {
        webhook_delivery_result: (args) => {
          const row = db.tables.webhook_deliveries!.find((d) => d.id === args.p_delivery)!;
          Object.assign(row, { status: args.p_ok ? "delivered" : "failed", response_status: args.p_status, response_body: args.p_body, error: args.p_error, duration_ms: args.p_ms });
          return { data: { status: row.status, turned_off: false } };
        },
      },
      { owner: OWNER, office: OFFICE },
    );
    current.db = db;
    // Auth's password check.
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      if (url.host === "auth:9999" && url.pathname === "/token") {
        return JSON.parse(String(init.body)).password === PASSWORD
          ? Response.json({ access_token: "throwaway", refresh_token: "throwaway", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: OWNER, aud: "authenticated" } })
          : Response.json({ code: "invalid_credentials", error_code: "invalid_credentials", msg: "Invalid login credentials" }, { status: 400 });
      }
      return new Response(null, { status: 204 });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("are for owners and admins, signed in as themselves", async () => {
    expect((await send("GET", "/api-keys", undefined, { token: "office" })).status).toBe(403);
    expect((await app.request("/api/api-keys", { headers: { "X-Company-Id": CO } }, env)).status).toBe(401);
    // An API key is no sign-in here: it can't make more keys.
    db.tables.api_keys = [];
    expect((await send("GET", "/api-keys", undefined, { token: "ctk_" + "0".repeat(48) })).status).toBe(401);
  });

  it("make a key behind the password, show it once, keep only its hash, and revoke it", async () => {
    const wrong = await send("POST", "/api-keys", { name: "Zapier", level: "read", current_password: "nope" });
    expect(wrong.status).toBe(400);
    expect(await errorOf(wrong)).toBe("That password isn't right.");
    expect(db.tables.api_keys ?? []).toHaveLength(0);

    const res = await send("POST", "/api-keys", { name: "Zapier", level: "areas", areas: ["clients", "records"], current_password: PASSWORD });
    expect(res.status).toBe(201);
    const { key, api_key } = (await res.json()) as { key: string; api_key: Row };
    expect(key).toMatch(/^ctk_[0-9a-f]{48}$/);
    expect(api_key).toMatchObject({ name: "Zapier", prefix: key.slice(0, 10), access: { level: "areas", areas: ["clients", "records"] }, created_by: "Pat Owner", last_used_at: null });
    const stored = db.tables.api_keys![0]!;
    expect(stored.key_hash).toBe(createHash("sha256").update(key).digest("hex"));
    expect(JSON.stringify(db.tables.api_keys)).not.toContain(key);

    const listed = await (await send("GET", "/api-keys")).json();
    expect(JSON.stringify(listed)).not.toContain(key);
    expect(listed.keys.map((k: Row) => k.name)).toEqual(["Zapier"]);

    // It works on the API, until it's revoked.
    const me = () => app.request("/api/v1/me", { headers: { Authorization: `Bearer ${key}` } }, env);
    expect((await me()).status).toBe(200);
    expect((await send("DELETE", `/api-keys/${stored.id}`)).status).toBe(200);
    expect((await me()).status).toBe(401);
    expect((await send("DELETE", `/api-keys/${stored.id}`)).status).toBe(404);
  });

  it("ask what a key may add", async () => {
    const res = await send("POST", "/api-keys", { name: "Make", level: "areas", areas: [], current_password: PASSWORD });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatch(/Tick at least one/);
  });

  it("add an endpoint behind the password, on the internet in production, its secret shown once and sealed", async () => {
    const inside = await send("POST", "/webhooks", { url: "https://10.1.2.3/hook", events: ["client.created"], current_password: PASSWORD }, { using: production });
    expect(inside.status).toBe(400);
    expect(await errorOf(inside)).toMatch(/private network.*CREWTAVO_WEBHOOK_PRIVATE_HOSTS/);
    expect((await send("POST", "/webhooks", { url: "https://hooks.zapier.com/hooks/catch/1/a/", events: ["not.an.event"], current_password: PASSWORD }, { using: production })).status).toBe(400);
    expect((await send("POST", "/webhooks", { url: "https://hooks.zapier.com/hooks/catch/1/a/", events: ["client.created"], current_password: "nope" }, { using: production })).status).toBe(400);
    expect(db.tables.webhook_endpoints ?? []).toHaveLength(0);

    const res = await send("POST", "/webhooks", { url: "https://hooks.zapier.com/hooks/catch/1/a/", events: ["client.created", "invoice.paid", "client.created"], current_password: PASSWORD }, { using: production });
    expect(res.status).toBe(201);
    const { secret, endpoint } = (await res.json()) as { secret: string; endpoint: Row };
    expect(secret).toMatch(/^whsec_/);
    expect(endpoint).toMatchObject({ url: "https://hooks.zapier.com/hooks/catch/1/a/", events: ["client.created", "invoice.paid"], enabled: true });
    expect(JSON.stringify(db.tables.webhook_endpoints)).not.toContain(secret);
    expect(await openSecret(env, db.tables.webhook_endpoints![0]!.secret)).toBe(secret);
    expect(JSON.stringify(await (await send("GET", "/webhooks")).json())).not.toContain(secret);

    // Sending its events somewhere else asks for the password again.
    const moved = await send("PATCH", `/webhooks/${endpoint.id}`, { url: "https://hook.eu1.make.com/abc" }, { using: production });
    expect(moved.status).toBe(400);
    expect(await errorOf(moved)).toMatch(/Enter your password/);
    expect((await send("PATCH", `/webhooks/${endpoint.id}`, { events: ["invoice.paid"] })).status).toBe(200);
    expect(db.tables.webhook_endpoints![0]!.events).toEqual(["invoice.paid"]);
  });

  it("send a test event at once, signed with the new secret, and resend it", async () => {
    const made = await (await send("POST", "/webhooks", { url: `${base}/ok`, events: ["quote.approved"], current_password: PASSWORD })).json();
    const tested = await send("POST", `/webhooks/${made.endpoint.id}/test`);
    expect(tested.status).toBe(200);
    const { delivery } = (await tested.json()) as { delivery: Row };
    expect(delivery).toMatchObject({ manual: true, status: "delivered", response_status: 200, attempts: 1 });
    expect(received).toHaveLength(1);
    const body = JSON.parse(received[0]!.body);
    expect(body).toMatchObject({ type: "webhook.test", company_id: CO, data: { object: "test", message: expect.stringContaining("Green Lawn") } });
    expect(docsVerifier()(received[0]!.body, String(received[0]!.headers["crewtavo-signature"]), made.secret)).toBe(true);

    // A new secret: the old one stops at once.
    const { secret } = await (await send("POST", `/webhooks/${made.endpoint.id}/secret`)).json();
    const again = await send("POST", `/webhook-deliveries/${delivery.id}/resend`);
    expect(again.status).toBe(200);
    expect((await again.json()).delivery).toMatchObject({ event_id: delivery.event_id, manual: true, status: "delivered" });
    const resent = received[1]!;
    expect(resent.headers["crewtavo-event-id"]).toBe(delivery.event_id);
    expect(docsVerifier()(resent.body, String(resent.headers["crewtavo-signature"]), secret)).toBe(true);
    expect(docsVerifier()(resent.body, String(resent.headers["crewtavo-signature"]), made.secret)).toBe(false);

    const log = await (await send("GET", `/webhooks/${made.endpoint.id}/deliveries`)).json();
    expect(log.deliveries).toHaveLength(2);
  });

  it("turning an endpoint off drops what was waiting for it", async () => {
    const made = await (await send("POST", "/webhooks", { url: `${base}/ok`, events: ["job.created"], current_password: PASSWORD })).json();
    db.tables.webhook_deliveries = [{ id: id(501), company_id: CO, endpoint_id: made.endpoint.id, event_id: id(301), manual: false, status: "pending" }];
    const off = await send("PATCH", `/webhooks/${made.endpoint.id}`, { enabled: false });
    expect((await off.json()).endpoint).toMatchObject({ enabled: false });
    expect(db.tables.webhook_deliveries[0]).toMatchObject({ status: "failed", error: "Not sent: the endpoint was turned off." });
    // Back on: its failures count from nothing.
    db.tables.webhook_endpoints![0]!.consecutive_failures = 4;
    await send("PATCH", `/webhooks/${made.endpoint.id}`, { enabled: true });
    expect(db.tables.webhook_endpoints![0]).toMatchObject({ enabled: true, consecutive_failures: 0, failing_since: null });
  });
});
