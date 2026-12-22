/**
 * A design board and a website are separate screens: Publish and the live preview are a built
 * website's only, each links to the other, and Close goes back to where the screen was opened.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { boardToOpen, closesTo, openedFrom, openedFromChat } from "../src/features/assistant/boardLinks";

const BOARD = "8b000000-0000-4000-8000-000000000001";
const SITE = "8b000000-0000-4000-8000-000000000002";
const state = vi.hoisted(() => ({ data: null as unknown }));

vi.mock("../src/lib/session", () => ({
  useSession: () => ({ company: { id: "co" }, userId: "u1", role: "owner", permissions: [], config: { features: { tavoBeta: true } } }),
}));
vi.mock("../src/features/assistant/data", async (original) => ({ ...(await original<typeof import("../src/features/assistant/data")>()), useAssistantOptions: () => ({ data: undefined }) }));
vi.mock("../src/features/assistant/boardData", async (original) => ({
  ...(await original<typeof import("../src/features/assistant/boardData")>()),
  useBoard: () => ({ data: state.data, error: null, isFetchedAfterMount: true }),
  useBoardPictureUrls: () => ({ data: {} }),
}));
// Whether a screen is opening is the app's own router's to say, which a page drawn to text here has none of.
vi.mock("../src/features/assistant/motion", async (original) => ({ ...(await original<typeof import("../src/features/assistant/motion")>()), useOpening: () => undefined }));
const { BoardPage } = await import("../src/features/assistant/BoardPage");

const MEMORY = { colors: [{ role: "primary", hex: "#2f6b3c" }], typography: { heading: { family: "Georgia" }, body: { family: "Helvetica" } }, source: { frame_id: "f-pick", path: "directions/fresh.html", title: "Fresh Cut" } };
const frame = (id: string, kind: string, page = "Main") => ({ id, project_id: "p", path: `${id}.html`, title: id, kind, page, x: 0, y: 0, width: 1440, height: 900, picked: id === "f-pick" });
const project = (over: Record<string, unknown>) => ({ id: BOARD, company_id: "co", user_id: "u1", chat_id: null, kind: "board", personal: false, title: "Spring look", notes: "", design_memory: MEMORY, design_project_id: null, created_at: "", updated_at: "", ...over });

function show(data: Record<string, unknown>, search = "") {
  state.data = { comments: [], files: [], authors: {}, website: null, ...data };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  const route = createElement(Route, { path: "/assistant/boards/:projectId", element: createElement(BoardPage) });
  const id = (data.project as { id: string }).id;
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [`/assistant/boards/${id}${search}`] }, createElement(Routes, null, route))));
}
const has = (html: string, label: string) => html.includes(`aria-label="${label}"`);
const tab = (html: string, label: string) => new RegExp(`<button[^>]*>${label}</button>`).test(html);

describe("a design board's screen", () => {
  it("never offers Publish or a preview, even with a picked design, and can be closed", () => {
    const html = show({ project: project({}), frames: [frame("f-pick", "design"), frame("flyer", "flyer")] });
    expect(has(html, "Publish…")).toBe(false);
    expect(tab(html, "Preview")).toBe(false);
    expect(tab(html, "Board")).toBe(true);
    expect(has(html, "Play")).toBe(true);
    expect(has(html, "Close the board")).toBe(true);
    expect(has(html, "Open the website")).toBe(false);
  });

  it("opens the website built from it", () => {
    const html = show({ project: project({}), frames: [frame("f-pick", "design")], website: { id: SITE, title: "Site", user_id: "u1", chat_id: null } });
    expect(has(html, "Open the website")).toBe(true);
    expect(has(html, "Publish…")).toBe(false);
  });
});

describe("a board for anything", () => {
  it("asks what to design when it is blank, with more than websites to start from", () => {
    const html = show({ project: project({ design_memory: {} }), frames: [] });
    for (const start of ["Crew shirt", "Business card", "Truck lettering", "Yard sign", "Logo", "Web page"]) expect(tab(html, start)).toBe(true);
    expect(html).not.toContain("phone-sized");
  });

  it("names each thing over its own row", () => {
    const html = show({ project: project({}), frames: [{ ...frame("a", "design"), meta: { row: "Crew shirt" } }, { ...frame("b", "design"), x: 1600, meta: { row: "Crew shirt" } }, { ...frame("c", "design"), y: 1400, meta: { row: "Business card" } }] });
    expect([...html.matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map((match) => match[1]).filter((name) => /shirt|card/.test(name!))).toEqual(["Crew shirt", "Business card"]);
  });
});

describe("a website's screen", () => {
  const site = project({ id: SITE, kind: "website", title: "Riverbend", design_project_id: BOARD });

  it("has nothing to publish or preview until a page is built", () => {
    const html = show({ project: site, frames: [] });
    expect(has(html, "Publish…")).toBe(false);
    expect(tab(html, "Preview")).toBe(false);
    expect(html).toContain("No pages yet");
    expect(has(html, "Close the website")).toBe(true);
  });

  it("previews, publishes and links back to its design once it has a page", () => {
    const html = show({ project: site, frames: [frame("Home", "website", "Website")] });
    expect(has(html, "Publish…")).toBe(true);
    expect(tab(html, "Preview")).toBe(true);
    expect(tab(html, "Pages")).toBe(true);
    expect(tab(html, "Board")).toBe(false);
    expect(html).toMatch(/<button[^>]*title="Open the design"/);
  });

  it("shows a website from before the two were apart as its pages, and its designs as a board", () => {
    const old = { project: project({ kind: "website" }), frames: [frame("f-pick", "design"), frame("Home", "website", "Website")] };
    const website = show(old);
    expect(has(website, "Publish…")).toBe(true);
    // One kind of page left, so no row of board pages to pick from.
    expect(tab(website, "Main")).toBe(false);
    const design = show(old, "?view=design");
    expect(has(design, "Publish…")).toBe(false);
    expect(tab(design, "Preview")).toBe(false);
    expect(has(design, "Open the website")).toBe(true);
    expect(has(design, "Close the board")).toBe(true);
  });
});

describe("the board a question is answered on", () => {
  const drew = (project: string, over: Record<string, unknown> = {}) => ({ tool: "put_board_frame", label: "", ok: true, file_edit: { file_id: "f", path: "a.html", action: "create", version: 1, added: 1, removed: 0, frame: { id: "fr", project_id: project, title: "Shirt", kind: "design" } }, ...over }) as never;

  it("is the one its answer drew on, whichever board the question was given", () => {
    expect(boardToOpen({ board_id: "empty" }, { steps: [drew("first"), drew("shirts")] })).toBe("shirts");
    expect(boardToOpen({ board_id: "empty" }, { steps: [drew("shirts"), drew("failed", { ok: false })] })).toBe("shirts");
    expect(boardToOpen({ board_id: "b1" }, { steps: [] })).toBe("b1");
    expect(boardToOpen({}, { steps: [] })).toBeNull();
  });

  it("stays on the board the chat is beside, unless the designs went on another", () => {
    expect(boardToOpen({ board_id: "b1" }, { steps: [] }, "b1")).toBeNull();
    // Beside a website, asked to pick again among its designs: the board they're on.
    expect(boardToOpen({ board_id: "b2" }, { steps: [] }, "b1")).toBe("b2");
    expect(boardToOpen({}, { steps: [] }, "b1")).toBeNull();
    expect(boardToOpen({ board_id: "b1" }, { steps: [drew("b1")] }, "b1")).toBeNull();
    expect(boardToOpen({ board_id: "b1" }, { steps: [drew("shirts")] }, "b1")).toBe("shirts");
  });

  it("keeps the chat it was opened from beside it, from one board to the next", () => {
    const chat = "9c000000-0000-4000-8000-000000000003";
    const board = openedFrom({ pathname: `/assistant/${chat}`, search: "", state: null });
    expect(openedFromChat(board)).toBe(chat);
    expect(openedFromChat(openedFrom({ pathname: `/assistant/boards/${BOARD}`, search: "", state: board }))).toBe(chat);
    for (const pathname of ["/assistant", "/assistant/boards", `/assistant/boards/${BOARD}`, `/jobs/${chat}`]) expect(openedFromChat(openedFrom({ pathname, search: "", state: null }))).toBeNull();
    expect(openedFromChat(null)).toBeNull();
    // The panel beside a job, or a chat beside another board: the chat it was opened in, wherever Close goes.
    const other = "9c000000-0000-4000-8000-000000000004";
    const panel = openedFrom({ pathname: "/jobs/j1", search: "", state: null }, other);
    expect(openedFromChat(panel)).toBe(other);
    expect(closesTo(panel, other)).toBe("/jobs/j1");
    const next = openedFrom({ pathname: `/assistant/boards/${BOARD}`, search: "", state: board }, other);
    expect([openedFromChat(next), closesTo(next, null)]).toEqual([other, `/assistant/${chat}`]);
    expect(openedFromChat({ chat: "../settings" })).toBeNull();
  });
});

describe("closing", () => {
  const at = (pathname: string, state: unknown = null, search = "") => ({ pathname, search, state });

  it("goes back to where the screen was opened", () => {
    expect(closesTo(openedFrom(at("/assistant/c1")), "c9")).toBe("/assistant/c1");
    expect(closesTo(openedFrom(at("/assistant/boards")), "c9")).toBe("/assistant/boards");
    expect(closesTo(openedFrom(at("/bots/b1", null, "?m=2")), null)).toBe("/bots/b1?m=2");
  });

  it("still goes there from a board to its website, never back and forth between the two", () => {
    const board = openedFrom(at("/assistant/c1"));
    const website = openedFrom(at(`/assistant/boards/${BOARD}`, board));
    expect(closesTo(website, null)).toBe("/assistant/c1");
    expect(closesTo(openedFrom(at(`/assistant/boards/${BOARD}`)), "c9")).toBe("/assistant/c9");
  });

  it("goes to the project's chat, or the list, when nobody said where", () => {
    expect(closesTo(null, "c1")).toBe("/assistant/c1");
    expect(closesTo(null, null)).toBe("/assistant/boards");
    expect(closesTo(null, null, "/assistant")).toBe("/assistant");
    // Only a screen of Crewtavo's own.
    for (const from of ["https://elsewhere.example", "//elsewhere.example", 7]) expect(closesTo({ from }, null)).toBe("/assistant/boards");
  });
});
