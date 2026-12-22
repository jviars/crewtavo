/**
 * Automations: rules that act when something happens (a quote is sent, a visit is tomorrow...),
 * built from the same catalog and checked the same way as on the rule screen
 * (packages/core/src/automations.ts). A rule an assistant makes starts out off: they message clients.
 */
import { msg, translator } from "@crewtavo/core/i18n";
import { WATCH_TOOL } from "@crewtavo/core/ongoing";
import {
  ACTIONS,
  ASK_TAVO_MOST,
  CONDITION_FIELDS,
  ROLE_GROUP_LABELS,
  STATUS_ACTION_CHOICES,
  TEMPLATE_VARIABLES,
  TRIGGERS,
  actionsForTrigger,
  describeRuleSentence,
  fieldsFor,
  triggerAllowed,
  triggerDef,
  validateRule,
  type Action,
  type Condition,
} from "@crewtavo/core";
import { tavoBeta } from "../env";
import { dbError } from "../lib/http";
import type { Db } from "../lib/supabase";
import { z } from "zod";
import { changed, companyArg, one, roleAllows, rows, tool, type ToolContext } from "./tool";

const COLUMNS = "id, name, description, trigger, delay_minutes, conditions, actions, enabled, run_count, last_run_at";

/**
 * Rules about subs' offers (their prices) are for people with the Subcontractors area, and rules about
 * autopay (clients' cards) for people with the invoices area, as on the rule screen.
 */
const mayUse = (ctx: ToolContext, verb: string) => triggerAllowed(verb, (area) => roleAllows(ctx, undefined, area));

/** Whether anything starts a rule on it here: some only happen while Tavo's beta is on (a visit nobody started). */
const happens = (ctx: ToolContext, verb: string) => !triggerDef(verb)?.beta || tavoBeta(ctx.env);

const condition = z.object({
  field: z.string().max(60),
  op: z.enum(["equals", "not_equals", "in", "includes", "excludes", "contains", "gte", "lte"]),
  value: z.union([z.string().max(200), z.number(), z.array(z.string().max(200)).max(50)]),
});

const roleGroup = z.enum(Object.keys(ROLE_GROUP_LABELS) as [string, ...string[]]);
const action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("notify"), roles: z.array(roleGroup).max(7).optional(), user_ids: z.array(z.uuid()).max(50).optional(), title: z.string().max(200), body: z.string().max(2000).optional() }),
  // `es` is the same message in Spanish, for clients who read it: kept as it is when a rule is saved again.
  z.object({ type: z.literal("send_email"), subject: z.string().max(200), body: z.string().max(10_000), es: z.object({ subject: z.string().max(200), body: z.string().max(10_000) }).optional() }),
  z.object({ type: z.literal("send_sms"), body: z.string().max(640), es: z.object({ body: z.string().max(640) }).optional() }),
  z.object({ type: z.literal("add_tag"), tag: z.string().max(60) }),
  z.object({ type: z.literal("remove_tag"), tag: z.string().max(60) }),
  z.object({ type: z.literal("add_note"), body: z.string().max(4000) }),
  z.object({ type: z.literal("create_task"), title: z.string().max(200), days_from_now: z.number().int() }),
  z.object({ type: z.literal("request_review"), channel: z.enum(["email", "sms", "both"]) }),
  z.object({ type: z.literal("request_referral") }),
  z.object({ type: z.literal("update_status"), status: z.string().max(40) }),
  z.object({ type: z.literal("invite_autopay"), channel: z.enum(["email", "sms"]) }),
]);

/** A rule as a tool saves it: `rule_id` for one already there. */
interface RuleToSave {
  rule_id?: string;
  name: string;
  description?: string | null;
  trigger: string;
  delay_minutes: number;
  conditions: Condition[];
  actions: Action[];
  enabled?: boolean;
}

/** The rule as it would be kept, held to the same checks as the rule screen's. */
function checkedRule(ctx: ToolContext, a: RuleToSave) {
  const trigger = triggerDef(a.trigger)!;
  if (!mayUse(ctx, trigger.verb)) {
    throw new Error(
      trigger.area === "invoices"
        ? "Rules about autopay need the Invoices and payments area. Ask an owner or admin."
        : "Rules about subs' job offers need the Subcontractors area. Ask an owner or admin.",
    );
  }
  // One already there can still be paused.
  if (!happens(ctx, trigger.verb) && a.enabled !== false) throw new Error("Nothing starts a rule on that here: it needs Tavo's beta, which is off. Use another trigger from automation_options.");
  // Tavo tells only the person who asked, so they have to be someone this trigger may tell.
  if (trigger.notifyRoles && !trigger.notifyRoles.includes(ctx.role) && a.actions.some((x) => x.type === "ask_tavo")) throw new Error("Only the people who answer clients can be told about that: owners, admins, the office and estimators.");
  const rule = { name: a.name.trim(), trigger: a.trigger, delay_minutes: trigger.delayable ? a.delay_minutes : 0, conditions: a.conditions, actions: a.actions };
  const fields = new Set(fieldsFor(trigger.subject).map((f) => f.field));
  const types = new Set(actionsForTrigger(trigger.verb).map((t) => t.type));
  const problems = [
    ...validateRule(rule),
    ...rule.conditions.filter((c) => !fields.has(c.field)).map((c) => `"${c.field}" isn't a condition for this trigger.`),
    ...rule.actions.filter((x) => !types.has(x.type)).map((x) => `"${x.type}" isn't an action for this trigger.`),
  ];
  if (problems.length) throw new Error(problems.join(" "));
  return rule;
}

/** A rule as it's saved now, for changing only part of it. */
const savedRule = (ctx: ToolContext, id: string) =>
  one(ctx.db.from("automation_rules").select("name, description, trigger, delay_minutes, conditions, actions, enabled").eq("id", id).eq("company_id", ctx.companyId).maybeSingle(), "That rule");

const ruleInput = z.object({
  rule_id: z.uuid().optional().describe("Only to change one: its id, from list_automations. Leave out what stays as it is."),
  name: z.string().max(120).optional(),
  description: z.string().max(500).nullable().optional(),
  trigger: z.enum(TRIGGERS.map((t) => t.verb) as [string, ...string[]]).optional(),
  delay_minutes: z.number().int().min(0).max(525_600).optional().describe("How long to wait after the trigger, for triggers that can wait; 0 for no wait."),
  conditions: z.array(condition).max(10).optional().describe("All of them, in place of what's there; [] for none."),
  actions: z.array(action).min(1).max(10).optional().describe("All of them, in place of what's there."),
  enabled: z.boolean().optional(),
  ...companyArg,
});

/**
 * The rule save_automation would leave: what's there now, with what's given changed. What's left out
 * stays, so pausing a rule, or changing a word of it, never takes off its wait or its conditions. One
 * that asks Tavo runs an AI by itself, on the company's key, from then on: no tool but watch_for
 * (below) writes one or changes it, not even to turn it off.
 */
async function changedRule(ctx: ToolContext, a: z.infer<typeof ruleInput>): Promise<RuleToSave> {
  const found = a.rule_id ? await savedRule(ctx, a.rule_id) : null;
  if ((found?.actions as unknown as Action[] | null | undefined)?.some((x) => x.type === "ask_tavo")) throw new Error("This rule asks Tavo to do something, so it's changed by a person, on its own page in Automations.");
  const name = a.name ?? found?.name;
  const trigger = a.trigger ?? found?.trigger;
  const actions = a.actions ?? found?.actions;
  if (name === undefined || !trigger || !actions) throw new Error("A new rule needs a name, what starts it (trigger) and what it does (actions). To change one already there, give its rule_id, from list_automations.");
  return {
    rule_id: a.rule_id,
    name,
    description: a.description === undefined ? found?.description : a.description,
    trigger,
    delay_minutes: a.delay_minutes ?? found?.delay_minutes ?? 0,
    conditions: (a.conditions ?? found?.conditions ?? []) as Condition[],
    actions: actions as Action[],
    enabled: a.enabled,
  };
}

/** Saves a rule as changedRule or watched left it: each has already refused one that isn't its to change. */
async function saveRule(ctx: ToolContext, a: RuleToSave) {
  const rule = checkedRule(ctx, a);
  const row = {
    ...rule,
    description: a.description?.trim() || null,
    conditions: rule.conditions as never,
    actions: rule.actions as never,
    ...(a.enabled !== undefined || !a.rule_id ? { enabled: a.enabled ?? false } : {}),
  };
  if (a.rule_id) {
    await changed(ctx.db.from("automation_rules").update(row).eq("id", a.rule_id).eq("company_id", ctx.companyId).select("id"), "That rule");
    return { rule_id: a.rule_id, ...(a.enabled === undefined ? {} : { enabled: a.enabled }), does: describeRuleSentence(rule) };
  }
  const made = await one(ctx.db.from("automation_rules").insert({ ...row, company_id: ctx.companyId }).select("id, enabled").single(), "The rule");
  return { rule_id: made.id, enabled: made.enabled, does: describeRuleSentence(rule) };
}

export const automationTools = {
  automation_options: tool({
    description:
      "What automations can be built from: triggers (what starts a rule, and whether it can wait first), the conditions each kind of record has, the actions, and the {{tokens}} messages can use. Read this before save_automation.",
    input: z.object({}),
    run: async (ctx) => ({
      triggers: TRIGGERS.filter((t) => mayUse(ctx, t.verb) && happens(ctx, t.verb)).map(({ verb, label, subject, delayable, actions, variables, hides, notifyRoles, hint }) => ({
        trigger: verb, label, record: subject, can_wait: delayable,
        // Some triggers take fewer actions than their record (a sub's offer has no client), or carry tokens of their own.
        ...(hint ? { note: hint } : {}),
        ...(actions ? { only_actions: actions.filter((x) => x !== "ask_tavo") } : {}),
        ...(variables ? { extra_tokens: variables.map((v) => ({ token: `{{${v.token}}}`, label: v.label, ...(v.officeOnly ? { not_in_tasks: true } : {}) })) } : {}),
        ...(hides ? { not_tokens: hides.map((t) => `{{${t}}}`) } : {}),
        // Who can be told about it: a sub's offer or autopay, only the office.
        ...(notifyRoles ? { only_notify_roles: notifyRoles } : {}),
      })),
      conditions: CONDITION_FIELDS.map(({ field, label, ops, subjects, choices }) => ({ field, label, ops, records: subjects, choices })),
      // Ask Tavo is a person's to add, on the rule's own screen or by asking Tavo (watch_for): it runs an AI by itself, on the company's key, from then on.
      actions: ACTIONS.filter((x) => x.type !== "ask_tavo").map(({ type, label, description, subjects }) => ({ type, label, description, records: subjects })),
      status_choices: STATUS_ACTION_CHOICES,
      notify_roles: ROLE_GROUP_LABELS,
      message_tokens: TEMPLATE_VARIABLES.map(({ token, label, subjects }) => ({ token: `{{${token}}}`, label, records: subjects })),
    }),
  }),
  list_automations: tool({
    description: "The company's automation rules, each with a sentence saying what it does, whether it's on, and how often it has run.",
    input: z.object({ ...companyArg }),
    run: async (ctx) => {
      const rules = await rows(ctx.db.from("automation_rules").select(COLUMNS).eq("company_id", ctx.companyId).order("created_at"));
      return rules.map((r) => ({ ...r, does: describeRuleSentence(r as never) }));
    },
  }),
  save_automation: tool({
    description:
      "Make an automation rule (no rule_id: name, trigger and actions are needed), or change or pause one (rule_id and only what changes: the rest stays as it is; enabled false pauses it). Build it from automation_options. New rules start off. A rule that emails or texts clients (send_email, send_sms) is turned on, or changed while it's on, by the person in Crewtavo under Automations, where they read what it sends: save it off (turn one that's on off first) and tell them. Turn any other rule on (enabled) only when the person says to.",
    input: ruleInput,
    area: "automations",
    run: async (ctx, a) => saveRule(ctx, await changedRule(ctx, a)),
  }),
  delete_automation: tool({
    description: "Delete an automation rule. To pause it but keep it, use save_automation with its rule_id and enabled false instead.",
    input: z.object({ rule_id: z.uuid(), ...companyArg }),
    area: "automations",
    destructive: true,
    run: async (ctx, a) => {
      await changed(ctx.db.from("automation_rules").delete().eq("id", a.rule_id).eq("company_id", ctx.companyId).select("id"), "That rule");
      return { deleted: true };
    },
  }),
};

const triggers = z.enum(TRIGGERS.map((t) => t.verb) as [string, ...string[]]);
const watchInput = z.object({
  rule_id: z.uuid().optional().describe("Only to change, pause or restart one already there: its id, from list_automations. Leave out what stays as it is."),
  name: z.string().trim().min(1).max(120).optional().describe("A few words it's known by: Quote approved, New requests."),
  trigger: triggers.optional().describe("What starts it, from automation_options."),
  delay_minutes: z.number().int().min(0).max(525_600).optional().describe("How long to wait after it happens, for triggers that can wait."),
  conditions: z.array(condition).max(10).optional().describe("Only when these hold, from automation_options."),
  what: z.string().trim().min(1).max(ASK_TAVO_MOST).optional().describe("What you do each time, as they'd say it to you (\"Tell me who approved it and for how much\"), making sense on its own: what to look up, what to tell them, what to propose. You're given the record it's about."),
  on: z.boolean().optional().describe("false pauses it, true starts it again."),
});

/** The rule watch_for would leave: what's there now, with what's given changed. Only one that is all this person's own asks can be. */
async function watched(ctx: ToolContext, a: z.infer<typeof watchInput>): Promise<RuleToSave> {
  const found = a.rule_id ? await savedRule(ctx, a.rule_id) : null;
  const was = (found?.actions ?? []) as unknown as Action[];
  const [asked] = was;
  if (found && (was.length !== 1 || asked?.type !== "ask_tavo" || asked.user_id !== ctx.userId)) throw new Error("That rule isn't one of theirs that only tells them something through you. Change it with save_automation, or tell them to open it under Automations.");
  const prompt = a.what ?? (asked?.type === "ask_tavo" ? asked.prompt : undefined);
  const trigger = a.trigger ?? found?.trigger;
  if (!prompt || !trigger) throw new Error("Something new to watch for needs what starts it (trigger) and what you do each time (what).");
  return {
    rule_id: a.rule_id,
    name: a.name ?? found?.name ?? triggerDef(trigger)!.label,
    description: found?.description,
    trigger,
    delay_minutes: a.delay_minutes ?? found?.delay_minutes ?? 0,
    conditions: (a.conditions ?? found?.conditions ?? []) as Condition[],
    actions: [{ ...(asked?.type === "ask_tavo" ? asked : {}), type: "ask_tavo", prompt, user_id: ctx.userId, ...(ctx.chatOngoing?.bot && !found ? { bot_id: ctx.chatOngoing.bot } : {}) }],
    enabled: a.on ?? found?.enabled ?? true,
  };
}

/** What the card that asks to save it says: what starts it, and what Tavo does each time. */
export async function watchDetails(ctx: ToolContext, given: unknown, locale: string | null | undefined): Promise<Array<[string, string]>> {
  const parsed = watchInput.safeParse(given);
  if (!parsed.success) return [];
  const rule = await watched(ctx, parsed.data);
  const [action] = rule.actions;
  const sentence = describeRuleSentence(rule, translator(locale));
  return [
    ["Name", rule.name],
    ["What starts it", sentence.slice(0, sentence.lastIndexOf(":"))],
    ["What it does", action?.type === "ask_tavo" ? action.prompt : ""],
    ...(parsed.data.on !== undefined && parsed.data.rule_id ? [["Active", parsed.data.on ? "Yes" : "No"] as [string, string]] : []),
  ];
}

/** What stopping one leaves under the answer that did it: which it was, and that it's paused. */
export async function watchReceipt(ctx: Pick<ToolContext, "db" | "companyId">, id: unknown, locale: string | null | undefined): Promise<string | null> {
  const { data } = await ctx.db.from("automation_rules").select("name, enabled").eq("company_id", ctx.companyId).eq("id", String(id)).maybeSingle();
  return data ? (data.enabled ? data.name : `${data.name} · ${translator(locale)(msg("Paused"))}`) : null;
}

/** The rules that have one bot tell its person when something happens, as that bot is reminded of them. */
export async function watchesOf(admin: Db, whose: { companyId: string; userId: string }, botId: string): Promise<Array<{ id: string; name: string; when: string; what: string; on: boolean }>> {
  const { data, error } = await admin.from("automation_rules").select("id, name, trigger, delay_minutes, conditions, actions, enabled").eq("company_id", whose.companyId).order("created_at");
  if (error) throw dbError(error);
  return data.flatMap((rule) => {
    const [action, more] = rule.actions as unknown as Action[];
    if (more || action?.type !== "ask_tavo" || action.user_id !== whose.userId || action.bot_id !== botId) return [];
    const sentence = describeRuleSentence(rule as never);
    return [{ id: rule.id, name: rule.name, when: sentence.slice(0, sentence.lastIndexOf(":")), what: action.prompt, on: rule.enabled }];
  });
}

/** Offered only in the person's own chat with Tavo, never to an assistant from outside (mcp.ts serves only assistant-tools/index.ts). */
export const watchTools = {
  [WATCH_TOOL]: tool({
    description:
      "Tells the person here when something happens in Crewtavo, as it happens: a request coming in, an invoice paid, a visit nobody has started or one running long, a client nobody has answered. Use it when they say \"when ...\" or \"as soon as ...\" about a record; for something looked at regularly, save_ongoing_work. Read automation_options for the triggers and conditions first. Each time, you're asked to do `what`, alone and with every change held for their OK, and what you say arrives as a message in Tavo Bot. It's saved as a rule under Automations, on from the start, and can be paused or changed here with its rule_id, or removed with delete_automation. When they want it to stop, pause it: give rule_id and on: false and nothing else, which is done at once. Each time is a full answer on the company's AI.",
    input: watchInput,
    area: "automations",
    beta: true,
    // Checked before the card, so one that can't be saved tells the model why instead of asking for an OK.
    pin: async (ctx, a) => {
      checkedRule(ctx, await watched(ctx, a));
      return {};
    },
    run: async (ctx, a) => {
      if (!ctx.chatOngoing) throw new Error("This is set up in the person's own chat with Tavo, when they ask for it.");
      return saveRule(ctx, await watched(ctx, a));
    },
  }),
};
