/**
 * Ongoing work: what Tavo keeps up by itself between chats (public.assistant_scheduled_prompts). When
 * its next check is, and how its rhythm reads, for the API's scheduler and Tavo's own tools for it.
 * And the bots that keep it up (Tavo Bot): each a lasting chat its person texts, where every check
 * that has something to say arrives as a message. There are no forms for any of it: a person tells
 * the bot, and these tools are how it does what it's told.
 */
import { formatter } from "./format";
import { msg, type Translate } from "./i18n";
import { addDays, localDate, zonedTimeToUtc } from "./time";

/** How often it's looked at. Never more than daily: each check is a full answer on the company's AI. */
export const ONGOING_EVERY = ["weekday", "day", "week", "month", "once"] as const;
export type OngoingEvery = (typeof ONGOING_EVERY)[number];

/** The longest its name, what it's asked, the notes Tavo leaves itself, and a check's one line may be, as the database holds them. */
export const ONGOING_TITLE_CHARS = 80;
export const ONGOING_ASK_CHARS = 4000;
export const ONGOING_NOTES_CHARS = 4000;
export const CHECK_RESULT_CHARS = 300;

/** The tools for it in the person's own chat, and the one that ends each check. */
export const ONGOING_TOOLS: readonly string[] = ["list_ongoing_work", "save_ongoing_work", "remove_ongoing_work", "save_bot"];
export const CHECK_TOOL = "finish_check";

/** A bot's face, as the database holds it (assistant_chats.bot_look). A person's first bot is always tavo, and nobody has two of that. */
export const BOT_LOOKS = ["tavo", "leaf", "drop", "sun", "stone", "flower", "cloud", "acorn"] as const;
export type BotLook = (typeof BOT_LOOKS)[number];
export const BOT_NAME_CHARS = 40;
export const BOT_ABOUT_CHARS = 1000;
/** The most bots one person keeps. */
export const BOTS_MOST = 12;
/** What a person's first bot is called, and one that hasn't been told yet what it's for: it names itself then. */
export const FIRST_BOT_NAME = "Tavo";
export const NEW_BOT_NAME = "New bot";

/** Where a bot's conversation is, at one of its checks when that's what is meant. */
export const botPath = (bot: string, check?: string | null) => `/bots/${bot}${check && check !== bot ? `?check=${check}` : ""}`;

/** A bot as the list beside its conversation shows it (GET /assistant/bots). */
export interface BotRow {
  id: string;
  name: string;
  look: BotLook;
  /** The last thing said in it, by either, as plain words; empty when there's nothing yet. */
  last: string;
  last_at: string;
  /** Something of its own waits for its person's OK or answer. */
  waiting: boolean;
  working: boolean;
  /** It has said something since they last had it open. */
  unread: boolean;
}

/**
 * Changes to a bot and its work that run as soon as they're asked for, where every other waits for an
 * OK: the ones that can only make it do less, or that say what it's called and what it should
 * remember. Pausing is taken back with a word, and a check writes in the same notes by itself.
 * Anything that sets work going, changes what it does or when, or removes it, asks.
 */
export function ongoingRunsFreely(tool: string, input: unknown): boolean {
  const given = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (tool === "save_bot") return true;
  if (tool !== "save_ongoing_work" || typeof given.id !== "string") return false;
  const changes = Object.keys(given).filter((key) => !["id", "company_id", "change_summary"].includes(key) && given[key] !== undefined);
  return changes.length > 0 && changes.every((key) => key === "notes" || key === "name" || (key === "on" && given.on === false));
}

export interface OngoingTimes {
  every: OngoingEvery;
  /** HH:MM where the business is. */
  time: string;
  /** Every week: which day, 0 is Sunday. */
  weekday?: number;
  /** Every month: which day, 1 to 28, so every month has it. */
  monthDay?: number;
  /** Once: its day. */
  date?: string;
}

const dayOfWeek = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** The first check from now on, or null when there's none ahead (once, on a day that has passed). */
export function firstCheck(when: OngoingTimes, timezone: string, now = new Date()): Date | null {
  const ahead = (date: string) => {
    const at = zonedTimeToUtc(date, when.time, timezone);
    return at.getTime() > now.getTime() ? at : null;
  };
  if (when.every === "once") return when.date ? ahead(when.date) : null;
  const today = localDate(now, timezone);
  for (let days = 0; days <= 62; days++) {
    const date = addDays(today, days);
    const day = dayOfWeek(date);
    const falls =
      when.every === "day" ||
      (when.every === "weekday" && day > 0 && day < 6) ||
      (when.every === "week" && day === (when.weekday ?? 1)) ||
      (when.every === "month" && Number(date.slice(8)) === (when.monthDay ?? 1));
    const at = falls ? ahead(date) : null;
    if (at) return at;
  }
  return null;
}

/** What a row says of its times, as firstCheck takes them. */
export function timesOf(row: { every_unit: string | null; time_of_day: string; fire_at: string; timezone: string }): OngoingTimes {
  const date = localDate(new Date(row.fire_at), row.timezone);
  return { every: (row.every_unit ?? "once") as OngoingEvery, time: row.time_of_day.slice(0, 5), weekday: dayOfWeek(date), monthDay: Math.min(Number(date.slice(8)), 28), date };
}

/** Its rhythm in words: "Every Monday at 8:00 AM". */
export function rhythmWords(when: OngoingTimes, t: Translate): string {
  const f = formatter(t.locale);
  // The clock time alone, whatever the zone: noon-day UTC stands in for the day.
  const time = f.time(new Date(`2026-01-05T${when.time}:00Z`), "UTC");
  switch (when.every) {
    case "weekday": return t(msg("Weekdays at {time}"), { time });
    case "day": return t(msg("Every day at {time}"), { time });
    case "week": return t(msg("Every {weekday} at {time}"), { weekday: f.weekday(when.weekday ?? 1), time });
    case "month": return t(msg("Every month on day {day} at {time}"), { day: when.monthDay ?? 1, time });
    case "once": return t(msg("Once, {when}"), { when: `${f.day(new Date(`${when.date}T12:00:00Z`), "UTC")}, ${time}` });
  }
}
