// The browser tests' Spanish build (`vite build --mode spanish-test`, see playwright.config.ts) turns Spanish on
// here. Vite replaces import.meta.env.MODE when it builds, so the real build (mode production) drops this line.
// Keep this the first import of main.tsx: it must run before lib/i18n reads the language choice.
import { setLanguageChoice } from "@crewtavo/core/i18n";

if (import.meta.env.MODE === "spanish-test") setLanguageChoice(true);
