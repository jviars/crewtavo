/**
 * The starter rules' emails and texts, in English as the database installs them
 * (private.install_default_automations, install_visit_notice_rules, install_snow_automations, and
 * add_visit_notice_texts), with the Spanish written for them (i18n/es/automations.ts). A business
 * whose rule still says exactly one of these gets the Spanish version beside it (spanishFor), and
 * never one whose words it changed.
 *
 * English is the key, as everywhere: each line here is marked with msg(), so the catalog test asks
 * for its Spanish, and the English is held word for word against the database's by
 * packages/core/test/automationStarters.test.ts. Spanish is only used while language choice is on.
 */
import type { Action } from "./automations";
import { DEFAULT_REMINDER_MESSAGE, DEFAULT_REVIEW_MESSAGE, reviewSettings } from "./marketing";
import { msg, translator } from "./i18n";

export type StarterMessage =
  | { type: "send_email"; subject: string; body: string }
  | { type: "send_sms"; body: string };

const email = (subject: string, body: string): StarterMessage => ({ type: "send_email", subject, body });
const text = (body: string): StarterMessage => ({ type: "send_sms", body });

/** Every email and text a starter rule sends, each once, in English. */
export const STARTER_MESSAGES: readonly StarterMessage[] = [
  // Follow up on quotes after 3 days (quote_followup).
  email(
    msg("Following up on your quote from {{company.name}}"),
    msg("Hi {{client.first_name}},\n\nJust checking whether you had any questions about quote #{{number}} ({{total}}). You can review and approve it here:\n\n{{link}}\n\nThanks,\n{{company.name}}"),
  ),
  // Remind clients when an invoice is past due (invoice_overdue).
  email(
    msg("Reminder: invoice #{{number}} from {{company.name}} is past due"),
    msg("Hi {{client.first_name}},\n\nThis is a friendly reminder that invoice #{{number}} has a balance of {{balance}}. You can view and pay it here:\n\n{{link}}\n\nThank you,\n{{company.name}}"),
  ),
  // Remind clients the day before a visit (visit_reminder).
  email(
    msg("Reminder: {{company.name}} is coming {{date}}"),
    msg("Hi {{client.first_name}},\n\nThis is a reminder that {{company.name}} is scheduled to visit {{address}} on {{date}}{{time}}.\n\nQuestions? Reply to this email or call {{company.phone}}."),
  ),
  // Text the client when the crew is on the way (on_my_way).
  text(msg("Hi {{client.first_name}}, this is {{company.name}}. Our crew is on the way to {{address}} now{{eta}}.")),
  // Re-engage past clients (reengage_past_clients).
  email(
    msg("It's been a while, {{client.first_name}}"),
    msg("Hi {{client.first_name}},\n\nIt's been a while since we last worked together, and we'd love to help again. If anything around the property needs attention, you can ask for a visit online:\n\n{{link}}\n\nOr just reply to this email and we'll get you on the schedule.\n\nThanks,\n{{company.name}}\n{{company.phone}}"),
  ),
  // Win back lost quotes (win_back_lost_quotes).
  email(
    msg("Still thinking about {{title}}?"),
    msg("Hi {{client.first_name}},\n\nA while ago we sent you a quote for {{title}}. If the timing wasn't right, or you'd like us to take another look at the price or the work, you can ask us for a fresh quote online:\n\n{{link}}\n\nOr just reply to this email and we'll take another look.\n\nThanks,\n{{company.name}}\n{{company.phone}}"),
  ),
  // Tell clients when a visit is booked, moved or cancelled (visit_scheduled, visit_rescheduled, visit_cancelled), by email and by text.
  email(
    msg("Your visit with {{company.name}} is booked for {{date}}"),
    msg("Hi {{client.first_name}},\n\nYour {{title}} visit is booked for {{date}}{{time}}.\n\nYou can see your visits, and ask to move one, here:\n\n{{link}}\n\nQuestions? Reply to this email or call {{company.phone}}.\n\n{{company.name}}"),
  ),
  email(
    msg("Your visit with {{company.name}} has moved to {{date}}"),
    msg("Hi {{client.first_name}},\n\nYour {{title}} visit has moved. It was {{old.date}}{{old.time}} and is now {{date}}{{time}}.\n\nIf that doesn't suit you, you can ask for another time here:\n\n{{link}}\n\nQuestions? Reply to this email or call {{company.phone}}.\n\n{{company.name}}"),
  ),
  email(
    msg("Your visit with {{company.name}} on {{date}} is cancelled"),
    msg("Hi {{client.first_name}},\n\nYour {{title}} visit on {{date}}{{time}} is cancelled.\n\nQuestions, or want another time? Reply to this email or call {{company.phone}}.\n\n{{company.name}}"),
  ),
  text(msg("Hi {{client.first_name}}, this is {{company.name}}. Your {{title}} visit is booked for {{date}}{{time}}.")),
  text(msg("Hi {{client.first_name}}, this is {{company.name}}. Your {{title}} visit has moved from {{old.date}}{{old.time}} to {{date}}{{time}}.")),
  text(msg("Hi {{client.first_name}}, this is {{company.name}}. Your {{title}} visit on {{date}}{{time}} is cancelled.")),
  // Tell snow customers when we're coming, and when it's done (snow_scheduled, snow_completed).
  email(
    msg("Snow is on the way: {{company.name}} is scheduled for {{date}}"),
    msg("Hi {{client.first_name}},\n\nSnow is in the forecast, and {{company.name}} is scheduled to take care of {{address}} on {{date}}.\n\nQuestions? Reply to this email or call {{company.phone}}."),
  ),
  email(
    msg("{{company.name}} has cleared {{address}}"),
    msg("Hi {{client.first_name}},\n\n{{company.name}} has finished snow service at {{address}}.\n\nQuestions? Reply to this email or call {{company.phone}}."),
  ),
  // Tell clients their request came in (request_received: made the first time Settings → Client notifications turns it on).
  email(
    msg("{{company.name}} got your request"),
    msg("Hi {{client.first_name}},\n\nThanks for reaching out. We got your request and will be in touch soon about the next step.\n\nQuestions? Reply to this email or call {{company.phone}}.\n\n{{company.name}}"),
  ),
];

/** The Spanish of a starter's English, or null where there is none (or while language choice is off). */
export function spanishOf(english: string): string | null {
  const spanish = translator("es")(english);
  return spanish !== english ? spanish : null;
}

/** The starter an email or text action still is, word for word, or undefined for one the business wrote or changed. */
function starterOf(action: Action): StarterMessage | undefined {
  if (action.type === "send_email") return STARTER_MESSAGES.find((m) => m.type === "send_email" && m.subject === action.subject && m.body === action.body);
  if (action.type === "send_sms") return STARTER_MESSAGES.find((m) => m.type === "send_sms" && m.body === action.body);
  return undefined;
}

/**
 * The action with its Spanish added when it is still a starter's English, word for word and with no
 * Spanish yet; null when there is nothing to add (the business wrote it or changed it, it already
 * has a Spanish version, or Spanish isn't there to add). English is never touched.
 */
export function withSpanishStarter(action: Action): Action | null {
  if (action.type !== "send_email" && action.type !== "send_sms") return null;
  if (action.es) return null;
  const starter = starterOf(action);
  if (!starter) return null;
  if (starter.type === "send_email") {
    const subject = spanishOf(starter.subject);
    const body = spanishOf(starter.body);
    return subject && body ? { ...(action as Extract<Action, { type: "send_email" }>), es: { subject, body } } : null;
  }
  const body = spanishOf(starter.body);
  return body ? { ...(action as Extract<Action, { type: "send_sms" }>), es: { body } } : null;
}

/** A rule as far as adding Spanish needs it. */
export interface RuleActions {
  id: string;
  name: string;
  actions: Action[];
}

/**
 * The rules among these that still say a starter's English, with their actions as they'd be with its
 * Spanish added: only the rules that change, and only their untouched starter actions. Empty while
 * language choice is off.
 */
export function addSpanishVersions(rules: readonly RuleActions[]): RuleActions[] {
  const out: RuleActions[] = [];
  for (const rule of rules) {
    let changed = false;
    const actions = (rule.actions ?? []).map((action) => {
      const next = withSpanishStarter(action);
      if (!next) return action;
      changed = true;
      return next;
    });
    if (changed) out.push({ ...rule, actions });
  }
  return out;
}

/**
 * The review message's Spanish when the business is still using the English one we wrote (never
 * written, or exactly the default): the default's Spanish. Null when it wrote its own, already has
 * a Spanish one, or Spanish isn't there.
 */
export function spanishReviewMessage(settings: { review_message?: unknown; review_message_es?: unknown } | null | undefined): string | null {
  if (typeof settings?.review_message_es === "string" && settings.review_message_es.trim()) return null;
  const english = typeof settings?.review_message === "string" && settings.review_message.trim() ? settings.review_message : DEFAULT_REVIEW_MESSAGE;
  return english === DEFAULT_REVIEW_MESSAGE ? spanishOf(DEFAULT_REVIEW_MESSAGE) : null;
}

/**
 * The review request's words for someone who reads `locale`: the business's Spanish for Spanish
 * (settings.review_message_es); with none, the Spanish of ours while it hasn't written its own, else
 * its own English. English readers get its message, or ours.
 */
export function reviewMessageFor(
  settings: { review_message?: unknown; review_message_es?: unknown } | null | undefined,
  locale: string | null | undefined,
): string {
  return reviewWordsFor(settings, locale).text;
}

/**
 * A review reminder's words for a client who reads `locale`: in Spanish, Crewtavo's own reminder
 * in Spanish while the business still sends Crewtavo's English one, which it hasn't changed;
 * the business's own reminder as it wrote it. Says which language the words are in, for the
 * subject, the greeting, the STOP line and the footer.
 */
export function reminderWordsFor(settings: Record<string, unknown> | null | undefined, locale: string | null | undefined): { text: string; locale: "en" | "es" } {
  const own = reviewSettings(settings).reminderMessage;
  if (locale === "es" && own === DEFAULT_REMINDER_MESSAGE) {
    const ours = spanishOf(DEFAULT_REMINDER_MESSAGE);
    if (ours) return { text: ours, locale: "es" };
  }
  return { text: own, locale: "en" };
}

/**
 * The review request's words for someone who reads `locale` (reviewMessageFor), with the language
 * they're in: a Spanish reader whose business wrote only its own English gets English, and the
 * subject, greeting and STOP line go with the words, not with the reader.
 */
export function reviewWordsFor(
  settings: { review_message?: unknown; review_message_es?: unknown } | null | undefined,
  locale: string | null | undefined,
): { text: string; locale: "en" | "es" } {
  const own = typeof settings?.review_message === "string" ? settings.review_message : "";
  if (locale === "es") {
    const spanish = typeof settings?.review_message_es === "string" ? settings.review_message_es : "";
    if (spanish.trim()) return { text: spanish, locale: "es" };
    if (!own.trim() || own === DEFAULT_REVIEW_MESSAGE) {
      const ours = spanishOf(DEFAULT_REVIEW_MESSAGE);
      if (ours) return { text: ours, locale: "es" };
    }
  }
  return { text: own || DEFAULT_REVIEW_MESSAGE, locale: "en" };
}
