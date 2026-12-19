/**
 * Someone's booking link (routes/meetings.ts, services/meetings.ts): the times it offers keep to its
 * days, hours, notice, horizon, free time and most a day, and skip whatever keeps the person busy;
 * what whoever booked is emailed holds only the link's own words, never what they typed; the entry
 * on the schedule carries their details for the team; and a bad key, or the demo, finds nothing.
 */
import { translator } from "@crewtavo/core/i18n";
import { describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";
import { slugFrom } from "../src/routes/meetings";
import { entryWords, guestEmailWords, linkOpenings, type LinkRow, type MeetingCompany } from "../src/services/meetings";
import { memoryDb, type MemoryDb } from "./fixtures/memoryDb";

// The public pages read and book through the server's own client: here, rows kept in memory.
const world = vi.hoisted(() => ({ db: null as unknown as MemoryDb }));
vi.mock("../src/lib/supabase", async (original) => {
  const { memoryClient } = await import("./fixtures/memoryDb");
  return { ...(await original<typeof import("../src/lib/supabase")>()), adminClient: () => memoryClient(() => world.db) };
});

const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
};

const TZ = "America/Chicago";
// Monday, December 21, 2026, 8:00 in the morning in Chicago.
const NOW = new Date("2026-12-21T14:00:00Z");
/** An instant from a Chicago wall clock that winter (UTC−6). */
const local = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return Date.parse(`${date}T00:00:00Z`) + ((h + 6) * 60 + m) * 60_000;
};
const LINK: Pick<LinkRow, "minutes" | "days" | "day_start" | "day_end" | "notice_minutes" | "horizon_days" | "buffer_minutes" | "max_per_day"> = {
  minutes: 30, days: [1, 2, 3, 4, 5], day_start: "09:00:00", day_end: "11:00:00", notice_minutes: 0, horizon_days: 7, buffer_minutes: 0, max_per_day: null,
};
const startsOn = (slots: Array<{ date: string; starts_at: string | null }>, date: string) =>
  slots.filter((s) => s.date === date).map((s) => new Date(s.starts_at!).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }));

describe("a booking link's times", () => {
  it("are its days and hours, each long enough to end by the end of the day", () => {
    const slots = linkOpenings({ now: NOW, timeZone: TZ, link: LINK, busy: [] });
    expect(startsOn(slots, "2026-12-21")).toEqual(["9:00 AM", "9:30 AM", "10:00 AM", "10:30 AM"]);
    // Saturday and Sunday aren't among its days.
    expect(slots.some((s) => s.date === "2026-12-26" || s.date === "2026-12-27")).toBe(false);
    expect([...new Set(slots.map((s) => s.date))]).toEqual(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]);
  });

  it("skip whatever keeps the person busy, with the free time kept around it", () => {
    const busy = [{ start: local("2026-12-21", "09:30"), end: local("2026-12-21", "10:00") }];
    expect(startsOn(linkOpenings({ now: NOW, timeZone: TZ, link: LINK, busy }), "2026-12-21")).toEqual(["9:00 AM", "10:00 AM", "10:30 AM"]);
    expect(startsOn(linkOpenings({ now: NOW, timeZone: TZ, link: { ...LINK, buffer_minutes: 15 }, busy }), "2026-12-21")).toEqual(["10:30 AM"]);
  });

  it("start no sooner than the link's notice, and no further ahead than its horizon", () => {
    // Four hours from 8:00 is noon, after the day's last time.
    const late = linkOpenings({ now: NOW, timeZone: TZ, link: { ...LINK, notice_minutes: 240 }, busy: [] });
    expect(startsOn(late, "2026-12-21")).toEqual([]);
    expect(startsOn(late, "2026-12-22")).toHaveLength(4);
    const today = linkOpenings({ now: NOW, timeZone: TZ, link: { ...LINK, horizon_days: 1 }, busy: [] });
    expect([...new Set(today.map((s) => s.date))]).toEqual(["2026-12-21"]);
    // Past the horizon, a look asks for nothing.
    expect(linkOpenings({ now: NOW, timeZone: TZ, link: { ...LINK, horizon_days: 1 }, busy: [], from: "2026-12-22" })).toEqual([]);
  });

  it("leave out a day that already has its most bookings", () => {
    const slots = linkOpenings({ now: NOW, timeZone: TZ, link: { ...LINK, max_per_day: 1 }, busy: [], booked: { "2026-12-21": 1 } });
    expect(startsOn(slots, "2026-12-21")).toEqual([]);
    expect(startsOn(slots, "2026-12-22")).toHaveLength(4);
  });

  it("step every half hour at most, every quarter hour for short ones", () => {
    const short = linkOpenings({ now: NOW, timeZone: TZ, link: { ...LINK, minutes: 15, day_end: "10:00:00" }, busy: [] });
    expect(startsOn(short, "2026-12-21")).toEqual(["9:00 AM", "9:15 AM", "9:30 AM", "9:45 AM"]);
    const long = linkOpenings({ now: NOW, timeZone: TZ, link: { ...LINK, minutes: 90 }, busy: [] });
    expect(startsOn(long, "2026-12-21")).toEqual(["9:00 AM", "9:30 AM"]);
  });
});

const COMPANY: MeetingCompany = { id: "co-1", name: "Oak Gutters", slug: "oak-gutters", email: null, phone: "(918) 555-0100", address: null, timezone: TZ, country: "US", settings: {} };

describe("what whoever booked is sent", () => {
  it("holds the link's words, the person and the time, never what they typed", () => {
    const t = translator("en");
    const meeting = { title: "Estimate visit", place: "On site", starts_at: new Date(local("2026-12-22", "09:00")).toISOString() };
    for (const kind of ["booked", "cancelled", "moved"] as const) {
      const { subject, lines } = guestEmailWords(t, COMPANY, meeting, "Dana Hughes", kind, kind === "cancelled" ? null : "https://ops.example.com/meeting/abc");
      const text = [subject, ...lines].join("\n");
      expect(text).toContain("Dana Hughes");
      expect(text).toContain("Estimate visit");
      for (const typed of ["Mallory", "click here", "evil.example"]) expect(text).not.toContain(typed);
    }
    const booked = guestEmailWords(t, COMPANY, meeting, "Dana Hughes", "booked", "https://ops.example.com/meeting/abc");
    expect(booked.subject).toBe("Booked: Estimate visit with Dana Hughes, Tue, Dec 22, 9:00 AM");
    expect(booked.lines).toContain("https://ops.example.com/meeting/abc");
    expect(booked.lines).toContain("Where: On site");
    // A cancelled time has no page to open.
    expect(guestEmailWords(t, COMPANY, meeting, "Dana Hughes", "cancelled", null).lines.join("\n")).not.toContain("http");
  });

  it("puts their details on the person's schedule entry, for the team", () => {
    const words = entryWords(translator("en"), { title: "Estimate visit", place: "On site" }, { name: "Mallory Ames", email: "mallory@example.com", phone: "918-555-0111", note: "Gate is on the left" });
    expect(words.title).toBe("Estimate visit with Mallory Ames");
    expect(words.notes).toContain("mallory@example.com · 918-555-0111");
    expect(words.notes).toContain("Gate is on the left");
  });

  it("names a new link after the person", () => {
    expect(slugFrom("Dana Hughes")).toBe("dana-hughes");
    expect(slugFrom("José Núñez-Ortiz")).toBe("jose-nunez-ortiz");
    expect(slugFrom("")).toBe("meet");
  });
});

describe("the public pages", () => {
  it("find nothing from a key that isn't one, and nothing on the demo", async () => {
    expect((await app.request("/api/public/meetings/not-a-key", {}, env)).status).toBe(404);
    expect((await app.request("/api/public/meetings/not-a-key/calendar", {}, env)).status).toBe(404);
    const demo = { ...env, CREWTAVO_DEMO: "1" };
    expect((await app.request("/api/public/meet/oak-gutters/dana", {}, demo)).status).toBe(404);
    expect((await app.request("/api/public/meet/oak-gutters/dana/openings", {}, demo)).status).toBe(404);
    const post = await app.request("/api/public/meet/oak-gutters/dana", { method: "POST", body: JSON.stringify({ starts_at: "2026-12-22T15:00:00Z", name: "A", email: "a@example.com" }), headers: { "Content-Type": "application/json" } }, demo);
    expect(post.status).toBe(403);
  });

  it("keep a person's own link behind a sign-in", async () => {
    expect((await app.request("/api/booking-link", {}, env)).status).toBe(401);
    expect((await app.request("/api/booking-link", { method: "PUT", body: "{}", headers: { "Content-Type": "application/json" } }, env)).status).toBe(401);
  });
});

describe("booking from a link", () => {
  // Any day, all day, in UTC, so a time tomorrow at noon is always one it offers.
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const OFFERED = `${tomorrow}T12:00:00Z`;
  const NOT_OFFERED = `${tomorrow}T12:07:00Z`;

  /** A link, its person, and rate limits that count each key as Postgres does. */
  function setUp() {
    world.db = memoryDb({
      companies: [{ ...COMPANY, timezone: "UTC" }],
      booking_links: [{
        id: "link-1", company_id: "co-1", user_id: "user-1", slug: "dana", active: true, title: "Estimate visit", minutes: 30, days: [0, 1, 2, 3, 4, 5, 6],
        day_start: "00:00:00", day_end: "23:30:00", notice_minutes: 0, horizon_days: 7, buffer_minutes: 0, max_per_day: null, place: "On site", note: null,
      }],
      memberships: [{ company_id: "co-1", user_id: "user-1", role: "owner", active: true }],
    });
    const counts = new Map<string, number>();
    world.db.rpc.rate_limit_hit = ({ p_key, p_max }) => {
      counts.set(p_key, (counts.get(p_key) ?? 0) + 1);
      return counts.get(p_key)! <= p_max;
    };
    world.db.rpc.person_busy_times = () => [];
    world.db.rpc.book_meeting = (args, db) => {
      const id = `meeting-${db.tables.meetings?.length ?? 0}`;
      (db.tables.meetings ??= []).push({
        id, company_id: "co-1", link_id: "link-1", host_id: "user-1", visit_id: null, title: args.p_title, place: "On site", guest_name: args.p_name, guest_email: args.p_email,
        guest_phone: null, guest_note: null, starts_at: args.p_starts_at, ends_at: args.p_starts_at, status: "booked", cancelled_by: null, cancelled_at: null, created_at: args.p_starts_at,
      });
      return { meeting_id: id, starts_at: args.p_starts_at, ends_at: args.p_starts_at };
    };
    return counts;
  }
  const book = (starts_at: string, email: string, ip = "203.0.113.9") =>
    app.request("/api/public/meet/oak-gutters/dana", { method: "POST", body: JSON.stringify({ starts_at, name: "Ana", email }), headers: { "Content-Type": "application/json", "X-Forwarded-For": ip } }, env);
  const spent = (counts: Map<string, number>, kind: "link" | "email") => [...counts].filter(([key]) => key.startsWith(`meet-book:${kind}:`)).reduce((n, [, v]) => n + v, 0);

  it("doesn't count a time the link doesn't offer against the link or the email", async () => {
    const counts = setUp();
    expect((await book(NOT_OFFERED, "ana@example.com")).status).toBe(409);
    expect(spent(counts, "link")).toBe(0);
    expect(spent(counts, "email")).toBe(0);
    expect((await book(OFFERED, "ana@example.com")).status).toBe(200);
    expect(spent(counts, "link")).toBe(1);
    expect(spent(counts, "email")).toBe(1);
  });

  it("counts one inbox once, however its address is written", async () => {
    setUp();
    const variants = ["ana@gmail.com", "Ana+1@gmail.com", "a.n.a@gmail.com", "a.na+lawn@Gmail.com"];
    for (const [i, email] of variants.entries()) expect((await book(OFFERED, email, `203.0.113.${i + 1}`)).status).toBe(200);
    expect((await book(OFFERED, "ana+5@gmail.com", "203.0.113.20")).status).toBe(429);
    // Someone else still books, and the address kept is the one typed.
    expect((await book(OFFERED, "bo@gmail.com", "203.0.113.21")).status).toBe(200);
    expect(world.db.tables.meetings!.map((m) => m.guest_email)).toContain("a.na+lawn@Gmail.com");
  });
});
