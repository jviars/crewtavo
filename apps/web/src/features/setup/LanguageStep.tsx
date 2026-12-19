/**
 * Setup's first question, while people may choose a language (Onboard-00-Language on the design
 * canvas): English (US) or Español, with the world turning beside it. Picking one shows the screen
 * in it at once (previewLocale); Continue keeps it, and everything after it is in it. A phone or
 * browser set to Spanish starts on Español, as an offer: nothing is kept until Continue.
 *
 * Who keeps it is up to the page asking: a new instance's owner has no account yet, so it's kept as
 * a pick at sign-in (SetupPage), and saved with them as they sign in; someone signed up already
 * saves it on their profile (OnboardingPage).
 */
import { useEffect, useReducer, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { BetaTag, SpanishBetaLine } from "@/components/SpanishBeta";
import { getLocale, phoneSpeaksSpanish, pickedAtSignIn, previewLocale, t, type Locale } from "@/lib/i18n";
import { LOCALES } from "@crewtavo/core/i18n";
import { SetupFrame, SetupTitle } from "./SetupFrame";
import o from "./Onboard.module.css";

/** Each choice in its own language, whatever the screen is in. */
const OPTION: Record<Locale, { name: string; text: string }> = {
  // i18n-ignore: each language's own words, so someone who reads only one of them finds theirs
  en: { name: "English (US)", text: "Every screen, email and notification." },
  // i18n-ignore: each language's own words
  es: { name: "Español", text: "Cada pantalla, correo y aviso." },
};

/** The title in the other language, under the one the screen is in. */
const OTHER_TITLE: Record<Locale, string> = {
  // i18n-ignore: the title in the language the screen isn't in
  en: "Choose your language",
  // i18n-ignore: the title in the language the screen isn't in
  es: "Elige tu idioma",
};

/** Where the stage's two messages sit (a phone's band is smaller). */
const PHONE = "(max-width: 900px)";

function usePhone() {
  const [on, setOn] = useState(() => window.matchMedia(PHONE).matches);
  useEffect(() => {
    const query = window.matchMedia(PHONE);
    const changed = () => setOn(query.matches);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  return on;
}

/** What to start on: a language picked a moment ago here (coming Back), else the phone's, else the screen's. */
const startingChoice = (): Locale => pickedAtSignIn() ?? (phoneSpeaksSpanish() ? "es" : getLocale());

export function LanguageStep({ onChoose, onSignOut }: { onChoose: (locale: Locale) => void | Promise<void>; onSignOut?: () => void }) {
  const [choice, setChoice] = useState<Locale>(startingChoice);
  const [busy, setBusy] = useState(false);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const phone = usePhone();

  // The screen follows the choice: Spanish is loaded for it the first time.
  useEffect(() => {
    let live = true;
    void previewLocale(choice).then(() => {
      if (live) redraw();
    });
    return () => {
      live = false;
    };
  }, [choice]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await onChoose(choice);
    } catch {
      setBusy(false);
    }
  }

  const shown = getLocale();
  const other: Locale = shown === "es" ? "en" : "es";
  return (
    <SetupFrame at="language" onSignOut={onSignOut} stage={phone ? undefined : <World choice={choice} size={440} />} caption={t("Everyone picks their own: your crew and your clients can use the other one.")}>
      <form onSubmit={submit}>
        {phone && (
          <div className={o.lgBand} aria-hidden="true">
            <World choice={choice} size={176} />
          </div>
        )}
        <p className={o.lgHello}>
          <Icon name="globe" size={15} />
          {/* i18n-ignore: a welcome in both languages, before either is chosen */}
          <span lang="en">Welcome</span> · <span lang="es">Bienvenido</span>
        </p>
        <SetupTitle>
          {t("Choose your language")}
          {/* The space keeps the two apart for screen readers; the line break is the CSS. */}{" "}
          <span className={o.lgOther} lang={other}>{OTHER_TITLE[other]}</span>
        </SetupTitle>
        <p className={o.lead}>{t("Setup and everything after it will be in this language. You can change it later in your profile.")}</p>
        <fieldset className={o.lgOpts}>
          <legend className="sr-only">{t("Language · Idioma")}</legend>
          {LOCALES.map((l) => (
            <label key={l} className={o.lgOpt} data-on={choice === l || undefined} lang={l}>
              <input type="radio" name="language" value={l} checked={choice === l} onChange={() => setChoice(l)} />
              <span className={o.lgCode} aria-hidden="true">{l.toUpperCase()}</span>
              <span className={o.lgTxt}>
                <b>{OPTION[l].name}{l === "es" && <BetaTag />}</b>
                <small>{OPTION[l].text}</small>
              </span>
              <span className={o.lgTick} aria-hidden="true"><Icon name="check" size={14} /></span>
            </label>
          ))}
        </fieldset>
        <div className={o.acts}>
          <Button type="submit" variant="primary" loading={busy}>{t("Continue")}<Icon name="arrowRight" size={18} /></Button>
        </div>
        {choice === "es" && (
          <p className={o.help}>
            <Icon name="alert" size={15} />
            <span><SpanishBetaLine /></span>
          </p>
        )}
      </form>
    </SetupFrame>
  );
}

/** The world turning, with a message in each language beside it: the one picked stands out. */
function World({ choice, size }: { choice: Locale; size: number }) {
  return (
    <div className={o.lgWorld} style={{ "--size": `${size}px` } as CSSProperties}>
      <Globe size={size} />
      {/* i18n-ignore: the same message in each language, to show what changes */}
      <span className={o.lgBub} data-at="en" data-on={choice === "en" || undefined} lang="en"><b>EN</b>Visit moved to Thursday</span>
      {/* i18n-ignore: the same message in each language */}
      <span className={o.lgBub} data-at="es" data-on={choice === "es" || undefined} lang="es"><b>ES</b>Visita movida al jueves</span>
    </div>
  );
}

/** The Americas to start, where Crewtavo's English and Spanish are spoken. */
const START = 6.32;
/** About one turn every 26 seconds. */
const TURN_PER_MS = 0.00024;
type Rgb = [number, number, number];

/** A CSS color the page resolved (in any form: hex, rgb(), oklch()) as cobe's red, green and blue from 0 to 1. */
function rgbOf(color: string, fallback: Rgb): Rgb {
  const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!paint) return fallback;
  paint.fillStyle = color;
  paint.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = paint.getImageData(0, 0, 1, 1).data;
  return [r / 255, g / 255, b / 255];
}

/**
 * A dotted globe drawn with WebGL (cobe, loaded only here). Still for anyone who'd rather have less
 * motion, and nothing at all where WebGL can't run: the question works without it.
 */
function Globe({ size }: { size: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let live = true;
    let frame = 0;
    let globe: { update: (state: { phi: number }) => void; destroy: () => void } | null = null;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    void import("cobe")
      .then(({ default: createGlobe }) => {
        if (!live) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        // The theme's own colors (light or dark), which the canvas's style resolves: the land in ink,
        // the sea in the surface color, the places in green.
        const css = getComputedStyle(canvas);
        const ink = rgbOf(css.color, [0.059, 0.165, 0.208]);
        const sea = rgbOf(css.outlineColor, [1, 1, 1]);
        const green = rgbOf(css.textDecorationColor, [0.231, 0.49, 0.137]);
        canvas.width = size * dpr;
        canvas.height = size * dpr;
        globe = createGlobe(canvas, {
          devicePixelRatio: dpr, width: size * dpr, height: size * dpr, phi: START, theta: 0.28,
          dark: 0, diffuse: 1.1, shading: 0, mapSamples: 20000, mapBrightness: 2.6, mapFade: 0.22,
          baseColor: sea, mapColor: ink, markerColor: green, glowColor: sea,
          markers: [
            { location: [32.78, -96.8], size: 0.05 }, { location: [34.05, -118.24], size: 0.04 }, { location: [25.76, -80.19], size: 0.04 },
            { location: [19.43, -99.13], size: 0.05 }, { location: [40.71, -74.0], size: 0.04 }, { location: [4.71, -74.07], size: 0.04 }, { location: [18.47, -66.1], size: 0.035 },
          ],
          arcs: [{ from: [32.78, -96.8], to: [19.43, -99.13] }, { from: [25.76, -80.19], to: [4.71, -74.07] }],
          arcColor: green, arcWidth: 0.6, arcHeight: 0.25, markerElevation: 0.01,
        });
        const began = performance.now();
        const turn = (now: number) => {
          globe?.update({ phi: START + (now - began) * TURN_PER_MS });
          frame = requestAnimationFrame(turn);
        };
        if (still) globe.update({ phi: START });
        else frame = requestAnimationFrame(turn);
      })
      .catch(() => {
        // No WebGL, or cobe couldn't be loaded: the question is the same without the world.
        if (live) setFailed(true);
      });
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      globe?.destroy();
    };
  }, [size]);
  if (failed) return null;
  return <canvas ref={ref} className={o.lgGlobe} aria-hidden="true" />;
}
