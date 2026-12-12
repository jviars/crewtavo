/**
 * Home (features/home): the workflow strip's figures, their weeks and the words that take color, what each
 * needs-attention row's icon says, when Home is a business's first visit, the days collected is
 * compared with, and the setup checklist's order: done first, the step up next, then the rest with
 * how long each takes.
 */
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { attentionLook, nothingYet, sameDaysLastMonth, shownAttention } from "../src/features/home/HomePage";
import { orderSteps, SetupChecklist, type SetupStep } from "../src/features/home/SetupCard";
import { cameWords, stageTrends, type WorkflowDay } from "../src/features/home/trends";
import type { Dashboard } from "../src/features/home/types";
import { workflowColumns, WorkflowStrip } from "../src/features/home/WorkflowStrip";

const workflow = (over: Partial<{ [K in keyof Dashboard["workflow"]]: Partial<Dashboard["workflow"][K]> }> = {}): Dashboard["workflow"] => ({
  requests: { new: 4, assessment_complete: 1, overdue: 2, ...over.requests },
  quotes: { awaiting: 3, awaiting_value: 9924, approved: 1, approved_value: 1259, draft: 2, draft_value: 13643, ...over.quotes },
  jobs: { to_invoice: 1, to_invoice_value: 2350, active: 8, ...over.jobs },
  invoices: { awaiting: 5, awaiting_value: 60987, past_due: 2, past_due_value: 44264, draft: 2, ...over.invoices },
});

describe("Home's workflow strip", () => {
  it("leads each column with its figure and the word after it", () => {
    const cols = workflowColumns(workflow());
    expect(cols.map((c) => [c.label, c.value, c.unit])).toEqual([
      ["Requests", 5, "open"],
      ["Quotes", 24826, "6 open"],
      ["Jobs", 8, "active"],
      ["Invoices", 60987, "awaiting"],
    ]);
  });

  it("colors only what someone must act on: requests waiting over 2 days amber, past due red", () => {
    const cols = workflowColumns(workflow());
    const toned = cols.flatMap((c) => c.rows.filter((r) => r.tone).map((r) => [r.label, r.tone]));
    expect(toned).toEqual([["Waiting over 2 days", "warning"], ["Past due, 2", "danger"]]);
    const calm = workflowColumns(workflow({ requests: { overdue: 0 }, invoices: { past_due: 0, past_due_value: 0 } }));
    expect(calm.flatMap((c) => c.rows.filter((r) => r.tone))).toEqual([]);
  });

  it("gives a phone one short note per figure, amber or red like the row it stands for (Mobile-Work.dc.html)", () => {
    expect(workflowColumns(workflow()).map((c) => [c.note, c.noteTone])).toEqual([
      ["2 waiting", "warning"], ["6 open", undefined], ["1 to invoice", undefined], ["$44,264 past due", "danger"],
    ]);
    const calm = workflowColumns(workflow({ requests: { overdue: 0 }, invoices: { past_due: 0 } }));
    expect(calm.map((c) => [c.note, c.noteTone])).toEqual([["4 new", undefined], ["6 open", undefined], ["1 to invoice", undefined], ["5 awaiting", undefined]]);
  });

  it("puts under each line only what someone must see to: waiting requests, approved quotes, jobs to invoice, past due", () => {
    expect(workflowColumns(workflow()).map((c) => c.rows.map((r) => r.label))).toEqual([
      ["Waiting over 2 days"], ["Approved, 1"], ["Requires invoicing, 1"], ["Past due, 2"],
    ]);
    const calm = workflowColumns(workflow({ requests: { overdue: 0 }, quotes: { approved: 0, approved_value: 0 }, jobs: { to_invoice: 0, to_invoice_value: 0 }, invoices: { past_due: 0 } }));
    expect(calm.map((c) => c.rows)).toEqual([[], [], [], []]);
  });

  it("adds autopay's rows only when there are some, and leaves invoices out for people who don't see money", () => {
    const rows = workflowColumns(workflow({ invoices: { autopay_failed: 1, autopay_failed_value: 85, autopay_approval: 2 } }))[3]!.rows.map((r) => r.label);
    expect(rows).toEqual(["Past due, 2", "Autopay failed, 1", "Needs your OK"]);
    expect(workflowColumns(workflow(), false).map((c) => c.key)).toEqual(["requests", "quotes", "jobs"]);
  });

  it("draws on the shared stats strip, each figure one link to its list, a line of its weeks behind it", () => {
    const trends = stageTrends([{ day: "2026-10-20", requests: 2, quoted: 500, jobs: 1, invoiced: 300 }, { day: "2026-12-10", requests: 3, quoted: 0, jobs: 0, invoiced: 0 }], "2026-12-11");
    const html = renderToStaticMarkup(h(MemoryRouter, null, h(WorkflowStrip, { workflow: workflow(), trends, vs: "Nov 1–11" })));
    expect(html).toMatch(/^<div class="strip [^"]+" role="group" aria-label="Workflow" data-count="4">/);
    expect(html.match(/<a /g)).toHaveLength(4);
    expect(html.match(/href="\/(requests|quotes|jobs|invoices)"/g)).toEqual(['href="/requests"', 'href="/quotes"', 'href="/jobs"', 'href="/invoices"']);
    expect(html.match(/<svg[^>]+role="img"/g)).toHaveLength(4);
    expect(html).toContain('aria-label="Requests that came in each week, the last 8 weeks: 2, 0, 0, 0, 0, 0, 0, 3"');
    expect(html).toContain("3 came in this month");
    expect(html).toContain("Nothing invoiced this month");
  });

  it("holds the line's place while the weeks load, and leaves it out when they couldn't be read", () => {
    const loading = renderToStaticMarkup(h(MemoryRouter, null, h(WorkflowStrip, { workflow: workflow(), vs: "Nov 1–11" })));
    expect(loading).not.toMatch(/<svg[^>]+role="img"/);
    expect(loading.match(/waiting[^"]*" aria-hidden="true"/g)).toHaveLength(4);
    const failed = renderToStaticMarkup(h(MemoryRouter, null, h(WorkflowStrip, { workflow: workflow(), trends: null, vs: "Nov 1–11" })));
    expect(failed).not.toMatch(/waiting[^"]*" aria-hidden/);
    expect(failed).not.toContain("this month");
  });
});

describe("what came into each stage", () => {
  const day = (d: string, n: Partial<WorkflowDay> = {}): WorkflowDay => ({ day: d, requests: 0, quoted: 0, jobs: 0, invoiced: 0, ...n });

  it("adds up the seven days back from today, eight times, so the last week is a whole one", () => {
    const t = stageTrends([day("2026-10-17", { requests: 1 }), day("2026-10-24", { requests: 2 }), day("2026-12-05", { requests: 4 }), day("2026-12-11", { requests: 5, quoted: "120.50" })], "2026-12-11");
    expect(t.requests.weeks).toEqual([1, 2, 0, 0, 0, 0, 0, 9]);
    expect(t.quoted.weeks).toEqual([0, 0, 0, 0, 0, 0, 0, 120.5]);
  });

  it("weighs this month so far against the same dates of last month, and nothing before or after", () => {
    const t = stageTrends([day("2026-10-31", { jobs: 7 }), day("2026-11-03", { jobs: 2 }), day("2026-11-11", { jobs: 1 }), day("2026-11-12", { jobs: 9 }), day("2026-12-01", { jobs: 4 }), day("2026-12-12", { jobs: 6 })], "2026-12-11");
    expect([t.jobs.month, t.jobs.lastMonth]).toEqual([4, 3]);
  });

  it("starts the line at the first week anything came in, and draws none with fewer than four weeks", () => {
    expect(stageTrends([day("2026-11-07", { invoiced: 80 }), day("2026-12-11", { requests: 1 })], "2026-12-11").invoiced.weeks).toEqual([80, 0, 0, 0, 0]);
    expect(stageTrends([day("2026-11-21", { invoiced: 80 })], "2026-12-11").invoiced.weeks).toEqual([]);
    expect(stageTrends([], "2026-12-11").requests).toEqual({ weeks: [], month: 0, lastMonth: 0 });
  });

  it("says in words what came in this month and how it stands against the same days last month", () => {
    const count = { verb: "came in", money: () => undefined };
    const money = { verb: "invoiced", money: (n: number) => `$${n}` };
    expect(cameWords({ month: 11, lastMonth: 8 }, count, "Nov 1–11")).toEqual({ lead: "11 came in this month, ", change: { text: "3 more", tone: "good" }, after: " than Nov 1–11" });
    expect(cameWords({ month: 2, lastMonth: 5 }, count, "Nov 1–11")).toEqual({ lead: "2 came in this month, ", change: { text: "3 fewer", tone: "danger" }, after: " than Nov 1–11" });
    expect(cameWords({ month: 900, lastMonth: 1000 }, money, "Nov 1–11").change).toEqual({ text: "$100 less", tone: "danger" });
    expect(cameWords({ month: 4, lastMonth: 4 }, count, "Nov 1–11")).toEqual({ lead: "4 came in this month", after: ", the same as Nov 1–11" });
    expect(cameWords({ month: 0, lastMonth: 0 }, money, "Nov 1–11")).toEqual({ lead: "Nothing invoiced this month" });
    expect(cameWords({ month: 0, lastMonth: 0 }, count, "Nov 1–11")).toEqual({ lead: "None came in this month" });
    expect(cameWords({ month: 6, lastMonth: 0 }, count, "Nov 1–11")).toEqual({ lead: "6 came in this month" });
  });
});

describe("Home's needs attention", () => {
  it("says what each item is with its icon's color, never a colored tile", () => {
    expect(attentionLook({ kind: "invoice", title: "Invoice #212 is past due" })).toEqual({ icon: "invoice", tone: "danger" });
    expect(attentionLook({ kind: "autopay_failed", title: "Autopay failed: Tom Becker" })).toEqual({ icon: "card", tone: "danger" });
    expect(attentionLook({ kind: "quote", title: "Quote #88 approved: convert to a job" })).toEqual({ icon: "check", tone: "good" });
    expect(attentionLook({ kind: "quote", title: "Quote #91: changes requested" })).toEqual({ icon: "quote", tone: "warning" });
    expect(attentionLook({ kind: "equipment", title: "Oil change overdue" })).toEqual({ icon: "truck", tone: "warning" });
    expect(attentionLook({ kind: "visit", title: "Weather hold: Leaf cleanup" })).toEqual({ icon: "cloud" });
    expect(attentionLook({ kind: "something_new", title: "Anything" })).toEqual({ icon: "alert" });
  });
});

describe("Needs attention's length", () => {
  it("shows six things until Show all, so today's visits stay in view, and all seven when there's only one more", () => {
    const items = (n: number) => Array.from({ length: n }, (_, i) => i);
    expect(shownAttention(items(14), false)).toEqual({ shown: items(6), folds: true });
    expect(shownAttention(items(14), true)).toEqual({ shown: items(14), folds: true });
    expect(shownAttention(items(7), false)).toEqual({ shown: items(7), folds: false });
    expect(shownAttention(items(3), false)).toEqual({ shown: items(3), folds: false });
  });
});

describe("a business's first visit", () => {
  const empty = workflow({ requests: { new: 0, assessment_complete: 0, overdue: 0 }, quotes: { awaiting: 0, approved: 0, draft: 0 }, jobs: { to_invoice: 0, active: 0 }, invoices: { awaiting: 0, draft: 0, past_due: 0 } });
  const today = (total: number) => ({ total, by_status: {}, visits: [] });

  it("is Home with nothing to show yet: no work, no visits today, nothing to see to", () => {
    expect(nothingYet({ workflow: empty, today: today(0) }, 0)).toBe(true);
    expect(nothingYet({ workflow: empty, today: today(1) }, 0)).toBe(false);
    expect(nothingYet({ workflow: empty, today: today(0) }, 1)).toBe(false);
    expect(nothingYet({ workflow: workflow({ ...empty, quotes: { ...empty.quotes, draft: 1 } }), today: today(0) }, 0)).toBe(false);
  });
});

describe("collected this month's comparison", () => {
  it("names the same days of last month, cut to that month's length", () => {
    expect(sameDaysLastMonth("2026-11-21")).toBe("Oct 1–21");
    expect(sameDaysLastMonth("2026-03-31")).toBe("Feb 1–28");
    expect(sameDaysLastMonth("2026-01-01")).toBe("Dec 1");
  });
});

describe("the setup checklist (Setup-Flow.dc.html)", () => {
  const step = (key: string, done: boolean, minutes = 2): SetupStep => ({ key, show: true, done, title: `Step ${key}`, detail: `What ${key} is for.`, to: `/${key}`, minutes, action: `Do ${key}` });
  const steps = [step("prices", true), step("payments", false, 3), step("logo", true), step("email", false), step("team", false, 3)];

  it("puts done steps first, then the one up next, then the rest in order", () => {
    const order = orderSteps(steps);
    expect(order.done.map((s) => s.key)).toEqual(["prices", "logo"]);
    expect(order.next?.key).toBe("payments");
    expect(order.rest.map((s) => s.key)).toEqual(["email", "team"]);
  });

  it("shows how long each step left takes, and the step up next with its button inside its one link", () => {
    const html = renderToStaticMarkup(h(MemoryRouter, null, h(SetupChecklist, { steps, done: 2 })));
    expect(html.match(/<a /g)).toHaveLength(5);
    expect(html).toMatch(/Step payments<span class="[^"]+">Up next<\/span>/);
    expect(html).toMatch(/<span class="btn btn-sm [^"]+" aria-hidden="true">Do payments<\/span><\/a>/);
    expect(html).not.toContain("btn-primary");
    expect(html).toContain(">2 min<");
    expect(html).toContain(">3 min<");
    expect(html).toContain("Step prices<span class=\"sr-only\"> (done)</span>");
    // The side column's is short: no progress bar, done steps without the word, and only the step up next says what it's for.
    expect(html).not.toContain("of 5 done");
    expect(html).not.toContain(">Done<");
    expect(html.match(/What \w+ is for\./g)).toEqual(["What payments is for."]);
  });

  it("is the screen on a first visit: a progress bar, what each step is for, and the one green button", () => {
    const html = renderToStaticMarkup(h(MemoryRouter, null, h(SetupChecklist, { steps, done: 2, full: true })));
    expect(html).toContain("2 of 5 done");
    expect(html.match(/>Done</g)).toHaveLength(2);
    expect(html.match(/btn-primary/g)).toHaveLength(1);
    expect(html.match(/What \w+ is for\./g)).toEqual(["What payments is for.", "What email is for.", "What team is for."]);
  });
});
