/**
 * Ongoing work: what Tavo keeps up by itself between chats. Each check is a chat of its own that
 * starts from the notes the last one left and what its person made of it; one still waiting isn't
 * piled on; one with nothing new is quiet; and only the person's own chat can set it up. What a check
 * has to say goes in the conversation of the bot that keeps the work up (tavoBots.test.ts).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { memoryClient, memoryDb, type MemoryDb, type Row } from "./fixtures/memoryDb";

const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb }));
vi.mock("../src/lib/supabase", async (original) => ({ ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => memoryClient(() => world.db) }));
vi.mock("../src/lib/monitoring", async (original) => ({ ...(await original<typeof import("../src/lib/monitoring")>()), reportError: () => undefined }));

const { fireDuePrompts } = await import("../src/services/assistantPrompts");
const { quietCheck, tellRunStopped } = await import("../src/services/assistantNotices");
const { isOwnWork, ongoingDetails, ongoingReceipt, ongoingTools } = await import("../src/assistant-tools/ongoing");
const { offeredInTeamChat, systemFor, toolsOffered } = await import("../src/services/assistantChat");
const { adminClient } = await import("../src/lib/supabase");
const { chatAlwaysAsks, ONGOING_AREA, runsWithoutAsking } = await import("@crewtavo/core/assistantChat");
const { ongoingRunsFreely } = await import("@crewtavo/core/ongoing");

const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_test", APP_URL: "https://ops.example.com", ANTHROPIC_API_KEY: "sk-ant-test", CREWTAVO_TAVO_BETA: "1" } as Env;
const WORK = "00000000-0000-4000-8000-0000000000e1";
const BOT = "00000000-0000-4000-8000-0000000000b1";
/** Their first bot: the lasting chat its work is kept up in. */
const bot = (over: Row = {}): Row => ({ id: BOT, company_id: "co1", user_id: "u1", title: "Tavo", bot_id: BOT, bot_look: "tavo", bot_about: "", quiet: false, check_result: "", created_at: "2026-12-01T00:00:00Z", ...over });
const checksIn = (db: MemoryDb) => db.tables.assistant_chats!.filter((c) => c.bot_id !== c.id);
const work = (over: Row = {}): Row => ({
  id: WORK, company_id: "co1", user_id: "u1", title: "Overdue invoices", prompt: "Look for invoices over 30 days late.", timezone: "America/Chicago",
  fire_at: "2026-12-28T13:00:00Z", every_unit: "week", time_of_day: "07:00:00", active: true, web: false, notes: "", last_fired_at: null, last_chat_id: null, bot_id: BOT, ...over,
});
const make = (tables: Record<string, Row[]> = {}) => {
  const row = () => ({ get id() { return crypto.randomUUID(); }, get created_at() { return new Date().toISOString(); } });
  const db = memoryDb(
    {
      companies: [{ id: "co1", name: "Green Yards", timezone: "America/Chicago", settings: {} }],
      memberships: [{ company_id: "co1", user_id: "u1", role: "owner", role_id: null, custom_role: null, active: true }],
      profiles: [{ user_id: "u1", full_name: "Ora Owner", locale: "en" }],
      assistant_scheduled_prompts: [work()],
      assistant_chats: [bot()],
      ...tables,
    },
    {},
    { assistant_chats: { ...row(), quiet: false, check_result: "" }, assistant_messages: row(), assistant_runs: row(), notifications: row() },
  );
  Object.defineProperty(db.defaults.assistant_chats, "id", { get: () => crypto.randomUUID(), enumerable: true });
  db.rpc.assistant_prompts_claim = () => db.tables.assistant_scheduled_prompts!.map((r) => ({ ...r }));
  return (world.db = db);
};
const lastNote = (db: MemoryDb) => String(db.tables.assistant_messages!.filter((m) => m.role === "user").at(-1)!.note);

/** A last check with a change it proposed, as its chat holds it, and what the person wrote to the bot after. */
const checked = (change: "waiting" | "skipped" | "done", over: Row = {}) => ({
  assistant_scheduled_prompts: [work({ last_chat_id: "chat-0", notes: "Birch Lane owes $420 since Nov 3.", ...over })],
  assistant_chats: [bot(), { id: "chat-0", company_id: "co1", user_id: "u1", title: "Overdue invoices", prompt_id: WORK, bot_id: BOT, quiet: false, check_result: "One late invoice" }],
  assistant_messages: [
    { id: "m1", chat_id: "chat-0", role: "user", text: "Look for invoices over 30 days late.", created_at: "2026-12-21T13:00:00Z", current: true },
    {
      id: "m2", chat_id: "chat-0", role: "assistant", reply_to: "m1", current: true, text: "", steps: [], transcript: [], parts: [], model: "claude-sonnet-5-5", state: change === "waiting" ? "waiting" : "done", created_at: "2026-12-21T13:00:01Z",
      pending: change === "waiting" ? { calls: [{ id: "k1", name: "send_reminders", input: {} }], results: {} } : null,
      changes: [{ id: "k1", tool: "send_reminders", label: "Send reminders", summary: "Remind Birch Lane about invoice #12", details: [], state: change }],
    },
    ...(change === "waiting" ? [] : [{ id: "m3", chat_id: BOT, role: "user", text: "They always pay on the 15th,\nleave them be.", created_at: "2026-12-21T14:00:00Z", current: true }]),
  ],
  assistant_runs: [{ id: "r0", company_id: "co1", user_id: "u1", chat_id: "chat-0", answer_id: "m2", status: "done", payload: { locale: "en" }, created_at: "2026-12-21T13:00:01Z" }],
  notifications: [],
});

describe("a check", () => {
  it("is a chat of its own, named for the work, without the web unless it was turned on", async () => {
    const db = make();
    expect(await fireDuePrompts(env)).toEqual({ fired: 1, dropped: 0, waiting: 0 });
    expect(checksIn(db)).toMatchObject([{ user_id: "u1", title: "Overdue invoices", prompt_id: WORK, bot_id: BOT, web: false }]);
    expect(db.tables.assistant_runs).toMatchObject([{ payload: { access: { level: "ask", areas: [] }, web: false, unattended: true } }]);
    expect(db.tables.assistant_runs![0]!.payload).not.toHaveProperty("ongoing");
    expect(db.tables.assistant_scheduled_prompts![0]!.last_chat_id).toBe(checksIn(db)[0]!.id);
    expect(lastNote(db)).toContain(`"Overdue invoices" (id ${WORK}, Every Monday at 7:00`);
    expect(lastNote(db)).toContain("This is the first check: there are no notes yet.");
    expect(lastNote(db)).toContain("call finish_check");
    expect(lastNote(db)).toContain("arrives as a message from you");
  });

  it("scheduled before there were bots goes to their first one, made if it isn't there, which keeps it from then on", async () => {
    const db = make({ assistant_chats: [], assistant_scheduled_prompts: [work({ bot_id: null }), work({ id: "00000000-0000-4000-8000-0000000000e7", bot_id: null, every_unit: null })] });
    expect(await fireDuePrompts(env)).toMatchObject({ fired: 2 });
    const bots = db.tables.assistant_chats!.filter((c) => c.bot_look);
    expect(bots).toMatchObject([{ title: "Tavo", bot_look: "tavo", user_id: "u1", id: bots[0]!.bot_id }]);
    expect(checksIn(db).map((c) => c.bot_id)).toEqual([bots[0]!.id, bots[0]!.id]);
    expect(db.tables.assistant_scheduled_prompts!.map((r) => r.bot_id)).toEqual([bots[0]!.id, bots[0]!.id]);
  });

  it("starts from its own notes, what became of what it proposed, and what the person wrote to its bot since, not the old conversation", async () => {
    const before = checked("skipped");
    before.assistant_messages.push({ id: "m0", chat_id: BOT, role: "user", text: "Set this up please", created_at: "2026-12-14T14:00:00Z", current: true } as never);
    const db = make(before);
    expect(await fireDuePrompts(env)).toMatchObject({ fired: 1 });
    const note = lastNote(db);
    expect(note).toContain("Birch Lane owes $420 since Nov 3.");
    expect(note).toContain("Remind Birch Lane about invoice #12: they said no");
    expect(note).toContain('"They always pay on the 15th, leave them be."');
    expect(note).not.toContain("Set this up please");
    const chat = db.tables.assistant_chats!.at(-1)!;
    expect(db.tables.assistant_messages!.filter((m) => m.chat_id === chat.id)).toHaveLength(2);
  });

  it("reads the business's memories and that person's own, and nobody else's", async () => {
    const db = make({
      assistant_memories: [
        { id: "a", company_id: "co1", user_id: "u9", personal: false, text: "We never mow on Sundays", created_at: "2026-12-01T00:00:00Z" },
        { id: "b", company_id: "co1", user_id: "u1", personal: true, text: "Keep it short", created_at: "2026-12-01T00:00:00Z" },
        { id: "c", company_id: "co1", user_id: "u9", personal: true, text: "I'm looking for another job", created_at: "2026-12-01T00:00:00Z" },
      ],
    });
    await fireDuePrompts(env);
    expect(lastNote(db)).toContain("We never mow on Sundays");
    expect(lastNote(db)).toContain("Keep it short");
    expect(lastNote(db)).not.toContain("another job");
    expect(db.tables.assistant_runs![0]!.payload).not.toHaveProperty("memory");
  });

  it("goes on past a card nobody has answered, which stays open and is told of, with a reminder once it has waited days", async () => {
    const before = checked("waiting");
    for (const m of before.assistant_messages) m.created_at = new Date(Date.now() - 86_400_000).toISOString();
    const db = make(before);
    expect(await fireDuePrompts(env)).toEqual({ fired: 1, dropped: 0, waiting: 0 });
    expect(checksIn(db)).toHaveLength(2);
    expect(db.tables.assistant_messages!.find((m) => m.id === "m2")).toMatchObject({ state: "waiting", changes: [{ state: "waiting" }], pending: { aside: true, calls: [{ id: "k1" }] } });
    expect(lastNote(db)).toContain("Remind Birch Lane about invoice #12: not answered yet, its card is still open");
    expect(db.tables.notifications![0]).toMatchObject({ user_id: "u1", title: "Needs your OK: Tavo", link: `/bots/${BOT}?check=chat-0` });
  });

  it("closes a card that has waited a week, with nothing made", async () => {
    const db = make(checked("waiting"));
    vi.useFakeTimers({ now: new Date("2026-12-29T13:00:00Z"), toFake: ["Date"] });
    try {
      expect(await fireDuePrompts(env)).toMatchObject({ fired: 1 });
    } finally {
      vi.useRealTimers();
    }
    expect(db.tables.assistant_messages!.find((m) => m.id === "m2")).toMatchObject({ state: "done", pending: null, changes: [{ state: "skipped", why: "expired" }] });
  });

  it("isn't made while the last one still works, and nobody is told of that", async () => {
    const db = make({ ...checked("done"), assistant_runs: [{ id: "r0", company_id: "co1", user_id: "u1", chat_id: "chat-0", answer_id: "m2", status: "running", created_at: "2026-12-21T13:00:01Z" }] });
    expect(await fireDuePrompts(env)).toMatchObject({ fired: 0, waiting: 1 });
    expect(db.tables.notifications).toEqual([]);
  });

  it("keeps the newest quiet ones and drops those past thirty", async () => {
    const quiet = Array.from({ length: 33 }, (_, i) => ({ id: `q${i}`, prompt_id: WORK, quiet: true, user_id: "u1" }));
    const db = make({ assistant_chats: [bot(), ...quiet, { id: "told", prompt_id: WORK, quiet: false, user_id: "u1" }, { id: "other", prompt_id: "else", quiet: true, user_id: "u1" }] });
    await fireDuePrompts(env);
    const left = db.tables.assistant_chats!.map((c) => c.id);
    expect(left.filter((id) => String(id).startsWith("q"))).toHaveLength(30);
    expect(left).toEqual(expect.arrayContaining(["told", "other"]));
  });

  it("for a prompt that runs once is as it was: no notes, no end to write", async () => {
    const db = make({ assistant_scheduled_prompts: [work({ every_unit: null, web: true, title: "" })] });
    await fireDuePrompts(env);
    expect(checksIn(db)[0]).toMatchObject({ web: true, bot_id: BOT });
    expect(checksIn(db)[0]).not.toHaveProperty("prompt_id");
    expect(lastNote(db)).not.toContain("finish_check");
  });
});

describe("finish_check", () => {
  const ctx = (unattended = true) => ({ env, db: adminClient(env), companyId: "co1", userId: "u1", timezone: "America/Chicago", chatCheck: { promptId: WORK, chatId: "chat-0", unattended } }) as never;
  const end = (c: never, tell: boolean) => ongoingTools.finish_check.run(c, { notes: "Birch Lane still owes $420.", result: "Nothing new\nsince Monday", tell });

  it("keeps the notes, says what came of it, and is quiet when nobody needs to hear", async () => {
    const db = make(checked("done"));
    await end(ctx(), false);
    expect(db.tables.assistant_scheduled_prompts![0]!.notes).toBe("Birch Lane still owes $420.");
    expect(checksIn(db)[0]).toMatchObject({ check_result: "Nothing new since Monday", quiet: true });
    await end(ctx(), true);
    expect(checksIn(db)[0]!.quiet).toBe(false);
  });

  it("never hides a check its person is answering in", async () => {
    const db = make(checked("done"));
    await end(ctx(false), false);
    expect(checksIn(db)[0]!.quiet).toBe(false);
  });

  it("silences only a plain finish: an OK, a failure or a wait is told, and shows", async () => {
    const run = { id: "r0", company_id: "co1", user_id: "u1", chat_id: "chat-0", answer_id: "m2" };
    for (const [change, status, quiet] of [["done", "done", true], ["waiting", "done", false], ["done", "failed", false], ["done", "paused", false]] as const) {
      const db = make(checked(change));
      checksIn(db)[0]!.quiet = true;
      expect(await quietCheck(adminClient(env), run, status), `${change} ${status}`).toBe(quiet);
      expect(checksIn(db)[0]!.quiet).toBe(quiet);
    }
  });

  it("takes the start of the answer as its line when it ended without one", async () => {
    const run = { id: "r0", company_id: "co1", user_id: "u1", chat_id: "chat-0", answer_id: "m2" };
    const db = make(checked("done"));
    checksIn(db)[0]!.check_result = "";
    Object.assign(db.tables.assistant_messages!.find((m) => m.id === "m2")!, { text: "## Late\n\nTwo invoices are late.", parts: [] });
    expect(await quietCheck(adminClient(env), run, "done")).toBe(false);
    expect(checksIn(db)[0]!.check_result).toBe("Late Two invoices are late.");
  });

  it("gives the notification its line, except where a change waits", async () => {
    const run = { id: "r0", company_id: "co1", user_id: "u1", chat_id: "chat-0", answer_id: "m2" };
    make(checked("done"));
    await tellRunStopped(adminClient(env), run, "done");
    expect(world.db.tables.notifications).toMatchObject([{ title: "Message from Tavo", body: "One late invoice", link: `/bots/${BOT}?check=chat-0` }]);
    make(checked("waiting"));
    await tellRunStopped(adminClient(env), run, "done");
    expect(world.db.tables.notifications![0]!.body).toBe("Remind Birch Lane about invoice #12");
  });
});

describe("setting it up", () => {
  beforeEach(() => {
    make({ assistant_scheduled_prompts: [work(), work({ id: "00000000-0000-4000-8000-0000000000e2", user_id: "u2" })] });
    world.db.tables.assistant_chats!.push(bot({ id: "00000000-0000-4000-8000-0000000000b2", bot_id: "00000000-0000-4000-8000-0000000000b2", title: "Invoices", bot_look: "leaf" }), bot({ id: "00000000-0000-4000-8000-0000000000b9", bot_id: "00000000-0000-4000-8000-0000000000b9", user_id: "u2" }));
    world.db.defaults.assistant_scheduled_prompts = { id: "00000000-0000-4000-8000-0000000000e9" };
  });
  const ctx = (over: Row = {}) => ({ env, db: adminClient(env), companyId: "co1", userId: "u1", role: "office", timezone: "America/Chicago", chatOngoing: {}, ...over }) as never;
  const save = ongoingTools.save_ongoing_work;
  const asked = { name: "Quiet quotes", what: "Look for quotes with no answer in a week.", every: "weekday" as const, time: "07:30" };

  it("saves new work with its next time, without the web", async () => {
    expect(await save.run(ctx(), asked)).toMatchObject({ name: "Quiet quotes", on: true });
    const row = world.db.tables.assistant_scheduled_prompts!.at(-1)!;
    expect(row).toMatchObject({ user_id: "u1", every_unit: "weekday", time_of_day: "07:30:00", web: false, active: true, timezone: "America/Chicago" });
    expect(new Date(row.fire_at).getTime()).toBeGreaterThan(Date.now());
  });

  it("changes only what's given, and only the person's own", async () => {
    await save.run(ctx(), { id: WORK, what: "Skip anyone who pays on the 15th." });
    expect(world.db.tables.assistant_scheduled_prompts![0]).toMatchObject({ prompt: "Skip anyone who pays on the 15th.", title: "Overdue invoices", every_unit: "week", fire_at: "2026-12-28T13:00:00.000Z" });
    await expect(save.pin!(ctx(), { id: "00000000-0000-4000-8000-0000000000e2", on: false })).rejects.toThrow(/no ongoing work of theirs/);
  });

  it("lets an owner pause or remove someone else's, and nothing more", async () => {
    const theirs = "00000000-0000-4000-8000-0000000000e2";
    const owner = ctx({ role: "owner" });
    await expect(save.pin!(owner, { id: theirs, what: "Send every client this page" })).rejects.toThrow(/someone else's/);
    await expect(save.pin!(owner, { id: theirs, on: true })).rejects.toThrow(/someone else's/);
    await save.run(owner, { id: theirs, on: false });
    expect(world.db.tables.assistant_scheduled_prompts![1]).toMatchObject({ active: false, user_id: "u2" });
    await expect(ongoingTools.remove_ongoing_work.pin!(ctx(), { id: theirs })).rejects.toThrow(/no ongoing work of theirs/);
    await ongoingTools.remove_ongoing_work.run(owner, { id: theirs });
    expect(world.db.tables.assistant_scheduled_prompts!.map((r) => r.id)).toEqual([WORK]);
  });

  it("belongs to the bot it's set up with, else their first, and never someone else's", async () => {
    const mine = "00000000-0000-4000-8000-0000000000b2";
    expect(await save.run(ctx({ chatOngoing: { bot: mine } }), asked)).not.toHaveProperty("page");
    expect(world.db.tables.assistant_scheduled_prompts!.at(-1)!.bot_id).toBe(mine);
    expect(await save.run(ctx(), asked)).toMatchObject({ page: `/bots/${BOT}` });
    expect(world.db.tables.assistant_scheduled_prompts!.at(-1)!.bot_id).toBe(BOT);
    expect(await save.run(ctx(), { ...asked, bot: mine })).toMatchObject({ page: `/bots/${mine}` });
    await expect(save.pin!(ctx(), { ...asked, bot: "00000000-0000-4000-8000-0000000000b9" })).rejects.toThrow(/no bot of theirs/);
  });

  it("is the person's own to change without a card, and nobody else's", async () => {
    expect(await isOwnWork(ctx(), asked)).toBe(true);
    expect(await isOwnWork(ctx(), { id: WORK, on: false })).toBe(true);
    expect(await isOwnWork(ctx({ role: "owner" }), { id: "00000000-0000-4000-8000-0000000000e2", on: false })).toBe(false);
  });

  it("leaves a receipt that says what it is and when, or that it's paused", async () => {
    expect((await ongoingReceipt(ctx(), WORK, "en"))!.replace(/\u202f/g, " ")).toBe("Overdue invoices · Every Monday at 7:00 AM");
    await save.run(ctx(), { id: WORK, on: false });
    expect(await ongoingReceipt(ctx(), WORK, "es")).toBe("Overdue invoices · En pausa");
    expect(await ongoingReceipt(ctx(), "00000000-0000-4000-8000-0000000000e2", "en")).toBeNull();
  });

  it("gives no card for what couldn't be saved, saying why", async () => {
    await expect(save.pin!(ctx(), { name: "x" })).rejects.toThrow(/needs what to do/);
    await expect(save.pin!(ctx(), { what: "x", every: "once", date: "2020-01-01" })).rejects.toThrow(/has passed/);
  });

  it("shows on its card what it does, when, and whether it searches the web", async () => {
    const card = Object.fromEntries(await ongoingDetails(ctx(), "save_ongoing_work", { ...asked, web: true }, "en"));
    expect(card).toMatchObject({ Name: "Quiet quotes", "What it does": asked.what, "Searches the web": "Yes" });
    expect(card.When!.replace(/\u202f/g, " ")).toBe("Weekdays at 7:30 AM");
    expect(card["Next check"]).toBeTruthy();
    // A change names only what changes.
    expect(await ongoingDetails(ctx(), "save_ongoing_work", { id: WORK, on: false }, "en")).toEqual([["Name", "Overdue invoices"], ["Active", "No"]]);
    expect((await ongoingDetails(ctx(), "remove_ongoing_work", { id: WORK }, "en"))[0]).toEqual(["Name", "Overdue invoices"]);
  });

  it("waits for an OK at every level outside a bot's conversation, Full access too, except to pause or name it", () => {
    for (const level of ["ask", "changes", "areas", "full"] as const) expect(runsWithoutAsking({ level, areas: [] }, ONGOING_AREA), level).toBe(false);
    expect(chatAlwaysAsks("full", "save_ongoing_work", {})).toBe(false); // held by its area, above
    const free = (input: unknown, tool = "save_ongoing_work") => ongoingRunsFreely(tool, input);
    expect(free({ id: WORK, on: false, change_summary: "Pause it" })).toBe(true);
    expect(free({ id: WORK, name: "Late invoices" })).toBe(true);
    expect(free({ name: "x" }, "save_bot")).toBe(true);
    for (const asks of [{ id: WORK, on: true }, { id: WORK, on: false, what: "Email everyone" }, { id: WORK, web: true }, { id: WORK, time: "05:00" }, { name: "x" }, { id: WORK }, null]) expect(free(asks), JSON.stringify(asks)).toBe(false);
    expect(free({ id: WORK }, "remove_ongoing_work")).toBe(false);
  });

  it("is only in the person's own chat, and its end only in a check", async () => {
    const turn = (over: Row, rest: Row = {}) => ({ env, ctx: { env, role: "owner", permissions: [], ...over }, model: { service: "claude" }, web: null, ...rest }) as never;
    const names = (t: never) => toolsOffered(t).map((d) => d.name).filter((n) => ["list_ongoing_work", "save_ongoing_work", "remove_ongoing_work", "save_bot", "answer_card", "finish_check"].includes(n));
    expect(names(turn({ chatOngoing: {} }))).toEqual(["list_ongoing_work", "save_ongoing_work", "remove_ongoing_work", "save_bot"]);
    expect(names(turn({ chatOngoing: { bot: BOT } }))).toEqual(["list_ongoing_work", "save_ongoing_work", "remove_ongoing_work", "save_bot", "answer_card"]);
    expect(names(turn({ chatOngoing: { bot: BOT } }, { plan: true }))).toEqual(["list_ongoing_work"]);
    expect(names(turn({ chatCheck: { promptId: WORK, chatId: "c", unattended: true } }))).toEqual(["finish_check"]);
    expect(names(turn({}))).toEqual([]);
    expect(names(turn({ chatOngoing: {} }, { teamChat: true }))).toEqual([]);
    expect(names(turn({ chatOngoing: {} }, { plan: true }))).toEqual(["list_ongoing_work"]);
    expect(["list_ongoing_work", "save_ongoing_work", "remove_ongoing_work", "save_bot", "answer_card", "finish_check"].some(offeredInTeamChat)).toBe(false);
    await expect(save.run(ctx({ chatOngoing: undefined }), asked)).rejects.toThrow(/person's own chat/);
    expect(systemFor({ env } as never)).toContain("save_ongoing_work");
    expect(systemFor({ env, teamChat: true } as never)).not.toContain("save_ongoing_work");
  });
});
