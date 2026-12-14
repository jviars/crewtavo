import { describe, expect, it } from "vitest";
import { rainDayHeard, type MovedRule, type RainDayBusiness, type RainDayVisit } from "../src/rainDay";

const EMAIL: MovedRule = { conditions: [], actions: [{ type: "send_email" }] };
const TEXT: MovedRule = { conditions: [], actions: [{ type: "send_sms" }] };
const BOTH: MovedRule = { conditions: [], actions: [{ type: "send_email" }, { type: "send_sms" }] };

const client = (over: Partial<NonNullable<RainDayVisit["client"]>> = {}): NonNullable<RainDayVisit["client"]> => ({
  display_name: "Dana Reyes", email: "dana@example.com", phone: "+15405550100", sms_opt_out_at: null, status: "active", tags: [], lead_source: null, ...over,
});
const visit = (over: Partial<RainDayVisit> = {}): RainDayVisit => ({ kind: "job", status: "scheduled", job_kind: "recurring", client: client(), contacts: [], ...over });
const business = (over: Partial<RainDayBusiness> = {}): RainDayBusiness => ({
  rules: [BOTH], ready: { email: true, sms: true }, contactsOn: true, stopped: [], to: "2026-12-15", today: "2026-12-14", ...over,
});

describe("a rain day's call list", () => {
  it("says how each client hears, by the ways the message uses and the business can send", () => {
    expect(rainDayHeard(visit(), business())).toEqual({ ways: ["email", "text"] });
    expect(rainDayHeard(visit(), business({ rules: [EMAIL] }))).toEqual({ ways: ["email"] });
    expect(rainDayHeard(visit(), business({ ready: { email: true, sms: false } }))).toEqual({ ways: ["email"] });
    // Any rule on a visit moving counts, not only the starter, and their ways add up.
    expect(rainDayHeard(visit(), business({ rules: [EMAIL, TEXT] }))).toEqual({ ways: ["email", "text"] });
  });

  it("calls everyone when no message is on, or none can be sent", () => {
    expect(rainDayHeard(visit(), business({ rules: [] }))).toEqual({ miss: "notices_off" });
    expect(rainDayHeard(visit(), business({ rules: [TEXT], ready: { email: true, sms: false } }))).toEqual({ miss: "cant_send" });
    expect(rainDayHeard(visit(), business({ to: "2026-12-13" }))).toEqual({ miss: "past" });
    // A task, or a visit with no client, is nobody's to call either way.
    expect(rainDayHeard(visit({ kind: "task", client: null }), business({ rules: [] }))).toEqual({ miss: "not_client_visit" });
    expect(rainDayHeard(visit({ client: null }), business({ rules: [] }))).toEqual({ miss: "no_client" });
  });

  it("leaves out what the database never tells a client about", () => {
    expect(rainDayHeard(visit({ kind: "task" }), business())).toEqual({ miss: "not_client_visit" });
    expect(rainDayHeard(visit({ kind: "assessment" }), business())).toEqual({ ways: ["email", "text"] });
    // On the way or under way: moving it isn't a move the client hears about.
    expect(rainDayHeard(visit({ status: "en_route" }), business())).toEqual({ miss: "started" });
    expect(rainDayHeard(visit({ status: "in_progress" }), business())).toEqual({ miss: "started" });
    expect(rainDayHeard(visit({ client: null }), business())).toEqual({ miss: "no_client" });
    expect(rainDayHeard(visit({ client: client({ status: "archived" }) }), business())).toEqual({ miss: "archived" });
  });

  it("goes by the message's conditions, as the visit will be once moved", () => {
    const tagged: MovedRule = { conditions: [{ field: "client.tags", op: "includes", value: "Weekly" }], actions: [{ type: "send_email" }] };
    expect(rainDayHeard(visit(), business({ rules: [tagged] }))).toEqual({ miss: "conditions" });
    expect(rainDayHeard(visit({ client: client({ tags: ["Weekly"] }) }), business({ rules: [tagged] }))).toEqual({ ways: ["email"] });
    // Another rule without conditions still reaches them.
    expect(rainDayHeard(visit(), business({ rules: [tagged, TEXT] }))).toEqual({ ways: ["text"] });
  });

  it("says why nobody can be sent to", () => {
    expect(rainDayHeard(visit({ client: client({ email: null }) }), business({ rules: [EMAIL] }))).toEqual({ miss: "no_email" });
    expect(rainDayHeard(visit({ client: client({ phone: null }) }), business({ rules: [TEXT] }))).toEqual({ miss: "no_phone" });
    expect(rainDayHeard(visit({ client: client({ email: null, phone: null }) }), business())).toEqual({ miss: "no_contact" });
    expect(rainDayHeard(visit({ client: client({ email: null, sms_opt_out_at: "2026-11-01T00:00:00Z" }) }), business())).toEqual({ miss: "texts_off" });
    // A number that texted STOP to the business, as phoneMatchKey writes it.
    expect(rainDayHeard(visit({ client: client({ email: null }) }), business({ stopped: ["5405550100"] }))).toEqual({ miss: "texts_off" });
    expect(rainDayHeard(visit({ client: client({ phone: "+15405550100" }) }), business({ stopped: ["5405550100"] }))).toEqual({ ways: ["email"] });
  });

  it("counts the contacts ticked for messages, when the business sends to them", () => {
    const wife = { id: "c1", name: "Sam Reyes", email: "sam@example.com", phone: null, notify_email: true, notify_sms: false };
    const lone = visit({ client: client({ email: null, phone: null }), contacts: [wife] });
    expect(rainDayHeard(lone, business())).toEqual({ ways: ["email"] });
    expect(rainDayHeard(lone, business({ contactsOn: false }))).toEqual({ miss: "no_contact" });
    expect(rainDayHeard(visit({ client: client({ email: null, phone: null }), contacts: [{ ...wife, notify_email: false }] }), business())).toEqual({ miss: "no_contact" });
  });
});
