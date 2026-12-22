/**
 * Opening a board, a website or a spreadsheet from wherever its card or link is, and what Close goes
 * back to: the screen it was opened from. From one to another (a board to its website, say), Close
 * still goes back to where the first was opened. With nothing known, from a link in an email say, it
 * goes to the project's own chat, or to the list.
 */
import { useCallback } from "react";
import { useLocation, useNavigate, type Location } from "react-router-dom";

export interface OpenedFrom {
  from?: string;
}

/** The screens that fill the page beside a chat and close back to it. */
const FULL_SCREENS = /^\/assistant\/(boards\/|sheet)/;

/** What an opened screen is told about where it was opened: kept as it was from one such screen to the next. */
export function openedFrom(location: Pick<Location, "pathname" | "search" | "state">): OpenedFrom {
  if (FULL_SCREENS.test(location.pathname)) return { from: fromOf(location.state) };
  return { from: `${location.pathname}${location.search}` };
}

/** The screen in Crewtavo a full screen was opened from, if it was told. */
function fromOf(state: unknown): string | undefined {
  const from = state && typeof state === "object" ? (state as OpenedFrom).from : undefined;
  return typeof from === "string" && /^\/(?!\/)/.test(from) && !FULL_SCREENS.test(from) ? from : undefined;
}

/** Where Close goes. */
export function closesTo(state: unknown, chatId: string | null, list = "/assistant/boards"): string {
  return fromOf(state) ?? (chatId ? `/assistant/${chatId}` : list);
}

/** Opens a board, a website or a spreadsheet, so that its Close comes back here. */
export function useOpenScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  return useCallback((to: string) => navigate(to, { state: openedFrom(location), viewTransition: true }), [navigate, location]);
}
