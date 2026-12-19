/**
 * Marketing → Campaigns' automated campaign cards (AutomatedCampaigns.tsx): what each shows, read
 * from its rule (packages/core/src/campaigns.ts says their shapes), what Edit email sends to PUT
 * /api/campaigns/automated/:key, and the sample values its preview and test use.
 */
import {
  AUTOMATED_CAMPAIGNS,
  AUTOMATED_KEYS,
  automatedDaysError,
  backlogWords,
  INACTIVE_CHOICES,
  inactiveLabel,
  readAutomatedRule,
  type AutomatedCampaign,
  type AutomatedForm,
  type AutomatedKey,
} from "@crewtavo/core/campaigns";
import { dateLocale } from "@/lib/format";
import { getLocale, t } from "@/lib/i18n";

export interface AutomatedRuleRow {
  id: string;
  name: string;
  description: string | null;
  template_key: string | null;
  trigger: string;
  enabled: boolean;
  delay_minutes: number;
  conditions: unknown;
  actions: unknown;
}

export interface AutomatedCard {
  key: AutomatedKey;
  campaign: AutomatedCampaign;
  rule: AutomatedRuleRow | undefined;
  /** Changed in Automations into something the card can't show: only its switch works here. */
  custom: boolean;
  /** Deleted: turning it on puts it back. */
  missing: boolean;
  form: AutomatedForm;
}

/** Each campaign's rule, whether the card can show it, and the card as the rule is now. */
export function automatedRules(rules: AutomatedRuleRow[]): Record<AutomatedKey, AutomatedCard> {
  const cards = {} as Record<AutomatedKey, AutomatedCard>;
  for (const key of AUTOMATED_KEYS) {
    const campaign = AUTOMATED_CAMPAIGNS[key];
    const rule = rules.find((r) => r.template_key === campaign.templateKey);
    const read = readAutomatedRule(rule, key);
    const email = campaign.starter.actions[0] as { subject: string; body: string };
    cards[key] = {
      key,
      campaign,
      rule,
      custom: Boolean(rule && !read),
      missing: !rule,
      form: read ?? { enabled: rule?.enabled ?? false, days: campaign.days.default, subject: email.subject, body: email.body },
    };
  }
  return cards;
}

/** What Edit email's Save sends: never the switch. */
export const automatedBody = (form: Pick<AutomatedForm, "days" | "subject" | "body">) => ({ days: form.days, subject: form.subject.trim(), body: form.body.trim() });

export const daysError = (key: AutomatedKey, days: number) => automatedDaysError(key, days);

const pluralDays = (n: number) => t.plural(n, { one: "{count} day", other: "{count} days" });

/** The days a card offers, with one set in Automations that isn't among them as its own. */
export function dayChoices(key: AutomatedKey, current: number): Array<{ days: number; label: string }> {
  const choices =
    key === "reengage"
      ? INACTIVE_CHOICES.map((c) => ({ days: c.days, label: inactiveLabel(c.days) }))
      : (key === "win_back" ? [7, 14, 21, 30, 45, 60, 90, 120, 180] : Array.from({ length: 30 }, (_, i) => i + 1)).map((days) => ({ days, label: pluralDays(days) }));
  if (!choices.some((c) => c.days === current)) choices.push({ days: current, label: key === "reengage" ? inactiveLabel(current) : pluralDays(current) });
  return choices.sort((a, b) => a.days - b.days);
}

/** Edit email's tokens for a campaign: Close pending quotes' {{link}} is the quote's own page (its button reads View online). */
export function campaignTokens(key: AutomatedKey, tokens: ReadonlyArray<{ token: string; label: string }>) {
  return tokens.map(({ token, label }) => ({ token, label: key === "close_quotes" && token === "link" ? t("Quote link (View online)") : label }));
}

/** "1 year", "3 days": how long N is, as the card says it. */
export const daysWords = (key: AutomatedKey, days: number) => (key === "reengage" ? inactiveLabel(days) : pluralDays(days));

/** The sentence under a card's name: when it goes. */
export function timingLine(key: AutomatedKey, days: number): string {
  const n = daysWords(key, days);
  // "in a year", as the rule's own description says it, not "in 1 year": the article is English only.
  if (key === "reengage") {
    return t("Emails clients who haven't had a visit in {howLong}, on the day they reach it.", { howLong: getLocale() === "en" ? n.replace(/^1 /, "a ") : n });
  }
  if (key === "win_back") return t("Emails the client {howLong} after a quote is marked lost.", { howLong: n });
  return t("Emails the client {howLong} after you send a quote they haven't answered.", { howLong: n });
}

/**
 * Sample values for the preview and Send a test: the person signed in as the client, a made-up
 * quote, a last visit N days ago, and `origin` for {{link}}. Re-engage is about a client, so its
 * {{title}} is the client's name, as the engine fills it in.
 */
export function sampleVars(key: AutomatedKey, who: { name: string; email: string | null; company: string; phone?: string | null }, days: number, origin: string, today = new Date()): Record<string, string> {
  const first = who.name.trim().split(/\s+/)[0] || t("Jordan");
  const name = who.name || t("Jordan Rivera");
  const last = new Date(today.getTime() - days * 86_400_000);
  return {
    "client.first_name": first,
    "client.name": name,
    "client.email": who.email ?? "",
    "client.phone": "",
    "company.name": who.company,
    "company.phone": who.phone ?? "",
    number: "1042",
    title: key === "reengage" ? name : t("Spring cleanup"),
    total: "$1,250.00",
    address: t("12 Oak Street"),
    status: key === "close_quotes" ? t("Awaiting response") : key === "win_back" ? "Lost" : "Active",
    last_visit: last.toLocaleDateString(dateLocale(), { month: "long", day: "numeric", year: "numeric" }),
    link: origin,
  };
}

/**
 * What uninstalling Marketing does to the automated campaigns' emails still waiting (`winBacks`, or
 * null when that can't be read): win-back emails are cancelled for good, re-engage ones go once it's back.
 */
export function waitingWords(winBacks: number | null): string {
  const lost =
    winBacks === null
      ? t("Win-back emails that are waiting are cancelled and aren't sent later.")
      : winBacks
        ? t.plural(winBacks, { one: "{count} win-back email is waiting: it's cancelled and not sent later.", other: "{count} win-back emails are waiting: they're cancelled and not sent later." }, { count: winBacks.toLocaleString("en-US") })
        : "";
  return [lost, t("Past clients still due a re-engage email get it once Marketing is back.")].filter(Boolean).join(" ");
}

/** "1 email waiting", "3 emails waiting": a card's emails still to go. */
export const waitingLine = (n: number) => t.plural(n, { one: "{count} email waiting", other: "{count} emails waiting" }, { count: n.toLocaleString("en-US") });

/**
 * Turning Win back or Close pending quotes off with emails waiting (`count`, or null when that can't
 * be read): they're cancelled, and turning it back on doesn't send them.
 */
export function turnOffWords(key: AutomatedKey, count: number | null): string {
  const followup = key === "close_quotes";
  if (count === null) {
    return followup
      ? t("Any quotes waiting for a follow-up are cancelled, and turning it back on won't send them.")
      : t("Any quotes waiting for a win-back email are cancelled, and turning it back on won't send them.");
  }
  if (count === 1) {
    return followup
      ? t("1 quote is waiting for a follow-up. Turning this off cancels it, and turning it back on won't send it.")
      : t("1 quote is waiting for a win-back email. Turning this off cancels it, and turning it back on won't send it.");
  }
  return followup
    ? t("{count} quotes are waiting for a follow-up. Turning this off cancels them, and turning it back on won't send them.", { count: count.toLocaleString("en-US") })
    : t("{count} quotes are waiting for a win-back email. Turning this off cancels them, and turning it back on won't send them.", { count: count.toLocaleString("en-US") });
}

/** Lowering Re-engage's wait while it's on: how many more clients that brings in, and when they get it. */
export function lowerWords(days: number, added: number, total: number): string {
  if (added === 1) return t("Lowering it to {days} adds 1 client, who gets it {backlog}.", { days: daysWords("reengage", days), backlog: backlogWords(total) });
  return t("Lowering it to {days} adds {count} clients, who get it {backlog}.", { days: daysWords("reengage", days), count: added.toLocaleString("en-US"), backlog: backlogWords(total) });
}

/**
 * The overview's line under emails sent in 30 days: how many were automated and how many one-off
 * campaigns', and how many clients unsubscribed.
 */
export function emailsSentHint(s: { emails_sent_30d: number; automated_sent_30d?: number | null; opted_out: number }): string {
  const automated = Math.min(s.automated_sent_30d ?? 0, s.emails_sent_30d);
  const oneOff = s.emails_sent_30d - automated;
  const parts = s.emails_sent_30d
    ? [
        automated ? t.plural(automated, { one: "{count} automated", other: "{count} automated" }, { count: automated.toLocaleString("en-US") }) : null,
        oneOff ? t("{count} from one-off campaigns", { count: oneOff.toLocaleString("en-US") }) : null,
      ].filter(Boolean).join(", ")
    : t("None sent yet");
  return t("{parts} · {unsubscribed}", {
    parts,
    unsubscribed: t.plural(s.opted_out, { one: "{count} unsubscribed", other: "{count} unsubscribed" }, { count: s.opted_out.toLocaleString("en-US") }),
  });
}
