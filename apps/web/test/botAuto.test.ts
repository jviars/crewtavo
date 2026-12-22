/**
 * What a bot on Auto did without a card (features/assistant/Thread.tsx Settled): nobody read what it
 * was made with first, so that's a press away under its line. One they approved had its card.
 */
import type { ChatChange } from "@crewtavo/core/assistantChat";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api", () => ({ activeCompany: () => null, api: {}, refreshSignIn: async () => "ok", supabase: () => ({}) }));
vi.mock("@/lib/session", () => ({ useSession: () => ({ config: { features: { tavoBeta: true } } }) }));

const { Settled } = await import("../src/features/assistant/Thread");
const change = (over: Partial<ChatChange>): ChatChange => ({ id: "c1", tool: "create_visit", label: "Schedule a visit", summary: "Mow Birch Lane Thursday", details: [["Date", "2026-12-24"]], state: "done", ...over });
const shown = (over: Partial<ChatChange>) => renderToStaticMarkup(createElement(Settled, { change: change(over), rich: true }));

describe("a change a bot made", () => {
  it("on Auto opens to exactly what it was made with", () => {
    const html = shown({ auto: true });
    expect(html).toContain("<details");
    expect(html).toContain("Mow Birch Lane Thursday");
    expect(html).toContain("Thu, Dec 24, 2026");
  });

  it("with an OK, or with nothing more to show, is one line", () => {
    for (const over of [{}, { auto: true, details: [] }, { auto: true, state: "failed" }] as Array<Partial<ChatChange>>) expect(shown(over)).not.toContain("<details");
  });
});
