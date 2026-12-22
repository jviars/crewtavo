/**
 * A rule about a quote waiting for an answer or an invoice waiting to be paid, by the time its run
 * goes (services/automations.ts settledSkip): the run was queued when the quote was sent or the
 * invoice went past due, and nothing is sent when the client has said yes or paid since. PostgREST
 * is a stand-in answering over fetch and sending is mocked, as in visitNotices.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";

vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  emailReady: vi.fn(async () => true),
  sendEmail: vi.fn(async () => ({ sent: true, id: "email-1" })),
  sendSms: vi.fn(async () => ({ sent: true, id: "sms-1" })),
}));

const notify = await import("../src/lib/notify");
const { executeRun, settledSkip } = await import("../src/services/automations");
const { adminClient } = await import("../src/lib/supabase");
const sendEmail = vi.mocked(notify.sendEmail);

const env: Env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
};
const CO = "00000000-0000-4000-8000-0000000000c1";
const ANA_ID = "00000000-0000-4000-8000-0000000000a1";
const INVOICE = "00000000-0000-4000-8000-0000000000d1";
const QUOTE = "00000000-0000-4000-8000-0000000000e1";

type Row = Record<string, any>;
interface Call {
  method: string;
  path: string;
  body: any;
}

const ANA: Row = {
  id: ANA_ID, company_id: CO, display_name: "Ana Smith", email: "ana@example.com", phone: "+15405550100", tags: [], status: "active", lead_source: null,
  review_opt_out: false, marketing_opt_out: false, sms_opt_out_at: null,
};
const company: Row = { id: CO, name: "Acme Lawn", phone: "555-0100", email: "office@acme.example", website: null, timezone: "America/New_York", currency: "USD", trade_preset: "lawn_care", address: {}, settings: {} };
/** Invoice #3, $120 and a week past due. */
const invoice = (over: Row = {}): Row => ({
  id: INVOICE, company_id: CO, number: 3, subject: null, status: "overdue", kind: "standard", total: 120, balance_due: 120, amount_paid: 0, client_id: ANA_ID, job_id: null, job: null, lines: [{ name: "Mowing" }], ...over,
});
/** Quote #8, sent three days ago. */
const quote = (over: Row = {}): Row => ({
  id: QUOTE, company_id: CO, number: 8, title: "Fall cleanup", status: "sent", total: 450, tax_rate: 0, discount_amount: 0, range_low: null, range_high: null, priced_on_site_at: null, exact_sent_at: null,
  roof_package_id: null, work_kind: null, option_id: null, client_id: ANA_ID, property_id: null, package: null, property: null, promo: null, lines: [{ name: "Leaf removal", option_id: null, quantity: 1, unit_price: 450, taxable: false, optional: false, selected: true }], options: [], ...over,
});
/** The starter rule's reminder, and a follow-up a business wrote without the starter's "is still sent" condition. */
const pastDue: Row = {
  id: "rule-1", company_id: CO, name: "Remind clients when an invoice is past due", trigger: "invoice.overdue", enabled: true, delay_minutes: 0, conditions: [], run_count: 0, template_key: "invoice_overdue",
  actions: [{ type: "send_email", subject: "Reminder: invoice #{{number}} from {{company.name}} is past due", body: "This is a friendly reminder that invoice #{{number}} has a balance of {{balance}}." }],
};
const followUp: Row = {
  id: "rule-1", company_id: CO, name: "Check in on quotes", trigger: "quote.sent", enabled: true, delay_minutes: 4320, conditions: [], run_count: 0, template_key: null,
  actions: [{ type: "send_email", subject: "Any questions about quote #{{number}}?", body: "You can review and approve it here: {{link}}" }],
};
const run = (subject: "invoice" | "quote") => ({ id: 7, company_id: CO, rule_id: "rule-1", subject_type: subject, subject_id: subject === "invoice" ? INVOICE : QUOTE, activity_id: 5, result: [], claim_token: "claim-1" });

/** PostgREST over fetch: GETs answer from `tables`, filtered by eq. on the row's own columns; functions answer true. */
function serve(tables: Record<string, Row[]>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/rest\/v1\//, "");
    const text = typeof init?.body === "string" ? init.body : "";
    calls.push({ method: (init?.method ?? "GET").toUpperCase(), path, body: text ? JSON.parse(text) : undefined });
    if (path.startsWith("rpc/")) return Response.json(true);
    if ((init?.method ?? "GET").toUpperCase() !== "GET") return Response.json([]);
    let rows = tables[path] ?? [];
    for (const [column, filter] of url.searchParams) {
      if (rows.some((r) => column in r) && filter.startsWith("eq.")) rows = rows.filter((r) => String(r[column]) === filter.slice(3));
    }
    return Response.json(rows);
  });
  return calls;
}
const finished = (calls: Call[]) => calls.filter((c) => c.path === "rpc/finish_automation_run").map((c) => c.body);
const reminded = (bill: Row, rule: Row = pastDue) => serve({ companies: [company], clients: [ANA], automation_rules: [rule], invoices: [bill] });
const followedUp = (estimate: Row) => serve({ companies: [company], clients: [ANA], automation_rules: [followUp], quotes: [estimate] });

beforeEach(() => sendEmail.mockClear());
afterEach(() => vi.unstubAllGlobals());

describe("a past-due reminder, by the time it goes", () => {
  it("is sent while the invoice is still owed and late", async () => {
    const calls = reminded(invoice());
    expect(await executeRun(env, adminClient(env), run("invoice"), env.APP_URL!)).toBe("done");
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect((sendEmail.mock.calls[0]![1] as unknown as { text: string }).text).toContain("invoice #3 has a balance of $120.00");
    expect(finished(calls)[0]).toMatchObject({ p_status: "done" });
  });

  it("isn't sent for an invoice paid since it was queued", async () => {
    const calls = reminded(invoice({ status: "paid", balance_due: 0, amount_paid: 120 }));
    expect(await executeRun(env, adminClient(env), run("invoice"), env.APP_URL!)).toBe("skipped");
    expect(sendEmail).not.toHaveBeenCalled();
    expect(finished(calls)[0]).toMatchObject({ p_status: "skipped", p_error: "The invoice is paid" });
  });

  it("isn't sent for one voided, written off or no longer late, and says which", async () => {
    for (const [now, why] of [
      [{ status: "void" }, "The invoice was voided"],
      [{ status: "written_off" }, "The invoice was written off"],
      // Its due date was moved out, or part was paid and the rest isn't late.
      [{ status: "sent" }, "The invoice isn't past due any more"],
      [{ status: "partially_paid", balance_due: 60, amount_paid: 60 }, "The invoice isn't past due any more"],
    ] as const) {
      const calls = reminded(invoice(now));
      expect(await executeRun(env, adminClient(env), run("invoice"), env.APP_URL!), why).toBe("skipped");
      expect(finished(calls)[0], why).toMatchObject({ p_status: "skipped", p_error: why });
    }
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("goes for a late invoice that's partly paid, with what's left", async () => {
    reminded(invoice({ balance_due: 60, amount_paid: 60 }));
    expect(await executeRun(env, adminClient(env), run("invoice"), env.APP_URL!)).toBe("done");
    expect((sendEmail.mock.calls[0]![1] as unknown as { text: string }).text).toContain("has a balance of $60.00");
  });
});

describe("a rule on an invoice being sent, run later", () => {
  const later = { ...pastDue, trigger: "invoice.sent", delay_minutes: 4320, template_key: null };

  it("reminds while it's owed, late or not, and not once it's paid or back in drafts", async () => {
    for (const status of ["sent", "partially_paid", "overdue"]) {
      reminded(invoice({ status }), later);
      expect(await executeRun(env, adminClient(env), run("invoice"), env.APP_URL!), status).toBe("done");
    }
    expect(sendEmail).toHaveBeenCalledTimes(3);
    for (const [now, why] of [[{ status: "paid", balance_due: 0 }, "The invoice is paid"], [{ status: "draft" }, "The invoice is back in drafts"], [{ status: "void" }, "The invoice was voided"]] as const) {
      const calls = reminded(invoice(now), later);
      expect(await executeRun(env, adminClient(env), run("invoice"), env.APP_URL!), why).toBe("skipped");
      expect(finished(calls)[0], why).toMatchObject({ p_error: why });
    }
    expect(sendEmail).toHaveBeenCalledTimes(3);
  });
});

describe("a follow-up on a quote, by the time it goes", () => {
  it("is sent while the client hasn't answered", async () => {
    followedUp(quote());
    expect(await executeRun(env, adminClient(env), run("quote"), env.APP_URL!)).toBe("done");
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("isn't sent once they've approved it, or it was lost, archived or pulled back to a draft", async () => {
    for (const [status, why] of [
      ["approved", "The client approved the quote"],
      ["converted", "The client approved the quote"],
      ["lost", "The quote was marked lost"],
      ["archived", "The quote was archived"],
      ["draft", "The quote is back in drafts"],
    ] as const) {
      const calls = followedUp(quote({ status }));
      expect(await executeRun(env, adminClient(env), run("quote"), env.APP_URL!), status).toBe("skipped");
      expect(finished(calls)[0], status).toMatchObject({ p_status: "skipped", p_error: why });
    }
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("what counts as settled", () => {
  const bill = (status: string, balance_due = 120) => ({ subject: "invoice" as const, facts: { status }, invoice: { status, balance_due } });
  const estimate = (status: string) => ({ subject: "quote" as const, facts: { status } });

  it("leaves every other rule alone: a paid invoice's thanks, an approved quote's notice", () => {
    expect(settledSkip(bill("paid", 0), "invoice.paid")).toBeNull();
    expect(settledSkip(bill("paid", 0), "payment.received")).toBeNull();
    expect(settledSkip(estimate("approved"), "quote.approved")).toBeNull();
    expect(settledSkip(estimate("lost"), "quote.lost")).toBeNull();
    // Asked for changes: still open, and the rule's own conditions say whether it goes.
    expect(settledSkip(estimate("changes_requested"), "quote.sent")).toBeNull();
  });

  it("covers a quote the client opened, and an autopay charge that failed before the invoice was paid another way", () => {
    expect(settledSkip(estimate("approved"), "quote.viewed")).toBe("The client approved the quote");
    expect(settledSkip(bill("paid", 0), "autopay.failed")).toBe("The invoice is paid");
    expect(settledSkip(bill("void"), "autopay.failed")).toBe("The invoice was voided");
    // Still owed: the client hears their card failed, whatever state autopay left the invoice in.
    expect(settledSkip(bill("sent"), "autopay.failed")).toBeNull();
    expect(settledSkip(bill("draft"), "autopay.failed")).toBeNull();
  });

  it("says nothing about a visit running long once it's done or off the schedule, and still does while a crew is on it", () => {
    const visit = (status: string) => ({ subject: "visit" as const, facts: { status }, visit: { status } }) as never;
    for (const status of ["completed", "cancelled", "unscheduled"]) expect(settledSkip(visit(status), "visit.running_long")).toBe("The visit is done or is off the schedule");
    for (const status of ["scheduled", "en_route", "in_progress"]) expect(settledSkip(visit(status), "visit.running_long")).toBeNull();
  });
});
