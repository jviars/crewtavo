/**
 * What Tavo's cards say about the changes it asks about or made, and the steps it took, in the
 * person's language. The API writes them in English and a chat keeps them that way (a step's label
 * from core's ASSISTANT_TOOL_LABELS, a change's from assistantChat's changeLabel, a card's lines from
 * its changeDetails), so they are read here, as they are shown. English is left exactly as written.
 * The AI's own words for a change (its summary) are already in the person's language, and what the
 * person's business typed (a name, a note) is never touched.
 */
import { ASSISTANT_TOOL_LABELS, CHANGE_CARD_WORDS } from "@crewtavo/core/assistantWords";
import type { ChatChange, ChatStep } from "@crewtavo/core/assistantChat";
import { english } from "@crewtavo/core/i18n";
import { clockText, formatDate, formatMoneyCents } from "@/lib/format";
import { t } from "@/lib/i18n";

/** What it looked at or did ("Looked at a client"). */
export const stepWords = (step: Pick<ChatStep, "label">): string => t(step.label);

/** What kind of change it is, as something to do ("Schedule a visit"). */
export const changeWords = (change: Pick<ChatChange, "label">): string => t(change.label);

/** The same change once it has been made ("Scheduled a visit"). */
export const doneWords = (change: Pick<ChatChange, "label" | "tool">): string => t(ASSISTANT_TOOL_LABELS[change.tool] ?? change.label);

/**
 * Whether the change came with words of its own. With none the server writes the change's name in
 * their place, and showing that under the same name only said it twice ("Save to memory" and then
 * “Save to memory”).
 */
export const hasOwnSummary = (change: Pick<ChatChange, "label" | "summary">): boolean => Boolean(change.summary) && change.summary !== change.label;

/** Its own words for the change; with none, the server wrote the change's name in their place, which reads in their language. */
export const summaryWords = (change: Pick<ChatChange, "label" | "summary">): string => (change.summary === change.label ? changeWords(change) : change.summary);

const word = (key: string) => t(key, { context: "tavo" });
const NAMES = new Set(CHANGE_CARD_WORDS.map(english));
const CAPTION = /^([A-Z][A-Za-z0-9 ]*?): ([\s\S]*)$/;
/** Where one named part of a value ends and the next begins ("Name: Mow · Price: 40", "City: Springfield, Region: IL"), with the separator kept. */
const PARTS = /( · |, )(?=[A-Z][A-Za-z0-9 ]*?: )/;

/** The name of a line on a change's card ("Starts on"). */
export const detailName = (key: string): string => (t.locale === "en" || !NAMES.has(key) ? key : word(key));

function onePart(value: string): string {
  if (value === "Yes" || value === "No" || value === "(none)") return word(value);
  const missing = /^Not found \(id ending (.*)\)$/.exec(value);
  if (missing) return t("Not found (id ending {end})", { end: missing[1]!, context: "tavo" });
  const cut = /^([\s\S]*)… \(and (\d+) more characters\)$/.exec(value);
  if (cut) return t("{shown}… (and {count} more characters)", { shown: cut[1]!, count: cut[2]!, context: "tavo" });
  const more = /^and (\d+) more$/.exec(value);
  if (more) return t("and {count} more", { count: more[1]!, context: "tavo" });
  return value;
}

/** Fields that are always the card's own named parts, so a line with only one is named too ("Every months: 3"). */
const ALWAYS_NAMED = new Set(["Repeat", "Lines", "Add lines", "Change lines", "Storm prices"]);

/** `named`: nobody typed this value whole; Crewtavo built it from named parts. */
function oneLine(line: string, named = false): string {
  const pieces = line.split(PARTS);
  const parts = pieces.filter((_, i) => i % 2 === 0);
  const captions = parts.map((part) => CAPTION.exec(part));
  // A line the card built from named parts: only when every part is named by a word the card uses, so a note somebody typed is left alone.
  if ((named || parts.length > 1) && captions.every((m) => m && NAMES.has(m[1]!))) return pieces.map((piece, i) => (i % 2 ? piece : `${word(captions[i / 2]![1]!)}: ${onePart(captions[i / 2]![2]!)}`)).join("");
  return onePart(line);
}

/** The value of a line on a change's card, in the person's language where Crewtavo wrote it: yes and no, a record not found, "and 3 more". */
export function detailValue(key: string, value: string): string {
  if (t.locale === "en") return value;
  if (key === "Goes to") {
    const clients = /^(\d+) clients?$/.exec(value);
    if (clients) return t.plural(Number(clients[1]), { one: "{count} client", other: "{count} clients" });
  }
  // Who a memory is for (services/assistantChat.ts memoryDetails).
  if (key === "Who reads it") {
    if (value === "Only you") return t("Only you", { context: "tavo" });
    if (value === "Everyone at the business") return t("Everyone at the business", { context: "tavo" });
  }
  if (key === "And") {
    const fields = /^(\d+) more fields$/.exec(value);
    if (fields) return t.plural(Number(fields[1]), { one: "{count} more field", other: "{count} more fields" }, { context: "tavo" });
  }
  if (key === "Weekday" || key === "From weekday") return t(value);
  return value.split("\n").map((line) => oneLine(line, ALWAYS_NAMED.has(key))).join("\n");
}

/** Fields whose value is one of a tool's own words ("one_off"), not something somebody typed. */
const CHOICES = /^(Kind|Type|Status|State|Job state|Billing mode|Pricing|Invoice schedule|Channel|Audience|Repeats|Priority)$/;

/** A choice of a tool's own that needs more than its bare words: what happens to a plan, why a visit couldn't be done, and whose snow is cleared first. */
const CHOICE_WORDS: Record<string, () => string> = {
  "Change: add to plan": () => t("Put on the plan", { context: "tavo" }),
  "Change: stop renewing": () => t("Stop renewing it", { context: "tavo" }),
  "Change: renew again": () => t("Renew it again", { context: "tavo" }),
  "Change: end today": () => t("End it today", { context: "tavo" }),
  "Not done because: no_access": () => t("Locked gate or no access"),
  "Not done because: animal": () => t("Dog or other animal"),
  "Not done because: nobody_there": () => t("Nobody there"),
  "Not done because: client_said_no": () => t("Client said not today"),
  "Not done because: weather": () => t("Bad weather"),
  "Not done because: equipment": () => t("Equipment problem"),
  "Not done because: other": () => t("Something else"),
  "Priority: first": () => t("First priority"),
  "Priority: normal": () => t("Normal priority"),
  "Priority: after_the_others": () => t("After the others"),
};

/** Fields whose lines Crewtavo writes itself, days included, and nobody typed. */
const WITH_DAYS = new Set(["Visit", "Plan", "Left alone", "Late for", "Expense", "Paid back", "Days", "Visits put back"]);

/** One value as a person would write it: a date as a day, a time by the business's clock, a tool's own word as words. */
function plainly(key: string, value: string): string {
  const day = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value);
  if (day) {
    const date = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
    // Only a day there is: "2026-02-31" would read as one in March, and the card must say what was asked.
    return date.getMonth() === Number(day[2]) - 1 && date.getDate() === Number(day[3]) ? formatDate(date, { weekday: "short", month: "short", day: "numeric", year: "numeric" }) : value;
  }
  const time = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (time) return clockText(Number(time[1]), Number(time[2]), { minutes: true });
  if (CHOICES.test(key) && /^[a-z]+(?:_[a-z]+)*$/.test(value)) return value.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  return value;
}

const DEPTH = /(?:^| · )Up to inches: (\d+(?:\.\d+)?)(?= · |$)/;
const PRICE = /(?:^| · )Price: (\d+(?:\.\d+)?)(?= · |$)/;
/** What a storm bills by its depth, as the rest of the card says it ("Up to 3 in: $125.00", "Anything deeper: $210.00"). */
function stormPrice(line: string): string {
  const price = PRICE.exec(line)?.[1];
  if (!price) return onePart(line);
  const upTo = DEPTH.exec(line)?.[1];
  return `${upTo ? t("Up to {depth}", { depth: t("{amount} in", { amount: upTo, context: "snow" }) }) : t("Anything deeper")}: ${formatMoneyCents(Number(price))}`;
}

/**
 * A line on a change's card as the Tavo beta shows it: its name and its value, with dates, times and
 * lengths of time as they read anywhere else in the app ("Tue, Dec 22, 2026", "10:00 AM", "15 min").
 */
export function detailLine(key: string, value: string): [name: string, value: string] {
  if (key === "Duration min" && /^\d+$/.test(value)) return [t("Duration", { context: "tavo" }), t("{count} min", { count: value })];
  // Later days of a job that takes several, which move along when one of them does (update_visit).
  if (key === "Shift series") return [t("Days after it", { context: "tavo" }), value === "No" ? t("Stay where they are", { context: "tavo" }) : t("Move along with it", { context: "tavo" })];
  if (key === "Storm prices") return [detailName(key), value.split("\n").map(stormPrice).join("\n")];
  const choice = CHOICE_WORDS[`${key}: ${value}`];
  if (choice) return [detailName(key), choice()];
  // Lines Crewtavo writes with a day in them: a visit named by its title and its day, a route's days.
  if (WITH_DAYS.has(key)) return [detailName(key), detailValue(key, value).replace(/(^|\n| · |: )(\d{4}-\d\d-\d\d)(?= · |\n|$)/g, (_, before: string, day: string) => before + plainly(key, day))];
  const plain = plainly(key, value);
  return [detailName(key), plain === value ? detailValue(key, value) : plain];
}
