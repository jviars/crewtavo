/** Work that finishes after the response: the promise keeps running in the server process. */
import type { Context } from "hono";
import type { AppEnv } from "../env";
import { processAutomations } from "../services/automations";
import { processCampaigns } from "../services/campaigns";
import { processPostcards } from "../services/postcards";
import { deliverWebhooks } from "../services/webhooks";
import { appUrl } from "./http";
import { reportError } from "./monitoring";

export function runInBackground(c: Context<AppEnv>, work: Promise<unknown>) {
  void work.catch((error) => {
    console.error("Background task failed", error);
    reportError(error, { background: true });
  });
}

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
