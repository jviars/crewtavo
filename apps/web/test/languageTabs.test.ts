/**
 * The bilingual message editor's reminder that editing English doesn't rewrite the Spanish a client
 * may already be sent. It is part of language choice, so nothing shows while that choice is off.
 */
import { setLanguageChoice, setLocale } from "@crewtavo/core/i18n";
import { installSpanish } from "@crewtavo/core/i18n/es";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { canTranslate, SpanishEditNote } from "../src/features/automations/LanguageTabs";

installSpanish();

afterEach(() => {
  setLocale("en");
  setLanguageChoice(false);
});

describe("the note beside an English message with a Spanish version", () => {
  it("stays hidden while nobody may choose a language", () => {
    setLanguageChoice(false);
    expect(renderToStaticMarkup(createElement(SpanishEditNote, { show: true }))).toBe("");
  });

  it("says the Spanish doesn't change with the English, only when there is Spanish to check", () => {
    setLanguageChoice(true);
    expect(renderToStaticMarkup(createElement(SpanishEditNote, { show: false }))).toBe("");
    expect(renderToStaticMarkup(createElement(SpanishEditNote, { show: true }))).toContain("Changing the English doesn&#x27;t change the Spanish version");
  });

  it("speaks Spanish to someone using it", () => {
    setLanguageChoice(true);
    setLocale("es");
    expect(renderToStaticMarkup(createElement(SpanishEditNote, { show: true }))).toContain("Cambiar el inglés no cambia la versión en español");
  });
});

describe("the button that translates the English into the Español tab", () => {
  it("is absent while nobody may choose a language", () => {
    expect(canTranslate(true, { text: "Hi {{client.first_name}}" })).toBe(false);
  });

  it("needs AI connected and an English version to translate", () => {
    setLanguageChoice(true);
    expect(canTranslate(true, { text: "Hi {{client.first_name}}" })).toBe(true);
    expect(canTranslate(false, { text: "Hi" })).toBe(false);
    expect(canTranslate(true, { text: "  \n" })).toBe(false);
  });
});
