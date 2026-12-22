/**
 * The things a rule can start on that are about something not happening: a visit nobody has started,
 * one still open past its booked time and a client nobody has answered (packages/core/src/automations.ts
 * WATCHED). They're only offered while Tavo's beta is on, and they tell the team, never the client.
 * When they fire is the database's (supabase/tests/watch_visits_and_messages_test.sql and
 * watch_visit_running_long_test.sql).
 */
import { TRIGGERS, actionsForTrigger, describeRuleSentence, triggerDef, validateRule, type Action, type Role } from "@crewtavo/core";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { setLanguageChoice, translator } from "@crewtavo/core/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { automationTools, watchTools } from "../src/assistant-tools/automations";
import type { ToolContext } from "../src/assistant-tools/tool";
import type { Env } from "../src/env";

vi.mock("../src/lib/notify", async (original) => ({
  ...(await original<typeof import("../src/lib/notify")>()),
  emailReady: vi.fn(async () => true),
  sendEmail: vi.fn(async () => ({ sent: true, id: "email-1" })),
  sendSms: vi.fn(async () => ({ sent: true, id: "sms-1" })),
}));
const notify = await import("../src/lib/notify");
const { executeRun } = await import("../src/services/automations");
const { adminClient } = await import("../src/lib/supabase");

const WATCHED = ["message.unanswered", "visit.not_started", "visit.running_long"];
const RULE = "5a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

/** Someone with the automations area. What's saved is kept in `saved`; `found` is the rule already there. */
function person(o: { beta?: boolean; role?: Role; found?: Record<string, unknown> } = {}) {
  const saved: Array<Record<string, unknown>> = [];
  const from = () => {
    let result: unknown = o.found ?? null;
    const query: Record<string, unknown> = {
      insert: (row: Record<string, unknown>) => (saved.push(row), (result = { id: RULE, enabled: row.enabled }), query),
      update: (row: Record<string, unknown>) => (saved.push(row), (result = [{ id: RULE }]), query),
      then: (done: (value: unknown) => unknown) => Promise.resolve({ data: result, error: null }).then(done),
    };
    for (const same of ["select", "eq", "maybeSingle", "single"]) query[same] = () => query;
    return query;
  };
  const ctx = {
    db: { from }, env: { CREWTAVO_TAVO_BETA: o.beta === false ? undefined : "1" }, companyId: "company-1", userId: "user-1", timezone: "America/New_York",
    role: o.role ?? "owner", permissions: ["automations"], access: null, chatOngoing: {},
  } as unknown as ToolContext;
  return { ctx, saved };
}
const options = async (ctx: ToolContext) => (await automationTools.automation_options.run(ctx, {})) as any;
const save = (ctx: ToolContext, args: Record<string, unknown>) => automationTools.save_automation.run(ctx, automationTools.save_automation.input.parse(args)) as Promise<any>;
const watch = (ctx: ToolContext, args: Record<string, unknown>) => watchTools.watch_for.run(ctx, watchTools.watch_for.input.parse(args)) as Promise<any>;
const tell = { type: "notify", roles: ["owner"], title: "{{client.name}} is waiting" };

afterEach(() => {
  setLanguageChoice(false);
  vi.unstubAllGlobals();
});

describe("a visit nobody started, one running long and a client nobody answered", () => {
  it("are listed with when they fire and what fits them, only while the beta is on", async () => {
    const { triggers } = await options(person().ctx);
    expect(triggers.find((t: any) => t.trigger === "visit.not_started")).toMatchObject({ can_wait: true, record: "visit", only_actions: ["notify", "add_tag", "remove_tag", "create_task"], note: expect.stringMatching(/arrival window/) });
    expect(triggers.find((t: any) => t.trigger === "visit.running_long")).toMatchObject({ can_wait: true, record: "visit", only_actions: ["notify", "add_tag", "remove_tag", "create_task"], note: expect.stringMatching(/forgets to tap Complete visit/) });
    expect(triggers.find((t: any) => t.trigger === "message.unanswered")).toMatchObject({ can_wait: true, record: "client", only_notify_roles: ["owner", "admin", "office", "estimator"], note: expect.stringMatching(/told at 8am/) });
    const off = (await options(person({ beta: false }).ctx)).triggers.map((t: any) => t.trigger);
    expect(off).toEqual(triggers.map((t: any) => t.trigger).filter((verb: string) => !WATCHED.includes(verb)));
    // Nothing else is part of the beta.
    expect(TRIGGERS.filter((t) => t.beta).map((t) => t.verb).sort()).toEqual(WATCHED);
  });

  it("are what a person can have Tavo tell them about, in their own words", async () => {
    const { ctx, saved } = person();
    expect(await watch(ctx, { trigger: "message.unanswered", delay_minutes: 60, what: "Tell me who is waiting" })).toMatchObject({ enabled: true, does: "When a client's message isn't answered, wait 1 hour: ask Tavo." });
    expect(saved).toEqual([expect.objectContaining({ trigger: "message.unanswered", delay_minutes: 60, enabled: true, actions: [{ type: "ask_tavo", prompt: "Tell me who is waiting", user_id: "user-1" }] })]);
    expect(await watch(ctx, { trigger: "visit.not_started", delay_minutes: 30, what: "Tell me which crew" })).toMatchObject({ does: "When a visit isn't marked started on time, wait 30 minutes: ask Tavo." });
    expect(await watch(ctx, { trigger: "visit.running_long", delay_minutes: 15, what: "Tell me which crew, and whether their next visit will be late" })).toMatchObject({ does: "When a visit is still open past its booked time, wait 15 minutes: ask Tavo." });
  });

  it("start a notice to the team, and never anything that reaches the client or answers for them", async () => {
    const { ctx, saved } = person();
    expect(await save(ctx, { name: "Unanswered", trigger: "message.unanswered", delay_minutes: 60, actions: [tell] })).toMatchObject({ enabled: false });
    expect(saved).toHaveLength(1);
    const reaching: Action[] = [
      { type: "send_sms", body: "We got your message" }, { type: "send_email", subject: "We got it", body: "Soon" }, { type: "request_review", channel: "sms" },
      { type: "request_referral" }, { type: "invite_autopay", channel: "sms" }, { type: "add_note", body: "Waiting" },
    ];
    for (const trigger of WATCHED) {
      for (const action of reaching) {
        // The engine runs only what fits, too, so a rule written straight to the database sends nothing (services/automations.ts fitsTrigger).
        expect(actionsForTrigger(trigger).map((a) => a.type)).not.toContain(action.type);
        expect(validateRule({ name: "x", trigger, delay_minutes: 60, conditions: [], actions: [action] })).not.toEqual([]);
        await expect(save(ctx, { name: "x", trigger, delay_minutes: 60, actions: [action] })).rejects.toThrow();
      }
    }
    await expect(save(ctx, { name: "x", trigger: "message.unanswered", actions: [{ ...tell, roles: ["field_crew"] }] })).rejects.toThrow(/only the office hears/);
    expect(saved).toHaveLength(1);
  });

  it("can't be started on with the beta off, but one left from before can be paused", async () => {
    const { ctx, saved } = person({ beta: false });
    await expect(save(ctx, { name: "Late", trigger: "visit.not_started", actions: [tell] })).rejects.toThrow(/Nothing starts a rule on that here/);
    expect(saved).toEqual([]);
    const left = person({ beta: false, found: { name: "Late", description: null, trigger: "visit.not_started", delay_minutes: 30, conditions: [], actions: [tell], enabled: true } });
    expect(await save(left.ctx, { rule_id: RULE, enabled: false })).toMatchObject({ enabled: false });
    expect(left.saved).toEqual([expect.objectContaining({ enabled: false, delay_minutes: 30 })]);
    await expect(save(left.ctx, { rule_id: RULE, enabled: true })).rejects.toThrow(/Nothing starts/);
  });

  it("tell of a waiting client only someone who answers clients", async () => {
    const { ctx, saved } = person({ role: "field_crew" });
    await expect(watch(ctx, { trigger: "message.unanswered", what: "Tell me" })).rejects.toThrow(/people who answer clients/);
    await watch(ctx, { trigger: "visit.not_started", what: "Tell me" });
    expect(saved).toHaveLength(1);
  });

  it("read in Spanish", () => {
    setLanguageChoice(true);
    installSpanish();
    const es = translator("es");
    for (const verb of WATCHED) {
      const def = triggerDef(verb)!;
      expect(es(def.label)).not.toBe(def.label);
      expect(es(def.hint!)).not.toBe(def.hint);
    }
    expect(describeRuleSentence({ trigger: "message.unanswered", delay_minutes: 60, conditions: [], actions: [tell as Action] }, es)).toMatch(/nadie responde el mensaje de un cliente/i);
    expect(describeRuleSentence({ trigger: "visit.running_long", delay_minutes: 15, conditions: [], actions: [{ type: "ask_tavo", prompt: "Dime", user_id: "user-1" }] }, es)).toMatch(/^Cuando una visita sigue abierta después del tiempo reservado para ella/);
  });

  it("stop asking Tavo for someone who no longer answers clients", async () => {
    const CO = "00000000-0000-4000-8000-0000000000c1", ANA = "00000000-0000-4000-8000-0000000000a1", CREW = "00000000-0000-4000-8000-0000000000b2";
    const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test", ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32))), APP_URL: "https://ops.example.com", CREWTAVO_TAVO_BETA: "1" } as Env;
    const tables: Record<string, Array<Record<string, any>>> = {
      companies: [{ id: CO, name: "Acme Lawn", timezone: "America/New_York", currency: "USD", address: {}, settings: {} }],
      clients: [{ id: ANA, company_id: CO, display_name: "Ana Smith", email: null, phone: null, tags: [], status: "active", lead_source: null, sms_opt_out_at: null }],
      memberships: [{ company_id: CO, user_id: CREW, role: "field_crew", role_id: null, active: true }],
      automation_rules: [{ id: RULE, company_id: CO, name: "Unanswered", trigger: "message.unanswered", enabled: true, delay_minutes: 60, conditions: [], run_count: 0, template_key: null, actions: [{ type: "ask_tavo", prompt: "Tell me who is waiting", user_id: CREW }] }],
    };
    const calls: Array<{ method: string; path: string; body: any }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input)), path = url.pathname.replace("/rest/v1/", ""), method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, path, body: typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined });
      if (path.startsWith("rpc/")) return Response.json(true);
      const one = String(new Headers(init?.headers).get("accept")).includes("vnd.pgrst.object");
      return Response.json(method === "GET" ? (one ? (tables[path]?.[0] ?? null) : (tables[path] ?? [])) : []);
    });
    await executeRun(env, adminClient(env), { id: 8, company_id: CO, rule_id: RULE, subject_type: "client", subject_id: ANA, activity_id: null, result: [], claim_token: "claim-1" } as never, env.APP_URL!);
    expect(calls.filter((c) => c.path.startsWith("assistant_chats") || c.path.startsWith("assistant_messages"))).toEqual([]);
    expect(calls.find((c) => c.path === "rpc/finish_automation_run")!.body.p_result).toMatchObject([{ type: "ask_tavo", detail: expect.stringMatching(/can no longer see/) }]);
  });

  it("run with no event behind them: the office is told who waits, and a text written straight into the rule isn't sent", async () => {
    const CO = "00000000-0000-4000-8000-0000000000c1", ANA = "00000000-0000-4000-8000-0000000000a1", OFFICE = "00000000-0000-4000-8000-0000000000b1", CREW = "00000000-0000-4000-8000-0000000000b2";
    const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test", ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32))), APP_URL: "https://ops.example.com" } as Env;
    const tables: Record<string, Array<Record<string, any>>> = {
      companies: [{ id: CO, name: "Acme Lawn", timezone: "America/New_York", currency: "USD", address: {}, settings: {} }],
      clients: [{ id: ANA, company_id: CO, display_name: "Ana Smith", email: "ana@example.com", phone: "+15405550100", tags: [], status: "active", lead_source: null, sms_opt_out_at: null }],
      memberships: [{ company_id: CO, user_id: OFFICE, role: "office", role_id: null, status: "active" }, { company_id: CO, user_id: CREW, role: "field_crew", role_id: null, status: "active" }],
      automation_rules: [{ id: RULE, company_id: CO, name: "Unanswered", trigger: "message.unanswered", enabled: true, delay_minutes: 60, conditions: [], run_count: 0, template_key: null, actions: [{ type: "notify", user_ids: [OFFICE, CREW], title: "{{client.name}} is waiting for an answer" }, { type: "send_sms", body: "We got your message" }] }],
    };
    const calls: Array<{ method: string; path: string; body: any }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input)), path = url.pathname.replace("/rest/v1/", ""), method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, path, body: typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined });
      if (path.startsWith("rpc/")) return Response.json(true);
      return Response.json(method === "GET" ? (tables[path] ?? []) : []);
    });
    await executeRun(env, adminClient(env), { id: 7, company_id: CO, rule_id: RULE, subject_type: "client", subject_id: ANA, activity_id: null, result: [], claim_token: "claim-1" } as never, env.APP_URL!);
    expect(vi.mocked(notify.sendSms)).not.toHaveBeenCalled();
    const told = calls.filter((c) => c.path === "notifications" && c.method === "POST").flatMap((c) => c.body);
    expect(told.map((n: any) => [n.user_id, n.title])).toEqual([[OFFICE, "Ana Smith is waiting for an answer"]]);
    expect(calls.find((c) => c.path === "rpc/finish_automation_run")!.body.p_result).toMatchObject([{ type: "notify", ok: true }, { type: "send_sms", ok: false, detail: "This action doesn't fit what starts this rule." }]);
  });
});
