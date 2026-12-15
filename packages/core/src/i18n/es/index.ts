/**
 * The Spanish catalog (Latin American and US Spanish, tú in the app): see GLOSSARY.md before
 * writing a line. The web app loads it as its own file, only for someone using Spanish, and the
 * service worker keeps it for when there's no signal; the API loads it at start-up.
 */
import { addCatalog } from "../index";
import { addPatterns } from "../patterns";
import automations from "./automations";
import beta from "./beta";
import booking from "./booking";
import clientErrors from "./clientErrors";
import clients from "./clients";
import common from "./common";
import documents from "./documents";
import field from "./field";
import hub from "./hub";
import inbox from "./inbox";
import jobs from "./jobs";
import messages from "./messages";
import measure from "./measure";
import office from "./office";
import print from "./print";
import publicPages from "./publicPages";
import recurrence from "./recurrence";
import sales from "./sales";
import server from "./server";
import settings from "./settings";
import setup from "./setup";
import shared from "./shared";
import team from "./team";
import visit from "./visit";
import { ACTIVITY, SEARCH } from "./activity";
import { ERRORS } from "./errors";
import { LINES } from "./lines";
import { NOTICE_WORDS, NOTICES } from "./notices";

/** By area, so each line is read in the screen it's for. */
export const parts = { automations, beta, booking, clientErrors, clients, common, documents, field, hub, inbox, jobs, messages, measure, office, print, publicPages, recurrence, sales, server, settings, setup, shared, team, visit };

let installed = false;

/** Makes Spanish available to t(), translator("es"), translateNotice, translateError and translateLine. */
export function installSpanish() {
  if (installed) return;
  installed = true;
  for (const lines of Object.values(parts)) addCatalog("es", lines);
  addPatterns("es", { notices: NOTICES, errors: ERRORS, lines: LINES, activity: ACTIVITY, search: SEARCH, words: NOTICE_WORDS });
}
