import { describe, expect, it } from "vitest";
import { callbackDays, isCallback, mentions, scorecardRow, scorecards, visitValue, type LaterVisit, type ScoreJob, type ScoreVisit } from "../src/scorecards";

const oneOff = (over: Partial<ScoreJob> = {}): ScoreJob => ({ kind: "one_off", title: "Patio", property_id: "p1", contract_total: 900, lines: [{ quantity: 1, unit_price: 900, service_id: "patio" }], visit_count: 3, ...over });
const weekly = (over: Partial<ScoreJob> = {}): ScoreJob => ({ kind: "recurring", title: "Weekly mowing", property_id: "p1", contract_total: 20, lines: [{ quantity: 1, unit_price: 45, service_id: "mow" }, { quantity: 1, unit_price: -25, discount_billing: "once", service_id: null }], visit_count: 30, ...over });
const visit = (over: Partial<ScoreVisit> = {}): ScoreVisit => ({ id: "v1", job_id: "j1", property_id: null, price: null, starts_at: "2026-10-05T13:00:00Z", completed_at: "2026-10-05T16:00:00Z", people: ["ann"], job: oneOff(), ...over });
const later = (over: Partial<LaterVisit> = {}): LaterVisit => ({ id: "b1", job_id: "j9", property_id: null, created_at: "2026-10-12T15:00:00Z", job: { kind: "one_off", title: "Patio repair", property_id: "p1", lines: [{ service_id: "patio" }] }, ...over });

describe("a visit's value", () => {
  it("is its own price, a visit of a recurring job, or its share of a one-off job", () => {
    expect(visitValue(visit({ price: 120 }))).toBe(120);
    expect(visitValue(visit({ job: weekly() }))).toBe(45);
    expect(visitValue(visit())).toBe(300);
    expect(visitValue(visit({ job: oneOff({ contract_total: null, lines: [{ quantity: 2, unit_price: 150, service_id: null }], visit_count: 2 }) }))).toBe(150);
    expect(visitValue(visit({ job: null }))).toBe(0);
  });
});

describe("a callback", () => {
  it("is a visit booked for the same property and service within the window, off the plan", () => {
    expect(isCallback(visit(), later(), 30)).toBe(true);
    expect(isCallback(visit(), later({ created_at: "2026-11-10T15:00:00Z" }), 30)).toBe(false);
    expect(isCallback(visit(), later({ created_at: "2026-10-04T15:00:00Z" }), 30)).toBe(false);
    expect(isCallback(visit(), later({ job: { kind: "one_off", title: "Patio repair", property_id: "p2", lines: [{ service_id: "patio" }] } }), 30)).toBe(false);
    expect(isCallback(visit(), later({ job: { kind: "one_off", title: "Mulch", property_id: "p1", lines: [{ service_id: "mulch" }] } }), 30)).toBe(false);
  });

  it("is never the next visit of a recurring job, nor a new recurring job", () => {
    const done = visit({ job: weekly(), job_id: "w1" });
    expect(isCallback(done, later({ job_id: "w1", job: { kind: "recurring", title: "Weekly mowing", property_id: "p1", lines: [{ service_id: "mow" }] } }), 30)).toBe(false);
    expect(isCallback(done, later({ job: { kind: "recurring", title: "Mowing 2027", property_id: "p1", lines: [{ service_id: "mow" }] } }), 30)).toBe(false);
    // A re-mow booked as a job of its own is one.
    expect(isCallback(done, later({ job: { kind: "one_off", title: "Re-mow", property_id: "p1", lines: [{ service_id: "mow" }] } }), 30)).toBe(true);
  });

  it("is a visit added to the same one-off job after the work was done, and matches by title without price list items", () => {
    expect(isCallback(visit(), later({ job_id: "j1", job: { kind: "one_off", title: "Patio", property_id: "p1", lines: [{ service_id: "patio" }] } }), 30)).toBe(true);
    const plain = visit({ job: oneOff({ title: "Gutter clean", lines: [{ quantity: 1, unit_price: 100, service_id: null }] }) });
    expect(isCallback(plain, later({ job: { kind: "one_off", title: " gutter clean ", property_id: "p1", lines: [] } }), 30)).toBe(true);
    expect(isCallback(plain, later({ job: { kind: "one_off", title: "Roof", property_id: "p1", lines: [] } }), 30)).toBe(false);
  });

  it("window comes from a set list", () => {
    expect(callbackDays("14")).toBe(14);
    expect(callbackDays("13")).toBe(30);
    expect(callbackDays(undefined)).toBe(30);
  });
});

describe("a review naming someone", () => {
  const team = [{ user_id: "ann", name: "Ann Lee" }, { user_id: "ben", name: "Ben Ortiz" }, { user_id: "ben2", name: "Ben Shaw" }];
  it("names them by full name, or a first name only they have", () => {
    expect(mentions("Ann was great!", team[0]!, team)).toBe(true);
    expect(mentions("ANNE came by", team[0]!, team)).toBe(false);
    expect(mentions("Ben did a nice job", team[1]!, team)).toBe(false);
    expect(mentions("Thanks Ben Ortiz", team[1]!, team)).toBe(true);
    expect(mentions(null, team[0]!, team)).toBe(false);
  });
});

describe("scorecards", () => {
  const team = [{ user_id: "ann", name: "Ann Lee" }, { user_id: "ben", name: "Ben Ortiz" }, { user_id: "sam", name: "Sam Sales" }];
  const card = scorecards({
    team,
    visits: [
      visit({ id: "v1", people: ["ann", "ben"], price: 300 }),
      visit({ id: "v2", people: ["ann", "sub"], price: 100, starts_at: "2026-10-06T13:00:00Z", completed_at: "2026-10-06T15:00:00Z", property_id: "p9" }),
      visit({ id: "v3", people: ["sub"], price: 500 }),
    ],
    later: [later({ id: "b1" })],
    time: [
      { user_id: "ann", visit_id: "v1", started_at: "2026-10-05T14:50:00Z", paid_hours: 4 },
      { user_id: "ann", visit_id: "v1", started_at: "2026-10-05T12:00:00Z", paid_hours: 0 },
      { user_id: "ben", visit_id: "v1", started_at: "2026-10-05T15:20:00Z", paid_hours: 4 },
      { user_id: "ann", visit_id: "v2", started_at: "2026-10-06T13:00:30Z", paid_hours: 2 },
      { user_id: "ann", visit_id: null, started_at: "2026-10-06T08:00:00Z", paid_hours: 2 },
    ],
    quotes: [
      { status: "approved", total: 1000, salesperson_id: "sam", created_by: "ann" },
      { status: "sent", total: 400, salesperson_id: null, created_by: "sam" },
      { status: "lost", total: 200, salesperson_id: "sam", created_by: null },
    ],
    reviews: [{ id: "r1", comment: "Ann and Ben were great", rating: 5, posted_at: "2026-10-07T00:00:00Z" }, { id: "r2", comment: "Ann was late", rating: 3, posted_at: "2026-10-08T00:00:00Z" }],
    arrivalWindowMin: 120,
    callbackDays: 30,
  });
  const ann = card.people.find((p) => p.user_id === "ann")!;
  const ben = card.people.find((p) => p.user_id === "ben")!;
  const sam = card.people.find((p) => p.user_id === "sam")!;

  it("shares each visit's value among the team on it, and leaves subs out", () => {
    expect(ann.visits).toBe(2);
    // Half of $300 and all of $100: the sub on v2 isn't scored, so Ann's the only one sharing it.
    expect(ann.revenue).toBe(250);
    expect(ann.avg_ticket).toBe(200);
    expect(ben.revenue).toBe(150);
    expect(card.people.some((p) => p.user_id === "sub")).toBe(false);
    expect(card.team.visits).toBe(2);
    expect(card.team.revenue).toBe(400);
  });

  it("works out revenue per hour from all the hours they worked", () => {
    expect(ann.hours).toBe(8);
    expect(ann.revenue_per_hour).toBe(31.25);
  });

  it("counts on time from the first clock-in, against the arrival window", () => {
    // v1 starts 13:00 with a 2-hour window: Ann's first clock-in (12:00) is on time, Ben's 15:20 is 20 minutes late.
    expect(ann.timed_arrivals).toBe(2);
    expect(ann.on_time).toBe(2);
    expect(ben.on_time_rate).toBe(0);
    expect(ben.late).toEqual([{ visit_id: "v1", minutes_late: 20 }]);
  });

  it("counts callbacks against everyone on the visit", () => {
    expect(ann.callbacks).toEqual([{ visit_id: "v1", return_visit_id: "b1", days: 7 }]);
    expect(ann.callback_rate).toBe(0.5);
    expect(ben.callbacks.length).toBe(1);
    expect(card.team.callbacks).toBe(1);
  });

  it("credits reviews and quotes", () => {
    expect(ann.review_mentions.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(ann.review_rating).toBe(4);
    expect(ben.review_mentions.length).toBe(1);
    expect(sam).toMatchObject({ quotes_sent: 3, quotes_won: 1, won_value: 1000, visits: 0 });
    expect(sam.conversion).toBeCloseTo(1 / 3);
    expect(card.team.review_mentions).toBe(2);
  });

  it("writes a row without money for those who don't see it", () => {
    expect(scorecardRow(ann, false)).toEqual({ name: "Ann Lee", visits: 2, hours: 8, on_time_rate: 100, callbacks: 1, review_mentions: 2, conversion: "" });
    expect(scorecardRow(ann, true)).toMatchObject({ revenue: 250, avg_ticket: 200, revenue_per_hour: 31.25, won_value: 0 });
  });
});
