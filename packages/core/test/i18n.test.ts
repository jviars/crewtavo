/**
 * The translation layer (src/i18n): plurals, contexts, placeholders, falling back to English,
 * es-US formatting, notifications and errors read by their shape, and the catalog check: every
 * t()/msg()/<T> text in the code has its Spanish line, and every Spanish line is still used.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { catalogProblems, sqlFunction } from "../../../scripts/i18n.mjs";
import { addCatalog, english, getLocale, intlLocaleOf, LOCALES, msg, setLanguageChoice, setLocale, t, translator } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";
import { ERRORS } from "../src/i18n/es/errors";
import { ASSISTANT_TEAM_BODIES } from "../src/i18n/es/activity";
import { NOTICES } from "../src/i18n/es/notices";
import { compilePattern, spanishDate, translateError, translateNotice } from "../src/i18n/patterns";
import { profitAlertText } from "../src/reports";

addCatalog("es", {
  "Test: Clock in": "Test: Marcar entrada",
  "Test: Hello {name}": "Test: Hola {name}",
  "Test: {count} visits": { one: "Test: {count} visita", other: "Test: {count} visitas", many: "Test: {count} de visitas" },
  "verb::Test: Open": "Test: Abrir",
  "state::Test: Open": "Test: Abierta",
});

// These check the Spanish itself, so with people able to choose it.
beforeAll(() => setLanguageChoice(true));
afterAll(() => setLanguageChoice(false));

describe("with no choice of language", () => {
  it("answers everyone in English, whatever their profile holds", () => {
    installSpanish();
    setLanguageChoice(false);
    try {
      expect(translator("es")("Today")).toBe("Today");
      expect(translator("es").locale).toBe("en");
    } finally {
      setLanguageChoice(true);
    }
  });
});

describe("t", () => {
  it("is English as it's written until a language is chosen", () => {
    expect(getLocale()).toBe("en");
    expect(t("Test: Clock in")).toBe("Test: Clock in");
    expect(t("Test: Hello {name}", { name: "Ana" })).toBe("Test: Hello Ana");
    expect(t("Not in any catalog")).toBe("Not in any catalog");
  });

  it("speaks the language set for the app", () => {
    setLocale("es");
    try {
      expect(t("Test: Clock in")).toBe("Test: Marcar entrada");
      expect(t("Test: Hello {name}", { name: "Ana" })).toBe("Test: Hola Ana");
      expect(t.locale).toBe("es");
    } finally {
      setLocale("en");
    }
  });

  it("falls back to the English for a line with no translation", () => {
    const es = translator("es");
    expect(es("Not in any catalog")).toBe("Not in any catalog");
    expect(es("Still English, {who}", { who: "Luis" })).toBe("Still English, Luis");
  });

  it("fills placeholders, numbers too, and leaves one with no value as it is", () => {
    const en = translator("en");
    expect(en("{a} of {b}", { a: 3, b: 10 })).toBe("3 of 10");
    expect(en("Hi {name}", {})).toBe("Hi {name}");
    expect(en("Hi {name}", { name: null })).toBe("Hi ");
  });

  it("tells the same English apart by its context", () => {
    const es = translator("es");
    expect(es("Test: Open", { context: "verb" })).toBe("Test: Abrir");
    expect(es("Test: Open", { context: "state" })).toBe("Test: Abierta");
    // msg() keeps the context with the text, for a constant translated where it's shown.
    const label = msg("Test: Open", "state");
    expect(es(label)).toBe("Test: Abierta");
    expect(translator("en")(label)).toBe("Test: Open");
    expect(english(label)).toBe("Test: Open");
    expect(msg("Schedule")).toBe("Schedule");
  });

  it("says one o'clock as Spanish does: \"a la 1:15\", and \"a las\" for every other hour", () => {
    addCatalog("es", { "Test: Starts at {time}": "Test: Empieza a las {time}", "Test: Since {time}, {count} visits": { one: "Test: Desde las {time}, {count} visita", other: "Test: Desde las {time}, {count} visitas" } });
    const es = translator("es");
    expect(es("Test: Starts at {time}", { time: "1:15 p.m." })).toBe("Test: Empieza a la 1:15 p.m.");
    expect(es("Test: Starts at {time}", { time: "1:00 a.m." })).toBe("Test: Empieza a la 1:00 a.m.");
    for (const time of ["2:15 p.m.", "10:15 a.m.", "11:00 a.m.", "12:30 p.m."]) expect(es("Test: Starts at {time}", { time })).toBe(`Test: Empieza a las ${time}`);
    expect(es.plural(2, { one: "Test: Since {time}, {count} visit", other: "Test: Since {time}, {count} visits" }, { time: "1:05 p.m." })).toBe("Test: Desde la 1:05 p.m., 2 visitas");
    expect(translator("en")("Test: Starts at {time}", { time: "1:15 PM" })).toBe("Test: Starts at 1:15 PM");
  });

  it("takes a translator per person, whatever the app's language", () => {
    expect(translator("es")("Test: Clock in")).toBe("Test: Marcar entrada");
    expect(translator(null)("Test: Clock in")).toBe("Test: Clock in");
    expect(translator("fr")("Test: Clock in")).toBe("Test: Clock in");
    expect(translator("es").locale).toBe("es");
  });
});

describe("t.plural", () => {
  const forms = { one: "Test: {count} visit", other: "Test: {count} visits" };

  it("picks English's one and other", () => {
    const en = translator("en");
    expect(en.plural(1, forms)).toBe("Test: 1 visit");
    expect(en.plural(0, forms)).toBe("Test: 0 visits");
    expect(en.plural(2, forms)).toBe("Test: 2 visits");
  });

  it("picks Spanish's forms, with many for millions and other when many is missing", () => {
    const es = translator("es");
    expect(es.plural(1, forms)).toBe("Test: 1 visita");
    expect(es.plural(0, forms)).toBe("Test: 0 visitas");
    expect(es.plural(5, forms)).toBe("Test: 5 visitas");
    expect(es.plural(1_000_000, forms)).toBe("Test: 1000000 de visitas");
    addCatalog("es", { "Test: {count} hours": { one: "Test: {count} hora", other: "Test: {count} horas" } });
    expect(es.plural(1_000_000, { one: "Test: {count} hour", other: "Test: {count} hours" })).toBe("Test: 1000000 horas");
  });

  it("falls back to English when there's no Spanish, and takes other placeholders", () => {
    const es = translator("es");
    expect(es.plural(3, { one: "{count} photo of {who}", other: "{count} photos of {who}" }, { who: "Ana" })).toBe("3 photos of Ana");
  });
});

describe("formatting", () => {
  it("is es-US for Spanish: US numbers and money, Spanish words", () => {
    expect(LOCALES).toEqual(["en", "es"]);
    expect(intlLocaleOf("en")).toBe("en-US");
    expect(intlLocaleOf("es")).toBe("es-US");
    const money = (tag: string) => new Intl.NumberFormat(tag, { style: "currency", currency: "USD" }).format(1234.5);
    expect(money(intlLocaleOf("en"))).toBe("$1,234.50");
    expect(money(intlLocaleOf("es"))).toBe("$1,234.50");
    const day = new Date("2026-10-15T12:00:00Z");
    expect(day.toLocaleDateString(intlLocaleOf("en"), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })).toBe("Thu, Oct 15");
    expect(day.toLocaleDateString(intlLocaleOf("es"), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })).toBe("jue, 15 de oct");
    expect(day.toLocaleTimeString(intlLocaleOf("es"), { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).replace(/\s/g, " ")).toBe("12:00 p.m.");
  });
});

describe("text written in English, read by its shape", () => {
  installSpanish();

  it("turns the database's English dates into Spanish ones", () => {
    expect(spanishDate("Thu Oct 15, 9:00 AM")).toBe("jue, 15 de oct, 9:00 a.m.");
    expect(spanishDate("Thu Oct 15")).toBe("jue, 15 de oct");
    expect(spanishDate("Mon, Sep 7 at 12:30 PM")).toBe("lun, 7 de sept, 12:30 p.m.");
    expect(spanishDate("Oct 15, 2026")).toBe("15 de oct de 2026");
    expect(spanishDate("2026-10-15")).toBe("15 de oct de 2026");
    expect(spanishDate("2026-10-15", true)).toBe("15 oct 2026");
    expect(spanishDate("Oct 5")).toBe("5 de oct");
    expect(spanishDate("6:00 PM Thu")).toBe("6:00 p.m. del jueves");
    expect(spanishDate("7:05 AM")).toBe("7:05 a.m.");
    expect(spanishDate("Mow the lawn")).toBeNull();
  });

  it("reads a pattern's captures anchored at both ends, a date only where a date is", () => {
    const re = compilePattern("{title} moved to {when} (was {was})");
    expect("Mow moved to Thu Oct 15 (was Wed Oct 14)".match(re)?.groups).toEqual({ title: "Mow", when: "Thu Oct 15", was: "Wed Oct 14" });
    expect(re.test("Mow moved to Thu Oct 15")).toBe(false);
    // Not a date: not this sentence.
    expect(re.test("Mow moved to the back yard (was the front)")).toBe(false);
  });

  it("splits a sentence around the date's own shape, so a title with \" on \" or \": \" in it stays whole", () => {
    expect("Work on deck on Thu Oct 15, 9:00 AM was cancelled".match(compilePattern("{title} on {when} was cancelled"))?.groups).toEqual({ title: "Work on deck", when: "Thu Oct 15, 9:00 AM" });
    expect("Lights on on on Thu Oct 15 was cancelled".match(compilePattern("{title} on {when} was cancelled"))?.groups).toEqual({ title: "Lights on on", when: "Thu Oct 15" });
    expect("You're on Deck: stage 2: Thu Oct 15, 9:00 AM".match(compilePattern("You're on {title}: {when}"))?.groups).toEqual({ title: "Deck: stage 2", when: "Thu Oct 15, 9:00 AM" });
    expect("Fence (was Gate) moved to Mon Nov 16 (was Fri Nov 13)".match(compilePattern("{title} moved to {when} (was {was})"))?.groups).toEqual({ title: "Fence (was Gate)", when: "Mon Nov 16", was: "Fri Nov 13" });
    expect(compilePattern("{count} changes to your schedule").test("Big changes to your schedule")).toBe(false);
  });

  it("reaches every error line: none is hidden by an earlier one that its words also fit", () => {
    // Each line's English filled in, as the server would write it; the first line that fits it wins.
    const sample = (english: string) => english.replace(/\{(\w+)\}/g, (_, name: string) => (/^(when|was|date|time)/.test(name) ? "Thu Oct 15" : /^long/.test(name) ? "December 14" : /^month/.test(name) ? "October 2026" : /^clock/.test(name) ? "7:00 AM" : /^(count|number|days|hours)/.test(name) ? "3" : "Sample words"));
    const patterns = ERRORS.map(([english]) => compilePattern(english));
    const hidden = ERRORS.flatMap(([english], i) => {
      const earlier = patterns.findIndex((re) => re.test(sample(english)));
      return earlier < i ? [`"${english}" is caught by "${ERRORS[earlier]![0]}"`] : [];
    });
    expect(hidden).toEqual([]);
    expect(translateError("es", "That code needs an order of at least $1,250.00. Remove the code, or change your choices.")).toBe("Ese código requiere un total de al menos $1,250.00. Quite el código o cambie sus opciones.");
  });

  it("leaves English readers' notices and errors as they are", () => {
    const notice = { kind: "time", title: "Your clock is still running", body: "Started at 7:00 AM, 11 hours ago. Stop it if the day is done." };
    expect(translateNotice("en", notice)).toBe(notice);
    expect(translateNotice(null, notice)).toBe(notice);
    expect(translateError("en", "Something went wrong.")).toBe("Something went wrong.");
  });

  it("leaves what it doesn't know in English", () => {
    expect(translateNotice("es", { kind: "schedule", title: "Something no table knows", body: null })).toEqual({ kind: "schedule", title: "Something no table knows", body: null });
    expect(translateError("es", "A message no table knows")).toBe("A message no table knows");
  });

  it("reads a long sentence by its shape, and leaves one too long to be any of them as it came", () => {
    // Thirty people with long names: longer than anything the shapes are written for, and still read.
    const names = Array.from({ length: 30 }, (_, i) => `Alexandra Montgomery-Fitzgerald ${i}`).join(", ");
    expect(names.length).toBeGreaterThan(1000);
    expect(translateError("es", `Add an email address for ${names} first.`)).toBe(`Agrega primero un correo para ${names}.`);
    // Past the limit no shape is tried, since one with several captures can take seconds to give up
    // on a long text: even a sentence of a known shape comes back as it came.
    const more = `${names}, ${names}`;
    expect(translateError("es", `Add an email address for ${more} first.`)).toBe(`Add an email address for ${more} first.`);
  });
});

// ---------------------------------------------------------------------------------------------
// The database's own words: what its functions write today, read out of supabase/migrations
// ---------------------------------------------------------------------------------------------

/** A function's text as it's defined last (the newest migration that creates or replaces it), quotes as they're read. */
const sqlOf = sqlFunction;

/** Sentences the database puts together from parts: the parts to find in its text. */
const ASSEMBLED: Record<string, string[]> = {
  "{plan} is overdue on {machine}": ["%s is %s on %s", "'overdue'"],
  "{plan} is coming due on {machine}": ["%s is %s on %s", "'coming due'"],
  "Due {date} or at {reading} {wordMeter} (now {now})": ["'Due '", "' or '", "at %s %s", " (now %s)"],
  "Due {date} or at {reading} {wordMeter}": ["'Due '", "' or '", "at %s %s"],
  "Due at {reading} {wordMeter} (now {now})": ["'Due '", "at %s %s", " (now %s)"],
  "Due at {reading} {wordMeter}": ["'Due '", "at %s %s"],
  "{client} asked to cancel {generated}": ["%s asked to %s %s", "'cancel'"],
  "{client} asked to move {generated}": ["%s asked to %s %s", "'move'"],
  // Chunk 2d: a sub's paperwork told to the office (the kind of paperwork is a word from private.sub_document_words), and a decline's reason in quotes
  "{name} sent a W-9": ["%s sent %s %s", "'a'"],
  "{name} sent a license": ["%s sent %s %s", "'a'"],
  "{name} sent a document": ["%s sent %s %s", "'a'", "'document'"],
  "{name} sent their {wordDoc}": ["%s sent %s %s", "'their'"],
  "“{reason}” The price they agreed ({price}) stands.": ["'“' || p.decline_reason || '”'", "The price they agreed (%s) stands."],
  "“{reason}” You can offer it to another sub from the job.": ["'“' || p.decline_reason || '”'", "You can offer it to another sub from the job."],
  "{amount} is over the {amount2} limit for their bank account, so it wasn't taken from it. It couldn't be sent to them (The server stopped while it was sending it, so check whether it went), so send it from the invoice.": ["couldn't be sent to them (%s)", "The server stopped while it was sending it, so check whether it went"],
  "It's on autopay, so it wasn't marked complete for you. Pressing Mark work complete on the job charges {wordMethod} ending {last4}.": ["Pressing Mark work complete on the job charges %s.", "' ending '"],
  // Names the database makes up when a name is missing, and a channel with no name
  "A crew member's clock is still running": ["'A crew member'", "%s's clock is still running"],
  "A crew member couldn't do {generated} ({client})": ["'A crew member'", "%s couldn't do %s"],
  "A crew member couldn't do {generated}": ["'A crew member'", "%s couldn't do %s"],
  "Your scheduled message to Team chat wasn't sent": ["'Team chat'", "Your scheduled message to ", " wasn't sent"],
  "You can't post in Team chat any more.": ["'Team chat'", "You can't post in ", " any more."],
  "The client hasn't paid the {amount} deposit on quote #{number}": ["'The client'", "hasn't paid the", "deposit on quote #"],
  "The client owes a {amount} deposit on quote #{number}": ["'The client'", "owes a", "deposit on quote #"],
  "Someone can't go out for snow on {when}": ["'Someone'", "can't go out for snow on"],
  // A Google review: the reviewer's name (or "Someone"), what they did and the stars
  "Someone changed their review to 1 star": ["'Someone'", "' changed their review to '", "' star'"],
  "Someone changed their review to {count} stars": ["'Someone'", "' changed their review to '", "' stars'"],
  "Someone left a 1-star review": ["'Someone'", "' left a '", "'-star review'"],
  "{name} left a 1-star review": ["' left a '", "'-star review'"],
  "Someone left a {count}-star review": ["'Someone'", "' left a '", "'-star review'"],
  "Someone left a review": ["'Someone'", "' left a review'"],
  "{name} changed their review to 1 star": ["' changed their review to '", "' star'"],
  // An automatic post: the day private.auto_post_when words, and the networks private.network_words lists
  "A 5-star review posts today at {clock}": ["'A 5-star review posts '", "'today'", "' at '"],
  "A 5-star review posts tomorrow at {clock}": ["'A 5-star review posts '", "'tomorrow'", "' at '"],
  "It goes to Facebook, Instagram and Google. Change or cancel it before then.": ["'It goes to '", "' and '", "'. Change or cancel it before then.'"],
  "A post may have gone to Facebook, Instagram and Google. Check them.": ["'A post may have gone to '", "' and '", "'Check them.'"],
  "A post didn't go to Facebook, Instagram and Google": ["'A post didn't go to '", "' and '"],
  // A showcase that came down by itself, and the reason its trigger gives
  "It came down by itself because the client asked that photos of their property not be posted. Its link now says it isn't available.": ["'It came down by itself because '", "'the client asked that photos of their property not be posted'", "'. Its link now says it isn't available.'"],
  "It came down by itself because one of its photos is no longer marked OK to share. Its link now says it isn't available.": ["'It came down by itself because '", "'one of its photos is no longer marked OK to share'", "'. Its link now says it isn't available.'"],
  "Extra work wasn't billed: its visit was removed": ["Extra work wasn't billed: its visit was %s", "'removed'"],
  "Extra work wasn't billed: its visit was cancelled": ["Extra work wasn't billed: its visit was %s", "'cancelled'"],
  // What an assistant did to the team, one action (they're joined with ", ")
  ...Object.fromEntries(ASSISTANT_TEAM_BODIES.map(([english]) => [english, ["%s's AI assistant %s", english.replace("{name}'s AI assistant ", "").replace(/\{\w+\}/g, "%s")]])),
};

// A measure-on-site reason isn't written by the database: quote_handed copies the canonical reason
// saved on the quote into the notification. Its exact app wording is covered by the roofing tests;
// here the migration only has to show that the column is copied.
for (const reason of ["Trees cover the roof", "The aerial is old or blurry", "Too cut up to trace"]) {
  ASSEMBLED[reason] = ["measure_on_site_reason"];
  ASSEMBLED[`${reason}. {note}`] = ["measure_on_site_reason"];
}

/** Titles the server's code writes, not the database: what the code makes of one, to read against the shape. */
const WRITTEN_IN_CODE: Record<string, string[]> = {
  "Job #{number} for {client} is at {margin}% profit, below your {percent}%": [profitAlertText({ number: 12, client: "Ana Ortiz" }, 7.6, 20)],
  "Job #{number} is at {margin}% profit, below your {percent}%": [profitAlertText({ number: 12, client: null }, -3.2, 12.5)],
};

/**
 * Whether the database still writes a sentence: as one format() text (each {capture}, and a number
 * written out, a %s), else every run of its words between captures and punctuation.
 */
function writtenBy(english: string, sql: string): string[] {
  if (WRITTEN_IN_CODE[english]) return WRITTEN_IN_CODE[english]!.filter((text) => !compilePattern(english).test(text));
  if (ASSEMBLED[english]) return ASSEMBLED[english]!.filter((part) => !sql.includes(part));
  if (sql.includes(english.replace(/\{\w+\}|\b\d+\b/g, "%s"))) return [];
  return english
    .split(/\{\w+\}/)
    .flatMap((piece) => piece.split(/(?<=[.:,)])\s+/))
    .map((piece) => piece.trim().replace(/^\(|\)$/g, ""))
    .filter((piece) => (piece.match(/[A-Za-z]/g) ?? []).length >= 2 && !sql.includes(piece));
}

/** A value for a capture, as the database would write it: a tricky title, and dates in each of its formats. */
function sample(name: string): string {
  if (name === "time2") return "6:00 PM Thu";
  if (/^time/.test(name)) return "7:05 AM";
  if (name === "date") return "Nov 25, 2026";
  if (/^(when|was)/.test(name)) return name === "was" ? "Wed Oct 14" : "Thu Oct 15, 9:00 AM";
  if (/^(count|number|days|hours)/.test(name)) return "12";
  if (name === "wordDoc") return "liability insurance";
  if (name === "wordPaper") return "registration";
  if (name === "long") return "December 14, 2026";
  if (name === "wordMeter") return "miles";
  if (name === "clock") return "7 AM";
  if (name === "line") return "Smith roof, Tue Nov 3 to Thu Nov 5, 24 squares, $2,040";
  if (name === "title" || name === "job" || name === "file") return "Work on deck: phase 2";
  if (/price|old|amount/.test(name)) return "$1,200";
  return "Ana Ortiz";
}
const written = (english: string) => english.replace(/\{(\w+)\}/g, (_, name: string) => sample(name));
/** English a Spanish reader shouldn't be left with: the database's month, weekday and AM/PM. */
const ENGLISH_DATE = /\b(?:AM|PM|Sun|Mon|Tue|Wed|Thu|Fri|Sat|Jan|Feb|Apr|Aug|Dec)\b/;

describe("notifications to the team, in Spanish", () => {
  installSpanish();
  const es = (kind: string, title: string, body: string | null = null) => {
    const { title: t2, body: b2 } = translateNotice("es", { kind, title, body });
    return { title: t2, body: b2 };
  };

  it("knows every sentence as the database writes it today: a change of wording in a migration fails here", () => {
    const stale: string[] = [];
    for (const group of NOTICES) {
      const sql = group.from.map(sqlOf).join("\n");
      // The kind it's written under, too.
      if (!sql.includes(`'${group.kind}'`)) stale.push(`${group.from.join(", ")} no longer write kind '${group.kind}'`);
      for (const [english] of [...group.titles, ...group.bodies]) {
        const missing = writtenBy(english, sql);
        if (missing.length) stale.push(`[${group.kind}] "${english}" isn't what ${group.from.join(", ")} write any more (not found: ${missing.join(" | ")})`);
      }
    }
    expect(stale).toEqual([]);
  });

  it("puts every sentence the database writes into Spanish whole, with its dates, and a tricky title left as it is", () => {
    for (const group of NOTICES) {
      for (const [english, translation] of group.titles) {
        const title = written(english);
        const out = es(group.kind, title);
        if (translation !== english) expect(out.title, title).not.toBe(title);
        expect(out.title, title).not.toMatch(ENGLISH_DATE);
        if (english.includes("{title}")) expect(out.title, title).toContain("Work on deck: phase 2");
      }
      for (const [english, translation] of group.bodies) {
        const body = written(english);
        const out = es(group.kind, written(group.titles[0]![0]), body);
        if (translation !== english) expect(out.body, body).not.toBe(body);
        expect(out.body, body).not.toMatch(ENGLISH_DATE);
      }
    }
  });

  it("reads the schedule changes the database writes, one line at a time", () => {
    expect(es("schedule", "You're on Smith mowing: Thu Nov 12, 7:00 AM").title).toBe("Te asignaron a Smith mowing: jue, 12 de nov, 7:00 a.m.");
    expect(es("schedule", "You're off Smith mowing (Thu Nov 12)").title).toBe("Te quitaron de Smith mowing (jue, 12 de nov)");
    expect(es("schedule", "Hedges on Fri Nov 13, 9:30 AM was cancelled").title).toBe("Se canceló Hedges del vie, 13 de nov, 9:30 a.m.");
    expect(es("schedule", "Hedges moved to Mon Nov 16 (was Fri Nov 13)").title).toBe("Hedges se movió al lun, 16 de nov (era el vie, 13 de nov)");
    expect(es("schedule", "Hedges now starts Fri Nov 13, 10:00 AM").title).toBe("Hedges ahora empieza el vie, 13 de nov, 10:00 a.m.");
    expect(es("schedule", "You're on Hedges: no date yet").title).toBe("Te asignaron a Hedges: todavía sin fecha");
    expect(es("schedule", "2 changes to your schedule", "You're on A: Thu Nov 12\nB on Fri Nov 13 was cancelled")).toEqual({
      title: "2 cambios en tu agenda",
      body: "Te asignaron a A: jue, 12 de nov\nSe canceló B del vie, 13 de nov",
    });
    expect(es("schedule", "You're on Smith lot (push 2 of 3): Thu Nov 12, 7:00 AM").title).toBe("Te asignaron a Smith lot (pasada 2 de 3): jue, 12 de nov, 7:00 a.m.");
    expect(es("client", "Ann Lee asked to move Salt: Smith lot (push 1 of 2)").title).toBe("Ann Lee pidió mover Pasada de sal: Smith lot (pasada 1 de 2)");
  });

  it("tells someone their time was changed or deleted, with what it was, what it is now and the reason as it was typed", () => {
    expect(es("time", "Pat Owner changed your time on Mon Nov 9", "It was 8:00 AM to 12:00 PM.\nIt's now 8:00 AM to 11:30 AM.\nIt's now marked as a break.\nWhy: Left at 11:30 on Mon Nov 9")).toEqual({
      title: "Pat Owner cambió tu tiempo del lun, 9 de nov",
      body: "Era de las 8:00 a.m. a las 12:00 p.m.\nAhora es de las 8:00 a.m. a las 11:30 a.m.\nAhora está marcado como descanso.\nMotivo: Left at 11:30 on Mon Nov 9",
    });
    expect(es("time", "Lou Lead deleted your time on Tue Nov 10", "It was running since 1:05 PM.")).toEqual({ title: "Lou Lead eliminó tu tiempo del mar, 10 de nov", body: "Estaba corriendo desde la 1:05 p.m." });
    expect(es("time", "Pat Owner changed your time on Wed Nov 11", "It was running since 8:00 AM.\nIt's now 8:00 AM to 10:00 AM.").body).toBe("Estaba corriendo desde las 8:00 a.m.\nAhora es de las 8:00 a.m. a las 10:00 a.m.");
  });

  it("keeps a title whole when it has \" on \" or \": \" in it", () => {
    expect(es("schedule", "Work on deck on Thu Oct 15, 9:00 AM was cancelled").title).toBe("Se canceló Work on deck del jue, 15 de oct, 9:00 a.m.");
    expect(es("schedule", "You're on Deck: stage 2: Thu Oct 15, 9:00 AM").title).toBe("Te asignaron a Deck: stage 2: jue, 15 de oct, 9:00 a.m.");
    expect(es("schedule", "Check on Mrs. Lee now starts Fri Nov 13, 10:00 AM").title).toBe("Check on Mrs. Lee ahora empieza el vie, 13 de nov, 10:00 a.m.");
  });

  it("leaves the whole notification in English when any of it isn't a shape its kind writes, rather than half of it", () => {
    const batch = { kind: "schedule", title: "3 changes to your schedule", body: "You're on A: Thu Nov 12\nB on Fri Nov 13 was cancelled\nSomething a newer server writes" };
    expect(translateNotice("es", batch)).toBe(batch);
    const odd = { kind: "time", title: "Your clock is still running", body: "Something new about it." };
    expect(translateNotice("es", odd)).toBe(odd);
    const title = { kind: "jobs", title: "A new kind of news", body: "New job offer." };
    expect(translateNotice("es", title)).toBe(title);
  });

  it("goes by the notification's kind: the same words under another kind, or none, are left alone", () => {
    for (const kind of ["alerts", "client", "chat", "quote", "info", "", null, undefined]) {
      const notice = { kind, title: "Hedges on Fri Nov 13, 9:30 AM was cancelled", body: "Hedges on Fri Nov 13, 9:30 AM was cancelled" };
      expect(translateNotice("es", notice)).toBe(notice);
    }
    const noKind = { title: "Your clock is still running", body: null };
    expect(translateNotice("es", noKind)).toBe(noKind);
  });

  it("never rewrites what somebody typed: a chat message, a client's message or reason, a note", () => {
    // A coworker's words, which happen to look like the database's sentences about machines, pay and paperwork.
    for (const words of ["Carlos is overdue on his timesheet", "Due tomorrow", "Paid 200 on Friday for the mulch", "Your license ends today", "Truck 2 on Thu Oct 15 was cancelled", "You're on Smith mowing: Thu Nov 12, 7:00 AM", "New job offer."]) {
      expect(es("chat", "Ana Ortiz mentioned you in #crew", words)).toEqual({ title: "Ana Ortiz te mencionó en #crew", body: words });
      // A client's own message, or anything an automation says: not a kind with shapes, or not its shapes.
      const fromClient = { kind: "client", title: "New message from Ann Lee", body: words };
      expect(translateNotice("es", fromClient)).toBe(fromClient);
      const alert = { kind: "alerts", title: words, body: words };
      expect(translateNotice("es", alert)).toBe(alert);
    }
    // Their reason and their message ride along as written, inside the database's own sentence.
    expect(es("client", "Ann Lee asked to cancel Hedges", "Booked Fri Nov 13, 9:30 AM. Reason: Paid 200 on Friday, due tomorrow").body).toBe("Programada el vie, 13 de nov, 9:30 a.m. Motivo: Paid 200 on Friday, due tomorrow");
    expect(es("client", "Ann Lee asked to move Hedges", 'Booked Fri Nov 13, 9:30 AM. "Your crew is overdue on our hedge"').body).toBe('Programada el vie, 13 de nov, 9:30 a.m. "Your crew is overdue on our hedge"');
    // Only the database's stand-in for a message with no words is translated, and only whole.
    expect(es("chat", "Ana Ortiz posted in #crew", "Sent a photo")).toEqual({ title: "Ana Ortiz publicó en #crew", body: "Envió una foto" });
    expect(es("chat", "Ana Ortiz posted in #crew", "Sent a photo of the gate").body).toBe("Sent a photo of the gate");
  });

  it("reads the clock's reminders and the stop it made, with one o'clock and one hour said right", () => {
    expect(es("time", "Your clock was stopped for you", "It started at 7:05 AM and was still running, so it was stopped at 6:00 PM Thu. Fix the end time on Timesheets if that's wrong.")).toEqual({
      title: "Tu reloj se paró solo",
      body: "Empezó a las 7:05 a.m. y seguía corriendo, así que se paró a las 6:00 p.m. del jueves. Corrige la hora de salida en Hojas de horas si no está bien.",
    });
    expect(es("time", "Rosa Ruiz's clock is still running", "Started at 6:00 AM, 11 hours ago. Stop it if the day is done.")).toEqual({
      title: "El reloj de Rosa Ruiz sigue corriendo",
      body: "Empezó a las 6:00 a.m., hace 11 horas. Páralo si ya terminó el día.",
    });
    // "a la 1:15", never "a las 1:15"; ten and twelve keep "las". And "hace 1 hora" for the database's "1 hours".
    expect(es("time", "Your clock is still running", "Started at 1:15 PM, 1 hours ago. Stop it if the day is done.").body).toBe("Empezó a la 1:15 p.m., hace 1 hora. Páralo si ya terminó el día.");
    expect(es("time", "Your clock is still running", "On the clock since 11:15 AM, 10 hours ago. Stop it if the day is done.").body).toBe("En el reloj desde las 11:15 a.m., hace 10 horas. Páralo si ya terminó el día.");
    expect(es("time", "Your clock was stopped for you", "It had been running since 1:05 AM, so it was stopped at 1:00 PM Thu. Fix the end time on Timesheets if that's wrong.").body).toBe(
      "Estaba corriendo desde la 1:05 a.m., así que se paró a la 1:00 p.m. del jueves. Corrige la hora de salida en Hojas de horas si no está bien.",
    );
  });

  it("reads a sub's offers and pay, and their paperwork", () => {
    expect(es("jobs", "Smith roof, Tue Nov 3 to Thu Nov 5, 24 squares, $2,040. Answer by Mon Nov 2, 5:00 PM. Open Crewtavo to accept or decline.", "New job offer.")).toEqual({
      title: "Smith roof, mar 3 de nov a jue 5 de nov, 24 cuadrados, $2,040. Responde antes del lun, 2 de nov, 5:00 p.m. Abre Crewtavo para aceptar o rechazar.",
      body: "Nueva oferta de trabajo.",
    });
    expect(es("jobs", "Paid $1,200 on Nov 10", "Smith roof, by check.")).toEqual({ title: "Pagado $1,200 el 10 de nov", body: "Smith roof, con cheque." });
    // Whatever the document is called ("tu licencia", "tu seguro"), "the new one" reads right.
    expect(es("subs", "Your liability insurance ends in 12 days", "It ends Nov 25, 2026. Send us the new one under My paperwork.")).toEqual({
      title: "Tu seguro de responsabilidad civil vence en 12 días",
      body: "Vence el 25 de nov de 2026. Envíanos el documento nuevo en Mis documentos.",
    });
    expect(es("subs", "Your license has run out", "It ended Nov 1, 2026. Send us the new one under My paperwork.").title).toBe("Tu licencia venció");
    // The same kind, written for the office about a sub (Chunk 2d): its own shape, not the crew's.
    expect(es("subs", "Ace Roofing's liability insurance ends in 12 days", "It ends Nov 25, 2026. We're sending them a link to send in a new one.")).toEqual({
      title: "Ace Roofing: su seguro de responsabilidad civil vence en 12 días",
      body: "Vence el 25 de nov de 2026. Les estamos enviando un enlace para que envíen uno nuevo.",
    });
    // Neither one is the other's: the crew's "Your…" isn't read as a sub's name, and a made-up body keeps the whole notice English.
    const odd = { kind: "subs", title: "Ace Roofing's liability insurance ends in 12 days", body: "It ends Nov 25, 2026. Something else." };
    expect(translateNotice("es", odd)).toBe(odd);
  });

  it("reads the roofing starter rule's notice to book the site visit, and leaves a rewritten one alone", () => {
    expect(es("quote", "Ana Ortiz wants a visit", "They said yes to the price range for “Smith roof”. Book the site visit.")).toEqual({
      title: "Ana Ortiz quiere una visita",
      body: "Se aceptó el rango de precios de “Smith roof”. Agenda la visita en sitio.",
    });
    const rewritten = { kind: "quote", title: "Ana Ortiz wants a visit", body: "They said yes. Call them today." };
    expect(translateNotice("es", rewritten)).toBe(rewritten);
  });

  it("reads a roofing quote handed to a salesperson, with the fixed measure-on-site reason translated and typed words kept", () => {
    expect(es("quote", "Measure the roof on site: Smith roof", "Dana Whitfield · 12 Oak St, Carmel\nTrees cover the roof. The back half is under the oaks")).toEqual({
      title: "Mide el techo en sitio: Smith roof",
      body: "Dana Whitfield · 12 Oak St, Carmel\nLos árboles cubren el techo. The back half is under the oaks",
    });
    expect(es("quote", "Measure the roof on site: Smith roof", "Dana Whitfield · 12 Oak St, Carmel\nSolar panels hide the ridge")).toEqual({
      title: "Mide el techo en sitio: Smith roof",
      body: "Dana Whitfield · 12 Oak St, Carmel\nSolar panels hide the ridge",
    });
    expect(es("quote", "Estimate #12 is yours: Smith roof", "Dana Whitfield · 12 Oak St, Carmel")).toEqual({
      title: "El estimado #12 es tuyo: Smith roof",
      body: "Dana Whitfield · 12 Oak St, Carmel",
    });
  });

  it("reads a machine coming due, and a client asking to move a visit", () => {
    expect(es("equipment", "Oil change is coming due on Truck 2", "Due Nov 20 or at 5,000 miles (now 4,820)")).toEqual({
      title: "Oil change ya casi toca en Truck 2",
      body: "Toca el 20 de nov o al llegar a 5,000 millas (ahora 4,820)",
    });
    expect(es("client", "Ann Lee asked to move Hedges", "Booked Fri Nov 13, 9:30 AM. Asked for Mon Nov 16.").body).toBe("Programada el vie, 13 de nov, 9:30 a.m. Pidió el lun, 16 de nov.");
  });

  it("tells the office about a client's membership, a sub's answer, paperwork, profit, snow, applicants and guides, with the dates written out", () => {
    expect(es("membership", "Ana Ortiz's Gold plan renews on December 14", "Its next term starts then. To stop it, open the client and choose Don't renew.")).toEqual({
      title: "Ana Ortiz: la membresía Gold plan se renueva el 14 de diciembre",
      body: "Su siguiente periodo empieza entonces. Para detenerla, abre el cliente y elige No renovar.",
    });
    expect(es("membership", "Ana Ortiz won't renew Gold plan", "They cancelled from the Client Hub. It ends on March 1, 2027.")).toEqual({
      title: "Ana Ortiz no va a renovar Gold plan",
      body: "Cancelaron desde el Portal del cliente. Termina el 1 de marzo de 2027.",
    });
    expect(es("membership", "Ana Ortiz's Gold plan renewed", "Invoice #12 for the new term is ready to send or charge.").body).toBe("La factura #12 del periodo nuevo está lista para enviar o cobrar.");
    expect(es("subs", "Bo Lee sent their liability insurance", "Have a look and verify it.")).toEqual({ title: "Bo Lee envió su seguro de responsabilidad civil", body: "Échale un vistazo y verifícalo." });
    expect(es("subs", "Bo Lee sent a license").title).toBe("Bo Lee envió una licencia");
    expect(es("subs", "Bo Lee declined Smith roof", "“Too far” You can offer it to another sub from the job.")).toEqual({
      title: "Bo Lee rechazó Smith roof",
      body: "“Too far” Puedes ofrecérselo a otro subcontratista desde el trabajo.",
    });
    expect(es("equipment", "Truck 2's registration runs out in 12 days", "It's good through Dec 20, 2026.")).toEqual({
      title: "Truck 2: su registro vence en 12 días",
      body: "Es válido hasta el 20 de dic de 2026.",
    });
    expect(es("equipment", "Truck 2's Hauling permit ran out", "It was good through Nov 1, 2026.").title).toBe("Truck 2: su Hauling permit venció");
    expect(es("job_profit", "Job #12 for Ana Ortiz is at 8% profit, below your 20%", "Open the job to see what it cost.")).toEqual({
      title: "El trabajo #12 de Ana Ortiz tiene 8% de ganancia, por debajo de tu 20%",
      body: "Abre el trabajo para ver cuánto costó.",
    });
    expect(es("job_profit", "3 jobs are below your 20% profit line").title).toBe("3 trabajos están por debajo de tu línea de ganancia de 20%");
    expect(es("snow", "Bo Lee can't go out for snow on Thu, Oct 15", "They answered no on My day. Their snow customers are on the Snow page.")).toEqual({
      title: "Bo Lee no puede salir por la nieve el jue, 15 de oct",
      body: "Respondieron que no en Mi día. Sus clientes de nieve están en la página de Nieve.",
    });
    expect(es("applicant", "New job application", "Bo Lee applied for Crew member")).toEqual({ title: "Nueva solicitud de empleo", body: "Bo Lee solicitó el puesto de Crew member" });
    expect(es("guide_review", "Time to review “Mowing safety”", "Check it's still right, then choose Mark reviewed.").title).toBe("Toca revisar la guía “Mowing safety”");
    // Their suggestion is theirs.
    expect(es("guide_feedback", "Bo Lee suggested a change to “Mowing safety”", "Add: Check the gas before mowing")).toEqual({ title: "Bo Lee sugirió un cambio en “Mowing safety”", body: "Add: Check the gas before mowing" });
    expect(es("security", "An AI assistant changed your team", "Dana Ruiz's AI assistant added Bo Lee as Crew lead")).toEqual({
      title: "Un asistente de IA cambió tu equipo",
      body: "El asistente de IA de Dana Ruiz agregó a Bo Lee como Jefe de cuadrilla",
    });
    // Several changes at once: the whole notice stays English.
    const many = { kind: "security", title: "An AI assistant changed your team", body: "Dana Ruiz's AI assistant added Bo Lee as Crew lead, changed Bo Lee's pay rate" };
    expect(translateNotice("es", many)).toBe(many);
  });

  it("writes the dates in errors the database spells out in Spanish", () => {
    expect(translateError("es", "This trip was paid back with Oct 15 to Oct 28. Take back that paid mark first to change it.")).toBe(
      "Este viaje se reembolsó con el pago del 15 de oct al 28 de oct. Primero hay que quitar esa marca de pagado para cambiarlo.",
    );
    expect(translateError("es", "Payment 2 is due on Oct 15, 2026, which has already passed. Give it a new date.")).toBe("El pago 2 vence el 15 de oct de 2026, una fecha que ya pasó. Ponle una fecha nueva.");
    expect(translateError("es", "Payment 3 needs its date.")).toBe("Al pago 3 le falta su fecha.");
    expect(translateError("es", "This job already has its December 2026 invoice (#12)")).toBe("Este trabajo ya tiene su factura de diciembre de 2026 (#12)");
  });

  it("reads the errors a crew member can meet", () => {
    expect(translateError("es", "You can change a visit's status and notes. Ask the office about anything else.")).toBe("Puedes cambiar el estado y las notas de una visita. Pregúntale a la oficina por lo demás.");
    expect(translateError("es", "Your workers' comp certificate on file has run out.")).toBe("Tu certificado de compensación laboral que tenemos venció.");
    // "The new one" is the document, so it reads right after "tu licencia" or "tu exención" as after "tu seguro".
    expect(translateError("es", "Your license on file has run out. We'll check the new one you sent.")).toBe("Tu licencia que tenemos venció. Vamos a revisar el documento nuevo que enviaste.");
    expect(translateError("es", "We haven't checked the workers' comp exemption you sent yet.")).toBe("Todavía no revisamos tu exención de compensación laboral que enviaste.");
    expect(translateError("es", "The lines and tax come to $86.40, not the $90.00 total. Check them.")).toBe("Las líneas y el impuesto suman $86.40, no el total de $90.00. Revísalos.");
    // Sending from the field to someone whose texts are off.
    expect(translateError("es", "Texts off")).toBe("Mensajes de texto desactivados");
    expect(translateError("es", "Add an email address for Alex Morgan first.")).toBe("Agrega primero un correo para Alex Morgan.");
    expect(translateError("es", "Add an email address for this client first.")).toBe("Agrega primero un correo para este cliente.");
    expect(translateError("es", "That email address doesn't look right.")).toBe("Ese correo no parece válido.");
    expect(translateError("es", "Add a phone number for Alex Morgan first.")).toBe("Agrega primero un número de teléfono para Alex Morgan.");
    expect(translateError("es", "Couldn't send it just now. Try again in a minute.")).toBe("No se pudo enviar en este momento. Intenta de nuevo en un minuto.");
    expect(translateError("es", "Pat Lee asked not to be texted, so texts to them are off. Send it by email instead.")).toBe("Pat Lee pidió no recibir mensajes de texto, así que están desactivados. Envíalo por correo.");
    expect(translateError("es", "540-555-0133 asked not to be texted, so Crewtavo can't text it.")).toBe("540-555-0133 pidió no recibir mensajes de texto, así que Crewtavo no puede enviarle.");
  });

  it("reads the errors saving a measurement can meet", () => {
    expect(translateError("es", "Shape 2 needs its points as [longitude, latitude] numbers")).toBe("La figura 2 necesita que sus puntos sean números [longitud, latitud]");
    expect(translateError("es", "Shape 2 needs a measured value of zero or more")).toBe("La figura 2 necesita un valor medido de cero o más");
    expect(translateError("es", "Invalid roof pitch \"steep\"")).toBe("La inclinación del techo \"steep\" no es válida");
    expect(translateError("es", "Roof pitch should look like 7/12.")).toBe("La inclinación del techo debe escribirse como 7/12.");
    expect(translateError("es", "The pitch for Porch should look like 7/12.")).toBe("La inclinación de Porch debe escribirse como 7/12.");
    expect(translateError("es", "Google has no roof data for this location. Measure the pitch on site.")).toBe("Google no tiene datos del techo de este lugar. Mide la inclinación en el sitio.");
    expect(translateError("es", "Roof insights isn't turned on yet. Ask whoever set up Crewtavo to add it.")).toBe("Esa función todavía no está activada. Pídele a quien configuró Crewtavo que la active.");
  });

  it("reads the roofing office's package, formula and ABC Supply errors", () => {
    expect(translateError("es", "This estimate was already signed, so it can't change.")).toBe("Este estimado ya se firmó, así que no se puede cambiar.");
    expect(translateError("es", "Measure the roof first.")).toBe("Mide el techo primero.");
    expect(translateError("es", "The Architectural shingle formula can't be worked out for this roof: \"eave_ft\" has no value yet.")).toBe('No se puede calcular la fórmula de Architectural shingle para este techo: "eave_ft" no tiene valor todavía.');
    expect(translateError("es", "The roof hasn't been measured yet")).toBe("El techo aún no se ha medido");
    expect(translateError("es", "None on this roof")).toBe("Nada en este techo");
    expect(translateError("es", "They already said yes to this range. Book the visit, or send the exact price.")).toBe("Ya dijeron que sí a este rango. Agenda la visita o envía el precio exacto.");
    expect(translateError("es", "Ana already said yes to this range. Book the visit, or send the exact price.")).toBe("Ana ya dijo que sí a este rango. Agenda la visita o envía el precio exacto.");
    expect(translateError("es", "Enter the roof's size in squares or square feet.")).toBe("Escribe el tamaño del techo en cuadrados o pies cuadrados.");
    expect(translateError("es", "Enter the predominant pitch, like 6/12. A flat roof is 0/12.")).toBe("Escribe la inclinación predominante, como 6/12. Un techo plano es 0/12.");
    expect(translateError("es", "That pitch doesn't read. Write it like 6/12.")).toBe("Esa inclinación no se lee. Escríbela como 6/12.");
    expect(translateError("es", "Hips are a length in feet, or 0.")).toBe("Las limatesas son una longitud en pies, o 0.");
    expect(translateError("es", "Waste is 0 to 100%.")).toBe("El desperdicio es de 0 a 100%.");
  });

  it("reads ABC Supply's price notes and fixed answers, and leaves its own words as they came", () => {
    expect(translateError("es", "ABC Supply doesn't carry this any more. Replace it in Roofing → Catalog.")).toBe("ABC Supply ya no lo tiene. Reemplázalo en Techos → Catálogo.");
    expect(translateError("es", "ABC Supply doesn't sell this by the BD any more. Replace it in Roofing → Catalog.")).toBe("ABC Supply ya no lo vende por BD. Reemplázalo en Techos → Catálogo.");
    expect(translateError("es", "The branch hasn't priced this yet. Call the branch for a price.")).toBe("La sucursal aún no le ha puesto precio. Llama a la sucursal para pedirlo.");
    expect(translateError("es", "ABC Supply didn't share what you usually buy. ABC Supply is busy right now. Try again in a minute.")).toBe("ABC Supply no compartió lo que sueles comprar. ABC Supply está ocupado ahora mismo. Inténtalo en un minuto.");
    expect(translateError("es", "ABC Supply couldn't use that: branch closed.")).toBe("ABC Supply no pudo usar eso: branch closed.");
  });

  it("reads the errors a client can meet in the Hub and on a booking form, with usted", () => {
    expect(translateError("es", "This link has expired or isn't valid. Ask for a new one.")).toBe("Este enlace venció o no es válido. Pida uno nuevo.");
    expect(translateError("es", "Sorry, Green Lawn doesn't serve that area yet.")).toBe("Lo sentimos, Green Lawn todavía no atiende esa zona.");
    expect(translateError("es", "That code needs an order of at least $50.00.")).toBe("Ese código requiere un total de al menos $50.00.");
    expect(translateError("es", "This invoice is being charged to your saved card right now.")).toBe("Esta factura se está cobrando a su tarjeta guardada ahora mismo.");
    expect(translateError("es", "Your bank couldn't confirm the card's security code or ZIP code. Try again or use another card.")).toBe(
      "Su banco no pudo confirmar el código de seguridad o el código postal de la tarjeta. Intente de nuevo o use otra tarjeta.",
    );
    expect(translateError("es", "This plan isn't active")).toBe("Este plan no está activo.");
    expect(translateError("es", "The options on this estimate changed. Please look it over again.")).toBe("Las opciones de este estimado cambiaron. Revíselo de nuevo.");
  });
});

describe("Spanish as it's said", () => {
  installSpanish();
  const es = translator("es");

  it("counts one required answer as one: \"falta 1 obligatorio\", \"faltan 3 obligatorios\"", () => {
    expect(es(msg("{count} required left", "one"), { count: 1 })).toBe("falta 1 obligatorio");
    expect(es("{count} required left", { count: 3 })).toBe("faltan 3 obligatorios");
  });

  it("says \"antes del\" before a date, names driving as a noun, and the hour of one as \"la 1\"", () => {
    expect(es("Answer by {when}", { when: "jue, 15 de oct, 5:00 p.m." })).toBe("Responde antes del jue, 15 de oct, 5:00 p.m.");
    expect(es("You left {place}, so your clock is on driving", { place: "12 Oak St" })).toBe("Saliste de 12 Oak St, así que tu reloj ahora cuenta como manejo");
    expect(es("Switch to driving")).toBe("Cambiar a manejo");
    expect(es("{when} at {time}", { when: "jue, 15 de oct", time: "1:30 p.m." })).toBe("jue, 15 de oct a la 1:30 p.m.");
    expect(es("{when} at {time}", { when: "jue, 15 de oct", time: "11:30 a.m." })).toBe("jue, 15 de oct a las 11:30 a.m.");
  });
});

describe("the Spanish catalog", () => {
  it("has a line for every text the code translates, and nothing left over", () => {
    expect(catalogProblems()).toEqual([]);
  }, 60_000);
});
