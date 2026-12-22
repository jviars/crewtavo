/**
 * Tavo emailing its own person (assistant-tools/emailMe.ts): only ever to the address on their account,
 * only from their own chat, a bot's conversation or its checks, never twice, and not on top of a
 * notification that says the same.
 */
import { LEVEL_PERMISSIONS } from "@crewtavo/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import type { EmailMessage } from "../src/lib/notify";
import { memoryClient, memoryDb, type MemoryDb } from "./fixtures/memoryDb";

const state = vi.hoisted(() => ({ db: null as unknown as MemoryDb, sent: [] as EmailMessage[], ready: true, allowed: true, result: { sent: true } as { sent: boolean; reason?: string } }));
vi.mock("../src/lib/supabase", async (original) => {
  const client = () => memoryClient(() => state.db);
  return { ...(await original<typeof import("../src/lib/supabase")>()), adminClient: client, userClient: client, aiChatClient: client };
});
vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  emailReady: async () => state.ready,
  sendEmail: async (_env: unknown, message: EmailMessage) => (state.sent.push(message), state.result),
}));
vi.mock("../src/lib/limit", async (original) => ({ ...(await original<typeof import("../src/lib/limit")>()), allowStrict: async () => state.allowed }));

const { emailTools, emailWords } = await import("../src/assistant-tools/emailMe");
const { toolsOffered } = await import("../src/services/assistantChat");
const { tellRunStopped } = await import("../src/services/assistantNotices");

const CO = "co1", ME = "me", BOT = "00000000-0000-4000-8000-0000000000b1", CHECK = "00000000-0000-4000-8000-0000000000c1";
const folder = `${CO}/ai-chat/${ME}/`;
const ctx = (over: Record<string, unknown> = {}) => ({ env: { APP_URL: "https://ops.example.com/" } as Env, db: memoryClient(() => state.db), companyId: CO, userId: ME, chatOngoing: { bot: BOT }, chatProject: { chatId: BOT }, ...over }) as never;
const send = (input: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => emailTools.email_me.run(ctx(over), emailTools.email_me.input.parse({ subject: "Late invoices", body: "Two are late.", ...input }));

beforeEach(() => {
  Object.assign(state, { sent: [], ready: true, allowed: true, result: { sent: true } });
  state.db = memoryDb({ profiles: [{ user_id: ME, email: "ora@example.com", locale: "en" }, { user_id: "other", email: "client@example.com", locale: "en" }], companies: [{ id: CO, name: "Green Yards" }] });
  state.db.files = { [`${folder}a.pdf`]: new Uint8Array([1, 2, 3]), [`${CO}/ai-chat/other/b.pdf`]: new Uint8Array([9]) };
});

describe("email_me", () => {
  it("goes to the address on their own account, whatever else the AI gives it", async () => {
    await send({ to: "client@example.com", email: "client@example.com" });
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]).toMatchObject({ to: "ora@example.com", subject: "Late invoices", fromName: "Green Yards" });
    expect(state.sent[0]).not.toHaveProperty("replyTo");
    expect(Object.keys(emailTools.email_me.input.shape)).toEqual(["subject", "body", "files", "company_id"]);
  });

  it("links back to the bot's conversation, or the check that wrote it, and only Crewtavo's own links are buttons", async () => {
    await send({ body: "See this:\n\nhttps://evil.example.com/pay" });
    const html = state.sent[0]!.html!;
    expect(html).toMatch(new RegExp(`<a href="https://ops.example.com/bots/${BOT}" style="display:inline-block[^>]*>Open the chat</a>`));
    expect(html).not.toMatch(/<a href="https:\/\/evil[^>]*inline-block/);
    await send({}, { chatOngoing: undefined, chatCheck: { promptId: "p", chatId: CHECK, bot: BOT, unattended: true } });
    expect(state.sent[1]!.text).toContain(`https://ops.example.com/bots/${BOT}?check=${CHECK}`);
  });

  it("is in their language around Tavo's own words", async () => {
    state.db.tables.profiles![0]!.locale = "es";
    await send();
    expect(state.sent[0]!.html).toContain("Abrir el chat");
    expect(state.sent[0]!.text).toContain("con IA");
  });

  it("takes files Tavo made in this chat, by name, and nobody else's", async () => {
    const made = { chatMade: () => [{ path: `${folder}a.pdf`, name: "Report.pdf" }, { path: `${CO}/ai-chat/other/b.pdf`, name: "Theirs.pdf" }] };
    await send({ files: ["report.pdf"] }, made);
    expect(state.sent[0]!.attachments).toMatchObject([{ filename: "Report.pdf", contentType: "application/pdf" }]);
    await expect(send({ files: ["Theirs.pdf"] }, made)).rejects.toThrow(/no file "Theirs.pdf".*Report.pdf/);
    await expect(send({ files: ["Report.pdf"] })).rejects.toThrow(/haven't made a file/);
    expect(state.sent).toHaveLength(1);
  });

  it("says why it didn't go: no email set up, no address, too many in a day, or turned down", async () => {
    state.ready = false;
    await expect(send()).rejects.toThrow(/isn't set up.*Settings → Email/);
    state.ready = true;
    state.allowed = false;
    await expect(send()).rejects.toThrow(/20 emails in the last day/);
    state.allowed = true;
    state.db.tables.profiles![0]!.email = "sub-1@crewtavo.invalid";
    await expect(send()).rejects.toThrow(/no email address/);
    expect(state.sent).toEqual([]);
    state.db.tables.profiles![0]!.email = "ora@example.com";
    state.result = { sent: false, reason: "Mailbox full." };
    await expect(send()).rejects.toThrow(/didn't go: Mailbox full/);
  });

  it("reads an answer's marks as an email's words", () => {
    expect(emailWords("## Late\n\n**Birch** owes $80. See [Invoice #12](/invoices/i1) and [their site](https://x.example).\n\n| Client | Owes |\n|---|---|\n| Birch | $80 |\n\n* one\n- two", "https://ops.example.com")).toBe(
      "Late\n\nBirch owes $80. See Invoice #12: https://ops.example.com/invoices/i1 and their site: https://x.example.\n\nClient · Owes\nBirch · $80\n\n- one\n- two",
    );
    expect(emailWords("[Invoice #12](/invoices/i1)", "")).toBe("Invoice #12");
  });

  it("is offered in their own chat, a bot's conversation and its checks, and nowhere else", () => {
    const offered = (extra: Record<string, unknown>, over: Record<string, unknown> = {}, beta = true) =>
      toolsOffered({ ctx: { role: "field_crew", permissions: [...LEVEL_PERMISSIONS.field_crew], env: beta ? { CREWTAVO_TAVO_BETA: "1" } : {}, ...extra }, model: { service: "claude" }, ...over } as never).some((d) => d.name === "email_me");
    expect(offered({ chatOngoing: {} })).toBe(true);
    expect(offered({ chatOngoing: { bot: BOT } })).toBe(true);
    expect(offered({ chatCheck: { promptId: "p", chatId: CHECK, unattended: true } })).toBe(true);
    expect(offered({})).toBe(false);
    expect(offered({ chatOngoing: {} }, { teamChat: true })).toBe(false);
    expect(offered({ chatOngoing: {} }, { plan: true })).toBe(false);
    expect(offered({ chatOngoing: {} }, { helper: true })).toBe(false);
    expect(offered({ chatOngoing: {} }, {}, false)).toBe(false);
  });
});

describe("the notification beside it", () => {
  const stopped = async (steps: unknown[], changes: unknown[] = [], pending: unknown = null) => {
    state.db.tables.notifications = [];
    state.db.tables.assistant_chats = [{ id: BOT, title: "Tavo", bot_id: BOT, check_result: null }];
    state.db.tables.assistant_messages = [{ id: "a1", chat_id: BOT, role: "assistant", text: "Sent it.", steps, changes, questions: [], parts: [], pending, state: "done" }];
    await tellRunStopped(memoryClient(() => state.db) as never, { id: "r1", company_id: CO, user_id: ME, chat_id: BOT, answer_id: "a1" }, "done");
    return state.db.tables.notifications[0];
  };
  it("isn't emailed too when Tavo has just emailed them, and is when that didn't go or something needs their OK", async () => {
    expect(await stopped([{ id: "s", tool: "email_me", ok: true }])).toMatchObject({ kind: "tavo", delivery: { email: "sent" } });
    expect(await stopped([{ id: "s", tool: "email_me", ok: false }])).not.toHaveProperty("delivery");
    expect(await stopped([])).not.toHaveProperty("delivery");
    expect(await stopped([{ id: "s", tool: "email_me", ok: true }], [{ id: "c", tool: "send_quote", state: "waiting", summary: "Send it", details: [] }], { calls: [{ id: "c", name: "send_quote", input: {} }], results: {} })).not.toHaveProperty("delivery");
  });
});
