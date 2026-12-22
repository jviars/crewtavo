/**
 * Tavo Bot (features/assistant/botsData.ts): one answer as the messages it was said in, a person's
 * words and a bot's checks as one conversation, the times over them, and the faces' colors.
 */
import { BOT_LOOKS } from "@crewtavo/core/ongoing";
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import type { ChatMessage } from "@crewtavo/core/assistantChat";
import { afterEach, describe, expect, it } from "vitest";
import { BOT_COLORS } from "../src/features/assistant/BotFace";
import { answerOf, botItems, bubblesOf, checkShows, saysWhen, whenSaid, whenShort, type BotCheck } from "../src/features/assistant/botsData";
import type { Exchange } from "../src/features/assistant/Thread";

const NEW_YORK = "America/New_York";
/** A clock time's narrow space, as an ordinary one. */
const plain = (words: string) => words.replace(/ /g, " ");
const step = (tool: string, at: number) => ({ tool, label: tool, ok: true, at }) as ChatMessage["steps"][number];
const change = (at?: number) => ({ id: "c", tool: "send_reminders", status: "skipped", ...(at === undefined ? {} : { at }) }) as unknown as ChatMessage["changes"][number];
const answer = (over: Partial<ChatMessage>) => ({ id: "a", role: "assistant", state: "done", text: "", steps: [], changes: [], questions: null, current: true, ...over }) as unknown as ChatMessage;
const exchange = (id: string, asked: string, answered?: string) => ({ question: { id, created_at: asked }, tries: [], turns: [], shown: answered ? { created_at: answered } : undefined }) as unknown as Exchange;
const check = (id: string, at: string): BotCheck => ({ id, title: "Late invoices", created_at: at, answer: null, open: false });

afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

describe("an answer as messages", () => {
  const said = "On it. Three are late.";

  it("is cut where the bot went off to look something up, and not where it only kept its own notes", () => {
    expect(bubblesOf({ text: said, steps: [step("list_invoices", 6)], changes: [] })).toEqual(["On it.", "Three are late."]);
    expect(bubblesOf({ text: said, steps: [step("remember", 6)], changes: [] })).toEqual([said]);
  });

  it("is cut where it asked for an OK, one that was skipped too, which leaves no step behind", () => {
    expect(bubblesOf({ text: "I can remind them. No problem, I'll leave it.", steps: [], changes: [change(18)] })).toEqual(["I can remind them.", "No problem, I'll leave it."]);
  });

  it("says nothing twice or empty when it looked several things up before a word", () => {
    expect(bubblesOf({ text: "Three are late.", steps: [step("list_invoices", 0), step("list_clients", 0)], changes: [change()] })).toEqual(["Three are late."]);
    expect(bubblesOf({ text: "", steps: [step("list_invoices", 0)], changes: [] })).toEqual([]);
  });
});

describe("a check in the conversation", () => {
  it("shows once it has something to say or to ask, never while it's still looking", () => {
    expect(checkShows(null)).toBe(false);
    expect(checkShows(answer({ state: "working" }))).toBe(false);
    expect(checkShows(answer({ state: "working", changes: [change(4)] }))).toBe(true);
    expect(checkShows(answer({ state: "done" }))).toBe(true);
    expect(checkShows(answer({ state: "failed" }))).toBe(true);
  });

  it("is the answer that stands", () => {
    expect(answerOf([answer({ id: "old", current: false }), answer({ id: "new" })])?.id).toBe("new");
    expect(answerOf([])).toBeNull();
  });

  it("sits among what its person wrote, by when each happened, with its own time over it", () => {
    const items = botItems([exchange("q1", "2026-12-21T14:00:00Z", "2026-12-21T14:00:20Z"), exchange("q2", "2026-12-21T14:30:00Z", "2026-12-21T14:30:10Z"), exchange("q3", "2026-12-21T16:00:00Z")], [check("k1", "2026-12-21T14:10:00Z")]);
    expect(items.map((item) => item.key)).toEqual(["q1", "k1", "q2", "q3"]);
    // The first, the check, and the one that came an hour later; not the one twenty minutes on.
    expect(items.map((item, i) => saysWhen(item, items[i - 1], NEW_YORK))).toEqual([true, true, false, true]);
  });

  it("has the time said again on another day where the business is, however close", () => {
    const [late, early] = botItems([exchange("q1", "2026-12-22T04:50:00Z", "2026-12-22T04:51:00Z"), exchange("q2", "2026-12-22T05:05:00Z")], []);
    expect(saysWhen(early!, late, NEW_YORK)).toBe(true);
    expect(saysWhen(early!, late, "America/Los_Angeles")).toBe(false);
  });
});

describe("when something was said", () => {
  const now = new Date("2026-12-21T20:00:00Z");
  const at = (when: string) => [plain(whenSaid(when, NEW_YORK, now)), plain(whenShort(when, NEW_YORK, now))];

  it("reads as people say it, by the day where the business is", () => {
    expect(at("2026-12-21T12:02:00Z")).toEqual(["Today 7:02 AM", "7:02 AM"]);
    expect(at("2026-12-21T04:59:00Z")).toEqual(["Yesterday 11:59 PM", "Yesterday"]);
    expect(at("2026-12-17T12:01:00Z")).toEqual(["Thursday 7:01 AM", "Thu"]);
    expect(at("2026-12-03T12:01:00Z")).toEqual(["Dec 3, 7:01 AM", "Dec 3"]);
  });

  it("starts with a capital in Spanish, whose days are written small", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(at("2026-12-17T12:01:00Z")[0]).toMatch(/^Jueves /);
  });
});

describe("a bot's color", () => {
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };

  it("is dark enough for white words on it, whichever face it has", () => {
    for (const look of BOT_LOOKS) expect(1.05 / (light(BOT_COLORS[look]) + 0.05), look).toBeGreaterThanOrEqual(4.5);
  });
});
