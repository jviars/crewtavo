/** Work that finishes after the response: the promise keeps running in the server process. */
import type { Context } from "hono";
import type { AppEnv } from "../env";
import { processAutomations } from "../services/automations";
import { processCampaigns } from "../services/campaigns";
import { deliverConnectionOutbox } from "../services/connections";
import { processPostcards } from "../services/postcards";
import { deliverWebhooks } from "../services/webhooks";
import { appUrl } from "./http";
import { reportError } from "./monitoring";

/** Work started after a response and not finished yet: stopping the server waits for it (server.ts). */
const underWay = new Set<Promise<void>>();

export function runInBackground(c: Context<AppEnv>, work: Promise<unknown>) {
  const running: Promise<void> = work
    .then(
      () => undefined,
      (error: unknown) => {
        console.error("Background task failed", error);
        reportError(error, { background: true });
      },
    )
    .finally(() => underWay.delete(running));
  underWay.add(running);
}

/** How much work started after a response is still running. */
export const backgroundUnderWay = () => underWay.size;

/** Resolves once the work running now has finished, however it ends (for tests). */
export const backgroundSettled = () => Promise.all([...underWay]);

const lastKick = new Map<string, number>();

/** Process a company's due automation runs soon after something happened. Throttled per company. */
export function kickAutomations(c: Context<AppEnv>, companyId: string) {
  const now = Date.now();
  if (now - (lastKick.get(companyId) ?? 0) < 1500) return;
  lastKick.set(companyId, now);
  runInBackground(c, processAutomations(c.env, { companyId, limit: 25, baseUrl: appUrl(c) }));
}

export function kickCampaign(c: Context<AppEnv>, campaignId: string) {
  runInBackground(c, processCampaigns(c.env, { campaignId, baseUrl: appUrl(c) }));
}

/** A postcard campaign just sent makes its first cards now, not at the next minute. */
export function kickPostcards(c: Context<AppEnv>, campaignId: string) {
  runInBackground(c, processPostcards(c.env, { campaignId }));
}

const lastWebhookKick = new Map<string, number>();

/** Send a company's due webhooks now (the API just added something), not at the next minute. Throttled per company. */
export function kickWebhooks(c: Context<AppEnv>, companyId: string) {
  const now = Date.now();
  if (now - (lastWebhookKick.get(companyId) ?? 0) < 1000) return;
  lastWebhookKick.set(companyId, now);
  runInBackground(c, deliverWebhooks(c.env, { companyId, limit: 20 }));
}

let connectionsSending = false;
let connectionsAgain = false;

/** Send what's waiting for connected businesses now (something was just queued), not at the next minute: one round at a time, and once more if more came meanwhile. */
export function kickConnections(c: Context<AppEnv>) {
  if (connectionsSending) {
    connectionsAgain = true;
    return;
  }
  connectionsSending = true;
  const round = async () => {
    try {
      do {
        connectionsAgain = false;
        await deliverConnectionOutbox(c.env, undefined, Date.now() + 15_000);
      } while (connectionsAgain);
    } finally {
      connectionsSending = false;
    }
  };
  runInBackground(c, round());
}
