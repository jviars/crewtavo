/**
 * The web app's Spanish that every screen can meet, read by shape rather than by its own key: errors,
 * the bell's notices, the database's messages, the activity feed and document lines. The lines
 * themselves come a screen at a time (apps/web/src/lib/spanish.ts, scripts/spanishParts.mjs); the API
 * installs all of it at start-up (index.ts).
 */
import { addCatalog } from "../index";
import { addPatterns } from "../patterns";
import { ACTIVITY, SEARCH } from "./activity";
import { API_ERRORS } from "./apiPatterns";
import database, { DATABASE_ERRORS, DATABASE_WORDS } from "./database";
import { ERRORS } from "./errors";
import { LINES } from "./lines";
import { NOTICE_WORDS, NOTICES, SERVER_NOTICES } from "./notices";

let installed = false;

/** With these the app can be in Spanish: what translateNotice, translateError and translateLine read. */
export function installSpanish() {
  if (installed) return;
  installed = true;
  addCatalog("es", database);
  addPatterns("es", { notices: [...NOTICES, ...SERVER_NOTICES], errors: [...ERRORS, ...DATABASE_ERRORS, ...API_ERRORS], lines: LINES, activity: ACTIVITY, search: SEARCH, words: { ...NOTICE_WORDS, ...DATABASE_WORDS } });
}
