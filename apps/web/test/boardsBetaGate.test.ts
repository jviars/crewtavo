/**
 * Boards are the Tavo beta's: with the server's switch off, /assistant/boards and a board's own
 * address are a page that isn't there, and nothing on them runs. No read of the boards, no board.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ beta: false, boardReads: 0, boardsReads: 0 }));

vi.mock("../src/lib/session", () => ({
  useSession: () => ({ company: { id: "co" }, userId: "u1", role: "owner", permissions: [], config: { features: { tavoBeta: state.beta } } }),
}));
vi.mock("../src/features/assistant/boardData", async (original) => ({
  ...(await original<typeof import("../src/features/assistant/boardData")>()),
  useBoards: () => {
    state.boardsReads++;
    return { data: [], error: null, refetch: () => undefined };
  },
  useBoard: () => {
    state.boardReads++;
    throw new Error("A board was read with the beta off.");
  },
}));

const { BoardsPage } = await import("../src/features/assistant/BoardsPage");
const { BoardPage } = await import("../src/features/assistant/BoardPage");

function render(element: ReactElement, at: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [at] }, element)));
}

describe("boards with the Tavo beta off", () => {
  it("are a page that isn't there, and read nothing", () => {
    state.beta = false;
    const list = render(createElement(BoardsPage), "/assistant/boards");
    expect(list).toContain("Page not found");
    expect(list).not.toContain("New board");
    const one = render(createElement(BoardPage), "/assistant/boards/8b000000-0000-4000-8000-000000000010");
    expect(one).toContain("Page not found");
    expect(state.boardsReads).toBe(0);
    expect(state.boardReads).toBe(0);
  });

  it("are the list itself with the beta on", () => {
    state.beta = true;
    const list = render(createElement(BoardsPage), "/assistant/boards");
    expect(list).toContain("New board");
    expect(list).not.toContain("Page not found");
    expect(state.boardsReads).toBeGreaterThan(0);
  });
});
