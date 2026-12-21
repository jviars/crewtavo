/**
 * Sends one-off campaigns in small batches (every minute by cron, and right after Send), by email,
 * by text or both (campaigns.channels). Nothing goes while the company has Marketing uninstalled:
 * uninstalling puts its scheduled campaigns back to drafts and stops ones sending
 * (public.marketing_set_enabled), so installing it again sends nothing late.
 *
 * Emails: each is personalized, carries a one-click unsubscribe link and the company's address, and
 * every recipient's outcome is recorded. Its links go through the recipient's own tracked links,
 * and it carries their tracking image (services/automatedCampaigns.ts trackedLinks), so the
 * campaign's opens, clicks and the work it brought in can be counted. {{link}} is the client's
 * Client Hub home, where they can ask for work (a link that lasts a year, and a "Request work"
 * button on a line of its own).
 *
 * Texts (supabase/migrations/20261211130000_text_campaigns.sql): only to clients who agreed in
 * writing to marketing texts and whose number isn't stopped (public.campaign_text_audience), checked
 * again right before each one goes. Each starts with the business's name and ends with "Reply STOP
 * to opt out." (core campaignText); {{link}} is a short tracked link to their Client Hub. They go
 * about one a second, through the business's own Twilio or Quo, billed by the segment there, and
 * never between 9pm and 8am in the company's time zone: they wait for 8am while its emails go.
 * Each lands on the client's timeline, where Twilio's and Quo's reports mark it delivered or not,
 * and a reply lands in Messages as any text does.
 */
import { renderTemplate } from "@crewtavo/core";
import { escapeHtml } from "@crewtavo/core/postcards";
import { HUB_HOME_BUTTON, renderCampaignText, TEXT_LIMIT_MAX, textCampaignEstimate, textCampaignLink, textLinkSample, textProblems, trackableLinks, type CampaignChannel } from "@crewtavo/core/campaigns";
import { inTextQuietHours, marketingOn, textQuietHoursEnd } from "@crewtavo/core/marketing";
import { phoneMatchKey } from "@crewtavo/core/recipients";
import { formatter } from "@crewtavo/core/format";
import type { Env } from "../env";
import { firstName, renderDesignedEmail, renderEmail } from "../lib/email";
import { prepareDesignedEmail } from "../lib/designedEmail";
import { campaignArtBases } from "../lib/campaignArt";
import { mustWrite, noteFailedWrite } from "../lib/dbWrite";
import { clientTranslator, dbError, HttpError, must } from "../lib/http";
import { clientLink, KEPT_LINK } from "../lib/links";
import { reportError } from "../lib/monitoring";
import { emailReady, sendEmail, sendSms, smsReady } from "../lib/notify";
import { adminClient, type Db } from "../lib/supabase";
import { CAMPAIGN_LINK_DAYS, trackedLinks } from "./automatedCampaigns";
import { addedByAssistant, stoppedNumbers } from "./recipients";
import { companyAddress } from "./automations";
import { logoImage } from "./logo";
import { senderAddressProblem, tellAddressNeeded } from "./senderAddress";
import { noteTold } from "./stopLine";
import { noteRefusedText } from "./textsOff";
import { msg } from "@crewtavo/core/i18n";

const BATCH = 25;
const SPACING_MS = 550; // stays under typical provider rate limits (about 2 per second)
/** Texts go about one a second: a US 10DLC or toll-free number takes at least that, and a batch is a minute's worth at most. */
export const TEXT_BATCH = 25;
export const TEXT_SPACING_MS = 1000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function refreshCounts(admin: Db, campaignId: string) {
  const count = async (...statuses: string[]) =>
    (await admin.from("campaign_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", campaignId).in("status", statuses)).count ?? 0;
  // Recipients another run has claimed ('sending') aren't done yet either.
  const [sent, failed, unsent] = await Promise.all([count("sent"), count("failed"), count("pending", "sending")]);
  return { sent, failed, unsent };
}

/** How often, in emails, a batch writes its campaign's counts while it sends, so the page's header and progress move. */
const COUNTS_EVERY = 5;

/**
 * Writes a campaign's sent and failed counts from its recipients, whatever its status: a campaign
 * stopped partway keeps the counts of what went (the cancel route calls this too). Says the counts.
 */
export async function writeCampaignCounts(admin: Db, campaignId: string) {
  const counts = await refreshCounts(admin, campaignId);
  await noteFailedWrite(admin.from("campaigns").update({ sent_count: counts.sent, failed_count: counts.failed }).eq("id", campaignId), "write a campaign's counts", { campaign_id: campaignId });
  return counts;
}

// These change only recipients this run still holds (its claim's token): one another run has
// claimed since is that run's to email and record.

/** Put claimed recipients back for the next run (rate limited, or the run stopped before them). Kept, a claim runs out on its own. */
async function release(admin: Db, token: string, ids: number[]) {
  if (ids.length) await noteFailedWrite(admin.rpc("release_campaign_recipients", { p_token: token, p_ids: ids }), "let go of campaign recipients", { recipients: ids.length });
}

/**
 * What became of recipients. Thrown when it isn't saved, so the batch goes no further while the
 * database isn't taking writes. One whose email or text had been handed over stays claimed with
 * that noted (email_attempted_at, text_attempted_at), so the run that picks it up once its claim
 * runs out doesn't send it a second time.
 */
async function record(admin: Db, token: string, ids: number[], status: "sent" | "failed" | "skipped", reason?: string) {
  if (ids.length) await mustWrite(admin.rpc("finish_campaign_recipients", { p_token: token, p_ids: ids, p_status: status, p_error: reason }));
}

interface CampaignCompany {
  name: string;
  email: string | null;
  phone: string | null;
  address: Record<string, string>;
  timezone: string | null;
  settings: unknown;
}
interface SendingCampaign {
  id: string;
  company_id: string;
  subject: string;
  body: string;
  /** A designed (HTML) campaign body from a board piece; null for the plain-text kind. */
  html_body: string | null;
  channels: string[] | null;
  sms_body: string | null;
  company: CampaignCompany;
}
interface Tally {
  sent: number;
  failed: number;
  skipped: number;
  lost: number;
  /** Texts left waiting for 8am. */
  waiting: number;
}

/** Merge fields as they go into a designed (HTML) body: every value escaped, so it's text wherever it lands. */
function htmlVars<T extends Record<string, Record<string, string> | string>>(vars: T): T {
  return Object.fromEntries(
    Object.entries(vars).map(([key, value]) => [key, typeof value === "string" ? escapeHtml(value) : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, escapeHtml(v)]))]),
  ) as T;
}

export async function processCampaigns(env: Env, options: { campaignId?: string; baseUrl?: string | null } = {}) {
  const admin = adminClient(env);
  const baseUrl = options.baseUrl ?? env.APP_URL ?? null;
  const now = new Date().toISOString();

  // Scheduled campaigns whose time has come start sending, for companies with Marketing installed.
  let due = admin.from("campaigns").select("id, company:companies!inner(id)").eq("status", "scheduled").lte("scheduled_at", now).eq("company.settings->marketing->>enabled", "true").limit(100);
  if (options.campaignId) due = due.eq("id", options.campaignId);
  const { data: starting, error: dueError } = await due;
  if (dueError) throw new Error(dueError.message);
  if (starting?.length) {
    // Still scheduled, they start on the next run.
    await noteFailedWrite(admin.from("campaigns").update({ status: "sending", started_at: now }).in("id", starting.map((c) => c.id)).eq("status", "scheduled"), "start scheduled campaigns");
  }

  // Filtered in the query, so companies with Marketing uninstalled don't fill the batch.
  let query = admin
    .from("campaigns")
    .select("id, company_id, subject, body, html_body, channels, sms_body, company:companies!inner(name, email, phone, address, country, timezone, settings)")
    .eq("status", "sending")
    .eq("company.settings->marketing->>enabled", "true")
    .limit(5);
  if (options.campaignId) query = query.eq("id", options.campaignId);
  const { data: campaigns, error } = await query;
  if (error) throw new Error(error.message);

  const tally: Tally = { sent: 0, failed: 0, skipped: 0, lost: 0, waiting: 0 };
  // One campaign that goes wrong doesn't hold up the others in this run (they're other
  // companies', as often as not): each is tried, and the run then fails with the first error, as
  // it did, so the task's log and error monitoring still hear of it.
  let failure: { error: unknown } | null = null;
  for (const row of campaigns ?? []) {
    const campaign = row as unknown as SendingCampaign;
    try {
      await sendEmails(env, admin, campaign, baseUrl, tally);
      if (campaign.channels?.includes("sms")) await sendTexts(env, admin, campaign, baseUrl, tally);

      // The counts whatever its status (stopped meanwhile, it keeps what went); only one still sending is finished.
      const counts = await writeCampaignCounts(admin, campaign.id);
      if (counts.unsent === 0) {
        await noteFailedWrite(admin.from("campaigns").update({ status: "sent", finished_at: new Date().toISOString() }).eq("id", campaign.id).eq("status", "sending"), "mark a campaign sent", { campaign_id: campaign.id });
      }
    } catch (error) {
      console.error(`A campaign's batch stopped partway (${campaign.id})`, error);
      if (failure) reportError(error, { task: "campaigns", campaign_id: campaign.id });
      else failure = { error };
    }
  }
  if (failure) throw failure.error;
  const { waiting, ...rest } = tally;
  return { campaigns: campaigns?.length ?? 0, ...rest, ...(waiting ? { waiting } : {}) };
}

/** What's recorded for an email handed to the mail service by a run that never recorded how it went. */
const EMAIL_UNKNOWN = "It may have gone, but how it went wasn't recorded, so it isn't emailed again.";

/** A batch of a campaign's emails. */
async function sendEmails(env: Env, admin: Db, campaign: SendingCampaign, baseUrl: string | null, tally: Tally) {
  const company = campaign.company;
  // Runs overlap (Send, the every-minute task, other servers), so each claims its batch: a
  // recipient one run has claimed isn't emailed by another.
  const { data: recipients, error: claimError } = await admin.rpc("claim_campaign_recipients", { p_campaign: campaign.id, p_limit: BATCH, p_channel: "email" });
  if (claimError) throw new Error(claimError.message);
  const claimed = recipients ?? [];
  const token = claimed[0]?.claim_token ?? "";
  const rest = (index: number) => claimed.slice(index).map((r) => r.id);

  let next = 0; // the first recipient this run hasn't started on
  try {
    const canSend = claimed.length ? await emailReady(env, campaign.company_id) : false;
    // A campaign scheduled before the company's address was taken out: nothing goes without it
    // (services/senderAddress.ts), and the owners hear once why.
    const noAddress = claimed.length ? senderAddressProblem(company) : null;
    if (noAddress) await tellAddressNeeded(admin, campaign.company_id);
    for (const [index, r] of claimed.entries()) {
      next = index;
      // Handed to the mail service by a run that stopped before recording how it went, or that
      // couldn't record it: it may have gone, so it isn't emailed again.
      if (r.email_attempted_at) {
        await record(admin, token, [r.id], "failed", EMAIL_UNKNOWN);
        tally.failed++;
        continue;
      }
      if (!canSend || !baseUrl || noAddress) {
        await record(admin, token, [r.id], "failed", !baseUrl ? "APP_URL isn't set." : !canSend ? "Email isn't set up." : noAddress!);
        tally.failed++;
        continue;
      }
      if (index) await sleep(SPACING_MS);
      // Checked right before each email: Stop stops the rest, and people who unsubscribed after
      // the audience was taken aren't emailed.
      const [live, client] = await Promise.all([
        admin.from("campaigns").select("status").eq("id", campaign.id).maybeSingle(),
        r.client_id ? admin.from("clients").select("marketing_opt_out, locale").eq("id", r.client_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
      ]);
      if (live.error || client.error) {
        await release(admin, token, rest(index));
        break;
      }
      if (live.data?.status !== "sending") {
        await record(admin, token, rest(index), "skipped", "Campaign stopped");
        tally.skipped += claimed.length - index;
        break;
      }
      if (!r.client_id || !client.data || client.data.marketing_opt_out) {
        await record(admin, token, [r.id], "skipped", client.data ? "Unsubscribed" : "Client was deleted");
        tally.skipped++;
        continue;
      }
      const email = r.email ?? "";
      // The footer's words and the unsubscribe link read in the client's language; what the business wrote stays as written.
      const reads = clientTranslator(client.data.locale, company.settings);
      const vars = {
        client: { first_name: firstName(r.name), name: r.name ?? "" },
        company: { name: company.name, phone: company.phone ?? "" },
        link: await clientLink(env, baseUrl, { c: campaign.company_id, t: "client", id: r.client_id }, CAMPAIGN_LINK_DAYS),
      };
      const unsubscribe = await clientLink(env, baseUrl, { c: campaign.company_id, t: "unsub", id: r.client_id });
      // A designed campaign (html_body, from a board piece) renders its own HTML with the same
      // merge fields filled, its styles inlined and its links tracked; the plain one is as before.
      // Either way the footer's postal address, unsubscribe link and tracking image are added by
      // the pipeline, so nothing a design carries can drop them.
      const designed = typeof campaign.html_body === "string" && Boolean(campaign.html_body.trim());
      // Into HTML, what's filled in is words: a client's name written as markup shows as typed.
      const text = designed ? renderTemplate(campaign.html_body as string, htmlVars(vars)) : renderTemplate(campaign.body, vars);
      // A designed piece is cleaned as it's read, here, whoever wrote it: its pictures only this
      // campaign's own frozen copies, its links read from the same parse they're tracked from.
      const piece = designed ? prepareDesignedEmail(text, { bases: campaignArtBases(env, baseUrl, campaign.company_id, campaign.id) }) : null;
      const links = piece ? piece.links : trackableLinks(text);
      const tracked = trackedLinks(baseUrl, r.track_token, links);
      const message = piece
        ? renderDesignedEmail({
            html: piece,
            footer: [company.name, companyAddress(company.address)].filter(Boolean).join(" · "),
            unsubscribeUrl: unsubscribe,
            href: tracked.href,
            pixel: tracked.pixel,
            locale: reads.locale,
          })
        : renderEmail({
            companyName: company.name,
            logo: logoImage(baseUrl, campaign.company_id, company.settings),
            text,
            footer: [company.name, companyAddress(company.address)].filter(Boolean).join(" · "),
            unsubscribeUrl: unsubscribe,
            ...tracked,
            buttons: { [vars.link]: HUB_HOME_BUTTON },
            locale: reads.locale,
          });
      // The claim is renewed right before each email, with the links it carries (its tracked links
      // go only to these). A slow mail server can take minutes per message, so a batch can outlast
      // its claim; by now another run may have claimed this recipient, and then it's theirs to email.
      const { data: held, error: renewError } = await admin.rpc("renew_campaign_recipient", { p_id: r.id, p_token: token, p_links: links });
      if (renewError) {
        await release(admin, token, rest(index));
        break;
      }
      if (!held) {
        tally.lost++;
        continue;
      }
      // Noted before it goes, so a run that stops after this, or can't record how it went, never
      // emails them twice: without it, the claim running out would hand them to the next run.
      const { data: marked, error: markError } = await admin
        .from("campaign_recipients")
        .update({ email_attempted_at: new Date().toISOString() })
        .eq("id", r.id)
        .eq("claim_token", token)
        .eq("status", "sending")
        .select("id");
      if (markError) {
        await release(admin, token, rest(index));
        break;
      }
      if (!marked?.length) {
        tally.lost++;
        continue;
      }
      next = index + 1; // whatever happens to this email now, it isn't put back to go again
      const result = await sendEmail(env, {
        to: email,
        subject: renderTemplate(campaign.subject, vars),
        ...message,
        replyTo: company.email ?? undefined,
        fromName: company.name,
        // One-click unsubscribe (RFC 8058): mail apps POST to the API endpoint directly.
        headers: { "List-Unsubscribe": `<${unsubscribe.replace("/u/", "/api/public/unsubscribe/")}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      }, campaign.company_id);
      if (!result.sent && result.status === 429) {
        // Rate limited: this one (it didn't go) and the rest go next run.
        await noteFailedWrite(admin.from("campaign_recipients").update({ email_attempted_at: null }).eq("id", r.id).eq("claim_token", token), "put back a campaign email that didn't go", { campaign_id: campaign.id });
        await release(admin, token, rest(index));
        break;
      }
      await record(admin, token, [r.id], result.sent ? "sent" : "failed", result.sent ? undefined : (result.reason ?? "Not sent"));
      if (result.sent) tally.sent++;
      else tally.failed++;
      if ((index + 1) % COUNTS_EVERY === 0 && index + 1 < claimed.length) await writeCampaignCounts(admin, campaign.id);
    }
    next = claimed.length;
  } finally {
    // An error stopped the batch partway: the recipients it didn't get to go back now, not once
    // the claim runs out. (One whose email had started stays claimed: it may have gone.)
    await release(admin, token, rest(next));
  }
}

/** Why a client claimed for a campaign's text isn't texted after all, or null when it goes. */
function textSkip(client: { marketing_opt_out: boolean; sms_opt_out_at: string | null; marketing_texts_at: string | null; phone: string | null } | null, phone: string, stopped: boolean): string | null {
  if (!client) return "Client was deleted";
  if (client.marketing_opt_out) return "Unsubscribed";
  if (client.sms_opt_out_at || stopped) return "Texts are off";
  if (!client.marketing_texts_at) return "Their agreement to marketing texts was taken off";
  if (phoneMatchKey(client.phone) !== phoneMatchKey(phone)) return "Their number changed";
  return null;
}

/** A batch of a campaign's texts: none between 9pm and 8am in the company's time zone. */
const TEXT_UNKNOWN = "It may have gone, but how it went wasn't recorded, so it isn't texted again.";

async function sendTexts(env: Env, admin: Db, campaign: SendingCampaign, baseUrl: string | null, tally: Tally) {
  const company = campaign.company;
  const timeZone = company.timezone || "UTC";
  if (inTextQuietHours(new Date(), timeZone)) {
    tally.waiting++;
    return;
  }
  const { data: recipients, error: claimError } = await admin.rpc("claim_campaign_recipients", { p_campaign: campaign.id, p_limit: TEXT_BATCH, p_channel: "sms" });
  if (claimError) throw new Error(claimError.message);
  const claimed = recipients ?? [];
  const token = claimed[0]?.claim_token ?? "";
  const rest = (index: number) => claimed.slice(index).map((r) => r.id);

  let next = 0;
  try {
    const canText = claimed.length ? await smsReady(env, campaign.company_id) : false;
    for (const [index, r] of claimed.entries()) {
      next = index;
      if (!canText || !baseUrl) {
        await record(admin, token, [r.id], "failed", !baseUrl ? "APP_URL isn't set." : "Texting isn't set up.");
        tally.failed++;
        continue;
      }
      // Handed to the texting service by a run that stopped before recording how it went: it may
      // have gone, so it isn't texted again. Kept on the timeline, it went.
      if (r.text_attempted_at) {
        await record(admin, token, [r.id], r.message_id ? "sent" : "failed", r.message_id ? undefined : TEXT_UNKNOWN);
        if (r.message_id) tally.sent++;
        else tally.failed++;
        continue;
      }
      if (index) await sleep(TEXT_SPACING_MS);
      // A batch that runs into 9pm leaves the rest for the morning.
      if (inTextQuietHours(new Date(), timeZone)) {
        await release(admin, token, rest(index));
        tally.waiting++;
        break;
      }
      // Checked right before each text: Stop stops the rest, and anyone who unsubscribed, texted
      // STOP, had texts turned off or their agreement taken off since isn't texted.
      const phone = r.phone ?? "";
      const [live, client, stopped] = await Promise.all([
        admin.from("campaigns").select("status").eq("id", campaign.id).maybeSingle(),
        r.client_id
          ? admin.from("clients").select("phone, marketing_opt_out, sms_opt_out_at, marketing_texts_at, locale").eq("id", r.client_id).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        stoppedNumbers(admin, campaign.company_id, [phone]).then((keys) => ({ stopped: keys.length > 0, error: null }), (error: Error) => ({ stopped: false, error })),
      ]);
      if (live.error || client.error || stopped.error) {
        await release(admin, token, rest(index));
        break;
      }
      if (live.data?.status !== "sending") {
        await record(admin, token, rest(index), "skipped", "Campaign stopped");
        tally.skipped += claimed.length - index;
        break;
      }
      const skip = r.client_id ? textSkip(client.data, phone, stopped.stopped) : "Client was deleted";
      if (skip) {
        await record(admin, token, [r.id], "skipped", skip);
        tally.skipped++;
        continue;
      }
      // {{link}} is their Client Hub, through the text's short tracked link.
      const hub = r.link_token ? await clientLink(env, baseUrl, { c: campaign.company_id, t: "client", id: r.client_id! }, CAMPAIGN_LINK_DAYS) : null;
      const link = r.link_token ? textCampaignLink(baseUrl, r.link_token) : "";
      const stopLine = clientTranslator(client.data?.locale, company.settings)("Reply STOP to opt out.");
      const body = renderCampaignText(campaign.sms_body ?? "", r.name, company, link, stopLine);
      const { data: held, error: renewError } = await admin.rpc("renew_campaign_recipient", { p_id: r.id, p_token: token, p_links: hub ? [hub] : [] });
      if (renewError) {
        await release(admin, token, rest(index));
        break;
      }
      if (!held) {
        tally.lost++;
        continue;
      }
      // Noted before it goes, so a run that stops after this never texts them twice.
      const { data: marked, error: markError } = await admin
        .from("campaign_recipients")
        .update({ text_attempted_at: new Date().toISOString() })
        .eq("id", r.id)
        .eq("claim_token", token)
        .eq("status", "sending")
        .select("id");
      if (markError) {
        await release(admin, token, rest(index));
        break;
      }
      if (!marked?.length) {
        tally.lost++;
        continue;
      }
      next = index + 1; // whatever happens to this text now, it isn't put back to go again
      const result = await sendSms(env, { to: phone, body, kept: true }, campaign.company_id);
      // Twilio refusing a number that texted STOP: it's stopped here too, and the client's texts are off.
      await noteRefusedText(admin, { id: r.client_id!, phone: client.data!.phone }, phone, result, campaign.company_id);
      if (!result.sent && result.status === 429) {
        // Too many at once: this one (it didn't go) and the rest go next run.
        await noteFailedWrite(admin.from("campaign_recipients").update({ text_attempted_at: null }).eq("id", r.id).eq("claim_token", token), "put back a campaign text that didn't go", { campaign_id: campaign.id });
        await release(admin, token, rest(index));
        break;
      }
      if (result.sent) {
        await noteTold(admin, campaign.company_id, phone);
        // On their timeline, with the link as no link (the team reads it), where the texting
        // service's report marks it delivered or not.
        const { data: kept, error: keptError } = await admin
          .from("messages")
          .insert({
            company_id: campaign.company_id, client_id: r.client_id, channel: "sms", direction: "out",
            body: renderCampaignText(campaign.sms_body ?? "", r.name, company, r.link_token ? KEPT_LINK : "", stopLine),
            related_type: "campaign", related_id: campaign.id, external_id: result.id ?? null, sent_by: null,
            recipients: [{ to: phone, name: r.name ?? "", ...(result.id ? { id: result.id } : {}) }],
          })
          .select("id")
          .single();
        if (keptError) console.error("A campaign text wasn't kept on the timeline", r.id, keptError.message);
        else await noteFailedWrite(admin.from("campaign_recipients").update({ message_id: kept.id }).eq("id", r.id), "link a campaign text to the timeline", { campaign_id: campaign.id });
      }
      await record(admin, token, [r.id], result.sent ? "sent" : "failed", result.sent ? undefined : (result.reason ?? "The text wasn't sent."));
      if (result.sent) tally.sent++;
      else tally.failed++;
      if ((index + 1) % COUNTS_EVERY === 0 && index + 1 < claimed.length) await writeCampaignCounts(admin, campaign.id);
    }
    next = claimed.length;
  } finally {
    await release(admin, token, rest(next));
  }
}

// ---------------------------------------------------------------------------------------------
// Send and Stop (routes/marketing.ts, and the assistant's tools)
// ---------------------------------------------------------------------------------------------

/**
 * Uninstalled, Marketing sends clients nothing, so no campaign goes out (or starts, or is tested).
 * Read with the server's key, for the company the person was checked into: the browser's role
 * doesn't read the company's settings (lib/companySettings.ts).
 */
export async function requireCampaignsOn(env: Env, companyId: string) {
  const company = must(await adminClient(env).from("companies").select("settings").eq("id", companyId).maybeSingle());
  if (!marketingOn(company.settings as Record<string, unknown> | null)) {
    throw new HttpError(409, "Marketing is off, so campaigns can't be sent. An owner or admin can install it again in Apps.");
  }
}

/** A marketing email has to show the company's postal address: without a complete one, none is sent, started or tested. */
export async function requireSenderAddress(db: Db, companyId: string) {
  const company = must(await db.from("companies").select("address, country").eq("id", companyId).maybeSingle());
  const problem = senderAddressProblem(company);
  if (problem) throw new HttpError(400, problem);
}

export async function requireCampaignEmail(env: Env, companyId: string) {
  if (!(await emailReady(env, companyId))) throw new HttpError(501, "Email isn't connected yet, so campaigns can't be sent. An admin can connect it in Settings → Email.");
}

export async function requireCampaignTexts(env: Env, companyId: string) {
  if (!(await smsReady(env, companyId))) throw new HttpError(501, "Texting isn't set up yet, so campaigns can't be texted. An admin can connect Twilio or Quo in Apps.");
}

/** A one-off campaign: an automated one is changed on Marketing → Campaigns, through its rule. */
export async function loadCampaign(db: Db, companyId: string, id: string) {
  const campaign = must(
    await db.from("campaigns").select("id, kind, status, name, subject, body, audience, scheduled_at, channels, sms_body, sms_limit").eq("id", id).eq("company_id", companyId).maybeSingle(),
    msg("Campaign not found."),
  );
  if (campaign.kind === "automated") throw new HttpError(409, "This campaign sends by itself. Change it in Marketing → Campaigns.");
  return campaign;
}

/** The ways a campaign goes, email first. */
export const channelsOf = (campaign: { channels?: string[] | null }): CampaignChannel[] =>
  (["email", "sms"] as const).filter((channel) => (campaign.channels ?? ["email"]).includes(channel));

/** A text's short link token: 12 letters and digits (core TEXT_LINK_TOKEN). */
function linkToken(): string {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

export interface StartOptions {
  /** An AI assistant is sending it (assistant-tools/marketing.ts). */
  assistant?: boolean;
  /** How many texts the person sending saw before choosing Send: the audience mustn't have changed since. */
  texts?: number;
  /** Where the text's links go from (the API's address), for its segment count. */
  baseUrl?: string | null;
}

/**
 * Send now, or schedule: snapshots the audience so later edits to clients don't change who gets it.
 * Sending, the caller starts it (kickCampaign) or the every-minute task does. `assistant`: an AI
 * assistant is sending it (assistant-tools/marketing.ts), so clients whose email an assistant put on
 * file itself are left out (services/recipients.ts addedByAssistant), and the answer says how many;
 * an assistant doesn't send texts. A campaign that texts needs `texts`, the count the office
 * confirmed, and is refused when the audience has grown past it or past the campaign's limit.
 */
export async function startCampaign(env: Env, db: Db, companyId: string, id: string, scheduledAt?: string, { assistant = false, texts, baseUrl = null }: StartOptions = {}) {
  await requireCampaignsOn(env, companyId);
  const campaign = await loadCampaign(db, companyId, id);
  const channels = channelsOf(campaign);
  const emails = channels.includes("email");
  const texting = channels.includes("sms");
  if (texting && assistant) throw new HttpError(403, "An AI assistant doesn't send text campaigns. Send it from Crewtavo.");
  if (emails) {
    await requireCampaignEmail(env, companyId);
    await requireSenderAddress(db, companyId);
  }
  if (texting) await requireCampaignTexts(env, companyId);
  if (campaign.status !== "draft") throw new HttpError(409, "This campaign has already been sent or scheduled.");
  if (emails && !campaign.subject.trim()) throw new HttpError(400, "Add a subject line first.");
  if (emails && campaign.body.trim().length < 10) throw new HttpError(400, "Write the email before sending it.");
  const textProblem = texting ? textProblems(campaign.sms_body)[0] : undefined;
  if (textProblem) throw new HttpError(400, textProblem);
  if (scheduledAt && Date.parse(scheduledAt) < Date.now() - 60_000) throw new HttpError(400, "Pick a time in the future.");

  const admin = adminClient(env);
  const matched = emails ? must(await db.rpc("campaign_audience", { p_company_id: companyId, p_audience: campaign.audience })) : [];
  const added = assistant ? (await addedByAssistant(admin, companyId, matched.map((a) => a.client_id))).clients : new Set<string>();
  const audience = matched.filter((a) => !added.has(a.client_id));
  const textAudience = texting ? must(await db.rpc("campaign_text_audience", { p_company_id: companyId, p_audience: campaign.audience })) : [];
  if (!audience.length && !textAudience.length) {
    throw new HttpError(
      400,
      matched.length
        ? msg("Everyone in this audience has an email an AI assistant put on file, so an assistant doesn't send to them. Send it from Crewtavo instead.")
        : texting && !emails
          ? msg("No one in this audience can be texted. Texts go to clients who agreed in writing to marketing texts, with a mobile number, who haven't texted STOP.")
          : msg("No one matches this audience. Clients need an email address and must not have unsubscribed."),
    );
  }
  if (audience.length > 5000) throw new HttpError(400, "Campaigns are limited to 5,000 recipients. Narrow the audience.");
  const limit = Math.min(campaign.sms_limit ?? TEXT_LIMIT_MAX, TEXT_LIMIT_MAX);
  if (textAudience.length > limit) {
    throw new HttpError(400, `This would text ${formatter("en").number(textAudience.length)} clients, over this campaign's limit of ${formatter("en").number(limit)}. Raise the limit or narrow the audience.`);
  }
  // The office saw a count before choosing Send: texts cost money, so a changed audience is shown again first.
  if (texting && texts !== textAudience.length) {
    const estimate = textCampaignEstimate(campaign.sms_body, textAudience, await companyForTexts(admin, companyId), textLinkSample(baseUrl ?? env.APP_URL ?? ""));
    throw new HttpError(409, `The audience changed: this would now text ${formatter("en").number(estimate.texts)} ${estimate.texts === 1 ? "client" : "clients"} (about ${formatter("en").number(estimate.segments)} segments). Check the numbers and send again.`);
  }

  if (audience.length) {
    const { error } = await admin.from("campaign_recipients").upsert(
      audience.map((a) => ({ company_id: companyId, campaign_id: campaign.id, client_id: a.client_id, email: a.email, name: a.display_name })),
      { onConflict: "campaign_id,email,send_key", ignoreDuplicates: true },
    );
    if (error) throw dbError(error);
  }
  if (textAudience.length) {
    const linked = /\{\{\s*link\s*\}\}/i.test(campaign.sms_body);
    const { error } = await admin.from("campaign_recipients").insert(
      textAudience.map((a) => ({ company_id: companyId, campaign_id: campaign.id, client_id: a.client_id, channel: "sms", phone: a.phone, name: a.display_name, ...(linked ? { link_token: linkToken() } : {}) })),
    );
    // One text for each number (campaign_recipients_text_unique): a second Send of the same draft finds them there.
    if (error?.code === "23505") throw new HttpError(409, "This campaign has already been sent or scheduled.");
    if (error) throw dbError(error);
  }
  const scheduled = Boolean(scheduledAt && Date.parse(scheduledAt) > Date.now() + 60_000);
  const { data: started, error: updateError } = await admin
    .from("campaigns")
    .update({
      status: scheduled ? "scheduled" : "sending",
      scheduled_at: scheduled ? scheduledAt : new Date().toISOString(),
      started_at: scheduled ? null : new Date().toISOString(),
      recipients_count: audience.length + textAudience.length,
    })
    .eq("id", campaign.id)
    .eq("status", "draft")
    .select("id");
  if (updateError) throw dbError(updateError);
  // Only the request that moved it out of draft starts sending (a double-clicked Send doesn't).
  if (!started?.length) throw new HttpError(409, "This campaign has already been sent or scheduled.");
  const leftOut = matched.length - audience.length;
  // Texts between 9pm and 8am wait for 8am, in the company's time zone.
  const quiet = textAudience.length ? await textsWaitUntil(admin, companyId, scheduled ? new Date(scheduledAt!) : new Date()) : null;
  return {
    status: scheduled ? ("scheduled" as const) : ("sending" as const),
    recipients: audience.length + textAudience.length,
    emails: audience.length,
    texts: textAudience.length,
    ...(quiet ? { texts_wait_until: quiet } : {}),
    ...(leftOut ? { left_out: leftOut, note: `${leftOut} ${leftOut === 1 ? "client has an email" : "clients have emails"} an AI assistant put on file, so ${leftOut === 1 ? "it isn't" : "they aren't"} sent this. Send to them from Crewtavo.` } : {}),
  };
}

/** The company as its texts name it. */
export async function companyForTexts(admin: Db, companyId: string) {
  const company = must(await admin.from("companies").select("name, phone, timezone").eq("id", companyId).maybeSingle());
  return { name: company.name, phone: company.phone, timezone: company.timezone };
}

/** When texts sent at `at` wait for (8am, the company's time), or null when they can go then. */
export async function textsWaitUntil(admin: Db, companyId: string, at: Date): Promise<string | null> {
  const { timezone } = await companyForTexts(admin, companyId);
  const zone = timezone || "UTC";
  return inTextQuietHours(at, zone) ? textQuietHoursEnd(at, zone).toISOString() : null;
}

/** Stop: a scheduled campaign goes back to draft so it can be edited; a sending one stops where it is. */
export async function stopCampaign(env: Env, db: Db, companyId: string, id: string) {
  const campaign = await loadCampaign(db, companyId, id);
  if (!["scheduled", "sending"].includes(campaign.status)) throw new HttpError(409, "Only scheduled or sending campaigns can be stopped.");
  const admin = adminClient(env);
  if (campaign.status === "scheduled") {
    // Left scheduled, it would go out at its time after all.
    await mustWrite(admin.from("campaign_recipients").delete().eq("campaign_id", campaign.id));
    await mustWrite(admin.from("campaigns").update({ status: "draft", scheduled_at: null, recipients_count: 0 }).eq("id", campaign.id));
    return { status: "draft" as const };
  }
  // Stopped first: a run partway through its batch checks this before each email.
  await mustWrite(admin.from("campaigns").update({ status: "cancelled", finished_at: new Date().toISOString() }).eq("id", campaign.id));
  // Stopped either way: only sending campaigns are sent, and a run checks before each email.
  await noteFailedWrite(admin.from("campaign_recipients").update({ status: "skipped", error: "Campaign stopped" }).eq("campaign_id", campaign.id).in("status", ["pending", "sending"]), "skip a stopped campaign's recipients", { campaign_id: campaign.id });
  // Its counts say what went before it stopped: "Stopped · 3 of 10 sent".
  await writeCampaignCounts(admin, campaign.id);
  return { status: "cancelled" as const };
}
