/**
 * Translate, on someone else's words: a team chat message, a client's text. One tap asks the
 * business's AI (POST /ai/translate/read) for them in the language the reader uses Crewtavo in,
 * and the message then shows its translation, with Show original under it. Offered only to someone
 * with an AI to ask (GET /ai/ready: their own ChatGPT plan, the company's key, or the server's).
 *
 * Where a message looks like it's in the other language (looksLike), "See translation" waits under
 * it, as messaging apps do; anywhere else in chat, Translate is in the message's menu. Nothing is
 * saved: a translation is kept for the visit, and asked for again after an edit.
 *
 * Notes about a job have it under them too (Translatable), on the screens a crew and a subcontractor
 * work from and where the office reads what they wrote. It's the only AI a subcontractor has.
 */
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Icon } from "@/components/ui/Icon";
import { api } from "./api";
import { errorMessage } from "./errors";
import { getLocale, t, type Locale } from "./i18n";
import { useSession } from "./session";

/** Whether this person has an AI to ask: false until the server says so, so nothing offers what can't answer. */
export function useAiReady(): boolean {
  const session = useSession();
  const ready = useQuery({
    queryKey: ["ai-ready", session.company.id],
    queryFn: () => api.get<{ ready: boolean }>("/ai/ready"),
    staleTime: 5 * 60_000,
    meta: { silent: true },
  });
  return ready.data?.ready === true;
}

// Words that are one language's and hardly ever the other's, in a business's messages. Not "no",
// "me", "a", "hay" (a lawn crew's hay), "va" (Virginia), "mi", "su", "tu" or "ok", which both use.
const SPANISH = new Set(
  ("el la los las del de que y es en por para con una uno pero como muy hoy mañana gracias hola buenos buenas días dias noches tarde " +
    "está esta están estan estoy estamos voy vamos tengo tiene tienen puedo puede aquí aqui allí alli ahí ahi también tambien porque " +
    "cuando dónde donde qué que cómo cuándo bien sí si señor señora necesito necesita listo lista terminé termine terminamos llegué llegue " +
    "llego salgo ahorita nada todo todos yo nosotros ustedes usted nuestro este eso esto ese favor trabajo casa lluvia mañana sábado lunes " +
    "muchas muchos mucho cuánto cuanto cuesta perfecto vemos nos claro gusto pago factura precio semana jueves viernes martes miércoles " +
    "domingo cita venir vienen hora disculpe perdón saludos entendido ").split(" ").filter(Boolean),
);
const ENGLISH = new Set(
  ("the and is are to of you we i it this that be at have has will can not with for on my your our there here what when where how " +
    "thanks thank hello hi yes done just need get got going they them he she was were would should could about from but all good " +
    "today tomorrow please been did does don't didn't can't won't i'm i'll we're it's see sure great come coming morning instead " +
    "much week monday tuesday wednesday thursday friday saturday sunday invoice bill price").split(" "),
);

/**
 * Which of Crewtavo's languages some words look like they're in, or null when they don't say
 * (a name, "OK", a number). Only a guess, to offer a translation where one is likely wanted.
 */
export function looksLike(text: string): Locale | null {
  const words = text
    .toLowerCase()
    .replace(/<[^>]*>|https?:\/\/\S+|@\w+/g, " ")
    .match(/[a-záéíóúüñ']+/g);
  if (!words?.length) return null;
  let hits = 0;
  let en = 0;
  for (const word of words) {
    if (SPANISH.has(word)) hits++;
    if (ENGLISH.has(word.replace(/'.*$/, "")) || ENGLISH.has(word)) en++;
  }
  // Spanish's own letters add to its words but never decide alone: "Call José", "Ask Muñoz".
  const es = hits + (hits > 0 && /[ñ¿¡]|[a-z][áéíóú]|[áéíóú][a-z]/.test(text.toLowerCase()) ? 1 : 0);
  // One word says enough on its own ("Gracias"); more need two ("LA traffic", "En route" don't).
  // The short ones this leaves ("Ok gracias") have Translate in the menu or beside the time.
  const enough = Math.min(2, words.length);
  if (es >= enough && es > en) return "es";
  if (en >= enough && en > es) return "en";
  return null;
}

/** Whether to suggest "See translation" under these words: they look like the language the reader isn't using. */
export const otherLanguage = (text: string | null | undefined) => {
  const language = text ? looksLike(text) : null;
  return language !== null && language !== getLocale();
};

/**
 * Whether to offer it under a note, which has no menu to find it in: where it looks like the other
 * language, and, to someone reading in Spanish, where it doesn't say. Offices write short
 * ("Lock gate after. Call Dana first"), and what a Spanish screen shows of theirs is mostly English.
 */
export const noteToTranslate = (text: string) => otherLanguage(text) || (getLocale() !== "en" && looksLike(text) === null && (text.match(/\p{L}{2,}/gu)?.length ?? 0) > 2);

export interface Translation {
  /** The translation to show in place of the words, while it's showing. */
  text: string | null;
  showing: boolean;
  /** Ask for it (once: it's kept for the visit) and show it. */
  show: () => void;
  hide: () => void;
  loading: boolean;
  error: Error | null;
  /** The words were in the reader's language already. */
  same: boolean;
  retry: () => void;
}

/** One message's translation. `id` names the words as they are now (a message's id and when it was last edited). */
export function useTranslation(id: string, words: string | null | undefined): Translation {
  const [showing, setShowing] = useState(false);
  const locale = getLocale();
  const asked = useQuery({
    queryKey: ["translation", locale, id],
    queryFn: () => api.post<{ text?: string; same: boolean }>("/ai/translate/read", { text: words }),
    enabled: showing && Boolean(words),
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    // Each ask is counted: one that failed is asked again only with Try again, never by coming back to the window.
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // Nor by the banner for a restart (RestartBanner): the AI failing looks like one to it.
    meta: { asked: true },
  });
  const same = asked.data?.same === true;
  return {
    text: showing && asked.data?.text && !same ? asked.data.text : null,
    showing,
    show: () => setShowing(true),
    hide: () => setShowing(false),
    // Waiting for a connection counts too: there's nothing to show yet.
    loading: showing && (asked.isFetching || asked.isPending),
    error: showing ? (asked.error as Error | null) : null,
    same: showing && same,
    retry: () => void asked.refetch(),
  };
}

/**
 * The line under a message: See translation when `offer`, then Translating…, the AI's
 * translation's Show original, or why it couldn't.
 */
export function TranslationLine({ translation, offer, className }: { translation: Translation; offer: boolean; className?: string }) {
  const line = `translate-line${className ? ` ${className}` : ""}`;
  if (!translation.showing) {
    return offer ? (
      <span className={line}>
        <button type="button" className="link-btn translate-offer" onClick={translation.show}>
          <Icon name="translate" size={13} />
          {t("See translation")}
        </button>
      </span>
    ) : null;
  }
  if (translation.loading) {
    return (
      <span className={line} role="status">
        <Icon name="translate" size={13} />
        {t("Translating…")}
      </span>
    );
  }
  if (translation.error) {
    return (
      <span className={`${line} translate-failed`} role="alert">
        {t("Couldn't translate it. {reason}", { reason: errorMessage(translation.error) })}{" "}
        <button type="button" className="link-btn" onClick={translation.retry}>{t("Try again")}</button>
      </span>
    );
  }
  if (translation.same) {
    return (
      <span className={line} role="status">
        {t("It's already in your language.")}{" "}
        <button type="button" className="link-btn" onClick={translation.hide}>{t("OK")}</button>
      </span>
    );
  }
  return (
    <span className={line}>
      <Icon name="translate" size={13} />
      {t("Translated by AI")} ·{" "}
      <button type="button" className="link-btn" onClick={translation.hide}>{t("Show original")}</button>
    </span>
  );
}

/** Something the office, a client or a crew wrote about a job, as `children` shows it, with See translation under it. */
export function Translatable({ words, children }: { words: string; children: (words: string) => ReactNode }) {
  const ready = useAiReady();
  const translation = useTranslation(`words:${words}`, words);
  return (
    <>
      {children(translation.text ?? words)}
      <TranslationLine translation={translation} offer={ready && noteToTranslate(words)} />
    </>
  );
}
