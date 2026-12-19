/**
 * An announcement channel with no name of its own is titled in Spanish for someone using it, on screen
 * (the database keeps the English starter name); a channel somebody named, and a text channel, keep theirs.
 */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { channelName } from "../src/features/chat/ui";

beforeAll(() => installSpanish());
afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

const channel = (kind: string, name: string) => ({ kind, name }) as Parameters<typeof channelName>[0];

describe("a channel's title", () => {
  it("is as written in English", () => {
    expect(channelName(channel("announcement", "Announcements"))).toBe("Announcements");
    expect(channelName(channel("text", "general"))).toBe("general");
  });

  it("reads in Spanish for the starter announcement channel only", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(channelName(channel("announcement", "Announcements"))).toBe("Anuncios");
    expect(channelName(channel("announcement", "Crew news"))).toBe("Crew news");
    expect(channelName(channel("text", "general"))).toBe("general");
  });
});
