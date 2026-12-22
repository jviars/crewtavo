/**
 * Tavo Bot: a person's bots, each one lasting conversation. The first is made once; another has a
 * face of its own, and an untouched one is given again; what a bot is told with each message (who it
 * is, its work, what its checks told them since they last wrote); what its list shows; and that its
 * long conversation is shortened long before the model's window fills.
 */
import { BOTS_MOST, type BotLook } from "@crewtavo/core/ongoing";
import { translator } from "@crewtavo/core/i18n";
import { describe, expect, it, vi } from "vitest";
import { ongoingTools } from "../src/assistant-tools/ongoing";
import type { Env } from "../src/env";
import { botById, botNote, botRows, firstBot, newBot, writtenSince } from "../src/services/assistantBots";
import { runNotice, tellRunStopped, whatWaits } from "../src/services/assistantNotices";
import { messagesOf } from "../src/services/assistantShared";
import { memoryClient, memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => memoryClient(() => world.db) }));

const env = { CREWTAVO_TAVO_BETA: "1" } as Env;
const whose = { companyId: "co1", userId: "u1", timezone: "America/Chicago" };
const make = (tables: Record<string, Row[]> = {}) => (world.db = memoryDb({ assistant_chats: [], assistant_messages: [], assistant_scheduled_prompts: [], notifications: [], ...tables }));
const db = () => memoryClient(() => world.db) as never;
const B = "00000000-0000-4000-8000-0000000000b1";
const bot = (id: string, title: string, look: BotLook, over: Row = {}): Row => ({ id, bot_id: id, company_id: "co1", user_id: "u1", title, bot_look: look, bot_about: "", quiet: false, created_at: "2026-12-01T00:00:00Z", ...over });

describe("making bots", () => {
  it("makes the first one once", async () => {
    make();
    const id = await firstBot(db(), whose);
    expect(await firstBot(db(), whose)).toBe(id);
    expect(world.db.tables.assistant_chats).toMatchObject([{ id, bot_id: id, title: "Tavo", bot_look: "tavo", user_id: "u1" }]);
  });

  it("gives another a face none of the others has, and an unnamed one nobody has written to again", async () => {
    make({ assistant_chats: [bot(B, "Tavo", "tavo")] });
    const one = await newBot(db(), whose);
    expect(await newBot(db(), whose)).toBe(one);
    world.db.tables.assistant_messages!.push({ id: "m1", chat_id: one, role: "user", text: "hi" });
    const two = await newBot(db(), whose);
    expect(two).not.toBe(one);
    const looks = world.db.tables.assistant_chats!.map((c) => c.bot_look);
    expect(new Set(looks).size).toBe(3);
  });

  it("stops at the most one person keeps", async () => {
    make({ assistant_chats: Array.from({ length: BOTS_MOST }, (_, i) => bot(`b${i}`, `Bot ${i}`, "leaf")) });
    await expect(newBot(db(), whose, { name: "One more" })).rejects.toThrow(/as many bots/);
  });

  it("is done by asking: named, told what it's for, and never someone else's", async () => {
    make({ assistant_chats: [bot(B, "New bot", "leaf"), bot("00000000-0000-4000-8000-0000000000b9", "Theirs", "tavo", { user_id: "u2" })] });
    const ctx = (over: Row = {}) => ({ env, db: db(), ...whose, role: "owner", chatOngoing: { bot: B }, ...over }) as never;
    await ongoingTools.save_bot.run(ctx(), { name: "Invoices", about: "Chases late invoices, politely" });
    expect(await botById(db(), whose, B)).toMatchObject({ title: "Invoices", bot_about: "Chases late invoices, politely" });
    expect(await ongoingTools.save_bot.run(ctx({ chatOngoing: {} }), { bot: "new", name: "Lead desk" })).toMatchObject({ name: "Lead desk", page: expect.stringMatching(/^\/bots\//) });
    await expect(ongoingTools.save_bot.run(ctx(), { bot: "00000000-0000-4000-8000-0000000000b9", name: "Mine now" })).rejects.toThrow(/no bot of theirs/);
    await expect(ongoingTools.save_bot.run(ctx({ chatOngoing: {} }), { name: "x" })).rejects.toThrow(/which bot/);
    await expect(ongoingTools.save_bot.run(ctx({ chatOngoing: undefined }), { name: "x" })).rejects.toThrow(/own chat/);
  });
});

const change = (state: string) => ({ id: "call-123456", tool: "send_reminders", label: "Send reminders", summary: "Remind Birch Lane", details: [], state });
const WORK = { id: "00000000-0000-4000-8000-0000000000e1", company_id: "co1", user_id: "u1", bot_id: B, title: "Overdue invoices", prompt: "Look for late invoices.", every_unit: "weekday", time_of_day: "07:00:00", fire_at: "2026-12-22T13:00:00Z", timezone: "America/Chicago", active: true, notes: "", web: false, created_at: "2026-12-01T00:00:00Z" };
const talked = (state = "waiting"): Record<string, Row[]> => ({
  assistant_chats: [
    bot(B, "Invoices", "leaf", { bot_about: "Late invoices" }),
    { id: "c1", bot_id: B, company_id: "co1", user_id: "u1", title: "Overdue invoices", quiet: false, created_at: "2026-12-21T13:00:00Z" },
    { id: "c0", bot_id: B, company_id: "co1", user_id: "u1", title: "Overdue invoices", quiet: true, created_at: "2026-12-20T13:00:00Z" },
  ],
  assistant_messages: [
    { id: "q1", chat_id: "c1", role: "user", text: "Look for late invoices.", current: true, created_at: "2026-12-21T13:00:00Z" },
    { id: "a1", chat_id: "c1", role: "assistant", reply_to: "q1", text: "Birch Lane owes **$420**.", steps: [], parts: [], current: true, state: state === "waiting" ? "waiting" : "done", changes: [change(state)], created_at: "2026-12-21T13:00:05Z" },
    { id: "a0", chat_id: "c0", role: "assistant", reply_to: "q0", text: "Nothing new here.", steps: [], parts: [], current: true, state: "done", changes: [], created_at: "2026-12-20T13:00:05Z" },
  ],
  assistant_scheduled_prompts: [WORK],
});

describe("what a bot is told with a message to it", () => {
  const note = async (since: string | null) => botNote(db(), (await botById(db(), whose, B))!, whose, since);

  it("is who it is, its work, and what its checks told them since they last wrote, but not a quiet one", async () => {
    make(talked());
    const said = await note("2026-12-21T10:00:00Z");
    expect(said).toContain('You\'re "Invoices"');
    expect(said).toContain("What you look after: Late invoices");
    expect(said).toMatch(/- "Overdue invoices" \(id 00000000-0000-4000-8000-0000000000e1\): Weekdays at 7:00\sAM, next/);
    expect(said).toContain("“Birch Lane owes $420.”");
    expect(said).toMatch(/Remind Birch Lane: still waiting/);
    expect(said).not.toContain("Nothing new here");
  });

  it("doesn't repeat what they've already answered, only what became of what it proposed", async () => {
    make(talked("skipped"));
    const said = await note("2026-12-21T14:00:00Z");
    expect(said).not.toContain("owes $420");
    expect(said).toMatch(/Remind Birch Lane: they said no/);
  });

  it("asks one with no name to name itself, and says when it keeps up nothing yet", async () => {
    make({ assistant_chats: [bot(B, "New bot", "leaf")] });
    const said = await note(null);
    expect(said).toContain("with no name yet");
    expect(said).toContain("You keep up no ongoing work here yet.");
  });

  it("gives a check what they wrote since the last one, each on a line of its own", async () => {
    make({ assistant_messages: [{ chat_id: B, role: "user", text: "They pay\non the 15th", created_at: "2026-12-21T14:00:00Z" }, { chat_id: B, role: "user", text: "Old", created_at: "2026-12-19T14:00:00Z" }, { chat_id: B, role: "assistant", text: "OK", created_at: "2026-12-21T14:00:01Z" }] });
    expect(await writtenSince(db(), B, "2026-12-21T13:00:00Z")).toEqual(["They pay on the 15th"]);
  });
});

describe("the list beside the conversation", () => {
  const listed = (over: Row) => ({ id: B, name: "Invoices", look: "leaf", created_at: "2026-12-01T00:00:00Z", last_message: "a1", last_line: "1 invoice is late", last_at: "2026-12-21T13:00:05Z", working: false, waiting: true, unread: true, ...over });

  it("shows the last thing said in each, in plain words: what waits first, then a check's own line", async () => {
    make(talked());
    world.db.rpc.assistant_bots = () => [listed({}), listed({ last_message: "q1", last_line: "" }), listed({ last_message: null, last_line: "" })];
    world.db.tables.assistant_messages![1]!.pending = { calls: [{ id: "call-123456", name: "send_reminders", input: {} }], results: {} };
    expect((await botRows(db(), "co1", "en")).map((b) => b.last)).toEqual(["Remind Birch Lane", "Look for late invoices.", ""]);
    make(talked("done"));
    world.db.rpc.assistant_bots = () => [listed({}), listed({ last_line: "" })];
    expect((await botRows(db(), "co1", "en")).map((b) => b.last)).toEqual(["1 invoice is late", "Birch Lane owes $420."]);
  });

  it("says so when the last one failed without a word, and never reads as a bot nobody has talked to", async () => {
    const silent = (state: string) => {
      make(talked(state));
      for (const m of world.db.tables.assistant_messages!) if (m.role === "assistant") Object.assign(m, { text: "", state });
      world.db.rpc.assistant_bots = () => [listed({ last_line: "" })];
    };
    silent("failed");
    expect((await botRows(db(), "co1", "en"))[0]!.last).toBe("It stopped before it finished.");
    silent("done");
    expect((await botRows(db(), "co1", "en"))[0]!.last).toBe("Done");
  });
});

describe("what's told of a bot's run", () => {
  const run = (chat: string) => ({ id: "r1", company_id: "co1", user_id: "u1", chat_id: chat, answer_id: "a1" });

  it("comes from the bot by name, and opens its conversation at the check", async () => {
    make(talked("done"));
    await tellRunStopped(db(), run("c1"), "done");
    await tellRunStopped(db(), run(B), "failed");
    expect(world.db.tables.notifications).toMatchObject([
      { title: "Message from Invoices", body: "Birch Lane owes $420.", link: `/bots/${B}?check=c1` },
      { title: "Couldn't finish: Invoices", link: `/bots/${B}` },
    ]);
  });

  it("leaves an ordinary chat's as it was", () => {
    const row = { text: "Done.", steps: [], changes: [], questions: [], state: "done", pending: null } as never;
    expect(runNotice("done", row, "Quote")).toEqual({ title: "Tavo finished: Quote", body: "Done." });
    expect(whatWaits(row, translator("en"))).toBe("");
  });
});

describe("a conversation that never starts over", () => {
  it("is read whole, past what the database sends in one read", async () => {
    const rows = Array.from({ length: 2300 }, (_, i) => ({ id: String(i).padStart(5, "0"), chat_id: B }));
    const reads: number[] = [];
    const admin = {
      from: () => {
        const query = { select: () => query, eq: () => query, order: () => query, range: async (from: number, to: number) => (reads.push(from), { data: rows.slice(from, Math.min(to + 1, from + 1000)), error: null }) };
        return query;
      },
    };
    const messages = await messagesOf(admin as never, B);
    expect(messages).toHaveLength(2300);
    expect(messages.at(-1)!.id).toBe("02299");
    expect(reads).toEqual([0, 1000, 2000]);
  });
});
