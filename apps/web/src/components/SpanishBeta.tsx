/**
 * Spanish is in beta, and most of it was translated by AI: said wherever someone chooses Spanish
 * for themselves, their business or their team, with a Beta tag beside Español and a link to
 * report a translation problem (lib/problemReport.ts). Never on a client's pages: there the
 * business speaks, and a client tells the business. Only shown where people may choose a language.
 */
import { LOCALE_NAMES, t, T, type Locale } from "@/lib/i18n";
import { translationReportUrl } from "@/lib/problemReport";

/** "Beta", small and quiet, beside the word Español. */
export function BetaTag() {
  return <span className="beta-tag">{t("Beta")}</span>;
}

/** A language as a list offers it: "Español (beta)", in Spanish whatever the screen is in. */
export function languageOption(locale: Locale): string {
  // i18n-ignore: the language's own name, and "beta" reads the same in both
  return locale === "es" ? `${LOCALE_NAMES.es} (beta)` : LOCALE_NAMES[locale];
}

/** The sentence: it's AI-translated, and where to say what reads wrong. */
export function SpanishBetaLine() {
  const report = translationReportUrl(typeof location === "undefined" ? undefined : location.pathname);
  return (
    <T
      text="Spanish is in beta: most of it was translated by AI. <link>Report a translation problem</link>"
      link={(s) => <a href={report} target="_blank" rel="noreferrer">{s}</a>}
    />
  );
}

/** That sentence as a line of its own under a language choice. */
export function SpanishBetaNote() {
  return <span className="hint"><SpanishBetaLine /></span>;
}
