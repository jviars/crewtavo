// The knowledge base landing's figures (features/kb/landing.ts): reading time, why a guide is on
// someone's list, how much of the team has read the version a guide is on now, a category's first
// guides, reviews coming due and searches that found nothing.
import { describe, expect, it } from "vitest";
import type { SopIndexRow } from "../src/features/kb/kbData";
import { firstName, groupSearches, readingMinutes, readShare, readsOf, readSet, reviewsComing, shortDate, teamReads, topGuides, whyToRead, type Member } from "../src/features/kb/landing";

const guide = (id: string, over: Partial<SopIndexRow> = {}): SopIndexRow => ({
  id,
  title: id,
  category_id: "safety",
  required: false,
  status: "published",
  revision: 1,
  updated_at: "2026-12-01T12:00:00Z",
  revised_at: "2026-12-01T12:00:00Z",
  audience: null,
  audience_roles: null,
  tags: [],
  cover_path: null,
  owner_id: null,
  review_months: null,
  reviewed_at: null,
  pinned_at: null,
  updated_by: null,
  ...over,
});

const members: Member[] = [
  { user_id: "dana", role: "owner", role_id: null, active: true },
  { user_id: "marcus", role: "crew_lead", role_id: "lead", active: true },
  { user_id: "luis", role: "field_crew", role_id: "paver", active: true },
  { user_id: "gone", role: "field_crew", role_id: "paver", active: false },
];

describe("reading time", () => {
  it("counts about 200 words a minute, never under one", () => {
    expect(readingMinutes("")).toBe(1);
    expect(readingMinutes("one two three")).toBe(1);
    expect(readingMinutes(Array(1000).fill("word").join(" "))).toBe(5);
    expect(readingMinutes(Array(700).fill("word").join("\n  "))).toBe(4);
  });
});

describe("why a guide is on someone's list", () => {
  it("is new when they've read none of it and it's on its first version", () => {
    expect(whyToRead({ revision: 1 }, null)).toEqual({ kind: "new" });
  });

  it("changed since the last version they read, or an earlier one", () => {
    expect(whyToRead({ revision: 4 }, 3)).toEqual({ kind: "changed", read: 3, last: true });
    expect(whyToRead({ revision: 4 }, 2)).toEqual({ kind: "changed", read: 2, last: false });
    expect(whyToRead({ revision: 4 }, null)).toEqual({ kind: "changed", read: null, last: false });
  });
});

describe("how much of the team has read a guide", () => {
  const training = new Map([["paver", ["rolling"]]]);

  it("counts the active people it's for, and only reads of the version it's on now", () => {
    const heat = guide("heat", { required: true, revision: 2 });
    const done = readSet([
      { user_id: "dana", page_id: "heat", revision: 2 },
      { user_id: "marcus", page_id: "heat", revision: 1 },
      { user_id: "gone", page_id: "heat", revision: 2 },
    ]);
    expect(readsOf(heat, members, done, training)).toMatchObject({ read: 1, of: 3, missing: ["marcus", "luis"] });
  });

  it("follows who a guide is for: levels, team roles and a job's training", () => {
    const leads = guide("leads", { required: true, audience: ["crew_lead"] });
    const pavers = guide("pavers", { required: true, audience_roles: ["paver"] });
    const rolling = guide("rolling");
    const none = new Set<string>();
    expect(readsOf(leads, members, none, training).of).toBe(1);
    expect(readsOf(pavers, members, none, training).of).toBe(1);
    expect(readsOf(rolling, members, none, training)).toMatchObject({ read: 0, of: 1, missing: ["luis"] });
  });

  it("sums required guides across the team, most read first, leaving out drafts and guides no one has to read", () => {
    const pages = [
      guide("a", { required: true }),
      guide("b", { required: true }),
      guide("draft", { required: true, status: "draft" }),
      guide("nobody", { required: true, audience: ["admin"] }),
      guide("optional"),
    ];
    const acks = [
      { user_id: "dana", page_id: "b", revision: 1 },
      { user_id: "marcus", page_id: "b", revision: 1 },
      { user_id: "luis", page_id: "a", revision: 1 },
    ];
    const totals = teamReads(pages, members, acks, undefined);
    expect(totals.guides.map((g) => [g.page.id, g.read, g.of])).toEqual([["b", 2, 3], ["a", 1, 3]]);
    expect([totals.read, totals.of]).toEqual([3, 6]);
  });

  it("says 100% only once every read is in", () => {
    expect(readShare(0, 0)).toBe(0);
    expect(readShare(199, 200)).toBe(99);
    expect(readShare(9, 14)).toBe(64);
    expect(readShare(14, 14)).toBe(100);
  });
});

describe("a category's first guides", () => {
  it("puts pinned ones first, then the latest changed, drafts last", () => {
    const pages = [
      guide("old", { revised_at: "2026-10-01T00:00:00Z" }),
      guide("draft", { status: "draft", revised_at: "2026-12-10T00:00:00Z" }),
      guide("new", { revised_at: "2026-12-05T00:00:00Z" }),
      guide("pin2", { pinned_at: "2026-11-02T00:00:00Z", revised_at: "2026-01-01T00:00:00Z" }),
      guide("pin1", { pinned_at: "2026-11-01T00:00:00Z", revised_at: "2026-01-01T00:00:00Z" }),
      guide("elsewhere", { category_id: "paving" }),
    ];
    expect(topGuides(pages, "safety").map((p) => p.id)).toEqual(["pin1", "pin2", "new"]);
    expect(topGuides(pages, "safety", 6).map((p) => p.id)).toEqual(["pin1", "pin2", "new", "old", "draft"]);
    expect(topGuides(pages, null)).toEqual([]);
  });
});

describe("reviews coming due", () => {
  it("lists published guides due or due within two weeks, soonest first", () => {
    const now = new Date("2026-12-12T12:00:00Z");
    const pages = [
      guide("later", { review_months: 1, reviewed_at: "2026-11-20T12:00:00Z" }),
      guide("overdue", { review_months: 6, reviewed_at: "2026-05-30T12:00:00Z" }),
      guide("far", { review_months: 12, reviewed_at: "2026-11-01T12:00:00Z" }),
      guide("draft", { status: "draft", review_months: 1, reviewed_at: "2026-01-01T12:00:00Z" }),
      guide("none"),
    ];
    expect(reviewsComing(pages, now).map((r) => [r.page.id, r.due])).toEqual([["overdue", true], ["later", false]]);
  });
});

describe("searches that found nothing", () => {
  it("counts each search once however it was typed, most searched first, in its latest words", () => {
    const grouped = groupSearches([
      { query: "time off", created_at: "2026-12-01T00:00:00Z" },
      { query: "Crack sealing", created_at: "2026-12-02T00:00:00Z" },
      { query: "crack sealing ", created_at: "2026-12-09T00:00:00Z" },
      { query: "trailer brakes", created_at: "2026-12-10T00:00:00Z" },
    ]);
    expect(grouped.map((x) => [x.said, x.times])).toEqual([["crack sealing", 2], ["trailer brakes", 1], ["time off", 1]]);
    expect(grouped[0]!.spellings.size).toBe(2);
  });
});

describe("short words", () => {
  it("writes a day without its year this year, and with it otherwise", () => {
    const now = new Date("2026-12-12T12:00:00");
    expect(shortDate("2026-12-04T12:00:00", now)).toBe("Dec 4");
    expect(shortDate("2025-12-04T12:00:00", now)).toBe("Dec 4, 2025");
  });

  it("takes someone's first name", () => {
    expect(firstName("Dana Hale")).toBe("Dana");
    expect(firstName("  Luis  ")).toBe("Luis");
    expect(firstName("")).toBeNull();
    expect(firstName(null)).toBeNull();
  });
});
