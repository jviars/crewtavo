/**
 * Spanish that starts after the app is open (setup's language question, an English office showing
 * the message a sub who reads Spanish will get): lib/spanish.ts startSpanish brings the lines of the
 * screens downloaded so far when the app turns Spanish, and only the opened ones when an English
 * screen shows one thing in Spanish.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

describe("Spanish that starts after screens were opened", () => {
  afterEach(() => {
    vi.doUnmock("virtual:spanish-parts");
    vi.resetModules();
  });

  /** Two screens, one opened and one only fetched ahead, each with its own part. */
  async function twoScreens() {
    const opened = vi.fn(() => Promise.resolve({ default: { "Opened line": "Línea abierta" } }));
    const fetchedAhead = vi.fn(() => Promise.resolve({ default: { "Ahead line": "Línea adelantada" } }));
    vi.doMock("virtual:spanish-parts", () => ({ first: () => Promise.resolve({ default: {} }), screens: { opened, fetchedAhead } }));
    const spanish = await import("../src/lib/spanish");
    const screen = vi.fn(() => Promise.resolve({ Page: "page" }));
    expect(await spanish.spanishLoad("opened", screen)()).toEqual({ Page: "page" });
    expect(await spanish.fetchAhead(spanish.spanishLoad("fetchedAhead", screen))).toEqual({ Page: "page" });
    expect(screen).toHaveBeenCalledTimes(2);
    expect(opened).not.toHaveBeenCalled();
    return { opened, fetchedAhead, startSpanish: spanish.startSpanish };
  }

  it("brings every screen's lines when the app turns Spanish, so one fetched ahead opens in Spanish too", async () => {
    const { opened, fetchedAhead, startSpanish } = await twoScreens();
    await startSpanish();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(fetchedAhead).toHaveBeenCalledTimes(1);
  });

  it("brings only the opened screens' lines for Spanish shown on an English screen", async () => {
    const { opened, fetchedAhead, startSpanish } = await twoScreens();
    await startSpanish("opened");
    expect(opened).toHaveBeenCalledTimes(1);
    expect(fetchedAhead).not.toHaveBeenCalled();
  });
});
