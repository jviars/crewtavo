/**
 * English / Español tabs for a message the business writes twice: a rule's email or text, and the
 * review request. Only drawn while people may choose a language (languageChoice), so nothing
 * changes on screen until then. The Español tab is where the Spanish version goes; a client who
 * reads Spanish is sent it, and one it's left empty for is sent the English.
 */
import { languageChoice, t } from "@/lib/i18n";

export type MessageLanguage = "en" | "es";

export function LanguageTabs({ value, onChange, label }: { value: MessageLanguage; onChange: (lang: MessageLanguage) => void; label?: string }) {
  if (!languageChoice()) return null;
  return (
    <div className="underline-tabs" role="tablist" aria-label={label ?? t("Language of this message")}>
      <button type="button" role="tab" aria-selected={value === "en"} onClick={() => onChange("en")}>{t("English")}</button>
      <button type="button" role="tab" aria-selected={value === "es"} onClick={() => onChange("es")}>{t("Español")}</button>
    </div>
  );
}

/** What to tell the business about the Spanish tab: who is sent it, and what happens when it's empty. */
export function SpanishNote() {
  return <p className="set-note">{t("Clients who read Spanish are sent this version. Where it's empty, they're sent the English one.")}</p>;
}

/** Beside the English when a Spanish version exists: editing one language never rewrites the other. */
export function SpanishEditNote({ show }: { show: boolean }) {
  if (!languageChoice() || !show) return null;
  return <p className="set-note">{t("Changing the English doesn't change the Spanish version. Check the Español tab too.")}</p>;
}
