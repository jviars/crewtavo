/**
 * @vitest-environment jsdom
 *
 * Vercel AI Gateway's setup as somebody uses it (VercelGatewayPanel): what's sent when the key or the
 * choice is saved, what's said when the team has no Token Pass, and that the page follows a choice
 * made elsewhere. The API is a stand-in.
 */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ puts: [] as unknown[], answer: {} as Record<string, unknown>, beta: false }));
vi.mock("@/lib/api", () => ({ api: { put: async (_path: string, body: unknown) => (world.puts.push(body), world.answer) } }));
vi.mock("@/lib/session", () => ({ useSession: () => ({ config: { features: { tavoBeta: world.beta } } }) }));
const { VercelGatewayPanel } = await import("../src/features/apps/VercelGatewayPanel");
type App = Parameters<typeof VercelGatewayPanel>[0]["app"];

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NO_PASS = "Your Vercel team has no active Token Pass, so";
let root: Root;
let page: HTMLElement;
const client = new QueryClient();
/** The page as the apps list has it: not installed, or with the choice that's saved. */
const show = (passOnly: boolean | null) => {
  const app = (passOnly === null ? { status: "disconnected" } : { status: "connected", account_label: "Key ending wxyz", vercel_gateway: { pass_only: passOnly, scoped: false } }) as unknown as App;
  return act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(VercelGatewayPanel, { app, onSaved: () => undefined }))));
};
const choice = (only: boolean) => page.querySelectorAll<HTMLInputElement>("input[type=radio]")[only ? 1 : 0]!;
const pick = (only: boolean) => act(async () => choice(only).click());
const paste = (key: string) =>
  act(async () => {
    const box = page.querySelector<HTMLInputElement>("input[type=password]")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, key);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
const saveButton = () => page.querySelector<HTMLButtonElement>("button[type=submit]")!;
const save = () => act(async () => { saveButton().click(); await new Promise((done) => setTimeout(done, 5)); });

beforeEach(() => {
  world.puts = [];
  world.beta = false;
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  page.remove();
  setLocale("en");
  setLanguageChoice(false);
});

describe("Vercel AI Gateway's page", () => {
  it("sends the choice with the first key, and with a new key only when it was made here", async () => {
    world.answer = { vercel_gateway: { pass_only: false } };
    await show(null);
    await paste("vck_first_key");
    await save();
    await show(false);
    await paste("vck_second_key");
    await save();
    // A colleague may have kept it to Token Pass since: a key alone never undoes that.
    expect(world.puts).toEqual([{ pass_only: false, api_key: "vck_first_key" }, { api_key: "vck_second_key" }]);
    await pick(true);
    await paste("vck_third_key");
    await save();
    expect(world.puts[2]).toEqual({ pass_only: true, api_key: "vck_third_key" });
  });

  it("says when there's no Token Pass for as long as that's so", async () => {
    world.answer = { vercel_gateway: { pass_only: true }, no_pass: true };
    await show(false);
    expect(saveButton().disabled).toBe(true);
    await pick(true);
    await save();
    await show(true);
    expect(page.textContent).toContain(NO_PASS);
    // Looking at the other choice and coming back changes nothing that's saved.
    await pick(false);
    expect(page.textContent).not.toContain(NO_PASS);
    await pick(true);
    expect(page.textContent).toContain(NO_PASS);
    // Changed on another device: the page follows, and the note is gone for good.
    await show(false);
    expect([choice(false).checked, page.textContent!.includes(NO_PASS)]).toEqual([true, false]);
    await show(true);
    expect([choice(true).checked, page.textContent!.includes(NO_PASS)]).toEqual([true, false]);
  });

  it("names the search apps only where they're listed, and the saved key in Spanish", async () => {
    await show(true);
    expect(page.textContent).toContain("Saved: key ending wxyz.");
    expect(page.textContent).not.toContain("SearXNG");
    world.beta = true;
    installSpanish();
    setLanguageChoice(true);
    setLocale("es");
    await show(true);
    expect(page.textContent).toContain("SearXNG");
    expect(page.textContent).toContain("wxyz");
    expect(page.textContent).not.toMatch(/Saved|key ending|Searching/);
  });
});
