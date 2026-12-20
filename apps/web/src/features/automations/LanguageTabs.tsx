/**
 * English / Español tabs for a message the business writes twice: a rule's email or text, and the
 * review request. Only drawn while people may choose a language (languageChoice), so nothing
 * changes on screen until then. The Español tab is where the Spanish version goes; a client who
 * reads Spanish is sent it, and one it's left empty for is sent the English.
 */
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { api } from "@/lib/api";
import { languageChoice, t } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";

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

/** Whether the Spanish tab offers to translate: only while people may choose a language, with AI connected and an English version to translate. */
export const canTranslate = (ai: boolean, english: { text: string }) => languageChoice() && ai && Boolean(english.text.trim());

/**
 * Fills the Spanish version from the English one, with AI. It never saves: the person reads it over
 * and presses the page's own Save. A Spanish version already written is only replaced once they say so.
 */
export function TranslateButton({ english, spanish, onFill }: { english: { subject?: string; text: string }; spanish: { subject?: string; text: string }; onFill: (es: { subject?: string; text: string }) => void }) {
  const ai = useSession().config.features.ai;
  const translate = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ text: string; subject?: string }>("/ai/translate", { text: english.text.trim(), ...(english.subject?.trim() && { subject: english.subject.trim() }) }),
  });
  if (!canTranslate(ai, english)) return null;
  const run = async () => {
    if ((spanish.text.trim() || spanish.subject?.trim()) && !(await confirm({ title: t("Replace the Spanish version?"), body: t("What's written in the Español tab will be replaced by a new translation of the English."), confirmLabel: t("Replace") }))) return;
    try {
      onFill(await translate.mutateAsync());
      toast.success(t("Translated"), { description: t("Read it over before you save.") });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("Couldn't translate that. Try again."));
    }
  };
  return (
    <div>
      <Button size="sm" icon="sparkle" loading={translate.isPending} onClick={() => void run()}>{t("Translate from English")}</Button>
    </div>
  );
}
