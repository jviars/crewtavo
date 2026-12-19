/**
 * Dates the database writes into its messages with to_char (private.date_text), in English: month
 * first ("Dec 19") for a business in the US, day first ("19 Dec") for one outside it. Shown or sent
 * in Spanish, the month is Spanish in both, and the message is still read whole.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLanguageChoice } from "../src/i18n";
import { installSpanish } from "../src/i18n/es";
import { spanishDate, spanishLine, translateError, translateNotice } from "../src/i18n/patterns";

installSpanish();
beforeEach(() => setLanguageChoice(true));
afterEach(() => setLanguageChoice(false));

describe("a short date in Spanish", () => {
  it("reads month first and day first the same", () => {
    expect(spanishDate("Dec 19")).toBe("19 de dic");
    expect(spanishDate("19 Dec")).toBe("19 de dic");
    expect(spanishDate("Dec 19, 2026")).toBe("19 de dic de 2026");
    expect(spanishDate("19 Dec 2026")).toBe("19 de dic de 2026");
    expect(spanishDate("Thu Dec 19")).toBe("jue, 19 de dic");
    expect(spanishDate("Thu 19 Dec")).toBe("jue, 19 de dic");
    expect(spanishDate("19 Dec", true)).toBe("19 dic");
  });

  it("reads a line of dates in either order", () => {
    expect(spanishLine("Smith roof, Tue Nov 3 to Thu Nov 5, 24 squares")).toBe("Smith roof, mar 3 de nov a jue 5 de nov, 24 cuadrados");
    expect(spanishLine("Smith roof, Tue 3 Nov to Thu 5 Nov, 24 squares")).toBe("Smith roof, mar 3 de nov a jue 5 de nov, 24 cuadrados");
  });
});

describe("the database's error messages with a date in them", () => {
  const due = (date: string) => `Payment 2 is due on ${date}, which has already passed. Give it a new date.`;
  it("has the month in Spanish for a business in the US and outside it", () => {
    expect(translateError("es", due("Dec 19, 2026"))).toBe("El pago 2 vence el 19 de dic de 2026, una fecha que ya pasó. Ponle una fecha nueva.");
    expect(translateError("es", due("19 Dec 2026"))).toBe("El pago 2 vence el 19 de dic de 2026, una fecha que ya pasó. Ponle una fecha nueva.");
  });

  it("has a postcard campaign's date written out in Spanish in both orders", () => {
    const text = (date: string) => `This campaign's cards were made less than 7 days ago, and Lob may still need its picture. It can be deleted from ${date}.`;
    expect(translateError("es", text("December 19"))).toContain("Se podrá eliminar a partir del 19 de diciembre.");
    expect(translateError("es", text("19 December"))).toContain("Se podrá eliminar a partir del 19 de diciembre.");
  });

  it("has a pay period's two dates in Spanish in both orders", () => {
    const text = (a: string, b: string) => `Ana was also marked paid for ${a} to ${b} after this, and that mark left out the days the two share as already paid. Take back that one first.`;
    expect(translateError("es", text("Dec 19", "Dec 25"))).toContain("del 19 de dic al 25 de dic");
    expect(translateError("es", text("19 Dec", "25 Dec"))).toContain("del 19 de dic al 25 de dic");
  });

  it("stays as it is in English", () => {
    expect(translateError("en", due("19 Dec 2026"))).toBe(due("19 Dec 2026"));
  });
});

describe("a notification with a date in it", () => {
  it("has the date's month in Spanish in both orders", () => {
    for (const date of ["Dec 19, 2026", "19 Dec 2026"]) {
      const out = translateNotice("es", { kind: "equipment", title: "Truck 2's registration ran out", body: `It was good through ${date}.` });
      expect(out.body).toBe("Era válido hasta el 19 de dic de 2026.");
    }
    const due = translateNotice("es", { kind: "equipment", title: "Oil change is overdue on Truck 2", body: "Due 19 Dec" });
    expect(due.body).toBe("Toca el 19 de dic");
  });
});

describe("a team chat channel in a notification", () => {
  const posted = (where: string, locale: "en" | "es") => translateNotice(locale, { kind: "chat", title: `Dana posted in ${where}`, body: "Hello" });

  it("is the starter announcement channel's Spanish name, and any other channel as it is", () => {
    expect(posted("Announcements", "es")?.title).toBe("Dana publicó en Anuncios");
    expect(posted("#general", "es")?.title).toBe("Dana publicó en #general");
    expect(posted("Crew news", "es")?.title).toBe("Dana publicó en Crew news");
  });

  it("is English as written", () => {
    expect(posted("Announcements", "en")?.title ?? "Dana posted in Announcements").toBe("Dana posted in Announcements");
  });
});
