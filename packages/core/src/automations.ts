/**
 * Automation rules: the catalog of triggers, conditions and actions, template rendering and
 * condition checks. Shared by the rule builder (web) and the engine that runs rules (API).
 */

import { andList } from "./andList";
import { msg, t, translator, type Locale, type Translate } from "./i18n";
import { noDoubleStop } from "./regional";

export type SubjectKind = "client" | "request" | "quote" | "job" | "visit" | "invoice";

export interface TriggerDef {
  verb: string;
  label: string;
  group: "Clients" | "Requests" | "Quotes" | "Jobs" | "Visits" | "Invoices" | "Subcontractors" | "Autopay" | "Memberships";
  subject: SubjectKind;
  /** Delays only make sense for some triggers (follow-ups). */
  delayable: boolean;
  /** Only these actions, when the rest don't fit (a sub's offer has no client to email or tag). */
  actions?: ActionType[];
  /**
   * Tokens from the event itself ({{sub.name}}), beyond the record's. `officeOnly` ones (a sub's price)
   * go only in the office's notices, never in a task, which is on the schedule where the crew sees it.
   */
  variables?: Array<{ token: string; label: string; officeOnly?: boolean }>;
  /** The record's tokens that would mislead here (a job's {{total}} is the client's price, not the sub's). */
  hides?: string[];
  /** The area someone needs to build a rule on it, see it or its runs (the database holds to it too). */
  area?: "subs" | "invoices";
  /** Only these levels can be notified (no crew, nobody "on the visit"); the engine holds to it too. */
  notifyRoles?: string[];
  /** Offered only while Tavo's beta is on: nothing starts these rules with it off (WATCHED below). */
  beta?: boolean;
  /** What the rule screen, and Tavo, should know about when it fires: shown with t(). */
  hint?: string;
}

/**
 * Job offers to subs (supabase/migrations/20261025004001_sub_offers.sql), on the job they're for:
 * for the office's own notices and tasks only, with the sub's name and price. Only someone with the
 * Subcontractors area builds these rules or sees them, and only the office with that area is told
 * (docs/subcontractors-plan.md: crew leads and field crew never see a sub's price); a task, which the
 * crew sees on the schedule, never shows the price or the sub's reason. A follow-up waiting on an
 * offer that's sent is called off once the offer is over, so a delay means "if they still haven't
 * answered".
 */
const SUB_OFFER: Pick<TriggerDef, "group" | "subject" | "actions" | "hides" | "area" | "notifyRoles"> = {
  group: "Subcontractors", subject: "job", actions: ["notify", "create_task"], hides: ["total"], area: "subs", notifyRoles: ["owner", "admin", "office"],
};
const SUB_VARIABLES = [
  { token: "sub.name", label: msg("Sub's name") },
  { token: "sub.price", label: msg("Their price"), officeOnly: true },
];

/**
 * Autopay (supabase/migrations/20261101000100_autopay.sql): a client set it up, a charge failed, or
 * a saved card runs out next month. Only someone with the invoices area builds these rules or sees
 * them, and only the office with that area is told. No client note: crews who see the client read
 * the notes. The card, the reason a charge failed and the client's own link go in the office's
 * notices and the client's emails and texts, never in a task, which the crew sees on the schedule.
 */
const AUTOPAY: Pick<TriggerDef, "group" | "area" | "notifyRoles" | "actions"> = {
  group: "Autopay", area: "invoices", notifyRoles: ["owner", "admin", "office"],
  actions: ["notify", "send_email", "send_sms", "add_tag", "remove_tag", "create_task", "request_review", "update_status", "invite_autopay"],
};
const AUTOPAY_CARD = { token: "autopay.card", label: msg("Card"), officeOnly: true };

/**
 * Memberships (supabase/migrations/20261211100000_memberships.sql, docs/memberships.md), on the
 * client: they join a plan, a term is about to renew or to end without renewing (the plan's days
 * before), it renewed or ended, or they cancelled from the Client Hub. {{plan.name}} and
 * {{plan.date}} (the day it renews, ends or runs to) come from the event; never its price.
 */
const MEMBERSHIP: Pick<TriggerDef, "group" | "subject"> = { group: "Memberships", subject: "client" };
const PLAN_NAME = { token: "plan.name", label: msg("Plan") };
const planDate = (label: string) => [PLAN_NAME, { token: "plan.date", label }];

/**
 * Something that hasn't happened (supabase/migrations/20261224110000_watch_visits_and_messages.sql,
 * 20261225090000_watch_visit_running_long.sql): a visit nobody has started, one still open past its
 * booked time, a client nobody has answered. The server looks each minute, once the rule's own wait
 * is up, and only while Tavo's beta is on. These tell the team, never the client: a text that went
 * back by itself would answer an out-of-office with every reply to it, and would count as the answer,
 * taking the conversation off the list of who's waiting with nobody having read it. A note on the
 * client would do the same, so that isn't offered either.
 */
const WATCHED: Pick<TriggerDef, "actions" | "delayable" | "beta"> = {
  actions: ["notify", "add_tag", "remove_tag", "create_task", "ask_tavo"], delayable: true, beta: true,
};

/** The groups triggers are listed under in the builder, translated where they're shown. */
export const TRIGGER_GROUP_LABELS: Record<TriggerDef["group"], string> = {
  Clients: msg("Clients"), Requests: msg("Requests"), Quotes: msg("Quotes"), Jobs: msg("Jobs"), Visits: msg("Visits"), Invoices: msg("Invoices"),
  Subcontractors: msg("Subcontractors"), Autopay: msg("Autopay"), Memberships: msg("Memberships"),
};

export const TRIGGERS: TriggerDef[] = [
  { verb: "client.created", label: msg("A client is added"), group: "Clients", subject: "client", delayable: true },
  // Checked each morning from 10, in the company's time zone, for each rule on it (Marketing →
  // Campaigns' Re-engage past clients, supabase/migrations/20261031000200_automated_campaigns.sql).
  // How many days is the rule's own days_since_visit condition.
  // Its {{title}} is only the client's name again, so the token isn't offered.
  { verb: "client.inactive", label: msg("A client hasn't had a visit in a while"), group: "Clients", subject: "client", delayable: false, hides: ["title"] },
  // Told of whoever waits in Messages, so only to those who answer there (messagesData.answersMessages).
  {
    ...WATCHED, verb: "message.unanswered", label: msg("A client's message isn't answered"), group: "Clients", subject: "client", hides: ["title"],
    notifyRoles: ["owner", "admin", "office", "estimator"],
    hint: msg("The wait is counted from a client's first text or email that nobody has answered. You're told once, until someone answers them or marks the conversation done. A wait that ends between 9pm and 8am is told at 8am. Nothing goes to the client."),
  },
  // On the client who referred a friend, once the friend pays their first invoice (Marketing → Referrals).
  {
    verb: "referral.earned", label: msg("A client earns a referral credit"), group: "Clients", subject: "client", delayable: true,
    variables: [
      { token: "referral.name", label: msg("Friend's first name") },
      { token: "referral.credit", label: msg("Their credit") },
      { token: "referral.invoice", label: msg("Invoice the credit went on") },
    ],
  },
  { verb: "request.created", label: msg("A request comes in"), group: "Requests", subject: "request", delayable: true },
  { verb: "quote.sent", label: msg("A quote is sent"), group: "Quotes", subject: "quote", delayable: true },
  { verb: "quote.approved", label: msg("A quote is approved"), group: "Quotes", subject: "quote", delayable: true },
  // The first time the client opens it in the Client Hub, not the office's preview (20261125100200_hub_opens.sql).
  { verb: "quote.viewed", label: msg("A client opens a quote"), group: "Quotes", subject: "quote", delayable: true },
  { verb: "quote.changes_requested", label: msg("A client asks for changes to a quote"), group: "Quotes", subject: "quote", delayable: false },
  { verb: "quote.range_accepted", label: msg("A client says yes to a price range"), group: "Quotes", subject: "quote", delayable: true },
  { verb: "quote.lost", label: msg("A quote is marked lost"), group: "Quotes", subject: "quote", delayable: true },
  { verb: "job.created", label: msg("A job is created"), group: "Jobs", subject: "job", delayable: true },
  { verb: "job.completed", label: msg("A job is completed"), group: "Jobs", subject: "job", delayable: true },
  // A recurring job stays active, so it's never "completed": the visit chosen in Marketing → Reviews
  // stands in, once (settings.reviews.recurring_after_visits, 3 unless changed). The verb keeps its
  // old name so rules that name it keep working (20261030000400_recurring_review_visits.sql).
  { verb: "job.recurring_third_visit", label: msg("A recurring job reaches the visit set in Marketing"), group: "Jobs", subject: "job", delayable: true },
  // The office, an assistant or a booking puts a visit on the schedule, moves it or takes it off
  // (supabase/migrations/20261113000500_visit_notices.sql). Rules on these run ten minutes after
  // the change, with the visit as it is then, so a visit dragged twice is one message and one put
  // back is none. Not for a recurring job's whole run of visits being made or changed. A visit
  // counts as moved on another day, or with a start an hour or more away (VISIT_MOVED_WORDS).
  { verb: "visit.scheduled", label: msg("A visit is booked"), group: "Visits", subject: "visit", delayable: false },
  {
    verb: "visit.rescheduled", label: msg("A visit is moved"), group: "Visits", subject: "visit", delayable: false,
    variables: [{ token: "old.date", label: msg("Date it was on") }, { token: "old.time", label: msg("Time it was at") }],
  },
  // {{date}} and {{time}} are when it was to be: by now the visit has no day, or is gone.
  { verb: "visit.cancelled", label: msg("A visit is cancelled"), group: "Visits", subject: "visit", delayable: false },
  { verb: "visit.reminder", label: msg("A visit is tomorrow"), group: "Visits", subject: "visit", delayable: false },
  {
    ...WATCHED, verb: "visit.not_started", label: msg("A visit isn't marked started on time"), group: "Visits", subject: "visit",
    hint: msg("For visits with a set time. The wait is counted from that time, or from the end of the arrival window you give clients. A visit has started once someone taps Start visit or clocks in on it, so a crew that forgets to counts as late. You're told once a day for each visit. Nothing goes to the client."),
  },
  {
    ...WATCHED, verb: "visit.running_long", label: msg("A visit is still open past its booked time"), group: "Visits", subject: "visit",
    hint: msg("The booked length is counted from when someone taps Start visit or clocks in on it, breaks included, and the wait starts once it's up. An anytime visit goes by its recurring job's minutes per visit, and one with no length is left out. A crew that forgets to tap Complete visit counts too. You're told once for each visit, and once more if it's moved to another day and runs long there too. Nothing goes to the client."),
  },
  { verb: "visit.en_route", label: msg("A crew is on the way"), group: "Visits", subject: "visit", delayable: false },
  { verb: "visit.started", label: msg("A visit starts"), group: "Visits", subject: "visit", delayable: false },
  { verb: "visit.completed", label: msg("A visit is completed"), group: "Visits", subject: "visit", delayable: true },
  // With Snow installed (20261113000100_snow_app.sql), for snow customers set to be told: their storm
  // is put on the schedule, and each of its visits is done.
  { verb: "snow.scheduled", label: msg("A snow customer's storm is scheduled"), group: "Visits", subject: "visit", delayable: false },
  { verb: "snow.completed", label: msg("A snow customer's visit is completed"), group: "Visits", subject: "visit", delayable: true },
  // From the Client Hub (20261105000600_visit_change_requests.sql): nothing moves until the office
  // approves. The client's own words go in notices and emails, never in a task the crew sees.
  {
    verb: "visit.reschedule_requested", label: msg("A client asks to reschedule"), group: "Visits", subject: "visit", delayable: false,
    variables: [{ token: "change.when", label: msg("Time they asked for") }, { token: "change.message", label: msg("What suits them"), officeOnly: true }],
  },
  {
    verb: "visit.cancel_requested", label: msg("A client asks to cancel"), group: "Visits", subject: "visit", delayable: false,
    variables: [{ token: "change.reason", label: msg("Their reason"), officeOnly: true }],
  },
  { verb: "invoice.sent", label: msg("An invoice is sent"), group: "Invoices", subject: "invoice", delayable: true },
  { verb: "invoice.overdue", label: msg("An invoice becomes past due"), group: "Invoices", subject: "invoice", delayable: true },
  { verb: "invoice.paid", label: msg("An invoice is paid in full"), group: "Invoices", subject: "invoice", delayable: true },
  { verb: "payment.received", label: msg("A payment is received"), group: "Invoices", subject: "invoice", delayable: false },
  { ...SUB_OFFER, verb: "sub_offer.sent", label: msg("A job is offered to a sub"), delayable: true, variables: SUB_VARIABLES },
  { ...SUB_OFFER, verb: "sub_offer.accepted", label: msg("A sub takes a job offer"), delayable: true, variables: SUB_VARIABLES },
  {
    ...SUB_OFFER, verb: "sub_offer.declined", label: msg("A sub turns down a job offer"), delayable: false,
    variables: [...SUB_VARIABLES, { token: "sub.reason", label: msg("Their reason"), officeOnly: true }],
  },
  { ...SUB_OFFER, verb: "sub_offer.expired", label: msg("A job offer to a sub runs out"), delayable: false, variables: SUB_VARIABLES },
  {
    ...AUTOPAY, verb: "autopay.enabled", label: msg("Autopay is set up"), subject: "client", delayable: true,
    variables: [AUTOPAY_CARD, { token: "autopay.link", label: msg("Change card link"), officeOnly: true }],
  },
  {
    ...AUTOPAY, verb: "autopay.failed", label: msg("An autopay charge fails"), subject: "invoice", delayable: false,
    variables: [AUTOPAY_CARD, { token: "autopay.reason", label: msg("Why it failed"), officeOnly: true }, { token: "autopay.link", label: msg("Update card link"), officeOnly: true }],
  },
  {
    ...AUTOPAY, verb: "payment_method.expiring", label: msg("A saved card expires next month"), subject: "client", delayable: true,
    variables: [AUTOPAY_CARD, { token: "autopay.expires", label: msg("Expires") }, { token: "autopay.link", label: msg("Update card link"), officeOnly: true }],
  },
  { ...MEMBERSHIP, verb: "membership.started", label: msg("A client joins a plan"), delayable: true, variables: [PLAN_NAME] },
  { ...MEMBERSHIP, verb: "membership.renewing", label: msg("A plan renews soon"), delayable: false, variables: planDate(msg("Renews on")) },
  { ...MEMBERSHIP, verb: "membership.ending", label: msg("A plan that won't renew ends soon"), delayable: false, variables: planDate(msg("Ends on")) },
  { ...MEMBERSHIP, verb: "membership.renewed", label: msg("A plan renews"), delayable: true, variables: planDate(msg("Runs to")) },
  { ...MEMBERSHIP, verb: "membership.cancelled", label: msg("A client cancels their plan online"), delayable: false, variables: planDate(msg("Ends on")) },
  { ...MEMBERSHIP, verb: "membership.ended", label: msg("A plan ends"), delayable: true, variables: planDate(msg("Ended on")) },
];

/** A membership's event (MEMBERSHIP above). */
export const isMembershipTrigger = (verb: string | null | undefined) => Boolean(verb?.startsWith("membership."));

/** A visit being booked, moved or cancelled: what a client is told about their own visit changing. */
export const VISIT_NOTICE_TRIGGERS = ["visit.scheduled", "visit.rescheduled", "visit.cancelled"] as const;
export const isVisitNotice = (verb: string | null | undefined) => (VISIT_NOTICE_TRIGGERS as readonly string[]).includes(verb ?? "");
/** How long a rule on one of them waits for the change to settle, in minutes (private.visit_notice_settle). */
export const VISIT_NOTICE_SETTLE_MIN = 10;
/** What counts as a visit moved, as the screens say it (private.visit_moved decides). */
export const VISIT_MOVED_WORDS =
  msg("A visit counts as moved when its day changes, or its start time changes by an hour or more. A later start that's still inside the arrival window you give clients doesn't count, and neither does an anytime visit getting a time on its day, so organizing a route doesn't message anyone.");

/** The starter rules for them (private.install_visit_notice_rules), in the order they happen. */
export const VISIT_NOTICE_STARTERS = ["visit_scheduled", "visit_rescheduled", "visit_cancelled"] as const;
/**
 * Whether a company still has the note to answer about them (companies.settings.visit_notices): one
 * that existed before these messages got them switched off, and its office is asked once whether to
 * turn them on (public.set_visit_notices). A company made since has them on and nothing to answer.
 */
export const visitNoticesPending = (settings: Record<string, unknown> | null | undefined) =>
  (settings?.visit_notices as { pending?: unknown } | null | undefined)?.pending === true;

/**
 * What the client themselves just did: a text a rule sends right then answers them, so it goes at
 * any hour, as a booking's confirmation does. Only with no delay on the rule.
 */
export const CLIENTS_OWN_ACTS = ["request.created", "quote.approved", "quote.changes_requested", "quote.range_accepted", "visit.reschedule_requested", "visit.cancel_requested"] as const;

/**
 * Whether a rule's text to a client goes at any hour, instead of waiting for 8am when it's between
 * 9pm and 8am: "on my way" (the crew is coming now), and an answer to something the client just
 * did, when the rule has no delay.
 */
export function textsAtAnyHour(verb: string | null | undefined, delayed: boolean): boolean {
  if (verb === "visit.en_route") return true;
  return !delayed && (CLIENTS_OWN_ACTS as readonly string[]).includes(verb ?? "");
}

/** When a rule's text waits for morning, said under its message in the rule editor. Null for on-my-way, which never waits. */
export function textQuietHint(verb: string): string | null {
  if (verb === "visit.en_route") return null;
  if (textsAtAnyHour(verb, false)) return t("Sent right away with no delay on the rule. With a delay, a text that comes due between 9pm and 8am waits until 8am.");
  const stale = isVisitNotice(verb) ? t(" News of a visit that's before 8am goes by email instead, or by text when there's no email address.") : "";
  return `${t("Between 9pm and 8am your time, this text waits until 8am.")}${stale}`;
}

/** Whether a trigger is about autopay: its rules' emails and texts are kept from the crew, and it never adds a client note. */
export const isAutopayTrigger = (verb: string | null | undefined) => Boolean(verb && (verb.startsWith("autopay.") || verb.startsWith("payment_method.")));

export const triggerDef = (verb: string) => TRIGGERS.find((t) => t.verb === verb);

/** Whether someone with these areas may build, see and run rules on this trigger (most need none beyond automations). */
export const triggerAllowed = (verb: string, hasArea: (area: NonNullable<TriggerDef["area"]>) => boolean) => {
  const area = triggerDef(verb)?.area;
  return !area || hasArea(area);
};

// ---------------------------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------------------------

export type ConditionOp = "equals" | "not_equals" | "in" | "includes" | "excludes" | "contains" | "gte" | "lte";

export interface Condition {
  field: string;
  op: ConditionOp;
  value: string | number | string[];
}

export interface ConditionFieldDef {
  field: string;
  label: string;
  kind: "status" | "tags" | "text" | "money" | "choice" | "days";
  ops: ConditionOp[];
  subjects: SubjectKind[] | "all";
  choices?: Array<{ value: string; label: string }>;
}

const STATUS_CHOICES: Record<SubjectKind, Array<{ value: string; label: string }>> = {
  client: [{ value: "lead", label: msg("Lead", "client") }, { value: "active", label: msg("Active", "client") }, { value: "archived", label: msg("Archived", "client") }],
  request: [
    { value: "new", label: msg("New", "request") }, { value: "assessment_scheduled", label: msg("Assessment booked", "request") }, { value: "assessment_complete", label: msg("Assessment done", "request") },
    { value: "quoted", label: msg("Quoted", "request") }, { value: "converted", label: msg("Converted", "request") }, { value: "archived", label: msg("Archived", "request") },
  ],
  quote: [
    { value: "draft", label: msg("Draft", "quote") }, { value: "sent", label: msg("Awaiting response", "quote") }, { value: "changes_requested", label: msg("Changes requested", "quote") },
    { value: "approved", label: msg("Approved", "quote") }, { value: "converted", label: msg("Converted", "quote") }, { value: "lost", label: msg("Lost", "quote") }, { value: "archived", label: msg("Archived", "quote") },
  ],
  job: [{ value: "active", label: msg("Active", "job") }, { value: "requires_invoicing", label: msg("Requires invoicing", "job") }, { value: "completed", label: msg("Completed", "job") }, { value: "archived", label: msg("Archived", "job") }],
  visit: [
    { value: "scheduled", label: msg("Scheduled", "visit") }, { value: "en_route", label: msg("On the way", "visit") }, { value: "in_progress", label: msg("In progress", "visit") },
    { value: "completed", label: msg("Completed", "visit") }, { value: "cancelled", label: msg("Cancelled", "visit") },
  ],
  invoice: [
    { value: "draft", label: msg("Draft", "invoice") }, { value: "sent", label: msg("Awaiting payment", "invoice") }, { value: "partially_paid", label: msg("Partly paid", "invoice") },
    { value: "paid", label: msg("Paid", "invoice") }, { value: "overdue", label: msg("Past due", "invoice") }, { value: "void", label: msg("Void", "invoice") }, { value: "written_off", label: msg("Written off", "invoice") },
  ],
};

export const statusChoices = (subject: SubjectKind) => STATUS_CHOICES[subject];

export const CONDITION_FIELDS: ConditionFieldDef[] = [
  { field: "status", label: msg("Its status (when the rule runs)"), kind: "status", ops: ["equals", "not_equals", "in"], subjects: "all" },
  { field: "client.tags", label: msg("Client tags"), kind: "tags", ops: ["includes", "excludes"], subjects: "all" },
  { field: "client.status", label: msg("Client status"), kind: "choice", ops: ["equals", "not_equals"], subjects: "all", choices: STATUS_CHOICES.client },
  { field: "client.lead_source", label: msg("Client lead source"), kind: "text", ops: ["equals", "contains", "not_equals"], subjects: "all" },
  { field: "amount", label: msg("Total"), kind: "money", ops: ["gte", "lte"], subjects: ["quote", "job", "invoice"] },
  // What the client paid: an invoice a referral credit covered whole (or a 100%-off promo) is paid with $0.00 of it.
  { field: "amount_paid", label: msg("Amount paid"), kind: "money", ops: ["gte", "lte"], subjects: ["invoice"] },
  { field: "line_items", label: msg("Line items"), kind: "text", ops: ["contains"], subjects: ["quote", "job", "invoice"] },
  {
    field: "source", label: msg("Where the request came from"), kind: "choice", ops: ["equals", "in", "not_equals"], subjects: ["request"],
    choices: [
      // Website forms' messages (Apps → Website Forms) are web_form requests too.
      { value: "web_form", label: msg("Booking or website form") }, { value: "hub", label: msg("Client Hub") }, { value: "referral", label: msg("Referral") },
      { value: "phone", label: msg("Phone") }, { value: "email", label: msg("Email") }, { value: "manual", label: msg("Entered by staff") }, { value: "assistant", label: msg("AI assistant") }, { value: "api", label: msg("API (Zapier, Make, n8n)") },
    ],
  },
  {
    field: "kind", label: msg("Type"), kind: "choice", ops: ["equals", "not_equals"], subjects: ["job", "visit"],
    choices: [{ value: "one_off", label: msg("One-off job") }, { value: "recurring", label: msg("Recurring job") }, { value: "job", label: msg("Job visit") }, { value: "assessment", label: msg("Assessment") }, { value: "task", label: msg("Task") }],
  },
  // The job a visit or invoice is on: Marketing → Reviews leaves recurring work to its own rule.
  {
    field: "job_kind", label: msg("Job type"), kind: "choice", ops: ["equals", "not_equals"], subjects: ["visit", "invoice"],
    choices: [{ value: "one_off", label: msg("One-off job") }, { value: "recurring", label: msg("Recurring job") }],
  },
  {
    field: "invoice_kind", label: msg("Invoice type"), kind: "choice", ops: ["equals", "not_equals"], subjects: ["invoice"],
    choices: [{ value: "standard", label: msg("Standard") }, { value: "deposit", label: msg("Deposit") }, { value: "progress", label: msg("Progress billing") }, { value: "visits", label: msg("Visits") }],
  },
  // A client's last completed job visit or assessment, counted in the company's own days.
  { field: "days_since_visit", label: msg("Days since their last visit"), kind: "days", ops: ["gte"], subjects: ["client"] },
  // The client has an agreement in force, the job is charged automatically, or the invoice has a charge (not called off).
  {
    field: "autopay", label: msg("On autopay"), kind: "choice", ops: ["equals"], subjects: ["client", "job", "invoice"],
    choices: [{ value: "yes", label: msg("Yes") }, { value: "no", label: msg("No") }],
  },
];

export const OP_LABELS: Record<ConditionOp, string> = {
  equals: msg("is", "op"),
  not_equals: msg("is not", "op"),
  in: msg("is one of", "op"),
  includes: msg("include", "op"),
  excludes: msg("don't include", "op"),
  contains: msg("contains", "op"),
  gte: msg("is at least", "op"),
  lte: msg("is at most", "op"),
};

export const fieldsFor = (subject: SubjectKind) => CONDITION_FIELDS.filter((f) => f.subjects === "all" || f.subjects.includes(subject));

/** Facts about the record a rule runs on, used to check conditions. */
export interface Facts {
  status?: string | null;
  amount?: number | null;
  /** What an invoice has been paid (0 for one a referral credit covered whole). */
  amount_paid?: number | null;
  source?: string | null;
  kind?: string | null;
  /** The kind of job a visit or invoice is on (one_off, recurring), and the job's own. */
  job_kind?: string | null;
  /** An invoice's kind: standard, deposit, progress or visits. */
  invoice_kind?: string | null;
  line_items?: string[];
  /** Days since the client's last completed visit, or null when they've had none. */
  days_since_visit?: number | null;
  client?: { tags?: string[]; status?: string | null; lead_source?: string | null } | null;
  /** Whether the client, job or invoice is on autopay; null when it can't be told. */
  autopay?: "yes" | "no" | null;
}

function factValue(facts: Facts, field: string): unknown {
  if (field.startsWith("client.")) return (facts.client as Record<string, unknown> | null | undefined)?.[field.slice(7)];
  return (facts as Record<string, unknown>)[field];
}

const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(norm) : String(v ?? "").split(",").map(norm)).filter(Boolean);

export function checkCondition(condition: Condition, facts: Facts): boolean {
  const actual = factValue(facts, condition.field);
  const expected = condition.value;
  switch (condition.op) {
    case "equals":
      return norm(actual) === norm(expected);
    case "not_equals":
      return norm(actual) !== norm(expected);
    case "in":
      return list(expected).includes(norm(actual));
    case "includes":
    case "excludes": {
      const have = Array.isArray(actual) ? actual.map(norm) : [];
      const hit = list(expected).some((tag) => have.includes(tag));
      return condition.op === "includes" ? hit : !hit;
    }
    case "contains":
      if (Array.isArray(actual)) return actual.some((item) => norm(item).includes(norm(expected)));
      return norm(actual).includes(norm(expected));
    case "gte":
      return Number(actual ?? 0) >= Number(expected);
    case "lte":
      return Number(actual ?? 0) <= Number(expected);
    default:
      return false;
  }
}

/** All conditions must hold. Returns the first one that failed, described in words (English), and where it is in the list. */
export function evaluateConditions(conditions: Condition[], facts: Facts, subject: SubjectKind): { pass: boolean; failed?: string; failedAt?: number } {
  for (const [at, condition] of conditions.entries()) {
    if (!checkCondition(condition, facts)) return { pass: false, failed: describeCondition(condition, subject), failedAt: at };
  }
  return { pass: true };
}

function valueLabel(condition: Condition, subject: SubjectKind, t: Translate = translator("en")): string {
  const def = CONDITION_FIELDS.find((f) => f.field === condition.field);
  const choices = def?.kind === "status" ? STATUS_CHOICES[subject] : def?.choices;
  const one = (v: string) => {
    const label = choices?.find((c) => c.value === v)?.label;
    return label ? t(label) : v;
  };
  if (def?.kind === "money") return "$" + Number(condition.value).toLocaleString("en-US");
  if (def?.kind === "days") return t.plural(Number(condition.value), { one: "{count} day", other: "{count} days" }, { count: Number(condition.value).toLocaleString("en-US") });
  if (Array.isArray(condition.value)) return condition.value.map(one).join(", ");
  return one(String(condition.value));
}

export function describeCondition(condition: Condition, subject: SubjectKind, t: Translate = translator("en")): string {
  const def = CONDITION_FIELDS.find((f) => f.field === condition.field);
  const field = def ? t(def.label) : condition.field;
  const value = valueLabel(condition, subject, t);
  switch (condition.op) {
    case "equals": return t("{field} is {value}", { field: fieldName(field), value });
    case "not_equals": return t("{field} is not {value}", { field: fieldName(field), value });
    case "in": return t("{field} is one of {value}", { field: fieldName(field), value });
    case "includes": return t("{field} include {value}", { field: fieldName(field), value });
    case "excludes": return t("{field} don't include {value}", { field: fieldName(field), value });
    case "contains": return t("{field} contains {value}", { field: fieldName(field), value });
    case "gte": return t("{field} is at least {value}", { field: fieldName(field), value });
    case "lte": return t("{field} is at most {value}", { field: fieldName(field), value });
    default: return `${fieldName(field)} ${condition.op} ${value}`;
  }
}

/** A field's name in a sentence: the note about when the rule runs is only for the editor. */
const fieldName = (label: string) => label.replace(/ \((?:when the rule runs|cuando se ejecuta la regla)\)/, "");

// ---------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------

/**
 * A message a rule sends a client in its own words, and the same in Spanish when the business wrote
 * one (`es`). English stays where it always was, so a rule saved before Spanish is read as it was.
 */
export interface SpanishEmail {
  subject: string;
  body: string;
}
export interface SpanishText {
  body: string;
}

export type Action =
  | { type: "notify"; roles?: string[]; user_ids?: string[]; title: string; body?: string }
  | { type: "send_email"; subject: string; body: string; es?: SpanishEmail }
  | { type: "send_sms"; body: string; es?: SpanishText }
  | { type: "add_tag"; tag: string }
  | { type: "remove_tag"; tag: string }
  | { type: "add_note"; body: string }
  | { type: "create_task"; title: string; days_from_now: number }
  | { type: "request_review"; channel: "email" | "sms" | "both" }
  | { type: "request_referral" }
  | { type: "update_status"; status: string }
  | { type: "invite_autopay"; channel: "email" | "sms" }
  // Tavo's beta. `user_id` is who it works as: always whoever wrote the action (the database holds it to them).
  // `bot_id` is which of their bots tells them, when it was one they asked; their first one otherwise.
  | { type: "ask_tavo"; prompt: string; user_id: string; bot_id?: string };

export type ActionType = Action["type"];

export const ACTIONS: Array<{ type: ActionType; label: string; description: string; subjects: SubjectKind[] | "all" }> = [
  { type: "notify", label: msg("Notify my team"), description: msg("An in-app notification for people by role."), subjects: "all" },
  { type: "send_email", label: msg("Email the client"), description: msg("Sent to the client's email address."), subjects: "all" },
  { type: "send_sms", label: msg("Text the client"), description: msg("Sent to the client's mobile number."), subjects: "all" },
  { type: "add_tag", label: msg("Add a client tag"), description: msg("Tags help segment clients for campaigns."), subjects: "all" },
  { type: "remove_tag", label: msg("Remove a client tag"), description: "", subjects: "all" },
  { type: "add_note", label: msg("Add a note to the client"), description: msg("An internal note on the client's timeline."), subjects: "all" },
  { type: "create_task", label: msg("Create a task"), description: msg("A task on the schedule for the office."), subjects: "all" },
  { type: "request_review", label: msg("Ask for a Google review"), description: msg("Sends your review link (set it in Marketing)."), subjects: "all" },
  { type: "request_referral", label: msg("Ask for referrals"), description: msg("Emails the client their referral link (set it up in Marketing)."), subjects: "all" },
  { type: "update_status", label: msg("Change the status"), description: msg("Archive a quote or request automatically."), subjects: ["quote", "request"] },
  { type: "invite_autopay", label: msg("Invite to autopay"), description: msg("Sends a link to save a card and agree to automatic charges."), subjects: "all" },
  // Offered only with Tavo's beta on (the rule screen, and the server when it runs).
  { type: "ask_tavo", label: msg("Ask Tavo"), description: msg("Tavo does what you write and tells you in Tavo Bot. Anything it would change waits for your OK."), subjects: "all" },
];

/** How long what a rule asks Tavo may be, as a scheduled prompt's. */
export const ASK_TAVO_MOST = 4000;

export const STATUS_ACTION_CHOICES: Partial<Record<SubjectKind, Array<{ value: string; label: string }>>> = {
  quote: [{ value: "lost", label: msg("Mark lost") }, { value: "archived", label: msg("Archive") }],
  request: [{ value: "archived", label: msg("Archive") }],
};

export const actionsFor = (subject: SubjectKind) => ACTIONS.filter((a) => a.subjects === "all" || a.subjects.includes(subject));

/** The actions a rule started by `verb` can take: its record's, and only those that fit the trigger. */
export function actionsForTrigger(verb: string) {
  const trigger = triggerDef(verb);
  if (!trigger) return ACTIONS;
  return actionsFor(trigger.subject).filter((a) => !trigger.actions || trigger.actions.includes(a.type));
}

/** Plural role names for "Notify owners, office": the team's levels, never a sub's (automations don't notify subs). */
export const ROLE_GROUP_LABELS: Record<string, string> = {
  owner: msg("Owners"), admin: msg("Admins"), office: msg("Office"), estimator: msg("Estimators"), crew_lead: msg("Crew leads"), field_crew: msg("Field crew"),
  assigned: msg("The people on the visit"),
};

// ---------------------------------------------------------------------------------------------
/** The words of one message in one language: what an email or text action sends a client. */
export interface MessageWords {
  subject: string;
  body: string;
  /** The language these words are in. */
  locale: "en" | "es";
}

/** Whether a message's Spanish is written: an email's needs both its subject and its message. */
const hasSpanish = (action: Action): boolean =>
  action.type === "send_email" ? Boolean(action.es?.subject?.trim() && action.es.body?.trim()) : action.type === "send_sms" ? Boolean(action.es?.body?.trim()) : false;

/**
 * What an email or text action says to someone who reads `locale`: the Spanish version for Spanish
 * when there is one, English otherwise. A rule with no English of its own (an empty message) says
 * its Spanish to everyone, so nobody is sent nothing. Old actions have no `es`, and are as they were.
 */
export function messageFor(action: Extract<Action, { type: "send_email" | "send_sms" }>, locale: Locale | null | undefined): MessageWords {
  const english: MessageWords = { subject: action.type === "send_email" ? action.subject : "", body: action.body, locale: "en" };
  if (!hasSpanish(action)) return english;
  const spanish: MessageWords = { subject: action.type === "send_email" ? action.es!.subject : "", body: action.es!.body, locale: "es" };
  if (locale === "es") return { subject: spanish.subject || english.subject, body: spanish.body, locale: "es" };
  return english.body.trim() ? english : spanish;
}

// Templates: "Hi {{client.first_name}}" with values from the record
// ---------------------------------------------------------------------------------------------

export const TEMPLATE_VARIABLES: Array<{ token: string; label: string; subjects: SubjectKind[] | "all" }> = [
  { token: "client.first_name", label: msg("Client first name"), subjects: "all" },
  { token: "client.name", label: msg("Client name"), subjects: "all" },
  { token: "company.name", label: msg("Your company"), subjects: "all" },
  { token: "company.phone", label: msg("Your phone"), subjects: "all" },
  { token: "number", label: msg("Number"), subjects: ["request", "quote", "job", "invoice"] },
  { token: "title", label: msg("Title"), subjects: "all" },
  { token: "total", label: msg("Total"), subjects: ["quote", "job", "invoice"] },
  { token: "balance", label: msg("Balance due"), subjects: ["invoice"] },
  // A quote's or invoice's Client Hub page, or for a client the Hub's home, where they can ask for work.
  // For a visit it's the Hub's home too: the client's visits are there, to see or ask to move.
  { token: "link", label: msg("Client Hub link"), subjects: ["client", "quote", "invoice", "visit"] },
  { token: "last_visit", label: msg("Last visit date"), subjects: ["client"] },
  { token: "date", label: msg("Visit date"), subjects: ["visit"] },
  { token: "time", label: msg("Visit time"), subjects: ["visit"] },
  // While a crew is on the way: " and should arrive in about 20 minutes", or nothing when that isn't known (etaWords).
  { token: "eta", label: msg("Arrival time"), subjects: ["visit"] },
  { token: "address", label: msg("Address"), subjects: ["visit", "request", "quote", "job"] },
];

/**
 * The {{eta}} words, to follow "on the way to {{address}} now": " and should arrive in about 20
 * minutes", from when the crew should get there (visits.eta_at). Empty when that isn't known, has
 * passed, or is more than 4 hours off (a phone's place gone wrong), so the sentence reads well either way.
 */
export function etaWords(etaAt: string | null | undefined, now = Date.now(), locale?: Locale | null): string {
  const minutes = etaAt ? (Date.parse(etaAt) - now) / 60_000 : NaN;
  if (!(minutes > 0 && minutes <= 240)) return "";
  const t = translator(locale);
  const rounded = Math.max(5, Math.round(minutes / 5) * 5);
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  const minutesOf = (n: number) => t.plural(n, { one: "{count} minute", other: "{count} minutes" }, { context: "automation" });
  const hoursOf = (n: number) => t.plural(n, { one: "{count} hour", other: "{count} hours" }, { context: "automation" });
  const span = hours ? (rest ? t("{hours} {minutes}", { context: "automation", hours: hoursOf(hours), minutes: minutesOf(rest) }) : hoursOf(hours)) : minutesOf(rounded);
  return ` ${t("and should arrive in about {span}", { context: "automation", span })}`;
}

export const variablesFor = (subject: SubjectKind) => TEMPLATE_VARIABLES.filter((v) => v.subjects === "all" || v.subjects.includes(subject));

/**
 * The tokens for a rule started by `verb`: its record's (less any that would mislead) and the event's
 * own. For a task (`forTask`), not the event's office-only ones: a task is on the schedule.
 */
export function variablesForTrigger(verb: string, forTask = false): Array<{ token: string; label: string }> {
  const trigger = triggerDef(verb);
  if (!trigger) return TEMPLATE_VARIABLES;
  const own = (trigger.variables ?? []).filter((v) => !(forTask && v.officeOnly)).map(({ token, label }) => ({ token, label }));
  return [...variablesFor(trigger.subject).filter((v) => !trigger.hides?.includes(v.token)), ...own];
}

/** The event's office-only tokens for `verb` ("sub.price"): never in a task. */
export const officeOnlyTokens = (verb: string) => (triggerDef(verb)?.variables ?? []).filter((v) => v.officeOnly).map((v) => v.token);

/** Whether a template uses one of these tokens ({{ sub.price }} in any spacing). */
export const usesToken = (template: string | undefined, tokens: readonly string[]) =>
  [...(template ?? "").matchAll(/\{\{\s*([a-z_]+(?:\.[a-z_]+)?)\s*\}\}/gi)].some((m) => tokens.includes(m[1]!.toLowerCase()));

/** The record's values with the event's office-only ones blanked, for a task's title. */
export function taskVars(verb: string, vars: TemplateVars): TemplateVars {
  const hidden = officeOnlyTokens(verb);
  if (!hidden.length) return vars;
  const out: TemplateVars = { ...vars };
  for (const token of hidden) {
    const [head, tail] = token.split(".") as [string, string | undefined];
    const group = out[head];
    if (tail && group && typeof group === "object") out[head] = { ...group, [tail]: "" };
    else if (!tail) out[head] = "";
  }
  return out;
}

const BUSINESS = /\b(llc|inc|ltd|co|corp|company|hoa|association|assn|builders|construction|contracting|services|group|partners|properties|management|church|school|academy|town|city|county|village|district|of|the|and)\b|&/i;

/** How to greet someone: "Jane Smith" -> "Jane"; businesses ("Town of Rocky Mount") stay whole. */
export function greetingName(name: string | null | undefined, locale?: Locale | null): string {
  const clean = (name ?? "").trim().replace(/\s+/g, " ");
  // "Hi there," when there's no name; in Spanish "Hola estimado cliente,".
  if (!clean) {
    const t = translator(locale);
    return t("there", { context: "greeting" });
  }
  const words = clean.split(" ");
  return words.length >= 3 || BUSINESS.test(clean) ? clean : words[0];
}

export type TemplateVars = Record<string, string | number | null | undefined | Record<string, string | number | null | undefined>>;

/** Replace {{path}} tokens; unknown or empty values become "". */
export function renderTemplate(template: string, vars: TemplateVars): string {
  // A {{time}} that ends in "a.m." (Canada) before the template's own full stop has just the one.
  return noDoubleStop(
    template.replace(/\{\{\s*([a-z_]+(?:\.[a-z_]+)?)\s*\}\}/gi, (_, path: string) => {
      const [head, tail] = path.split(".");
      const value = tail ? (vars[head] as Record<string, unknown> | undefined)?.[tail] : vars[head];
      return value == null ? "" : String(value);
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Validation and descriptions
// ---------------------------------------------------------------------------------------------

export interface RuleShape {
  name: string;
  trigger: string;
  delay_minutes: number;
  conditions: Condition[];
  actions: Action[];
}

/** Problems that would stop a rule from working, in plain words. */
export function validateRule(rule: RuleShape): string[] {
  const errors: string[] = [];
  const trigger = triggerDef(rule.trigger);
  if (!rule.name.trim()) errors.push(t("Give the rule a name."));
  if (!trigger) errors.push(t("Choose what starts the rule."));
  if (rule.delay_minutes < 0 || rule.delay_minutes > 525_600) errors.push(t("The wait must be between 0 minutes and a year."));
  if (!rule.actions.length) errors.push(t("Add at least one action."));
  if (rule.actions.length > 10) errors.push(t("A rule can have at most 10 actions."));
  if (rule.trigger === "client.inactive") {
    const days = rule.conditions.filter((c) => c.field === "days_since_visit" && c.op === "gte");
    if (!days.length || days.some((c) => !Number.isInteger(Number(c.value)) || Number(c.value) < 30 || Number(c.value) > 730)) {
      errors.push(t("Say how many days without a visit, from 30 to 730."));
    }
  }
  rule.conditions.forEach((c, i) => {
    const value = Array.isArray(c.value) ? c.value.join("") : String(c.value ?? "");
    if (!value.trim()) errors.push(t("Condition {number} needs a value.", { number: i + 1 }));
    if ((c.op === "gte" || c.op === "lte") && !Number.isFinite(Number(c.value))) errors.push(t("Condition {number} needs a number.", { number: i + 1 }));
  });
  rule.actions.forEach((a, i) => {
    const number = i + 1;
    if (a.type === "notify" && !a.title?.trim()) errors.push(t("Action {number}: add a notification title.", { number }));
    if (a.type === "notify" && !(a.roles?.length || a.user_ids?.length)) errors.push(t("Action {number}: choose who to notify.", { number }));
    if (a.type === "send_email" && (!a.subject?.trim() || !a.body?.trim())) errors.push(t("Action {number}: the email needs a subject and a message.", { number }));
    if (a.type === "send_sms" && !a.body?.trim()) errors.push(t("Action {number}: the text needs a message.", { number }));
    if (a.type === "send_sms" && a.body.length > 640) errors.push(t("Action {number}: keep texts under 640 characters.", { number }));
    // The Spanish version, when the business wrote one: held to the same limits, and an email's is whole or not there.
    if (a.type === "send_email" && a.es && Boolean(a.es.subject?.trim()) !== Boolean(a.es.body?.trim())) errors.push(t("Action {number}: the Spanish email needs a subject and a message, or leave both empty.", { number }));
    if (a.type === "send_sms" && a.es?.body && a.es.body.length > 640) errors.push(t("Action {number}: keep texts under 640 characters in Spanish too.", { number }));
    if ((a.type === "add_tag" || a.type === "remove_tag") && !a.tag?.trim()) errors.push(t("Action {number}: enter a tag.", { number }));
    if (a.type === "add_note" && !a.body?.trim()) errors.push(t("Action {number}: write the note.", { number }));
    if (a.type === "create_task" && !a.title?.trim()) errors.push(t("Action {number}: name the task.", { number }));
    if (a.type === "create_task" && !(a.days_from_now >= 0 && a.days_from_now <= 365)) errors.push(t("Action {number}: the task must be due within a year.", { number }));
    if (a.type === "update_status" && trigger && !STATUS_ACTION_CHOICES[trigger.subject]?.some((s) => s.value === a.status)) errors.push(t("Action {number}: choose a status.", { number }));
    if (a.type === "invite_autopay" && a.channel !== "email" && a.channel !== "sms") errors.push(t("Action {number}: choose email or text.", { number }));
    if (a.type === "ask_tavo" && !a.prompt?.trim()) errors.push(t("Action {number}: write what Tavo should do.", { number }));
    if (a.type === "ask_tavo" && (a.prompt?.length ?? 0) > ASK_TAVO_MOST) errors.push(t("Action {number}: keep what you ask Tavo under {count} characters.", { number, count: ASK_TAVO_MOST }));
    if (trigger && a.type !== "update_status" && !actionsForTrigger(trigger.verb).some((at) => at.type === a.type)) {
      errors.push(t("Action {number}: “{action}” doesn't fit what starts this rule.", { number, action: t(ACTIONS.find((at) => at.type === a.type)?.label ?? a.type) }));
    }
    if (trigger?.notifyRoles && a.type === "notify" && (a.roles ?? []).some((r) => !trigger.notifyRoles!.includes(r))) {
      errors.push(t("Action {number}: only the office hears about this ({roles}), never the crew.", { number, roles: andList(trigger.notifyRoles.map((r) => (ROLE_GROUP_LABELS[r] ? t(ROLE_GROUP_LABELS[r]) : r).toLowerCase()), t) }));
    }
    if (trigger && a.type === "create_task" && usesToken(a.title, officeOnlyTokens(trigger.verb))) {
      errors.push(
        isAutopayTrigger(trigger.verb)
          ? t("Action {number}: a task is on the schedule, where the crew sees it, so it can't show card or autopay details.", { number })
          : t("Action {number}: a task is on the schedule, where the crew sees it, so it can't show the sub's price or reason.", { number }),
      );
    }
  });
  return errors;
}

export function describeDelay(minutes: number, t: Translate = translator("en")): string {
  if (!minutes) return "";
  if (minutes % 1440 === 0) return t.plural(minutes / 1440, { one: "{count} day", other: "{count} days" });
  if (minutes % 60 === 0) return t.plural(minutes / 60, { one: "{count} hour", other: "{count} hours" });
  // English has always said "1 minutes" here; kept as it was.
  return t.plural(minutes, { one: "{count} minutes", other: "{count} minutes" });
}

export function describeAction(action: Action, t: Translate = translator("en")): string {
  switch (action.type) {
    case "notify": {
      const roles = (action.roles ?? []).map((r) => (ROLE_GROUP_LABELS[r] ? t(ROLE_GROUP_LABELS[r]!) : r)).join(", ");
      return roles ? t("Notify {roles}", { roles }) : t("Notify selected people");
    }
    case "send_email":
      return t("Email the client");
    case "send_sms":
      return t("Text the client");
    case "add_tag":
      return t("Tag the client “{tag}”", { tag: action.tag });
    case "remove_tag":
      return t("Remove the tag “{tag}”", { tag: action.tag });
    case "add_note":
      return t("Add a note to the client");
    case "create_task":
      return action.days_from_now ? t.plural(action.days_from_now, { one: "Create a task due in {count} day", other: "Create a task due in {count} days" }) : t("Create a task");
    case "request_review":
      return action.channel === "both" ? t("Ask for a review by text and email") : action.channel === "sms" ? t("Ask for a review by text") : t("Ask for a review by email");
    case "request_referral":
      return t("Ask for referrals by email");
    case "update_status":
      return action.status === "lost" ? t("Mark it lost") : t("Archive it");
    case "invite_autopay":
      return action.channel === "sms" ? t("Invite to autopay by text") : t("Invite to autopay by email");
    case "ask_tavo":
      return t("Ask Tavo");
  }
}

/** "When a quote is sent, after 3 days, if its status is Awaiting response: email the client." */
export function describeRuleSentence(rule: Pick<RuleShape, "trigger" | "delay_minutes" | "conditions" | "actions">, t: Translate = translator("en")): string {
  const trigger = triggerDef(rule.trigger);
  const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
  const when = t("When {trigger}", { trigger: trigger ? lowerFirst(t(trigger.label)) : rule.trigger });
  const delay = rule.delay_minutes ? t(", wait {delay}", { delay: describeDelay(rule.delay_minutes, t) }) : "";
  const conditions = trigger ? rule.conditions.map((c) => lowerFirst(describeCondition(c, trigger.subject, t))) : [];
  const ifs = rule.conditions.length && trigger ? t(", if {conditions}", { conditions: t.locale === "en" ? conditions.join(" and ") : andList(conditions, t) }) : "";
  const then = rule.actions.map((a) => lowerFirst(describeAction(a, t))).reduce((all, next, i) => (i === 0 ? next : t("{first}, then {next}", { first: all, next })), "");
  return t("{when}{delay}{ifs}: {then}.", { when, delay, ifs, then });
}
