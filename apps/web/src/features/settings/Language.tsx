/**
 * The language someone uses Crewtavo in (profiles.locale): chosen in Settings → Profile, or by
 * answering My day's question when their phone speaks Spanish. Every screen, their notifications
 * and the emails Crewtavo sends them are in it.
 */
import { useMutation } from "@tanstack/react-query";
import { BetaTag, SpanishBetaNote } from "@/components/SpanishBeta";
import { FormError } from "@/components/ui/Field";
import { api } from "@/lib/api";
import { getLocale, LOCALE_NAMES, showSwitching, switchLocale, t, type Locale } from "@/lib/i18n";
import { useSession, type Session } from "@/lib/session";

/**
 * Saves their choice, then reloads into it when the app is in the other language. The screen says
 * what's happening from the tap: saving and downloading Spanish take a few seconds on a phone.
 */
export async function saveLanguage(session: Session, locale: Locale) {
  const shown = locale !== getLocale() ? showSwitching(locale) : null;
  try {
    await api.patch("/me", { locale });
    // Saved with them for next time (also the copy kept for no signal), before the reload.
    await session.refresh();
  } catch (error) {
    shown?.hide();
    throw error;
  }
  if (!(await switchLocale(locale))) shown?.hide();
}

export function LanguageCard() {
  const session = useSession();
  const current = getLocale();
  const save = useMutation({ meta: { inline: true }, mutationFn: (locale: Locale) => saveLanguage(session, locale) });
  return (
    <div className="set-item">
      <span className="set-item-label" id="language-title">{t("Language")}</span>
      <div className="segmented" role="group" aria-labelledby="language-title">
        {(["en", "es"] as const).map((locale) => (
          <button key={locale} type="button" lang={locale} aria-pressed={current === locale} disabled={save.isPending} onClick={() => save.mutate(locale)}>
            {LOCALE_NAMES[locale]}
            {locale === "es" && <BetaTag />}
          </button>
        ))}
      </div>
      <span className="hint">{t("Every screen, with your notifications and the emails Crewtavo sends you. What people type, like a client's notes or a chat message, stays as they wrote it.")}</span>
      <SpanishBetaNote />
      <FormError error={save.error} />
    </div>
  );
}
