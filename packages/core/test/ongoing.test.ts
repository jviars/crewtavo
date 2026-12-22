/** Ongoing work's times: when the next check is, and how its rhythm reads. */
import { describe, expect, it } from "vitest";
import { translator } from "../src/i18n";
import { botPath, firstCheck, ongoingRunsFreely, rhythmWords, timesOf } from "../src/ongoing";

const CHICAGO = "America/Chicago";
const at = (when: Parameters<typeof firstCheck>[0], now: string) => firstCheck(when, CHICAGO, new Date(now))?.toISOString() ?? null;

describe("the first check from now", () => {
  it("is today when its time is still ahead, and the next day it falls on when it isn't", () => {
    // Monday, Dec 21, 2026, 6:00 AM in Chicago.
    expect(at({ every: "day", time: "07:00" }, "2026-12-21T12:00:00Z")).toBe("2026-12-21T13:00:00.000Z");
    expect(at({ every: "day", time: "05:00" }, "2026-12-21T12:00:00Z")).toBe("2026-12-22T11:00:00.000Z");
    expect(at({ every: "week", time: "05:00", weekday: 1 }, "2026-12-21T12:00:00Z")).toBe("2026-12-28T11:00:00.000Z");
    expect(at({ every: "week", time: "07:00", weekday: 5 }, "2026-12-21T12:00:00Z")).toBe("2026-12-25T13:00:00.000Z");
    expect(at({ every: "month", time: "07:00", monthDay: 15 }, "2026-12-21T12:00:00Z")).toBe("2027-01-15T13:00:00.000Z");
  });
  it("skips Saturday and Sunday for weekdays", () => {
    // Friday evening, and Saturday.
    expect(at({ every: "weekday", time: "07:00" }, "2026-12-26T02:00:00Z")).toBe("2026-12-28T13:00:00.000Z");
    expect(at({ every: "weekday", time: "07:00" }, "2026-12-26T12:00:00Z")).toBe("2026-12-28T13:00:00.000Z");
  });
  it("keeps the clock time when the clocks change", () => {
    // Clocks go forward on Sunday, March 14, 2027.
    expect(at({ every: "day", time: "07:00" }, "2027-03-13T20:00:00Z")).toBe("2027-03-14T12:00:00.000Z");
  });
  it("is none for a single day that has passed", () => {
    expect(at({ every: "once", time: "07:00", date: "2026-12-20" }, "2026-12-21T12:00:00Z")).toBeNull();
    expect(at({ every: "once", time: "07:00", date: "2026-12-22" }, "2026-12-21T12:00:00Z")).toBe("2026-12-22T13:00:00.000Z");
  });
});

describe("a rhythm in words", () => {
  const en = translator("en");
  it("names its day and time", () => {
    const words = (when: Parameters<typeof rhythmWords>[0]) => rhythmWords(when, en).replace(/\u202f/g, " ");
    expect(words({ every: "weekday", time: "07:00" })).toBe("Weekdays at 7:00 AM");
    expect(words({ every: "week", time: "16:30", weekday: 5 })).toBe("Every Friday at 4:30 PM");
    expect(words({ every: "month", time: "08:00", monthDay: 1 })).toBe("Every month on day 1 at 8:00 AM");
    expect(words({ every: "once", time: "08:00", date: "2026-12-22" })).toBe("Once, Tue, Dec 22, 8:00 AM");
  });
  it("comes from the row's next time, in the row's own zone", () => {
    // Late Monday in Chicago is already Tuesday in UTC.
    expect(timesOf({ every_unit: "week", time_of_day: "20:00:00", fire_at: "2026-12-29T02:00:00Z", timezone: CHICAGO })).toMatchObject({ every: "week", time: "20:00", weekday: 1, date: "2026-12-28" });
    expect(timesOf({ every_unit: null, time_of_day: "08:00:00", fire_at: "2026-12-29T14:00:00Z", timezone: CHICAGO }).every).toBe("once");
  });
});

describe("what a bot may do to its work without an OK", () => {
  const id = "00000000-0000-4000-8000-000000000001";

  it("is pausing it, naming it and keeping notes: nothing that makes it do more", () => {
    expect(ongoingRunsFreely("save_ongoing_work", { id, on: false })).toBe(true);
    expect(ongoingRunsFreely("save_ongoing_work", { id, notes: "Leave Birch Lane alone.", name: "Late invoices", change_summary: "Keep a note" })).toBe(true);
    expect(ongoingRunsFreely("save_bot", { name: "Lead desk" })).toBe(true);
  });

  it("never sets work going, changes what it does or when, starts it again or removes it", () => {
    expect(ongoingRunsFreely("save_ongoing_work", { name: "Late invoices", ask: "Look for late ones", every: "day", time: "07:00" })).toBe(false);
    expect(ongoingRunsFreely("save_ongoing_work", { id, on: true })).toBe(false);
    expect(ongoingRunsFreely("save_ongoing_work", { id, on: false, ask: "Remind everyone" })).toBe(false);
    expect(ongoingRunsFreely("save_ongoing_work", { id, notes: "x", every: "weekday" })).toBe(false);
    expect(ongoingRunsFreely("save_ongoing_work", { id, change_summary: "Nothing" })).toBe(false);
    expect(ongoingRunsFreely("remove_ongoing_work", { id })).toBe(false);
    expect(ongoingRunsFreely("send_reminders", { id, notes: "x" })).toBe(false);
    expect(ongoingRunsFreely("save_ongoing_work", null)).toBe(false);
  });
});

describe("a link to a bot", () => {
  it("goes to the check it's about, when there is one of its own", () => {
    expect(botPath("b1")).toBe("/bots/b1");
    expect(botPath("b1", "c1")).toBe("/bots/b1?check=c1");
    expect(botPath("b1", "b1")).toBe("/bots/b1");
  });
});
