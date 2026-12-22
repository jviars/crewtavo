/**
 * Opening a board, a website or a spreadsheet from wherever its card or link is, and what Close goes
 * back to: the screen it was opened from. From one to another (a board to its website, say), Close
 * still goes back to where the first was opened. With nothing known, from a link in an email say, it
 * goes to the project's own chat, or to the list.
 */
import { createContext, useCallback, useContext } from "react";
import { drawnOn, type ChatMessage, type ChatQuestion } from "@crewtavo/core/assistantChat";
import { useLocation, useNavigate, type Location } from "react-router-dom";

export interface OpenedFrom {
  from?: string;
  /** The chat it was opened from, wherever that chat was showing: the panel beside another screen, say. */
  chat?: string;
}

const CHAT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The screens that fill the page beside a chat and close back to it. */
const FULL_SCREENS = /^\/assistant\/(boards\/|sheet)/;

/** What an opened screen is told about where it was opened: kept as it was from one such screen to the next. */
export function openedFrom(location: Pick<Location, "pathname" | "search" | "state">, chatId?: string | null): OpenedFrom {
  const full = FULL_SCREENS.test(location.pathname);
  const chat = chatId ?? (full ? openedFromChat(location.state) : null);
  return { from: full ? fromOf(location.state) : `${location.pathname}${location.search}`, ...(chat ? { chat } : {}) };
}

/** The screen in Crewtavo a full screen was opened from, if it was told. */
function fromOf(state: unknown): string | undefined {
  const from = state && typeof state === "object" ? (state as OpenedFrom).from : undefined;
  return typeof from === "string" && /^\/(?!\/)/.test(from) && !FULL_SCREENS.test(from) ? from : undefined;
}

/** The chat a full screen was opened from, when it was one: it stays beside what it opened. */
export function openedFromChat(state: unknown): string | null {
  const chat = state && typeof state === "object" ? (state as OpenedFrom).chat : undefined;
  if (typeof chat === "string" && CHAT_ID.test(chat)) return chat;
  return /^\/assistant\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[?#]|$)/i.exec(fromOf(state) ?? "")?.[1] ?? null;
}

/**
 * The board to open for a question answered on one: where its answer drew, and only then the board the
 * question was given. Null when there's none to go to, or it's the one the chat is `beside` already.
 */
export function boardToOpen(question: Pick<ChatQuestion, "board_id">, answer: Pick<ChatMessage, "steps"> | null, beside?: string | null): string | null {
  const board = drawnOn(answer) ?? question.board_id ?? null;
  return board === beside ? null : board;
}

/** Where Close goes. */
export function closesTo(state: unknown, chatId: string | null, list = "/assistant/boards"): string {
  return fromOf(state) ?? (chatId ? `/assistant/${chatId}` : list);
}

/** The chat the cards and links in a thread belong to, so that what they open keeps it beside. */
export const InChat = createContext<string | null>(null);

/** Opens a board, a website or a spreadsheet, so that its Close comes back here and the chat it's opened from stays beside it. */
export function useOpenScreen(chatId?: string | null) {
  const navigate = useNavigate();
  const location = useLocation();
  const around = useContext(InChat);
  const chat = chatId ?? around;
  return useCallback((to: string) => navigate(to, { state: openedFrom(location, chat), viewTransition: true }), [navigate, location, chat]);
}
