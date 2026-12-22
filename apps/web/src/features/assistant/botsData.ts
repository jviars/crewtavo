/**
 * Tavo Bot's reads (core ongoing.ts): a person's bots with the last thing said in each, and what a
 * bot's checks told them, which its conversation shows between their messages. A check is a chat of
 * its own (assistant_chats.bot_id), so each one's messages are kept where any chat's are.
 */
import { BOOKKEEPING_STEPS, type ChatMessage } from "@crewtavo/core/assistantChat";
import type { BotRow } from "@crewtavo/core/ongoing";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { api, supabase, unwrap } from "@/lib/api";
import { dateLocale, dateIn, formatTime } from "@/lib/format";
import { useSession } from "@/lib/session";
import { t } from "@/lib/i18n";
import { assistantKeys, isAnswering, MESSAGE_FIELDS } from "./data";
import type { Exchange } from "./Thread";

/** Under the chats' key: an answer that ends reads these again too (data.ts). */
const botsKey = (company: string) => [...assistantKeys.chats(company), "bots"] as const;

export function useBots(enabled = true) {
  const { company } = useSession();
  return useQuery({
    queryKey: botsKey(company.id),
    enabled,
    refetchInterval: (query) => (query.state.data?.some((bot) => bot.working) ? 5_000 : 15_000),
    queryFn: async () => (await api.get<{ bots: BotRow[] }>("/assistant/bots")).bots,
  });
}

/**
 * Whether a bot has said something its person hasn't seen, for the dot beside Tavo Bot in the sidebar.
 * Read from the bell's own list (Notifications.tsx keeps it fresh), so the dot costs no read of its own.
 */
export function useBotsUnread(): boolean {
  const { company, userId } = useSession();
  const { data } = useQuery<Array<{ kind: string; link: string | null; read_at: string | null }>>({ queryKey: ["notifications", company.id, userId], enabled: false });
  return Boolean(data?.some((n) => n.kind === "tavo" && !n.read_at && n.link?.startsWith("/bots/")));
}

/** One check of a bot's ongoing work, as its conversation shows it. */
export interface BotCheck {
  id: string;
  /** The work's name. */
  title: string;
  created_at: string;
  /** Its answer as last read. While it's being carried on here, the check's own messages are newer. */
  answer: ChatMessage | null;
  /** Going on, or waiting for Crewtavo to be open. */
  open: boolean;
}

/** The newest checks are shown; older ones are in what the bot remembers. */
const CHECKS_SHOWN = 30;

export function useBotChecks(botId: string) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: [...botsKey(company.id), botId, "checks"],
    refetchInterval: 10_000,
    queryFn: async (): Promise<BotCheck[]> => {
      const rows = unwrap(
        await supabase()
          .from("assistant_chats")
          .select(`id, title, created_at, assistant_messages(${Object.keys(MESSAGE_FIELDS).join(", ")}), assistant_runs(status)`)
          .eq("bot_id", botId)
          .neq("id", botId)
          .eq("quiet", false)
          .order("created_at", { ascending: false })
          .limit(CHECKS_SHOWN),
      ) as unknown as Array<{ id: string; title: string; created_at: string; assistant_messages: ChatMessage[]; assistant_runs: Array<{ status: string }> }>;
      return rows.reverse().map((row) => {
        const messages = [...row.assistant_messages].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
        // Left alone while an answer streams into them, as any chat's are.
        if (!isAnswering(row.id)) queryClient.setQueryData(assistantKeys.messages(company.id, row.id), messages);
        return { id: row.id, title: row.title, created_at: row.created_at, answer: answerOf(messages), open: row.assistant_runs.some((run) => run.status === "running" || run.status === "paused") };
      });
    },
  });
}

/** A check's answer: the one that stands. */
export const answerOf = (messages: readonly ChatMessage[]): ChatMessage | null => messages.filter((m) => m.role === "assistant" && m.current !== false).at(-1) ?? null;

/**
 * Whether a check has something to show yet. One still being written isn't shown: most come to
 * nothing new, and a message that starts and then goes away would say something had. One its person
 * has decided on stays where it was while it carries on.
 */
export const checkShows = (answer: ChatMessage | null): boolean => Boolean(answer) && (answer!.state !== "working" || answer!.changes.length > 0 || Boolean(answer!.questions?.length));

export function useBotActions() {
  const { company, userId } = useSession();
  const queryClient = useQueryClient();
  const again = useCallback(() => queryClient.invalidateQueries({ queryKey: botsKey(company.id), exact: true }), [queryClient, company.id]);
  return {
    /** Another bot, or with `first` the one everyone starts with. Resolves to its id once it's in the list. */
    make: useCallback(
      async (first = false) => {
        const { id } = await api.post<{ id: string }>("/assistant/bots", { first });
        await again();
        return id;
      },
      [again],
    ),
    /** Auto on or off: whether what they plainly ask it for waits for an Approve. */
    auto: useCallback(
      async (id: string, on: boolean) => {
        await api.post(`/assistant/bots/${id}/auto`, { on });
        await again();
      },
      [again],
    ),
    /** Its conversation is open and looked at: nothing in it is new any more, here or on the bell. */
    seen: useCallback(
      async (id: string) => {
        await api.post(`/assistant/bots/${id}/seen`, {});
        await Promise.all([again(), queryClient.invalidateQueries({ queryKey: ["notifications", company.id, userId] })]);
      },
      [again, queryClient, company.id, userId],
    ),
  };
}

/** What an answer said, cut where it went off to do something or asked for an OK: "On it." and, once it had looked, what it found, each a message of its own. */
export function bubblesOf(answer: Pick<ChatMessage, "text" | "steps" | "changes">): string[] {
  const cuts = [...new Set([...answer.steps.filter((step) => !BOOKKEEPING_STEPS.has(step.tool)), ...answer.changes].map((did) => did.at ?? 0))].sort((a, b) => a - b);
  return [0, ...cuts].map((from, i) => answer.text.slice(from, cuts[i]).trim()).filter(Boolean);
}

/** One stretch of a bot's conversation: something its person wrote with its answer, or what a check told them. */
export type BotItem = { at: string; until: string; key: string } & ({ exchange: Exchange; check?: undefined } | { check: BotCheck; exchange?: undefined });

/** The person's messages and the checks as the one conversation they are, oldest first. */
export function botItems(exchanges: readonly Exchange[], checks: readonly BotCheck[]): BotItem[] {
  const items: BotItem[] = [
    ...exchanges.map((exchange) => ({ at: exchange.question.created_at, until: exchange.shown?.created_at ?? exchange.question.created_at, key: exchange.question.id, exchange })),
    ...checks.map((check) => ({ at: check.created_at, until: check.created_at, key: check.id, check })),
  ];
  return items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** Whether the time is said over an item: the first, one on another day, one an hour or more after what's before it, and every check, which came on its own. */
export function saysWhen(item: BotItem, before: BotItem | undefined, timeZone: string): boolean {
  if (!before || item.check) return true;
  return dateIn(item.at, timeZone) !== dateIn(before.until, timeZone) || Date.parse(item.at) - Date.parse(before.until) >= HOUR;
}

const daysAgo = (at: string, timeZone: string, now: Date) => Math.round((Date.parse(dateIn(now, timeZone)) - Date.parse(dateIn(at, timeZone))) / DAY);

/** "Today 7:02 AM", "Yesterday 7:01 AM", "Thursday 7:01 AM", "Dec 3, 7:01 AM": the line over what was said then. */
export function whenSaid(at: string, timeZone: string, now = new Date()): string {
  const time = formatTime(at, timeZone);
  const days = daysAgo(at, timeZone, now);
  if (days <= 0) return t("Today {time}", { time });
  if (days === 1) return t("Yesterday {time}", { time });
  if (days < 7) return `${capital(new Date(at).toLocaleDateString(dateLocale(), { weekday: "long", timeZone }))} ${time}`;
  return `${new Date(at).toLocaleDateString(dateLocale(), { month: "short", day: "numeric", timeZone })}, ${time}`;
}

/** The same in a list's corner: the time today, then the day, then the date. */
export function whenShort(at: string, timeZone: string, now = new Date()): string {
  const days = daysAgo(at, timeZone, now);
  if (days <= 0) return formatTime(at, timeZone);
  if (days === 1) return t("Yesterday");
  if (days < 7) return capital(new Date(at).toLocaleDateString(dateLocale(), { weekday: "short", timeZone }));
  return new Date(at).toLocaleDateString(dateLocale(), { month: "short", day: "numeric", timeZone });
}

/** A day's name starts a line here, which Spanish writes small. */
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
