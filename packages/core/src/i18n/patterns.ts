/**
 * Text that arrives already written in English, and is translated by its shape: notifications the
 * database and the server wrote (stored as finished English, read later by the bell, push, email
 * and texts), and the database's own error messages (`raise exception`). Each line of a table is
 * the English with {captures} and the translation with the same {captures}:
 *
 *   ["{title} now starts {when}", "{title} ahora empieza el {when}"]
 *
 * Reading the shape rather than changing every writer keeps old rows, and rows an older server
 * still writes during an update, readable in Spanish too. Text that matches no line stays English.
 *
 * What a capture's name says about it, and what it will match:
 *   when…, was…, date…, time…  a date or time as the database writes it in English ("Thu Oct 15,
 *                              9:00 AM", "Oct 15, 2026", "6:00 PM Thu"), and nothing else, rewritten
 *                              in Spanish. A sentence is split around the date's own shape, so a
 *                              title with " on " or ": " in it stays whole.
 *   count…, number…, days…,    digits (a count, a job's number)
 *   hours…
 *   word…                      a word from the table's own word list (a document's name, "hours"),
 *                              translated (no comma in it)
 *   solo…                      left as it is, with no comma in it: the end of a sentence that more can follow
 *                              (an assistant's several changes: "removed Bo Lee, changed Ana's pay rate")
 *   line…                      an offer's line ("Smith roof, Tue Nov 3 to Thu Nov 5, 24 squares,
 *                              $2,040"): its dates, squares and days in Spanish, the rest as it is
 *   sentence…                  a date or time as above, written out in a sentence even on a client's page
 *   ordinal…                   an English ordinal ("3rd", "11th") as a feminine Spanish one ("3.ª"), for "visit"
 *   clock…                     a US clock time with or without minutes ("7 AM", "7:30 PM"), in Spanish
 *   depth…                     inches written as snow writes them ("2.5 in"), in Spanish
 *   month…                     a month and year written out ("December 2026"), in Spanish
 *   span…                      a time a client picked online, as the booking page writes it ("Tue, Nov 3, 10:00 to 11:00 AM",
 *                              "Tue 3 Nov, 10:00 to 11:00"), in Spanish
 *   long…                      a date with its month written out ("December 14, 2026", or "December 14"), in Spanish
 *   nested…                    an error sentence inside this one, translated by the error table too
 *   generated…                 canonical generated text inside this one, translated as translateLine does
 *   where…                     a team chat channel's name as the database writes it ("#general", "Announcements"): the starter
 *                              announcement channel's name in Spanish, any other as it is
 *   anything else              left as it is (a visit's title, a person's name, an amount)
 *
 * Notifications are read by their kind (notifications.kind): each kind's writers have their own
 * shapes (NoticeGroup), and a notification of another kind is never held against them. What
 * somebody typed (a chat message, a client's reason, a title) only ever passes through a capture
 * as it is: it is never matched against sentences. A notification whose title or body isn't a
 * shape its kind writes stays in English whole, rather than half translated.
 */
import { starterWords } from "../starterWords";
import { languageChoice, oneOClock, translator, type Locale } from "./index";

export type PatternTable = ReadonlyArray<readonly [english: string, translation: string]>;

interface Compiled {
  re: RegExp;
  translation: string;
}

/**
 * The notifications one kind's writers make: the shapes of their titles and of each line of their
 * bodies. `from` names the database functions that write them (the test reads those functions'
 * own text, so a change of wording there fails it).
 */
export interface NoticeGroup {
  /** notifications.kind. */
  kind: string;
  from: readonly string[];
  titles: PatternTable;
  bodies: PatternTable;
  /**
   * The body is somebody's own words (a chat message): it's left exactly as written, unless it is
   * word for word one of `bodies` (what the database puts there when there are no words).
   */
  freeBody?: boolean;
}

interface CompiledGroup {
  kind: string;
  titles: Compiled[];
  bodies: Compiled[];
  freeBody: boolean;
}

/**
 * What a line of the activity feed says, by the verb the database wrote it under ("invoice.paid"):
 * the shapes of the summaries those verbs have. `from` names the database functions that write
 * them (the test reads their newest text, as it does for notifications).
 */
export interface ActivityGroup {
  verbs: readonly string[];
  from: readonly string[];
  shapes: PatternTable;
}

/**
 * What search results say where the database writes the words ("Invoice #12" for an invoice with no
 * title, "Quote #4 · Ana Ortiz" under a file, "Draft" under a guide), by the kind of result.
 * `pieces` says which parts of a subtitle ("a · b · c") may be one of the shapes: the first, the last, or only the whole.
 */
export interface SearchGroup {
  kind: string;
  from: readonly string[];
  titles?: PatternTable;
  subtitles?: PatternTable;
  pieces?: "first" | "last" | "whole";
}

interface CompiledSearch {
  titles: Compiled[];
  subtitles: Compiled[];
  pieces: "first" | "last" | "whole";
}

const tables: Partial<
  Record<Locale, { notices: CompiledGroup[]; errors: Compiled[]; lines: Compiled[]; activity: Map<string, Compiled[]>; search: Map<string, CompiledSearch>; words: Record<string, string> }>
> = {};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// A date or time as the database writes one, for finding it inside a sentence (DATE_SHAPES, below, reads its parts).
const A_DAY = `(?:${WEEKDAYS.join("|")})`;
const A_MONTH = `(?:${MONTHS.join("|")})`;
const A_TIME = "\\d{1,2}:\\d{2} ?(?:AM|PM)";
const A_ISO_DATE = "\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])";
// A business outside the US has them day first ("Thu 19 Dec", "19 Dec 2026": private.date_pattern), so both orders are read.
const A_DATE = `(?:${A_DAY},? ${A_MONTH} \\d{1,2}(?:(?:,| at) ${A_TIME})?|${A_DAY},? \\d{1,2} ${A_MONTH}(?:(?:,| at) ${A_TIME})?|${A_MONTH} \\d{1,2}(?:, \\d{4})?(?:(?:,| at) ${A_TIME})?|\\d{1,2} ${A_MONTH}(?: \\d{4})?(?:(?:,| at) ${A_TIME})?|${A_TIME}(?: ${A_DAY})?|${A_ISO_DATE})`;
const LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ES_LONG_MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const A_LONG_MONTH = `(?:${LONG_MONTHS.join("|")})`;
// bookingSpan (core slots.ts): "Tue, Nov 3, 10:00 to 11:00 AM" in the US, "Tue 3 Nov, 10:00 to 11:00" in the UK, "10:00 a.m." in Canada; the end is left out when there isn't one.
const A_SPAN_TIME = "\\d{1,2}:\\d{2}(?:\\s?(?:AM|PM|am|pm|a\\.m\\.|p\\.m\\.))?";
const A_SPAN = `${A_DAY},? (?:${A_MONTH} \\d{1,2}|\\d{1,2} ${A_MONTH}), ${A_SPAN_TIME}(?: to ${A_SPAN_TIME})?`;

/** What a capture will match, by its name (see the top of this file). */
function captureSource(name: string): string {
  if (/^sentence/.test(name)) return A_DATE;
  if (/^(when|was|date|time)/.test(name)) return A_DATE;
  if (/^span/.test(name)) return A_SPAN;
  if (/^month/.test(name)) return `${A_LONG_MONTH} \\d{4}`;
  if (/^long/.test(name)) return `(?:${A_LONG_MONTH} \\d{1,2}(?:, \\d{4})?|\\d{1,2} ${A_LONG_MONTH}(?: \\d{4})?)`;
  if (/^ordinal/.test(name)) return "\\d+(?:st|nd|rd|th)";
  if (/^clock/.test(name)) return "(?:\\d{1,2}(?::\\d{2})? ?(?:AM|PM|am|pm|a\\.m\\.|p\\.m\\.)|\\d{1,2}:\\d{2})";
  if (/^depth/.test(name)) return "\\d[\\d,.]* in";
  // A word from a list, or the last words of a sentence that others may follow after a comma: one value, without one.
  if (/^(word|solo)/.test(name)) return "[^,]+?";
  if (/^(count|number|days|hours)/.test(name)) return "\\d[\\d,.]*";
  if (/^generated/.test(name)) return ".+";
  return ".+?";
}

/**
 * "{title} now starts {when}" as a pattern anchored at both ends: {when} matches only a date as the
 * database writes one, so the sentence is split around the date and a title is whatever is left,
 * " on " and ": " and all; other captures take as little as they can.
 */
export function compilePattern(english: string): RegExp {
  const parts = english.split(/(\{\w+\})/);
  const source = parts.map((part) => (/^\{\w+\}$/.test(part) ? `(?<${part.slice(1, -1)}>${captureSource(part.slice(1, -1))})` : escape(part))).join("");
  return new RegExp(`^${source}$`, "s");
}

const compile = (table: PatternTable): Compiled[] => table.map(([english, translation]) => ({ re: compilePattern(english), translation }));

/** Adds a language's tables: the API at start-up, the web app with its catalog. */
export function addPatterns(
  locale: Locale,
  patterns: { notices?: readonly NoticeGroup[]; errors?: PatternTable; lines?: PatternTable; activity?: readonly ActivityGroup[]; search?: readonly SearchGroup[]; words?: Record<string, string> },
) {
  const now = tables[locale] ?? { notices: [], errors: [], lines: [], activity: new Map(), search: new Map(), words: {} };
  const activity = new Map(now.activity);
  for (const group of patterns.activity ?? []) for (const verb of group.verbs) activity.set(verb, [...(activity.get(verb) ?? []), ...compile(group.shapes)]);
  const search = new Map(now.search);
  for (const group of patterns.search ?? []) {
    const had = search.get(group.kind);
    search.set(group.kind, { titles: [...(had?.titles ?? []), ...compile(group.titles ?? [])], subtitles: [...(had?.subtitles ?? []), ...compile(group.subtitles ?? [])], pieces: group.pieces ?? had?.pieces ?? "whole" });
  }
  tables[locale] = {
    activity,
    search,
    notices: [...now.notices, ...(patterns.notices ?? []).map((g) => ({ kind: g.kind, titles: compile(g.titles), bodies: compile(g.bodies), freeBody: g.freeBody === true }))],
    errors: [...now.errors, ...compile(patterns.errors ?? [])],
    lines: [...now.lines, ...compile(patterns.lines ?? [])],
    words: { ...now.words, ...patterns.words },
  };
}
const ES_WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const ES_WEEKDAYS_LONG = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const ES_MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sept", "oct", "nov", "dic"];

const DY = `(?<dy>${WEEKDAYS.join("|")})`;
const MON = `(?<mon>${MONTHS.join("|")})`;
const TIME = "(?<h>\\d{1,2}):(?<mi>\\d{2}) ?(?<ampm>AM|PM)";

const DATE_SHAPES = [
  // "Thu Oct 15", "Thu, Oct 15", "Thu Oct 15, 9:00 AM", "Thu, Oct 15 at 9:00 AM"
  new RegExp(`^${DY},? ${MON} (?<d>\\d{1,2})(?:(?:,| at) ${TIME})?$`),
  // "Oct 15", "Oct 15, 2026", "Oct 15, 9:00 AM"
  new RegExp(`^${MON} (?<d>\\d{1,2})(?:, (?<y>\\d{4}))?(?:(?:,| at) ${TIME})?$`),
  // "9:00 AM", "6:00 PM Thu"
  new RegExp(`^${TIME}(?: ${DY})?$`),
  // Day first, for a business outside the US: "Thu 19 Dec", "19 Dec", "19 Dec 2026", "19 Dec, 9:00 AM"
  new RegExp(`^${DY},? (?<d>\\d{1,2}) ${MON}(?:(?:,| at) ${TIME})?$`),
  new RegExp(`^(?<d>\\d{1,2}) ${MON}(?: (?<y>\\d{4}))?(?:(?:,| at) ${TIME})?$`),
];

/**
 * A date or time the database wrote in English, in Spanish: "Thu Oct 15, 9:00 AM" → "jue, 15 de
 * oct, 9:00 a.m.", "Oct 15, 2026" → "15 de oct de 2026", or as a label on a client's page (`label`,
 * as es-US Intl writes one) "15 oct 2026".
 */
export function spanishDate(text: string, label = false): string | null {
  const iso = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(text.trim());
  if (iso) {
    const day = String(Number(iso[3]));
    const month = ES_MONTHS[Number(iso[2]) - 1];
    return label ? `${day} ${month} ${iso[1]}` : `${day} de ${month} de ${iso[1]}`;
  }
  for (const shape of DATE_SHAPES) {
    const g = text.trim().match(shape)?.groups;
    if (!g) continue;
    const time = g.h ? `${g.h}:${g.mi} ${g.ampm === "AM" ? "a.m." : "p.m."}` : null;
    const weekday = g.dy ? WEEKDAYS.indexOf(g.dy) : -1;
    if (!g.mon) return weekday >= 0 ? `${time} del ${ES_WEEKDAYS_LONG[weekday]}` : time;
    const mon = ES_MONTHS[MONTHS.indexOf(g.mon)];
    // A label on a client's quote or invoice ("Visita del 14 dic 2026") as the browser writes a date
    // on their page, so the page reads one way throughout; in a sentence, "el 14 de dic de 2026".
    const day = weekday < 0 && label ? `${Number(g.d)} ${mon}${g.y ? ` ${g.y}` : ""}` : `${Number(g.d)} de ${mon}${g.y ? ` de ${g.y}` : ""}`;
    return [weekday >= 0 ? `${ES_WEEKDAYS[weekday]}, ${day}` : day, time].filter(Boolean).join(", ");
  }
  return null;
}

/**
 * A time a client picked online (bookingSpan): "Tue, Nov 3, 10:00 to 11:00 AM" → "mar, 3 de nov, 10:00 a 11:00 a.m.". The start has no
 * AM or PM of its own when the end's is shared ("1:00 to 2:00 PM"), and then is left as it is; a 24-hour time is read as a 12-hour one.
 */
function spanishSpan(text: string): string | null {
  const time = "\\d{1,2}:\\d{2}(?:\\s?(?:AM|PM|am|pm|a\\.m\\.|p\\.m\\.))?";
  const g = new RegExp(`^(?<dy>${WEEKDAYS.join("|")}),? (?:(?<mon>${MONTHS.join("|")}) (?<d>\\d{1,2})|(?<d2>\\d{1,2}) (?<mon2>${MONTHS.join("|")})), (?<t1>${time})(?: to (?<t2>${time}))?$`).exec(text.trim())?.groups;
  if (!g) return null;
  const clean = (value: string | undefined) => value?.replace(/\s+/g, " ").trim();
  const [start, end] = [clean(g.t1)!, clean(g.t2)];
  const meridiem = /[ap]\.?m\.?$/i;
  // "10:00 to 11:00": neither says AM or PM, so both are 24-hour times; "1:00 to 2:00 PM": the start shares the end's.
  const both24 = !meridiem.test(start) && !(end && meridiem.test(end));
  const said = (value: string, shared: boolean) => (shared ? value : spanishClock(value));
  const when = said(start, !meridiem.test(start) && !both24);
  const day = g.dy ? ES_WEEKDAYS[WEEKDAYS.indexOf(g.dy)] : "";
  const mon = ES_MONTHS[MONTHS.indexOf((g.mon ?? g.mon2)!)];
  return `${day}, ${Number(g.d ?? g.d2)} de ${mon}, ${end ? `${when} a ${said(end, false)}` : when}`;
}

/** "December 2026" → "diciembre de 2026", "December 14, 2026" → "14 de diciembre de 2026", "December 14" → "14 de diciembre"; day first ("14 December 2026") reads the same. */
function spanishLongDate(text: string): string | null {
  const first = new RegExp(`^(?<d>\\d{1,2}) (?<mon>${A_LONG_MONTH})(?: (?<y>\\d{4}))?$`);
  const g = (text.trim().match(first) ?? text.trim().match(new RegExp(`^(?<mon>${A_LONG_MONTH})(?: (?<d>\\d{1,2})(?:,)?)?(?: (?<y>\\d{4}))?$`)))?.groups;
  if (!g || (!g.d && !g.y)) return null;
  const month = ES_LONG_MONTHS[LONG_MONTHS.indexOf(g.mon!)];
  const day = g.d ? `${Number(g.d)} de ` : "";
  return `${day}${month}${g.y ? ` de ${g.y}` : ""}`;
}

/** "Smith roof, Tue Nov 3 to Thu Nov 5, 24 squares, $2,040" with its dates, squares and days in Spanish. */
export function spanishLine(text: string): string {
  const day = new RegExp(`${DY} ${MON} (?<d>\\d{1,2})`, "g");
  // Day first, as a business outside the US has it ("Tue 3 Nov to Thu 5 Nov").
  const dayFirst = new RegExp(`${DY} (?<d>\\d{1,2}) ${MON}\\b`, "g");
  const said = (...m: unknown[]) => {
    const g = m.at(-1) as Record<string, string>;
    return `${ES_WEEKDAYS[WEEKDAYS.indexOf(g.dy!)]} ${Number(g.d)} de ${ES_MONTHS[MONTHS.indexOf(g.mon!)]}`;
  };
  return text
    .replace(day, said)
    .replace(dayFirst, said)
    .replace(/(de \w+) to (\p{L}{3} )/gu, "$1 a $2")
    .replace(/\b(\d[\d,.]*) squares?\b/g, (_, n: string) => `${n} ${n === "1" ? "cuadrado" : "cuadrados"}`)
    .replace(/\b(\d[\d,.]*) days?\b/g, (_, n: string) => `${n} ${n === "1" ? "día" : "días"}`);
}

/**
 * The longest text tried against the shapes. A shape with several captures can take seconds to give
 * up on a long text that is none of them (each capture tries every split), so a longer text is left
 * as it came. What the shapes are for stays far below it: the longest, with a long name, a list of
 * names or an address in each capture, is under 900 characters. At this length, the slowest text
 * built from a shape's own words took under 20 ms to go through its whole table; at 4,000
 * characters one shape alone took over a second.
 */
const MAX_SHAPED = 1500;

function apply(locale: Locale, text: string, compiled: Compiled[], label = false): string | null {
  if (text.length > MAX_SHAPED) return null;
  const words = tables[locale]?.words ?? {};
  for (const { re, translation } of compiled) {
    const found = text.match(re);
    if (!found) continue;
    // A line with no {captures} has no groups at all.
    const groups = found.groups ?? {};
    // "9:00 a.m." ending a sentence takes no second period, and one o'clock is "la 1:15", not "las 1:15".
    return oneOClock(fillCaptures(translation, groups, locale, words, label).replace(/([ap]\.m\.)\./g, "$1"));
  }
  return null;
}

/** A canonical clock time in Spanish: "7 AM" or "7:30 pm" as "7 a.m." or "7:30 p.m.", and a 24-hour one ("19:30") the same way. */
function spanishClock(value: string): string {
  const meridiem = value.replace(/ ?AM$/, " a.m.").replace(/ ?PM$/, " p.m.").replace(/ ?am$/, " a.m.").replace(/ ?pm$/, " p.m.");
  if (meridiem !== value) return meridiem;
  const plain = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!plain) return value;
  const hour = Number(plain[1]);
  if (hour > 23 || Number(plain[2]) > 59) return value;
  return `${hour % 12 || 12}:${plain[2]} ${hour < 12 ? "a.m." : "p.m."}`;
}

/** The translation with each {capture} in, rewritten as its name says (see the top of this file). */
function fillCaptures(translation: string, groups: Record<string, string>, locale: Locale, words: Record<string, string>, label = false): string {
  return translation.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = groups[name];
    if (value === undefined) return whole;
    if (/^sentence/.test(name)) return (locale === "es" && spanishDate(value)) || value;
    if (/^(when|was|date|time)/.test(name)) return (locale === "es" && spanishDate(value, label)) || value;
    if (/^span/.test(name)) return (locale === "es" && spanishSpan(value)) || value;
    if (/^word/.test(name)) return words[value] ?? value;
    // A team chat channel ("#general", or an announcement channel's own name): the starter announcement channel in Spanish, any other name as it is.
    if (/^where/.test(name)) return locale === "es" ? starterWords(value, translator(locale)) : value;
    if (/^line/.test(name)) return locale === "es" ? spanishLine(value) : value;
    if (/^nested/.test(name)) return translateError(locale, value);
    if (/^generated/.test(name)) return translateLine(locale, value);
    if (/^(month|long)/.test(name)) return (locale === "es" && spanishLongDate(value)) || value;
    if (/^ordinal/.test(name)) return locale === "es" ? `${parseInt(value, 10)}.ª` : value;
    if (/^clock/.test(name) && locale === "es") return spanishClock(value);
    if (/^depth/.test(name) && locale === "es") return value.replace(/ in$/, " pulg");
    return value;
  });
}

/**
 * A notification in a person's language, read by its kind: its title, and its body line by line
 * (a batch of schedule changes is one line per change). All of it or none: when its kind has no
 * shapes, or the title or any line of the body isn't one its kind writes, it stays as written, in
 * English, rather than half in each. Somebody's own words (a chat message) are never read at all.
 */
export function translateNotice<N extends { kind?: string | null; title: string; body?: string | null }>(locale: Locale | string | null | undefined, notice: N): N {
  if (locale !== "es" || !tables.es || !notice.kind) return notice;
  for (const group of tables.es.notices) {
    if (group.kind !== notice.kind) continue;
    const title = apply("es", notice.title, group.titles);
    if (title == null) continue;
    if (notice.body == null) return { ...notice, title };
    if (group.freeBody) {
      // Their own words stay as they wrote them; only the database's stand-in for none is translated, whole.
      return { ...notice, title, body: apply("es", notice.body, group.bodies) ?? notice.body };
    }
    const lines = notice.body.split("\n").map((line) => apply("es", line, group.bodies));
    if (lines.some((line) => line == null)) continue;
    return { ...notice, title, body: lines.join("\n") };
  }
  return notice;
}

/**
 * A line of the activity feed ("Invoice #12 paid by Ana Ortiz ($300.00)") in a person's language, read
 * by its verb; as the database wrote it when no shape of that verb fits, or in English.
 */
export function activityText(locale: Locale | string | null | undefined, row: { verb: string; summary: string }): string {
  if (locale !== "es" || !tables.es || !row.summary) return row.summary;
  return apply("es", row.summary, tables.es.activity.get(row.verb) ?? []) ?? row.summary;
}

/**
 * A search result (global_search) with the words the database wrote in English put into Spanish: its
 * title (an invoice without one is "Invoice #12") and the parts of its subtitle ("Quote #4", "Draft").
 * Whatever somebody typed (a client's name, a job's title) matches no shape and stays as it is.
 */
export function translateSearch<R extends { kind: string; title: string; subtitle?: string | null }>(locale: Locale | string | null | undefined, row: R): R {
  const group = locale === "es" ? tables.es?.search.get(row.kind) : undefined;
  if (!group) return row;
  const title = apply("es", row.title, group.titles) ?? row.title;
  let subtitle = row.subtitle;
  if (subtitle) {
    if (group.pieces === "whole") subtitle = apply("es", subtitle, group.subtitles) ?? subtitle;
    else {
      const pieces = subtitle.split(" · ");
      const at = group.pieces === "first" ? 0 : pieces.length - 1;
      pieces[at] = apply("es", pieces[at]!, group.subtitles) ?? pieces[at]!;
      subtitle = pieces.join(" · ");
    }
  }
  return title === row.title && subtitle === row.subtitle ? row : { ...row, title, subtitle };
}

/**
 * An error message (the database's, or the server's) in a person's language, or as it came. For a
 * client (the Client Hub, a booking form, a link opened without signing in) a line's "client::"
 * version, written with usted, is used when it has one.
 */
export function translateError(locale: Locale | string | null | undefined, message: string, client = false): string {
  if (locale !== "es" || !tables.es || !message) return message;
  if (client) {
    const theirs = translator("es")(message, { context: "client" });
    if (theirs !== message) return theirs;
  }
  const exact = translator("es")(message);
  if (exact !== message) return exact;
  return apply("es", message, tables.es.errors) ?? message;
}

/** One standard calculator item or choice, when es/lines.ts knows it; anything custom as typed. */
const scopeWords = (text: string) => apply("es", text, tables.es?.lines ?? [], true) ?? text;

/** The material unit in a paving scope, in Spanish's singular or plural. */
function scopeUnit(quantity: string, unit: string | undefined): string {
  if (!unit) return "";
  const one = quantity === "1";
  if (unit === "ton" || unit === "tons") return ` ${one ? "tonelada" : "toneladas"}`;
  if (unit === "gal") return ` ${one ? "galón" : "galones"}`;
  if (unit === "ft") return ` ${one ? "pie" : "pies"}`;
  return ` ${unit}`;
}

/**
 * One item in a paving calculator's scope. Amount lines are "Name, 2\" deep: 147 tons"; whole-area
 * ones are "Name" or "Name (choice)". Names and choices are translated only when they are the
 * calculator's standard generated words; custom ones pass through.
 */
function pavingScopePart(part: string): string {
  const amount = /^(?<name>.+?)(?:, (?<depth>\d[\d,.]*)" deep)?: (?<quantity>\d[\d,.]*)(?: (?<unit>tons?|gal|ft))?$/.exec(part)?.groups;
  if (amount) {
    const name = scopeWords(amount.name!);
    const quantity = `${amount.quantity}${scopeUnit(amount.quantity!, amount.unit)}`;
    return amount.depth ? `${name}, ${amount.depth} pulg de espesor: ${quantity}` : `${name}: ${quantity}`;
  }
  const exact = apply("es", part, tables.es?.lines ?? [], true);
  if (exact) return exact;
  const choice = /^(?<name>.+) \((?<choice>[^()]+)\)$/.exec(part)?.groups;
  if (!choice) return part;
  const name = apply("es", choice.name!, tables.es?.lines ?? [], true);
  const label = apply("es", choice.choice!, tables.es?.lines ?? [], true);
  return name || label ? `${name ?? choice.name} (${label ?? choice.choice})` : part;
}

/**
 * A paving calculator's client-facing scope description, kept in canonical English on the quote:
 * "12,000 sq ft (1,333 sq yd). Top coat asphalt, 2\" deep: 147 tons. …". Only its fixed units and
 * structure translate; custom item and choice names stay as the business typed them. Pieces that
 * don't parse are left exactly as they are, and the same ". " separators go back, so even a custom
 * name with a period can't lose or gain words.
 */
function translatePavingScope(text: string): string | null {
  if (!text.endsWith(".")) return null;
  const parts = text.slice(0, -1).split(". ");
  const area = /^(?<sqft>\d[\d,.]*) sq ft \((?<sqyd>\d[\d,.]*) sq yd\)$/.exec(parts[0]!)?.groups;
  if (!area) return null;
  return [`${area.sqft} pies² (${area.sqyd} yardas²)`, ...parts.slice(1).map(pavingScopePart)].join(". ") + ".";
}

/**
 * What the database wrote on a client's quote or invoice (an invoice's title, a line's name or
 * description: es/lines.ts) in the client's language, or as it came: English whatever `locale`
 * says while nobody may choose a language. A line that matches no shape (the business typed it, or
 * changed it) is never touched.
 */
export function translateLine<T extends string | null | undefined>(locale: Locale | string | null | undefined, text: T): T {
  if (locale !== "es" || !languageChoice() || !tables.es || !text) return text;
  const exact = apply("es", text, tables.es.lines, true);
  if (exact) return exact as T;
  const scope = translatePavingScope(text);
  if (scope) return scope as T;
  const layers = /^(.+) \((\d+) layers\)$/.exec(text);
  if (!layers) return text;
  const count = Number(layers[2]);
  const suffix = translator("es").plural(count, { one: "{count} layer", other: "{count} layers" }, { count });
  return `${layers[1]} (${suffix})` as T;
}

/**
 * Generated canonical text that can span newline-separated lines, such as a visit's instructions:
 * each line is translated only when its whole shape is known, and anything typed or unrecognized is
 * left exactly as it is. Not for edit inputs or values written back.
 */
export function translateLines<T extends string | null | undefined>(locale: Locale | string | null | undefined, text: T): T {
  if (typeof text !== "string") return text;
  return text.split("\n").map((line) => translateLine(locale, line)).join("\n") as T;
}

/** For tests: whether the errors table has a line for this text. */
export const patternMatches = (locale: Locale, kind: "errors", text: string) => (tables[locale]?.[kind] ?? []).some(({ re }) => re.test(text));
