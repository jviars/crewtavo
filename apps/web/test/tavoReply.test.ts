/**
 * Tavo's reply in Team chat, under its words (features/chat/TavoReply.tsx): a reply still marked as
 * working long after it began was left partway by the server and says so; one that waits for the
 * asker's OK, or carries on after an OK that came much later, doesn't.
 */
import type { ChatTavo } from "@crewtavo/core/chat";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const ASKER = "00000000-0000-4000-8000-000000000001";
vi.mock("@/lib/api", () => ({ activeCompany: () => null, api: {}, refreshSignIn: async () => "ok", supabase: () => ({}) }));
vi.mock("@/lib/session", () => ({ useSession: () => ({ userId: "00000000-0000-4000-8000-000000000002" }) }));
vi.mock("@/features/assistant/data", () => ({ useTavoSettings: () => undefined }));

const { TavoFiles, TavoStatus, tavoStopped } = await import("../src/features/chat/TavoReply");
type Message = Parameters<typeof TavoStatus>[0]["message"];

const STOPPED = "Tavo stopped before it finished.";
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const tavo = (extra: Partial<ChatTavo>): ChatTavo => ({ for: ASKER, answer: "answer-1", state: "working", steps: [], changes: [], note: null, ...extra });

/** What someone else in the channel sees under the reply. */
function shown(reply: ChatTavo, postedAt: string): string {
  const message = { id: "m1", channel_id: "general", created_at: postedAt, tavo: reply } as Message;
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TavoStatus, { message, tavo: reply, asker: "Dana", said: true })));
}

describe("a reply of Tavo's that is still working", () => {
  it("shows as working while it's recent, and as stopped once it has been far too long", () => {
    expect(shown(tavo({}), minutesAgo(2))).toContain("Writing");
    expect(shown(tavo({}), minutesAgo(40))).toContain(STOPPED);
  });

  it("isn't stopped while it waits for the asker's OK, however long that takes", () => {
    const waiting = tavo({ state: "waiting", changes: [{ label: "Delete invoice 5", state: "waiting" }] });
    const html = shown(waiting, minutesAgo(600));
    expect(html).not.toContain(STOPPED);
    expect(html).toContain("Waiting for Dana to OK:");
    expect(html).toContain("Delete invoice 5");
  });

  it("isn't stopped as it carries on after an OK that came long after it asked", () => {
    const carrying = tavo({ since: minutesAgo(1), changes: [{ label: "Delete invoice 5", state: "waiting" }] });
    const html = shown(carrying, minutesAgo(600));
    expect(html).not.toContain(STOPPED);
    expect(html).toContain("Writing");
  });

  it("is stopped when the work after an OK was itself left partway", () => {
    expect(shown(tavo({ since: minutesAgo(40) }), minutesAgo(600))).toContain(STOPPED);
  });

  it("counts from when it was posted when the time of the OK can't be read", () => {
    const now = Date.parse("2026-12-11T12:00:00Z");
    expect(tavoStopped({ state: "working", since: "not a time" }, "2026-12-11T11:59:00Z", now)).toBe(false);
    expect(tavoStopped({ state: "working", since: "not a time" }, "2026-12-11T11:00:00Z", now)).toBe(true);
    expect(tavoStopped({ state: "done" }, "2026-12-11T11:00:00Z", now)).toBe(false);
  });
});

describe("the files Tavo made in its reply", () => {
  const message = { id: "m1", channel_id: "general", created_at: minutesAgo(1), tavo: tavo({ state: "done" }) } as Message;
  const show = (files: Parameters<typeof TavoFiles>[0]["files"]) => renderToStaticMarkup(createElement(TavoFiles, { message, files }));

  it("shows each with what it is and Download, for whoever may read its words", () => {
    const html = show([
      { name: "Clients.xlsx", kind: "spreadsheet", size: 5120, sheets: ["Clients"], rows: 64 },
      { name: "Price sheet.pdf", kind: "pdf", size: 900 },
    ]);
    expect(html).toContain("Clients.xlsx");
    expect(html).toContain("Spreadsheet · 1 sheet · 64 rows");
    expect(html).toContain("Price sheet.pdf");
    expect(html.match(/Download/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("shows nothing when it made none", () => {
    expect(show([])).toBe("");
  });
});
