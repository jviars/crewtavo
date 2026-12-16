/**
 * A visit's saved title and instructions for display. Snow writes some of them in canonical English
 * ("Salt: Smith lot (push 1 of 2)", "Clear by 7 AM"); translateLine recognizes only those generated
 * shapes and leaves anything someone typed exactly as it is. Use these where text is read, never in
 * an edit input, a save payload, a comparison or a notification written back: those keep the saved
 * canonical text.
 */
import { translateLine, translateLines } from "@crewtavo/core/i18n/patterns";
import { t } from "./i18n";

export function visitTitleText<T extends string | null | undefined>(title: T, locale: string | null | undefined = t.locale): T {
  return translateLine(locale, title);
}

export function visitNotesText<T extends string | null | undefined>(notes: T, locale: string | null | undefined = t.locale): T {
  return translateLines(locale, notes);
}
