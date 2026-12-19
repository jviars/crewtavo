/**
 * Spanish, a part at a time. The whole catalog is about 600 KB compressed, so someone using Spanish
 * first downloads the lines the app's first file can show (the frame, signing in, the shared
 * helpers) and those many areas share, with the tables errors and notices are read by; then each
 * area's part (Settings, Roofing, the client's pages…) as one of its screens downloads. A screen
 * loaded with spanishLoad doesn't show until its part is in, so it never opens in English and turns
 * Spanish. Fetching a screen ahead (routes.tsx prefetchScreens) fetches its part too, so the phone
 * keeps both for when there's no signal.
 *
 * Which lines are whose is read from the code by the build (scripts/spanishParts.mjs); the
 * development server and the tests load them all at once. English loads none of this.
 */
import { addCatalog, getLocale, watchMissing, type Catalog } from "@crewtavo/core/i18n";
import { first, screens } from "virtual:spanish-parts";

/** How long a screen waits for its lines before showing without them (one bar of signal can take a minute). */
const LINES_WAIT_MS = 4000;

/** A download kept once it's under way; one that failed is tried again the next time it's asked for. */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | undefined;
  return () =>
    (loading ??= load().catch((error: unknown) => {
      loading = undefined;
      throw error;
    }));
}

const add = (lines: Catalog) => addCatalog("es", lines);
const patterns = once(() => import("@crewtavo/core/i18n/es/web"));
const firstLines = once(() => first().then((module) => add(module.default)));
const screenLines = new Map<string, () => Promise<void>>();
/** A screen's area's part: the same file for every screen of the area, added once. */
function linesOf(screen: string): Promise<void> {
  const load = screens[screen];
  if (!load) return Promise.resolve();
  let loading = screenLines.get(screen);
  if (!loading) screenLines.set(screen, (loading = once(() => load().then((module) => add(module.default)))));
  return loading();
}

/**
 * The screens downloaded so far, opened or only fetched ahead: Spanish that starts later brings
 * their lines too. When the app itself turns Spanish (setup's question, a client's page), both: a
 * screen fetched ahead may open from what's already downloaded (Home is kept once fetched). When an
 * English screen only shows something in Spanish (the message a sub who reads it will get), the
 * opened ones: the lines of the screen it's on, not of every screen it might go to.
 */
const opened = new Set<string>();
const fetchedAhead = new Set<string>();
let ahead = false;

/** Fetches screens ahead (routes.tsx prefetchScreens), counted apart from the ones opened. */
export function fetchAhead<T>(fetch: () => T): T {
  ahead = true;
  try {
    return fetch();
  } finally {
    ahead = false;
  }
}

/**
 * What lib/i18n.tsx loadSpanish waits for before the app is in Spanish: the first lines, with the
 * tables, and the parts of the screens already downloaded. `opened` for Spanish shown on an English
 * screen (lib/i18n.tsx useTranslatorFor): the parts of the screens opened only.
 */
export async function startSpanish(which: "downloaded" | "opened" = "downloaded"): Promise<{ installSpanish: () => void }> {
  const parts = which === "opened" ? [...opened] : [...opened, ...fetchedAhead];
  const [loaded] = await Promise.all([patterns(), firstLines(), ...parts.map(linesOf)]);
  if (import.meta.env.DEV || import.meta.env.MODE === "spanish-test") watchInDevelopment();
  return loaded;
}

/**
 * A screen's code, with its area's Spanish when the app is in Spanish: both download together, and
 * the screen waits for its lines a few seconds at most, then shows with English where they'd be
 * rather than sit blank.
 */
export function spanishLoad<M>(screen: string, load: () => Promise<M>): () => Promise<M> {
  return async () => {
    (ahead ? fetchedAhead : opened).add(screen);
    if (getLocale() !== "es") return load();
    const lines = linesOf(screen).catch(() => undefined);
    const [module] = await Promise.all([load(), Promise.race([lines, new Promise((resolve) => setTimeout(resolve, LINES_WAIT_MS))])]);
    return module;
  };
}

let watching = false;
/**
 * In development and in the browser tests' Spanish build: a line shown in English though the
 * catalog has it is said in the console, naming its file, so a screen that didn't load it is found
 * (English that arrives as data, which reading the code can't place). Nothing of this ships.
 */
function watchInDevelopment() {
  if (watching) return;
  watching = true;
  // Watched from now, while the whole catalog downloads to say which are lines: the first screen
  // draws meanwhile.
  const missed = new Set<string>();
  let fileOf: Map<string, string> | undefined;
  const tell = (key: string) => {
    const file = fileOf?.get(key);
    if (file) console.error(`Spanish line not loaded on this screen: "${key}" (es/${file}.ts). scripts/spanishParts.mjs didn't find it in the screen's code.`);
  };
  watchMissing((key) => {
    if (missed.has(key)) return;
    missed.add(key);
    tell(key);
  });
  void import("@crewtavo/core/i18n/es").then(({ parts }) => {
    fileOf = new Map();
    for (const [file, lines] of Object.entries(parts)) for (const key of Object.keys(lines)) fileOf.set(key, file);
    missed.forEach(tell);
  });
}
