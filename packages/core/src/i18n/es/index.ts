/**
 * The Spanish catalog (Latin American and US Spanish, tú in the app): see GLOSSARY.md before
 * writing a line. The API loads all of it at start-up. The web app never imports this file: it
 * downloads Spanish a part at a time, the lines each area's screens show (web.ts,
 * apps/web/src/lib/spanish.ts, scripts/spanishParts.mjs), only for someone using Spanish, and the
 * service worker keeps them for when there's no signal. A line goes in the file of its area; where it
 * is makes no difference to what downloads when.
 */
import { addCatalog } from "../index";
import { addPatterns } from "../patterns";
import ai from "./ai";
import appPanels from "./appPanels";
import api from "./api";
import apiErrors from "./apiErrors";
import apps from "./apps";
import assistants from "./assistants";
import automations from "./automations";
import beta from "./beta";
import booking from "./booking";
import bookingLinks from "./bookingLinks";
import calendarShares from "./calendarShares";
import bookingAdmin from "./bookingAdmin";
import careers from "./careers";
import clientErrors from "./clientErrors";
import clients from "./clients";
import common from "./common";
import demo from "./demo";
import core from "./core";
import database, { DATABASE_ERRORS, DATABASE_WORDS } from "./database";
import dispatch from "./dispatch";
import documents from "./documents";
import drive from "./drive";
import equipment from "./equipment";
import field from "./field";
import files from "./files";
import finance from "./finance";
import forms from "./forms";
import guides from "./guides";
import hosting from "./hosting";
import hub from "./hub";
import inbox from "./inbox";
import integrations from "./integrations";
import inventory from "./inventory";
import marketing from "./marketing";
import jobs from "./jobs";
import messages from "./messages";
import materials from "./materials";
import measure from "./measure";
import metrics from "./metrics";
import notify from "./notify";
import office from "./office";
import paving from "./paving";
import print from "./print";
import publicPages from "./publicPages";
import recurrence from "./recurrence";
import roofing from "./roofing";
import sales from "./sales";
import server from "./server";
import settings from "./settings";
import setup from "./setup";
import shared from "./shared";
import snow from "./snow";
import subs from "./subs";
import tavo from "./tavo";
import team from "./team";
import timesheets from "./timesheets";
import visit from "./visit";
import { ACTIVITY, SEARCH } from "./activity";
import { API_ERRORS } from "./apiPatterns";
import { ERRORS } from "./errors";
import { LINES } from "./lines";
import { NOTICE_WORDS, NOTICES, SERVER_NOTICES } from "./notices";

/** By area, so each line is read in the screen it's for. */
export const parts = { ai, api, apiErrors, appPanels, apps, assistants, automations, beta, booking, bookingAdmin, bookingLinks, calendarShares, careers, clientErrors, clients, common, core, database, dispatch, documents, drive, equipment, field, files, finance, forms, guides, hosting, hub, inbox, integrations, inventory, jobs, marketing, materials, measure, messages, metrics, notify, office, paving, print, publicPages, recurrence, roofing, sales, server, settings, setup, shared, snow, subs, tavo, team, timesheets, visit, demo };

let installed = false;

/** Makes Spanish available to t(), translator("es"), translateNotice, translateError and translateLine. */
export function installSpanish() {
  if (installed) return;
  installed = true;
  for (const lines of Object.values(parts)) addCatalog("es", lines);
  addPatterns("es", { notices: [...NOTICES, ...SERVER_NOTICES], errors: [...ERRORS, ...DATABASE_ERRORS, ...API_ERRORS], lines: LINES, activity: ACTIVITY, search: SEARCH, words: { ...NOTICE_WORDS, ...DATABASE_WORDS } });
}
