/**
 * Rain day's call list (Schedule → Rain day): for each visit a rain day would move, whether its
 * client hears about it from the business's "visit moved" message, and if not, why, so the office
 * knows whom to phone before pressing Move visits. It goes by what happens after the move:
 *
 *   * The database notes a move (visit.rescheduled) only for a job or assessment visit that was
 *     still "scheduled" (not on the way or under way), moved to today or later, whose client isn't
 *     archived (private.visit_notice, 20261113000500_visit_notices.sql). A rain day moves one day,
 *     so it never moves two days of the same multi-day job, which would be told once.
 *   * Each "visit moved" rule that's on (any rule on visit.rescheduled, not only the starter) then
 *     checks its conditions and emails or texts whoever the engine finds: the client and the
 *     contacts ticked for it, never a number that texted STOP (clientRecipients), by the ways the
 *     company can send (services/automations.ts).
 *
 * The API reads the records (services/schedule.ts previewShift); this decides.
 */
import { evaluateConditions, type Condition, type Facts } from "./automations";
import { clientRecipients, type RecipientClient, type RecipientContact } from "./recipients";

/**
 * As many visits as one picked move takes (Tavo's move_visits; a whole day is a rain day). It's here
 * and not beside the move in the API because the tool's description is written as the files load, and
 * from services/schedule.ts it wasn't set yet.
 */
export const MOST_MOVED = 100;

/** How a client hears their visit moved. */
export type RainDayWay = "email" | "text";

/**
 * Why a client won't hear. The first three are the same for every visit (the dialog says them once):
 * no "visit moved" message is on, it's on but the business can't send it any way it uses, or the
 * visits go to a day that's gone.
 */
export type RainDayMiss =
  | "notices_off"
  | "cant_send"
  | "past"
  | "not_client_visit"
  | "started"
  | "no_client"
  | "archived"
  | "conditions"
  | "no_email"
  | "no_phone"
  | "texts_off"
  | "no_contact";

/** A "visit moved" rule that's on: what it checks and what it does. */
export interface MovedRule {
  conditions: Condition[] | null;
  actions: Array<{ type: string }>;
}

export interface RainDayVisit {
  kind: string;
  status: string;
  /** The kind of job it's on (one_off, recurring), for a rule's conditions. */
  job_kind: string | null;
  client: (RecipientClient & { status: string; tags: string[]; lead_source: string | null }) | null;
  /** The client's contacts. */
  contacts: readonly RecipientContact[];
}

export interface RainDayBusiness {
  rules: readonly MovedRule[];
  /** The ways the business can send now (its mailbox or the server's; its texting number or the server's). */
  ready: { email: boolean; sms: boolean };
  /** The business sends to ticked contacts. */
  contactsOn: boolean;
  /** Numbers that texted STOP to the business (phoneMatchKey). */
  stopped: readonly string[];
  /** The day the visits move to, and the business's today. */
  to: string;
  today: string;
}

export type RainDayHeard = { ways: RainDayWay[]; miss?: undefined } | { miss: RainDayMiss; ways?: undefined };

/** The ways a rule would tell a client that the business can use now. */
const waysOf = (rule: MovedRule, ready: RainDayBusiness["ready"]) => ({
  email: ready.email && rule.actions.some((a) => a.type === "send_email"),
  sms: ready.sms && rule.actions.some((a) => a.type === "send_sms"),
});

/** Whether, and how, the client of a visit moved on a rain day hears about it. */
export function rainDayHeard(visit: RainDayVisit, business: RainDayBusiness): RainDayHeard {
  const { rules, ready } = business;
  // Nobody to tell, whatever the business has on: a task, or a visit with no client.
  if (visit.kind !== "job" && visit.kind !== "assessment") return { miss: "not_client_visit" };
  const client = visit.client;
  if (!client) return { miss: "no_client" };
  if (!rules.length) return { miss: "notices_off" };
  const usable = rules.filter((r) => {
    const w = waysOf(r, ready);
    return w.email || w.sms;
  });
  if (!usable.length) return { miss: "cant_send" };
  if (business.to < business.today) return { miss: "past" };
  if (visit.status !== "scheduled") return { miss: "started" };
  if (client.status === "archived") return { miss: "archived" };

  // As the rule finds the visit when it runs: still scheduled, on its new day.
  const facts: Facts = { status: "scheduled", kind: visit.kind, job_kind: visit.job_kind, client: { tags: client.tags, status: client.status, lead_source: client.lead_source } };
  const matching = usable.filter((r) => evaluateConditions(r.conditions ?? [], facts, "visit").pass);
  if (!matching.length) return { miss: "conditions" };

  const email = matching.some((r) => waysOf(r, ready).email);
  const sms = matching.some((r) => waysOf(r, ready).sms);
  const options = { contactsOn: business.contactsOn, stopped: business.stopped };
  const ways: RainDayWay[] = [];
  if (email && clientRecipients("email", client, visit.contacts, options).length) ways.push("email");
  if (sms && clientRecipients("sms", client, visit.contacts, options).length) ways.push("text");
  if (ways.length) return { ways };

  // Nobody to send to, by the ways the rules use. A number on file that isn't texted texted STOP
  // (and with email a way too, there's no address either).
  if (!sms) return { miss: "no_email" };
  if (client.phone?.trim()) return { miss: "texts_off" };
  return { miss: email ? "no_contact" : "no_phone" };
}
