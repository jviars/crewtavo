/**
 * Under the terms printed above the signatures: while they're exactly a starter, a client who reads
 * Spanish gets them in Spanish, which was translated by AI, so the office is told to have someone
 * who reads Spanish check them, and can read them here. The business's own words print as typed in
 * every language, so nothing is said about them. Only while people may choose a language.
 */
import { spanishStarterTerms } from "@crewtavo/core/documents";
import { languageChoice, t } from "@/lib/i18n";

export function SpanishTermsNote({ terms }: { terms: string }) {
  const spanish = languageChoice() ? spanishStarterTerms(terms) : null;
  if (!spanish) return null;
  return (
    <details className="hint">
      <summary>{t("Clients who read Spanish get these terms in Spanish, translated by AI. Have someone who reads Spanish check them before you rely on them.")}</summary>
      <p lang="es" style={{ whiteSpace: "pre-line", margin: "8px 0 0" }}>{spanish}</p>
    </details>
  );
}
