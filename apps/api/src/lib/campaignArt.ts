/**
 * Where a designed campaign email's pictures are read from: copies frozen under the campaign when it
 * was written (services/assistantCampaigns.ts freezeEmailArt), served by this Crewtavo
 * (routes/assistantCampaigns.ts). The send allows a picture only from here, so the address is built
 * in one place.
 */
import type { Env } from "../env";

const trimmed = (base: string) => base.trim().replace(/\/+$/, "");

/** One frozen picture's public address. */
export function campaignArtUrl(base: string, companyId: string, campaignId: string, file: string): string {
  return `${trimmed(base)}/api/public/campaign-art/${companyId}/${campaignId}/${file}`;
}

/** The address prefixes this campaign's frozen pictures may have: under APP_URL, and under the address a send was started from. */
export function campaignArtBases(env: Env, baseUrl: string | null | undefined, companyId: string, campaignId: string): string[] {
  const bases = [env.APP_URL, baseUrl].filter((base): base is string => typeof base === "string" && /^https?:\/\//i.test(base.trim()));
  return [...new Set(bases.map((base) => campaignArtUrl(base, companyId, campaignId, "")))];
}
