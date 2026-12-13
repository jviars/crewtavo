import { describe, expect, it } from "vitest";
import type { PaperworkRow } from "../src/features/subs/paperwork";
import {
  answerDay,
  averageJob,
  barMoney,
  chaseCounts,
  chaseNote,
  dayWords,
  docTone,
  initials,
  jobPill,
  names,
  nextReminder,
  offersTaken,
  offersTakenNote,
  owedBySub,
  paidThisYear,
  paperProblem,
  paperTone,
  paperworkProblem,
  reminderLine,
  shortName,
  thisYears,
  tileColor,
  TILE_COLORS,
  waiting,
  waitingNote,
  type PayFigure,
} from "../src/features/subs/subFigures";

const TZ = "America/New_York";
const TODAY = "2026-12-12";
const paper = (requirement: string, state: string, extra: Partial<PaperworkRow> = {}): PaperworkRow => ({
  requirement, state, expires_on: null, days_left: null, verified: state === "missing" ? null : true, ...extra,
});
const pay = (extra: Partial<PayFigure> & { sub?: { name: string } }): PayFigure & { sub?: { name: string } } => ({
  id: Math.random().toString(36).slice(2), subcontractor_id: "s1", status: "paid", total: 100, earned_on: null, paid_at: null, paid_amount: null, ...extra,
});

describe("a sub's name and tile", () => {
  it("leaves off the legal ending and takes two initials", () => {
    expect(shortName("Precision Striping LLC")).toBe("Precision Striping");
    expect(shortName("Greenfield Electric, Inc.")).toBe("Greenfield Electric");
    expect(shortName("LLC")).toBe("LLC");
    expect(initials("Precision Striping LLC")).toBe("PS");
    expect(initials("Valley Drain & Grate")).toBe("VD");
    expect(initials("Acme")).toBe("AC");
    expect(initials("")).toBe("?");
  });

  it("gives the same sub the same color every time, from the set", () => {
    expect(tileColor("abc")).toBe(tileColor("abc"));
    expect(TILE_COLORS).toContain(tileColor("5ab00000-0000-4000-8000-000000000001"));
  });

  it("names one sub in full, two by their first words, more with a count", () => {
    expect(names(["Precision Striping LLC"])).toBe("Precision Striping");
    expect(names(["Precision Striping LLC", "Summit Hauling"])).toBe("Precision and Summit");
    expect(names(["Precision Striping LLC", "Summit Hauling", "Ruiz Crack Sealing", "Hartley Excavating"])).toBe("Precision, Summit and 2 more");
    expect(names(["Summit Hauling", "Summit Hauling"])).toBe("Summit Hauling");
  });
});

describe("days in words", () => {
  it("leaves the year off this year's days", () => {
    expect(dayWords("2026-12-02", TODAY)).toBe("Dec 2");
    expect(dayWords("2025-12-02", TODAY)).toBe("Dec 2, 2025");
  });

  it("says when an answer is due by the company's day", () => {
    // Noon on Monday in New York.
    expect(answerDay("2026-12-14T17:00:00Z", TZ, TODAY)).toBe("Monday");
    // 01:31 UTC on the 14th is still Sunday the 13th in New York.
    expect(answerDay("2026-12-14T01:31:00Z", TZ, TODAY)).toBe("tomorrow");
    expect(answerDay("2026-12-12T22:00:00Z", TZ, TODAY)).toBe("today");
    expect(answerDay("2026-12-30T17:00:00Z", TZ, TODAY)).toBe("Dec 30");
  });
});

describe("paperwork dots and words", () => {
  it("reads each paper the way its chip does", () => {
    expect(paperTone(paper("w9", "ok"))).toBe("ok");
    expect(paperTone(paper("w9", "missing"))).toBe("bad");
    expect(paperTone(paper("liability", "expired"))).toBe("bad");
    expect(paperTone(paper("liability", "expiring", { days_left: 12 }))).toBe("soon");
    expect(paperTone(paper("liability", "ok", { verified: false }))).toBe("check");
    expect(paperTone(paper("liability", "expired", { waiting: true }))).toBe("check");
  });

  it("says the problem in words, with the day it runs out", () => {
    expect(paperProblem(paper("workers_comp", "expiring", { expires_on: "2026-12-31", days_left: 19 }), TODAY)).toBe("Comp runs out Dec 31, in 19 days");
    expect(paperProblem(paper("liability", "expired", { expires_on: "2026-12-02", days_left: -10 }), TODAY)).toBe("Liability ran out Dec 2");
    expect(paperProblem(paper("w9", "missing"), TODAY)).toBe("No W-9: get it before you pay them");
    expect(paperProblem(paper("liability", "expiring", { expires_on: "2026-12-13", days_left: 1 }), TODAY)).toBe("Liability runs out tomorrow");
    expect(paperProblem(paper("w9", "ok"), TODAY)).toBeNull();
  });

  it("puts the worst first and counts the rest", () => {
    const rows = [paper("w9", "ok"), paper("liability", "expiring", { expires_on: "2027-01-08", days_left: 27 }), paper("workers_comp", "missing")];
    expect(paperworkProblem(rows, TODAY)).toEqual({ tone: "bad", text: "No workers’ comp on file", more: 1 });
    expect(paperworkProblem([paper("w9", "ok")], TODAY)).toBeNull();
  });

  it("reads a document's dot from its own dates", () => {
    expect(docTone({ expires_on: "2025-06-30", verified_at: "2024-07-05T12:00:00Z" }, TODAY)).toBe("bad");
    expect(docTone({ expires_on: "2026-12-31", verified_at: "2024-07-05T12:00:00Z" }, TODAY)).toBe("soon");
    expect(docTone({ expires_on: "2027-06-30", verified_at: null }, TODAY)).toBe("check");
    expect(docTone({ expires_on: null, verified_at: "2024-07-05T12:00:00Z" }, TODAY)).toBe("ok");
  });

  it("says when the next reminder goes out", () => {
    expect(nextReminder("2026-12-31", TODAY)).toBe("2026-12-24");
    expect(nextReminder("2026-12-16", TODAY)).toBe("2026-12-16");
    expect(nextReminder("2027-03-14", TODAY)).toBe("2027-02-12");
    expect(nextReminder("2026-12-02", TODAY)).toBeNull();
    expect(nextReminder(null, TODAY)).toBeNull();
  });

  it("counts the subs to chase by their worst paper", () => {
    const counts = chaseCounts([
      [paper("w9", "missing"), paper("liability", "expiring", { days_left: 4 })],
      [paper("liability", "expired")],
      [paper("liability", "expiring", { days_left: 27 })],
      [paper("w9", "ok")],
    ]);
    expect(counts).toEqual({ bad: 2, check: 0, soon: 1 });
    expect(chaseNote(counts)).toBe("2 missing or ran out, 1 runs out within 30 days");
    expect(chaseNote({ bad: 0, check: 0, soon: 0 })).toBe("everything’s on file");
  });
});

describe("pay figures", () => {
  it("adds up the year by the company's day paid, by sub and by month", () => {
    const rows = [
      pay({ subcontractor_id: "a", paid_at: "2026-03-10T15:00:00Z", paid_amount: 1000.5 }),
      pay({ subcontractor_id: "a", paid_at: "2026-03-20T15:00:00Z", paid_amount: 200.25 }),
      pay({ subcontractor_id: "b", paid_at: "2026-07-04T15:00:00Z", paid_amount: 50 }),
      // New Year's Eve in New York, already 2027 in UTC: still this year.
      pay({ subcontractor_id: "b", paid_at: "2027-01-01T03:00:00Z", paid_amount: 10 }),
      // New Year's Eve in UTC, but Dec 31 2025 in New York: last year.
      pay({ subcontractor_id: "b", paid_at: "2026-01-01T03:00:00Z", paid_amount: 999 }),
      pay({ subcontractor_id: "b", status: "done", paid_at: null, paid_amount: null }),
    ];
    const year = paidThisYear(rows, 2026, TZ);
    expect(year.amount).toBe(1260.75);
    expect(year.jobs).toBe(4);
    expect(year.months[2]).toEqual({ amount: 1200.75, jobs: 2 });
    expect(year.months[11]).toEqual({ amount: 10, jobs: 1 });
    expect(year.months[0]).toEqual({ amount: 0, jobs: 0 });
    expect(year.bySub.get("a")).toEqual({ amount: 1200.75, jobs: 2, last: "2026-03-20" });
    expect(year.bySub.get("b")).toEqual({ amount: 60, jobs: 2, last: "2026-12-31" });
  });

  it("groups what's owed by sub, the most first, with the oldest day done", () => {
    const groups = owedBySub([
      pay({ subcontractor_id: "a", status: "done", total: 540, earned_on: "2026-12-03", sub: { name: "Precision" } }),
      pay({ subcontractor_id: "a", status: "done", total: 980, earned_on: "2026-12-10", sub: { name: "Precision" } }),
      pay({ subcontractor_id: "a", status: "done", total: 340.1, earned_on: "2026-11-30", sub: { name: "Precision" } }),
      pay({ subcontractor_id: "b", status: "done", total: 3200, earned_on: "2026-12-01", sub: { name: "Northside" } }),
      pay({ subcontractor_id: "b", status: "paid", total: 5000, sub: { name: "Northside" } }),
    ]);
    expect(groups.map((g) => [g.name, g.total, g.since, g.pays.length])).toEqual([
      ["Northside", 3200, "2026-12-01", 1],
      ["Precision", 1860.1, "2026-11-30", 3],
    ]);
    expect(groups[1]!.pays.map((p) => p.earned_on)).toEqual(["2026-11-30", "2026-12-03", "2026-12-10"]);
  });

  it("averages paid jobs this year and last", () => {
    const rows = [
      pay({ paid_at: "2026-05-01T15:00:00Z", paid_amount: 900 }),
      pay({ paid_at: "2026-06-01T15:00:00Z", paid_amount: 1000 }),
      pay({ paid_at: "2025-06-01T15:00:00Z", paid_amount: 700 }),
    ];
    expect(averageJob(rows, 2026, TZ)).toEqual({ now: 950, before: 700 });
    expect(averageJob(rows, 2024, TZ)).toEqual({ now: null, before: null });
  });
});

describe("offers", () => {
  const sent = (status: string, extra: Record<string, unknown> = {}) => ({ status, offered_at: "2026-07-02T15:00:00Z", ...extra });

  it("counts offers taken among those answered this year", () => {
    const o = offersTaken([
      sent("paid"), sent("paid"), sent("done"), sent("accepted"),
      sent("cancelled", { offer_outcome: "accepted" }),
      sent("cancelled"),
      sent("declined", { answered_at: "2026-07-03T15:00:00Z" }), sent("declined", { answered_at: "2026-07-09T15:00:00Z" }),
      sent("withdrawn"), sent("offered"),
      sent("paid", { offered_at: "2025-07-02T15:00:00Z" }),
      { status: "paid", offered_at: null },
    ], 2026, TZ);
    expect(o).toEqual({ taken: 5, answered: 7, declined: 2, expired: 0, declinedIn: 6 });
    expect(offersTakenNote(o)).toBe("turned down 2 in July");
    expect(offersTakenNote({ taken: 3, answered: 3, declined: 0, expired: 0, declinedIn: null })).toBe("took every one");
    expect(offersTakenNote({ taken: 1, answered: 3, declined: 1, expired: 1, declinedIn: null })).toBe("turned down 1, 1 not answered");
  });

  it("lists the offers still waiting and when they're due", () => {
    const now = new Date("2026-12-12T15:00:00Z");
    const rows = [
      { status: "offered", respond_by: "2026-12-14T17:00:00Z", sub: { name: "Summit Hauling" } },
      { status: "offered", respond_by: "2026-12-14T01:31:00Z", sub: { name: "Precision Striping LLC" } },
      { status: "offered", respond_by: "2026-12-10T01:31:00Z", sub: { name: "Ruiz Crack Sealing" } },
    ];
    const out = waiting(rows, now);
    expect(out).toHaveLength(2);
    expect(waitingNote(out, TZ, TODAY)).toBe("Summit and Precision, first answer by tomorrow");
    expect(waitingNote([out[0]!], TZ, TODAY)).toBe("Summit Hauling, answer by Monday");
    expect(waitingNote([{ status: "offered", respond_by: null, sub: { name: "Summit Hauling" } }], TZ, TODAY)).toBe("Summit Hauling, no deadline");
    expect(waitingNote([], TZ, TODAY)).toBe("none out now");
  });

  it("gives each job's pay a pill", () => {
    const now = new Date("2026-12-12T15:00:00Z");
    expect(jobPill({ status: "offered", respond_by: "2026-12-14T17:00:00Z" }, now)).toEqual({ label: "Offered", tone: "wait" });
    expect(jobPill({ status: "offered", respond_by: "2026-12-10T17:00:00Z" }, now).label).toBe("No answer");
    expect(jobPill({ status: "offered", accepted_snapshot: { total: 1 }, respond_by: null }, now).label).toBe("New price waiting");
    expect(jobPill({ status: "offered", accepted_snapshot: { total: 1 }, respond_by: "2026-12-10T17:00:00Z" }, now).label).toBe("Agreed");
    expect(jobPill({ status: "done" }, now)).toEqual({ label: "Work done", tone: "am" });
    expect(jobPill({ status: "paid" }, now)).toEqual({ label: "Paid", tone: "ok" });
  });

  it("lists this year's jobs and any still open", () => {
    const base = { earned_on: null, offered_at: null, created_at: "2025-03-01T15:00:00Z", paid_at: null };
    expect(thisYears({ ...base, status: "offered" }, 2026, TZ)).toBe(true);
    expect(thisYears({ ...base, status: "paid", earned_on: "2025-12-20", paid_at: "2026-01-05T15:00:00Z" }, 2026, TZ)).toBe(true);
    expect(thisYears({ ...base, status: "paid", earned_on: "2025-06-20", paid_at: "2025-07-05T15:00:00Z" }, 2026, TZ)).toBe(false);
    expect(thisYears({ ...base, status: "declined", offered_at: "2026-07-02T15:00:00Z" }, 2026, TZ)).toBe(true);
  });
});

describe("money above a bar, and the reminder line", () => {
  it("rounds to what fits above a bar", () => {
    expect(barMoney(980, "$")).toBe("$980");
    expect(barMoney(7700, "$")).toBe("$7.7K");
    expect(barMoney(7000, "$")).toBe("$7K");
    expect(barMoney(18_420, "$")).toBe("$18K");
    expect(barMoney(1_240_000, "$")).toBe("$1.2M");
  });

  it("words the reminders from the real setting", () => {
    expect(reminderLine(true, { email: true, sms: true })).toBe("Subs get an email or text 30 days and 7 days before their insurance runs out, and the day it does");
    expect(reminderLine(true, { email: false, sms: true })).toContain("Subs get a text 30 days");
    expect(reminderLine(true, { email: false, sms: false })).toContain("none go out");
    expect(reminderLine(false, { email: true, sms: true })).toContain("don’t get reminders");
  });
});
