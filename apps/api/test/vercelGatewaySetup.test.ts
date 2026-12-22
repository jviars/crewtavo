/**
 * Apps → Vercel AI Gateway's setup (routes/apps.ts), and that what's chosen there is what an answer
 * goes out with: Token Pass models only never bills the credits, whatever happens in between. Vercel
 * is a stubbed fetch and the database is kept in memory: nothing reaches either.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { decryptJson, encryptJson } from "../src/lib/crypto";
import { forgetGatewayModels } from "../src/integrations/vercelGateway";
import { memoryClient, memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb }));
vi.mock("../src/lib/supabase", async () => {
  const { memoryClient: client } = await import("./fixtures/memoryDb");
  const db = () => client(() => world.db);
  return { adminClient: db, userClient: db, aiChatClient: db, publishableKey: () => "key" };
});
const { app } = await import("../src/app");
const { chatModels, chatServices } = await import("../src/services/assistantChat");
const { startUnattended } = await import("../src/services/assistantPrompts");
const { createRun } = await import("../src/services/assistantRuns");

const env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
} as Env;
const CO = "00000000-0000-4000-8000-0000000000c1";
const KEY = "vck_walnut_paving_first";
const OTHER = "vck_walnut_paving_second";
const admin = () => memoryClient(() => world.db) as unknown as Parameters<typeof chatServices>[1];

const setup = async (body: Row): Promise<[number, Row]> => {
  const res = await app.request("/api/apps/vercel_gateway/setup", { method: "PUT", headers: { Authorization: "Bearer token", "X-Company-Id": CO, "Content-Type": "application/json" }, body: JSON.stringify(body) }, env);
  return [res.status, await res.json()];
};
const row = () => world.db.tables.integrations!.find((r) => r.provider === "vercel_gateway");
const savedKey = async () => {
  const secret = world.db.tables.integration_secrets!.find((r) => r.provider === "vercel_gateway");
  return secret ? (await decryptJson<{ api_key: string }>(env, secret.ciphertext)).api_key : null;
};
const install = async (settings: Row, key = KEY) => {
  world.db.tables.integrations = [{ company_id: CO, provider: "vercel_gateway", status: "connected", account_label: `Key ending ${key.slice(-4)}`, settings }];
  world.db.tables.integration_secrets = [{ company_id: CO, provider: "vercel_gateway", ciphertext: await encryptJson(env, { api_key: key }) }];
};

const model = (id: string) => ({ id, name: id.split("/")[1], type: "language", owned_by: id.split("/")[0], context_window: 200_000, tags: ["tool-use"], pricing: { input: "0.000001", output: "0.000004" } });
/** Vercel's answers: to the key check, its list of a covered model and a paid one, and to each question in turn. */
function vercelSays(credits: { status: number; body?: unknown }, asked: Array<() => unknown> = []) {
  const requests: Row[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/credits")) return Response.json(credits.body ?? {}, { status: credits.status });
    if (String(url).endsWith("/models")) return Response.json({ data: [model("zai/glm-5.3"), model("acme/big-1")] });
    requests.push(JSON.parse(String(init?.body)));
    return Response.json(asked.shift()!());
  });
  return requests;
}
const HAS_PASS = { status: 200, body: { balance: "5", token_pass: { remaining: "4.10" } } };
const NO_PASS = { status: 200, body: { balance: "5", token_pass: null } };

beforeEach(() => {
  forgetGatewayModels();
  world.db = memoryDb(
    {
      memberships: [{ company_id: CO, user_id: "viewer", active: true, role: "owner", role_id: null, subcontractor_id: null }],
      companies: [{ id: CO, name: "Walnut Paving", settings: {} }],
      integrations: [],
      integration_secrets: [],
      calendar_sources: [],
    },
    { integrations: ["company_id", "provider"], integration_secrets: ["company_id", "provider"] },
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("setting up Vercel AI Gateway", () => {
  it("checks the key, keeps it sealed and never sends it back", async () => {
    vercelSays(NO_PASS);
    const [status, body] = await setup({ pass_only: false, api_key: KEY });
    expect([status, body]).toEqual([200, { provider: "vercel_gateway", status: "connected", vercel_gateway: { pass_only: false, scoped: false } }]);
    expect(row()).toMatchObject({ status: "connected", account_label: "Key ending irst", settings: { pass_only: false, scoped: false } });
    expect(await savedKey()).toBe(KEY);
    expect(JSON.stringify([world.db.tables, body])).not.toContain(KEY);
  });

  it("saves nothing for a key Vercel doesn't know, or for Token Pass alone on a team that has none", async () => {
    vercelSays({ status: 401 });
    expect((await setup({ pass_only: false, api_key: KEY }))[0]).toBe(400);
    vercelSays(NO_PASS);
    const [status, body] = await setup({ pass_only: true, api_key: KEY });
    expect([status, body.error]).toEqual([400, expect.stringMatching(/no active Token Pass/)]);
    expect([row(), await savedKey()]).toEqual([undefined, null]);
  });

  it("lets a key made for Token Pass only decide, and refuses every model on it later", async () => {
    vercelSays({ status: 403 });
    expect((await setup({ pass_only: false, api_key: KEY }))[1].vercel_gateway).toEqual({ pass_only: true, scoped: true });
    const [status, body] = await setup({ pass_only: false });
    expect([status, body.error]).toEqual([400, expect.stringMatching(/made for Token Pass only/)]);
    expect(row()!.settings).toEqual({ pass_only: true, scoped: true });
  });

  it("changes the choice alone without touching the key, even when Vercel can't be asked, and says when there's no Token Pass", async () => {
    await install({ pass_only: false, scoped: false });
    const sealed = world.db.tables.integration_secrets![0]!.ciphertext;
    for (const [credits, told] of [[HAS_PASS, undefined], [NO_PASS, true], [{ status: 500 }, undefined]] as const) {
      vercelSays(credits);
      expect((await setup({ pass_only: false }))[0]).toBe(200);
      const [status, body] = await setup({ pass_only: true });
      expect([status, body.vercel_gateway, body.no_pass]).toEqual([200, { pass_only: true, scoped: false }, told]);
      expect(row()!.settings).toEqual({ pass_only: true, scoped: false });
    }
    expect(world.db.tables.integration_secrets![0]!.ciphertext).toBe(sealed);
    world.db.tables.integrations = [];
    expect((await setup({ pass_only: true }))[1].error).toMatch(/Paste your Vercel AI Gateway key first/);
  });

  it("keeps a colleague's switch to Token Pass made while a new key was being checked", async () => {
    await install({ pass_only: false, scoped: false });
    vi.stubGlobal("fetch", async () => {
      row()!.settings = { pass_only: true, scoped: false };
      return Response.json(HAS_PASS.body);
    });
    expect((await setup({ api_key: OTHER }))[1].vercel_gateway).toEqual({ pass_only: true, scoped: false });
    expect([row()!.settings, await savedKey()]).toEqual([{ pass_only: true, scoped: false }, OTHER]);
    // Without a key there has to be a choice.
    expect((await setup({}))[0]).toBe(400);
  });

  it("leaves the old key and its choice as they were when keeping a new one fails", async () => {
    const [scoped, every] = [{ pass_only: true, scoped: true }, { pass_only: false, scoped: false }];
    // The last is a new key made for Token Pass only.
    for (const [was, sent, checked] of [[scoped, {}, HAS_PASS], [every, { pass_only: true }, HAS_PASS], [every, {}, HAS_PASS], [every, { pass_only: false }, { status: 403 }]] as const) {
      await install(was);
      vercelSays(checked);
      // A server whose encryption key is broken can't seal the new one.
      const res = await app.request("/api/apps/vercel_gateway/setup", { method: "PUT", headers: { Authorization: "Bearer token", "X-Company-Id": CO, "Content-Type": "application/json" }, body: JSON.stringify({ ...sent, api_key: OTHER }) }, { ...env, ENCRYPTION_KEY: "short" });
      expect([res.ok, row(), await savedKey()]).toEqual([false, expect.objectContaining({ status: "connected", account_label: "Key ending irst", settings: was }), KEY]);
    }
  });
});

describe("the choice saved there", () => {
  it("is what the chat offers and asks with", async () => {
    vercelSays(HAS_PASS);
    const offered = async (settings: Row) => {
      await install(settings);
      const services = await chatServices(env, admin(), CO);
      return [services.vercel?.passOnly, chatModels(env, services).models.map((m) => m.id)];
    };
    const covered = ["vercel:zai/glm-5.3"];
    expect(await offered({ pass_only: true, scoped: false })).toEqual([true, covered]);
    expect(await offered({ pass_only: false, scoped: true })).toEqual([true, covered]);
    expect(await offered({ pass_only: false, scoped: false })).toEqual([false, [...covered, "vercel:acme/big-1"]]);
    world.db.tables.integrations![0]!.status = "disconnected";
    expect((await chatServices(env, admin(), CO)).vercel).toBeNull();
  });

  it("goes with a question: what the note says of the web is so of the model that answers", async () => {
    await install({ pass_only: false, scoped: false });
    world.db.tables.integrations!.push({ company_id: CO, provider: "ollama", status: "connected", settings: { url: "http://127.0.0.1:9" } });
    Object.assign(world.db.tables, { profiles: [{ user_id: "viewer", full_name: "Pat" }], assistant_chats: [], assistant_messages: [], assistant_runs: [], notifications: [] });
    const beta = { ...env, CREWTAVO_TAVO_BETA: "1" } as Env;
    const headers = { Authorization: "Bearer token", "X-Company-Id": CO, "Content-Type": "application/json" };
    vercelSays(HAS_PASS, Array(4).fill(() => ({ choices: [{ finish_reason: "stop", message: { content: "Done." } }], usage: { prompt_tokens: 10, completion_tokens: 5 } })));
    // Ollama's computer is off, and still one of the apps a model can be picked from.
    const options = await (await app.request("/api/assistant/options", { headers }, beta)).json();
    expect(options.model_apps).toEqual(["vercel", "ollama"]);
    const unread = async (assistants: Row) => {
      world.db.tables.companies![0]!.settings = { assistants };
      const services = await chatServices(env, admin(), CO);
      return [services.ollama?.unread, chatModels(env, services).model];
    };
    expect(await unread({})).toEqual([true, null]);
    // Work nobody is there for waits, and its history says for what.
    expect((await startUnattended(beta, { companyId: CO, userId: "viewer", prompt: "Which invoices are late?", title: "Late", note: "", web: false })).reason).toMatch(/Ollama couldn't be reached/);
    // So does a message to a bot, whatever model the browser names: a bot answers on the usual one.
    const botId = "00000000-0000-4000-8000-0000000000b9";
    world.db.tables.assistant_chats!.push({ id: botId, company_id: CO, user_id: "viewer", title: "Pat's bot", bot_id: botId, web: false, prompt_id: null, chat_message: null });
    const toBot = await app.request("/api/assistant/ask", { method: "POST", headers, body: JSON.stringify({ chat_id: botId, text: "Hi", model: "vercel:zai/glm-5.3", thinking: "standard", access: { level: "ask", areas: [] } }) }, beta);
    expect([toBot.status, await toBot.text()]).toEqual([501, expect.stringContaining("Couldn't reach Ollama")]);
    // Kept by the owner to one of Vercel's, Ollama being off is nothing to wait for.
    expect(await unread({ models: ["vercel:zai/glm-5.3"] })).toEqual([undefined, "vercel:zai/glm-5.3"]);
    world.db.tables.companies![0]!.settings = {};
    const ask = await app.request("/api/assistant/ask", { method: "POST", headers, body: JSON.stringify({ text: "What's mulch going for?", model: "vercel:acme/big-1", thinking: "standard", access: { level: "ask", areas: [] }, web: true }) }, beta);
    expect(ask.status).toBe(200);
    await ask.text();
    const note = world.db.tables.assistant_messages!.find((m) => m.role === "user")!.note as string;
    expect(note).toContain("there's no web search in this chat");
    expect(note).not.toContain("You can search the web");

    // Sent while Claude is writing, with Vercel's model picked since: it joins Claude's answer, and Claude can search.
    const [chatId, questionId, answerId] = ["d2", "e2", "f2"].map((end) => `00000000-0000-4000-8000-0000000000${end}`) as [string, string, string];
    const tables = world.db.tables;
    tables.assistant_chats!.push({ id: chatId, company_id: CO, user_id: "viewer", title: "Mulch", compaction: null, bot_id: null, prompt_id: null, chat_message: null });
    const written = { chat_id: chatId, text: "", steps: [], changes: [], questions: [], files: [], transcript: [], parts: [], sources: [], context: null, note: null, thought: null, pending: null, mentions: [], current: true };
    tables.assistant_messages!.push(
      { ...written, id: questionId, role: "user", reply_to: null, text: "Look up mulch", state: "done", model: null, created_at: "2026-12-22T15:00:00Z" },
      { ...written, id: answerId, role: "assistant", reply_to: questionId, state: "working", model: "claude-sonnet-5-5", created_at: "2026-12-22T15:00:01Z" },
    );
    const lease = new Date(Date.now() + 60_000).toISOString();
    tables.assistant_runs!.push({ id: "00000000-0000-4000-8000-0000000000b2", company_id: CO, user_id: "viewer", chat_id: chatId, answer_id: answerId, status: "running", kind: "answer", lease_expires_at: lease, created_at: lease, payload: { model: "claude-sonnet-5-5" } });
    const gone = new AbortController();
    void app.request("/api/assistant/ask", { method: "POST", headers, signal: gone.signal, body: JSON.stringify({ chat_id: chatId, text: "And today's price?", model: "vercel:acme/big-1", thinking: "standard", access: { level: "ask", areas: [] }, web: true }) }, beta);
    const joined = await vi.waitFor(() => {
      const found = tables.assistant_messages!.find((m) => m.text === "And today's price?");
      expect(found).toBeDefined();
      return found!;
    });
    gone.abort();
    expect(joined.note).toContain("You can search the web");
  });

  it("reaches an answer already being written, from its next step", async () => {
    await install({ pass_only: false, scoped: false });
    const [chatId, questionId, answerId] = ["d1", "e1", "f1"].map((end) => `00000000-0000-4000-8000-0000000000${end}`) as [string, string, string];
    const said = (message: Row, finish_reason = "stop") => ({ choices: [{ finish_reason, message }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
    const requests = vercelSays(HAS_PASS, [
      () => {
        // The owner makes the switch while the first step is out.
        row()!.settings = { pass_only: true, scoped: false };
        return said({ content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "not_a_tool", arguments: "{}" } }] }, "tool_calls");
      },
      () => said({ content: "Done." }),
    ]);
    const message = { chat_id: chatId, text: "", steps: [], changes: [], questions: [], files: [], transcript: [], parts: [], sources: [], context: null, note: null, thought: null, pending: null, mentions: [] };
    Object.assign(world.db.tables, {
      profiles: [{ user_id: "viewer", full_name: "Pat" }],
      assistant_chats: [{ id: chatId, company_id: CO, user_id: "viewer", title: "Late invoices", compaction: null, bot_id: null, prompt_id: null, chat_message: null }],
      assistant_messages: [
        { ...message, id: questionId, role: "user", reply_to: null, current: true, text: "Which invoices are late?", state: "done", model: null, created_at: "2026-12-22T15:00:00Z" },
        { ...message, id: answerId, role: "assistant", reply_to: questionId, current: true, state: "working", model: "vercel:zai/glm-5.3", created_at: "2026-12-22T15:00:01Z" },
      ],
      assistant_runs: [],
      notifications: [],
    });
    await createRun({ ...env, CREWTAVO_TAVO_BETA: "1" } as Env, {
      companyId: CO, userId: "viewer", chatId, answerId, kind: "answer", actorToken: "person-token",
      payload: { question_id: questionId, model: "vercel:zai/glm-5.3", thinking: "standard", access: { level: "ask", areas: [] }, web: false, origin: "", plan: false },
    });
    await vi.waitFor(() => expect(requests).toHaveLength(2), { timeout: 4000 });
    expect(requests.map((r) => r.providerOptions.gateway.only)).toEqual([undefined, ["token-pass"]]);
  });
});
