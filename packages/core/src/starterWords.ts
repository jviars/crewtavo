/**
 * The names the database gives a new business in English: its starter roles
 * (private.install_default_roles) and its team chat's announcement channel, groups and topics
 * (private.chat_install, the chat_crew_channel trigger and a new channel's default group). They are
 * the business's own once made, so they're saved as written and never changed. A screen shows one in
 * the reader's language only while it is still exactly what the database wrote; a name the business
 * typed reads as typed. A channel's #slug (#general, #office) is an address and stays as it is.
 * An access level's English label, which the API and the database give as a person's role when they
 * have no custom role (account.ts, chat's members, storage_level_label), reads the same way.
 */
import { msg, type Translate } from "./i18n";
import { ROLE_LABELS } from "./roles";

const STARTERS: ReadonlySet<string> = new Set([
  ...Object.values(ROLE_LABELS),
  // Roles.
  msg("General manager"),
  msg("Office manager"),
  msg("Operations manager"),
  msg("Foreman"),
  msg("Employee"),
  // Team chat: the announcement channel's name, the groups and the starter channels' topics.
  msg("Announcements"),
  msg("Company"),
  msg("Crews"),
  msg("Office"),
  msg("News from the office for the whole team."),
  msg("Anything for the whole team."),
  msg("Scheduling, quotes and billing."),
]);

/** A crew channel's topic, as chat_install and chat_crew_channel write it: "Everything for North crew." */
const CREW_TOPIC = /^Everything for (.+)\.$/s;

/** A name or topic the database wrote for a new business, in the reader's language; anything else as written. */
export function starterWords(text: string, t: Translate): string {
  if (STARTERS.has(text)) return t(text);
  const crew = CREW_TOPIC.exec(text);
  if (crew) return t(msg("Everything for {name}."), { name: crew[1] });
  return text;
}
