/** The board question card: acting on the board, not picking one of the usual written choices. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BoardGateDock } from "../src/features/assistant/AgentDocks";

describe("a question answered on the board", () => {
  it("says what Tavo waits for and offers only opening the board", () => {
    const html = renderToStaticMarkup(
      createElement(BoardGateDock, {
        question: { id: "q1", call_id: "c1", question: "Pick a direction or pin what should change.", options: [], multi_select: false, on_board: true, board_id: "board-1", state: "waiting" },
        onOpenBoard: () => undefined,
      }),
    );
    expect(html).toContain("Tavo is waiting on the board");
    expect(html).toContain("Pick a direction or pin what should change.");
    expect(html).toContain("Open the board to carry on");
    expect(html).not.toContain("Type your own");
    expect(html).not.toContain("Skip");
  });

  it("marks the button for hiding on a computer when its board is already beside the chat", () => {
    const question = { id: "q1", call_id: "c1", question: "Which one?", options: [], multi_select: false, on_board: true, board_id: "board-1", state: "waiting" as const };
    const card = (beside: boolean) => renderToStaticMarkup(createElement(BoardGateDock, { question, beside, onOpenBoard: () => undefined }));
    expect(card(true)).toContain("data-beside");
    expect(card(false)).not.toContain("data-beside");
  });
});
