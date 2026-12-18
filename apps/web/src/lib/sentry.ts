/**
 * The parts of the Sentry browser SDK that monitoring.ts uses, imported by name so the bundler
 * leaves out tracing, replays and feedback. Loaded on demand; nothing else should import it.
 */
import { anonymizeEvent, SENTRY_DATA_COLLECTION, scrubEvent } from "@crewtavo/core/privacy";
import { eventStillStarting } from "@crewtavo/core/stillStarting";
import {
  breadcrumbsIntegration,
  browserApiErrorsIntegration,
  captureException,
  dedupeIntegration,
  eventFiltersIntegration,
  functionToStringIntegration,
  getClient,
  globalHandlersIntegration,
  httpContextIntegration,
  init,
  linkedErrorsIntegration,
} from "@sentry/browser";
import { routes } from "@/routes";
import type { MonitoringConfig } from "./monitoring";
import { safeBreadcrumb, safeEvent, type Site } from "./reportSafe";

export { captureException };

/** Off again once reports are turned off for a page already open (stop): nothing more leaves it. */
let on = false;

export function start({ dsn, environment, release, anonymous }: MonitoringConfig) {
  const site: Site = { origin: location.origin, routes };
  on = true;
  init({
    dsn,
    environment,
    release: release ?? undefined,
    dataCollection: SENTRY_DATA_COLLECTION,
    // Errors and the breadcrumbs that explain them; no sessions, tracing or replays.
    defaultIntegrations: false,
    integrations: [
      eventFiltersIntegration(),
      functionToStringIntegration(),
      browserApiErrorsIntegration(),
      breadcrumbsIntegration(),
      globalHandlersIntegration(),
      linkedErrorsIntegration(),
      dedupeIntegration(),
      httpContextIntegration(),
    ],
    // A view transition that's skipped or cut short by the next navigation rejects; that's normal.
    ignoreErrors: [/Transition was aborted because of invalid state/, /Transition was skipped/],
    // What led up to an error, by kind only: an element's tag and role, a screen's route, a request's
    // area. Never what the page showed (a button's label names a client) or an address as it was.
    beforeBreadcrumb: (crumb, hint) => safeBreadcrumb(crumb, hint, site),
    beforeSend: (event) => {
      if (!on) return null;
      // A page that was open while the server updated: it comes back by itself, so it isn't a bug.
      if (eventStillStarting(event)) return null;
      // The page as its route ("/book/:company/:form"), then emails, phone numbers and tokens masked.
      const safe = scrubEvent(safeEvent(event, site));
      // To Crewtavo's own tracker, this server's web address is taken out wherever it appears.
      return anonymous ? anonymizeEvent(safe, [location.host]) : safe;
    },
  });
}

/** Reports were turned off while this page was open: nothing more is sent from it. */
export function stop() {
  on = false;
  void getClient()?.close();
}
