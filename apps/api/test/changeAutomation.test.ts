/**
 * Changing an automation rule by a tool (assistant-tools/automations.ts save_automation): what isn't
 * given stays as it was, so pausing a rule or changing a word of it can't take off its wait or its
 * conditions and have it act at once on every record. What's left is still held to the rule screen's
 * checks, and a rule that asks Tavo is still nobody's to change this way, not even to pause.
 */
import { LEVEL_PERMISSIONS } from "@crewtavo/core";
import { describe, expect, it } from "vitest";
import { automationTools } from "../src/assistant-tools/automations";
import type { ToolContext } from "../src/assistant-tools/tool";
import { memoryClient, memoryDb, type Row } from "./fixtures/memoryDb";

const CO = "00000000-0000-4000-8000-0000000000c0";
const RULE = "00000000-0000-4000-8000-0000000000d1";
const { save_automation } = automationTools;

/** Emails the client three days after a big quote is sent; on. */
const followUp = {
  id: RULE, company_id: CO, name: "Follow up", description: "Big quotes only", trigger: "quote.sent", delay_minutes: 4320, enabled: true,
  conditions: [{ field: "amount", op: "gte", value: 5000 }], actions: [{ type: "send_email", subject: "Your quote", body: "Any questions?", es: { subject: "Su presupuesto", body: "¿Preguntas?" } }],
};

function world(rule?: Row) {
  const db = memoryDb({ automation_rules: rule ? [structuredClone(rule)] : [] });
  const ctx = { db: memoryClient(db), companyId: CO, userId: "me", role: "owner", permissions: [...LEVEL_PERMISSIONS.owner], access: null } as unknown as ToolContext;
  // The arguments go through the tool's own schema first, as they do for every caller.
  const save = async (args: Row) => save_automation.run(ctx, save_automation.input.parse(args));
  return { rules: () => db.tables.automation_rules!, save };
}

describe("changing a rule", () => {
  it("pauses it with its id and enabled false, and leaves everything else", async () => {
    const { rules, save } = world(followUp);
    expect(await save({ rule_id: RULE, enabled: false })).toMatchObject({ rule_id: RULE, enabled: false });
    expect(rules()).toEqual([{ ...followUp, enabled: false }]);
  });

  it("changes only what's given: the wait, the conditions, the description and whether it's on stay", async () => {
    const { rules, save } = world(followUp);
    await save({ rule_id: RULE, name: "Chase big quotes" });
    expect(rules()).toEqual([{ ...followUp, name: "Chase big quotes" }]);
    // A whole rule sent again without its wait and conditions, as a model that read it may send it.
    await save({ rule_id: RULE, name: "Follow up", trigger: followUp.trigger, actions: followUp.actions });
    expect(rules()).toEqual([followUp]);
  });

  it("takes the wait, the conditions and the description off when it's told to", async () => {
    const { rules, save } = world(followUp);
    await save({ rule_id: RULE, delay_minutes: 0, conditions: [], description: null });
    expect(rules()).toEqual([{ ...followUp, delay_minutes: 0, conditions: [], description: null }]);
  });

  it("holds what the change leaves to the rule screen's checks, and saves nothing that fails them", async () => {
    const { rules, save } = world(followUp);
    // The saved condition is about a quote's total, which a new client doesn't have.
    await expect(save({ rule_id: RULE, trigger: "client.created" })).rejects.toThrow(`"amount" isn't a condition for this trigger.`);
    await expect(save({ rule_id: RULE, name: " " })).rejects.toThrow("Give the rule a name.");
    expect(rules()).toEqual([followUp]);
  });

  it("leaves a rule that asks Tavo to a person, whatever is or isn't given", async () => {
    const asks = { ...followUp, actions: [{ type: "ask_tavo", prompt: "Draft a reply", user_id: "me" }] };
    const { rules, save } = world(asks);
    for (const given of [{ enabled: false }, { enabled: true }, { name: "x" }, { trigger: "request.created" }, { actions: followUp.actions }]) {
      await expect(save({ rule_id: RULE, ...given }), JSON.stringify(given)).rejects.toThrow("changed by a person");
    }
    expect(rules()).toEqual([asks]);
  });

  it("changes no other business's rule", async () => {
    const theirs = { ...followUp, company_id: "00000000-0000-4000-8000-0000000000c1" };
    const { rules, save } = world(theirs);
    await expect(save({ rule_id: RULE, enabled: false })).rejects.toThrow("That rule not found");
    expect(rules()).toEqual([theirs]);
  });
});

describe("a new rule", () => {
  it("needs a name, a trigger and what it does, and starts off with no wait or conditions", async () => {
    const { rules, save } = world();
    const whole = { name: "Tell me", trigger: "request.created", actions: [{ type: "notify", roles: ["owner"], title: "New request" }] };
    for (const missing of ["name", "trigger", "actions"]) {
      await expect(save({ ...whole, [missing]: undefined }), missing).rejects.toThrow("A new rule needs a name");
    }
    expect(rules()).toEqual([]);
    expect(await save(whole)).toMatchObject({ enabled: false });
    expect(rules()).toMatchObject([{ ...whole, company_id: CO, enabled: false, delay_minutes: 0, conditions: [], description: null }]);
  });
});
