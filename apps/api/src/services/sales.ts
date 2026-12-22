/**
 * Sending quotes and invoices to clients, starting a quote from a request, turning a quote into a
 * job, invoicing many jobs and payment reminders: the steps with side effects (email, texts, Stripe).
 * The sales routes (routes/sales.ts) and AI assistants' tools (assistant-tools/quotes.ts, invoices.ts)
 * both use these, with the person's own client. Also how a quote that offers options is priced before
 * the client chooses, and the most its deposit can be.
 */
import { laborRates, localDate, workLines, workToBill } from "@crewtavo/core";
import { attachesInvoicePdf } from "@crewtavo/core/billing";
import { withLink } from "@crewtavo/core/invoiceEmail";
import { hidesExactPrice, inRangeMode, optionsIntroText, quoteIntroText, rangeIntroText } from "@crewtavo/core/estimates";
import { optionBaseTotal, toCents, type Amount, type OptionLine, type TotalsPromo } from "@crewtavo/core/money";
import { clientRecipients, emailMatchKey, MAX_RECIPIENTS, phoneMatchKey, uniqueAddresses, type Recipient } from "@crewtavo/core/recipients";
import { formatter } from "@crewtavo/core/format";
import { translator, type Translate, msg } from "@crewtavo/core/i18n";
import { z } from "zod";
import type { Env } from "../env";
import { stripeAccess, syncStripeInvoice } from "../integrations/stripe";
import { firstName, isEmail, renderEmail } from "../lib/email";
import { asJson, clientTranslator, dbError, HttpError, must } from "../lib/http";
import { mustWrite, noteFailedWrite } from "../lib/dbWrite";
import { reportError } from "../lib/monitoring";
import { clientLinks, sentToClient } from "../lib/links";
import { NO_LINKS_FOR_ASSISTANTS } from "../lib/noAssistants";
import { sendEmail, sendSms } from "../lib/notify";
import type { EmailAttachment } from "../lib/smtp";
import { adminClient, type Db } from "../lib/supabase";
import { Busy, TookTooLong } from "../pdf/threads";
import { companyAddress } from "./automations";
import { loadOptions, manualApproval } from "./contracts";
import { invoicePdf, TooLongToPrint } from "./invoicePaper";
import { logoImage } from "./logo";
import { addedByAssistant, addedByAssistantRefusal, clientReach, recipientsColumn, sendChoicesFor, sendToEach, stoppedNumbers } from "./recipients";
import { textWithStopLine } from "./stopLine";
import { noteRefusedText, numberStoppedRefusal, textsOffRefusal, textsOffTo } from "./textsOff";

/** Who's sending, from where: the person's client, their company, and the address client links use. */
export interface SalesScope {
  db: Db;
  env: Env;
  companyId: string;
  baseUrl: string;
  /** The person doesn't see invoices: the office copies they're handed leave out the client's money (lib/links `nm`). */
  noMoney?: boolean;
  /**
   * An AI assistant is sending (assistant-tools/quotes.ts, invoices.ts): only to the client's own
   * email or phone and their contacts' on file, and not those an assistant put on file itself
   * (sendTo), and never just for the link (lib/noAssistants.ts).
   */
  assistant?: boolean;
  /**
   * "Send me a copy": the sending person's own email on file (routes/sales.ts), never an address the
   * browser names. Empty when they asked for one and have no email on file.
   */
  copyTo?: string;
}

export const sendSchema = z.object({
  channel: z.enum(["email", "sms", "link"]).default("email"),
  // One address or number, as older callers give it. With neither this nor `recipients`, it goes to
  // the client's own and to their contacts ticked for emails or texts.
  to: z.string().trim().max(200).optional().describe("One email address or phone number to send it to instead of the client's."),
  // Every address or number to send it to (the client's, their contacts', any typed in), instead
  // of the default. Each is checked, and there are 10 at most.
  recipients: z
    .array(z.string().trim().max(200))
    .max(MAX_RECIPIENTS, `Send it to ${MAX_RECIPIENTS} people at most.`)
    .optional()
    .describe("Every email address (or phone number, for a text) to send it to, 10 at most. Leave out to send to the client and their contacts ticked for emails or texts."),
  subject: z.string().trim().max(200).optional(),
  // The app's send dialog says its subject wasn't changed: it's written again in the client's language.
  subject_as_offered: z.boolean().optional().describe("Leave out."),
  message: z.string().max(4000).optional(),
  // The send dialog's message is the business's own invoice email (core invoiceEmail.ts), filled in
  // there: the whole email, with each person's link put where {{link}} is. An invoice's email only.
  message_is_body: z.boolean().optional().describe("Leave out."),
  // The send dialog's "Attach the invoice as a PDF", for this email only; left out, the business's
  // setting decides (Settings → Company, core attachesInvoicePdf).
  attach_pdf: z.boolean().optional().describe("Leave out."),
  // An email copy to the person sending: the route reads their address (SalesScope.copyTo).
  copy: z.boolean().optional(),
});
export type SendBody = z.infer<typeof sendSchema>;

/**
 * What an AI assistant's send_quote and send_invoice take: email or text, to the client and their
 * contacts on file, in Crewtavo's usual words. No address and no words of its own, so text it reads
 * (a client's note, a website form) can't have it send a quote, or what it read elsewhere, to
 * anyone else; and no link only, since a link opens Crewtavo without anyone signing in.
 */
export const assistantSendSchema = z.object({
  channel: z.enum(["email", "sms"]).default("email"),
  recipients: z
    .array(z.string().trim().max(200))
    .max(MAX_RECIPIENTS, `Send it to ${MAX_RECIPIENTS} people at most.`)
    .optional()
    .describe("Who to send it to, 10 at most: the client's own email or phone, or their contacts' (get_client). Leave out to send to the client and their contacts ticked for emails or texts."),
});

/** An assistant asked to send to an address that isn't the client's or one of their contacts'. */
export const notOnFile = (to: string) =>
  `An AI assistant only sends quotes and invoices to the client and their contacts on file, and ${to} isn't one of them. Send it from Crewtavo instead.`;

type Deliverable = { id: string; number: number | null; status?: string; client_id: string | null; total?: number; balance_due?: number; recurrence_rule?: string | null; client: { display_name: string; email: string | null; phone: string | null } | null };

export const TEMPLATE_NOT_SENT = "A quote template can't be sent. Make a quote from it first.";

/**
 * What a send says when the person didn't write their own message or subject: a roof estimate's
 * price range goes out with its own words (rangeMessage), not the quote's total.
 */
export interface DeliverDefaults {
  intro?: string;
  subject?: string;
  /** A sentence for an invoice's usual words, said after the amount and before the link (why it's the client's to pay, say). */
  note?: string;
}

/**
 * Defaults as they're made once the client's language is known (the one `t` they read in): what a
 * send says when nobody wrote its words, in the language of the client it goes to.
 */
export type DefaultsFor = DeliverDefaults | ((t: Translate) => DeliverDefaults | Promise<DeliverDefaults>);

/**
 * The words a price range goes out with when the person didn't write their own, in whole dollars
 * (core rangeIntroText, the same words the office's send dialog shows). With two or three options
 * (`optionCount`) the range runs across them.
 */
export function rangeMessage(company: { name: string; currency: string | null }, low: number, high: number, optionCount = 0, t: Translate = translator("en")): Required<Pick<DeliverDefaults, "intro" | "subject">> {
  const money = formatter(t.locale, { currency: company.currency });
  return {
    intro: rangeIntroText(money.money(low), money.money(high), optionCount, t),
    subject: t("Your roof estimate from {company}", { company: company.name }),
  };
}

/**
 * Each option's price before its add-ons, for the options that have one (core optionBaseTotal): what
 * the Client Hub shows on the option cards and what the price range is made from. An option with no
 * lines of its own yet has no price, so it isn't counted or quoted.
 */
export function optionPrices(quote: {
  tax_rate: number;
  discount_amount: number;
  promo: TotalsPromo | null;
  lines: readonly OptionLine[];
  options: ReadonlyArray<{ id: string }>;
}): number[] {
  const opts = { taxRate: quote.tax_rate, discountAmount: quote.discount_amount, promo: quote.promo };
  return quote.options.map((o) => optionBaseTotal(quote.lines, o.id, opts)).filter((total): total is number => total !== null);
}

/**
 * The words a quote that offers options goes out with when the person didn't write their own (core
 * optionsIntroText): how many options have a price (`prices`, from optionPrices) and the lowest of
 * them. Null with fewer than two, when the quote's own total says it.
 */
export function optionsMessage(currency: string | null, prices: readonly number[], t: Translate = translator("en")): DeliverDefaults | null {
  if (prices.length < 2) return null;
  return { intro: optionsIntroText(prices.length, formatter(t.locale, { currency }).moneyCents(Math.min(...prices)), t) };
}

/**
 * What a quote that offers options costs before the client chooses: how many options have a price
 * and the lowest of them (optionPrices), as its email said it (optionsMessage), never the total of
 * whichever option is shown. Null once it's signed (its total is the option they chose), while its
 * exact price is hidden behind a range (the range says it), and with fewer than two priced options
 * (its own total says it, as the email did). The Client Hub's home page and automations' {{total}}
 * say it this way.
 */
export function optionsFrom(quote: Parameters<typeof optionPrices>[0] & { status: string; range_low: Amount; priced_on_site_at: string | null; exact_sent_at?: string | null }): { count: number; from: number } | null {
  if (quote.status === "approved" || quote.status === "converted" || hidesExactPrice(quote)) return null;
  const prices = optionPrices(quote);
  return prices.length >= 2 ? { count: prices.length, from: Math.min(...prices) } : null;
}

/**
 * The most a quote's deposit can be, as the office's deposit input caps it (web QuotePage
 * depositCap): the cheapest option's price before its add-ons, so it's never more than they'd pay
 * whichever option they choose; the quote's total without options. Null while there's no price to
 * hold it to yet: options none of which has lines of its own (offered before the roof was measured),
 * or a quote with no lines.
 */
export function depositCap(quote: Parameters<typeof optionPrices>[0] & { total: Amount }): number | null {
  const prices = optionPrices(quote);
  if (prices.length) return Math.min(...prices);
  return quote.options.length || !quote.lines.length ? null : Number(quote.total ?? 0);
}

/**
 * Keeps the deposit asked for within depositCap once the estimate's price can have gone down (a
 * cheaper option offered, options filled in once measured, lines or the discount changed by an
 * assistant): a deposit larger than that is lowered to it, so the Client Hub never asks for more
 * than the price they choose, the contract's {Deposit} never says more than its {Total}, and billing
 * the deposit works once it's a job. Returns the new deposit, or null when it was within it.
 */
export async function keepDepositInCap(db: Db, companyId: string, quoteId: string): Promise<number | null> {
  const quote = must(
    await db
      .from("quotes")
      .select("deposit_amount, deposit_percent, total, tax_rate, discount_amount, promo:promo_codes(kind, value), lines:quote_line_items(option_id, quantity, unit_price, taxable, optional, selected), options:quote_options!quote_options_quote_fkey(id)")
      .eq("id", quoteId)
      .eq("company_id", companyId)
      .maybeSingle(),
    "Quote not found.",
  );
  // A percent is of the price they choose, so it's never more than it (the database works it out).
  if (quote.deposit_percent != null) return null;
  const cap = depositCap(quote);
  if (cap === null || toCents(quote.deposit_amount) <= Math.max(toCents(cap), 0)) return null;
  const lowered = Math.max(toCents(cap), 0) / 100;
  // Only while it's still the deposit read, so one typed meanwhile on another screen stays.
  const { error } = await db.from("quotes").update({ deposit_amount: lowered }).eq("id", quoteId).eq("company_id", companyId).eq("deposit_amount", quote.deposit_amount);
  if (error) throw dbError(error);
  return lowered;
}

/** Where an invoice's email points to its link: "pay it online" only when the business takes payments online (hubPayment). */
async function invoiceLinkLine(s: SalesScope, t: Translate) {
  return (await stripeAccess(s.env, adminClient(s.env), s.companyId)) ? t("You can view and pay it online:") : t("You can view it online:");
}

/** How a send went: the office's copy of the link, whether it reached anyone, and who. */
export interface Delivered {
  link: string;
  sent: boolean;
  /** Why it reached nobody ("Link only" when only the link was asked for), with the provider's status and code. */
  reason?: string;
  status?: number;
  code?: number;
  id?: string;
  /** The addresses or numbers it went to. */
  sent_to?: string[];
  /** It reached some and not these. */
  not_sent?: Array<{ to: string; reason: string }>;
  /** The sender's own copy, when they asked for one: whether it went, and why not. */
  copy?: { to: string; sent: boolean; reason?: string };
  /** The invoice's PDF, when the business attaches it to its email: whether it went with it, and why not. */
  pdf?: { attached: boolean; reason?: string };
}

/**
 * The invoice's PDF for its email (services/invoicePaper.ts), or why it couldn't be made. Never a
 * reason not to send: the email goes with its link either way. Someone sending it from the invoice
 * is told it went without (the send dialog, from `pdf`); sends no one is watching (reminders,
 * invoices made from jobs) just go with the link, and an unexpected failure is reported.
 */
async function attachedInvoice(s: SalesScope, id: string, t: Translate): Promise<{ attachment?: EmailAttachment; reason?: string }> {
  try {
    return { attachment: await invoicePdf(s.env, s.companyId, id, t) };
  } catch (error) {
    // Too many PDFs at once, or a slow one, happens now and then; anything else is a fault to look at.
    if (error instanceof Busy || error instanceof TookTooLong || error instanceof TooLongToPrint) return { reason: error.message };
    console.error("Couldn't make an invoice's PDF for its email", error);
    reportError(error, { company_id: s.companyId, invoice_id: id });
    return { reason: "The PDF couldn't be made." };
  }
}

/**
 * Email or text the client their link to a quote or invoice (or just make the link), and log it on
 * their timeline. Only an email or text to the client's own email or phone on file carries their
 * own link (lib/links sentToClient); one typed to any other address carries the office's copy. What
 * comes back to the person sending (Copy link) carries the office's copy too (lib/links
 * clientLinks), so they can't use it, or send it to themselves, to say yes to autopay or tip on the
 * client's saved card for them. The copy on the timeline carries no link at all (KEPT_LINK).
 */
export async function deliver(s: SalesScope, kind: "quote" | "invoice", record: Deliverable, body: SendBody, defaultsFor: DefaultsFor = {}): Promise<Delivered> {
  // Only a quote template has no client, and it's never sent: a quote is made from it first.
  if (!record.client_id) throw new HttpError(400, TEMPLATE_NOT_SENT);
  // With the server's key: the browser's role doesn't read the settings (lib/companySettings.ts).
  const company = must(await adminClient(s.env).from("companies").select("name, email, phone, address, currency, settings").eq("id", s.companyId).maybeSingle());
  const links = await clientLinks(s.env, s.baseUrl, { c: s.companyId, t: kind, id: record.id, ...(s.noMoney && { nm: 1 as const }) });
  // The client's own link only to their own email or phone on file; any other address gets the office's copy.
  const linkFor = (channel: "email" | "sms", to: string) => (sentToClient(channel, to, record.client) ? links.own : links.office);
  // A draft going out (again): what the client opened before was an earlier version (forgetOpens).
  // Once the send is let through, so one that's refused changes nothing.
  const forgetEarlier = async () => {
    if (record.status === "draft") await forgetOpens(s, kind, record.id);
  };
  if (body.channel === "link") {
    if (s.assistant) throw new HttpError(403, NO_LINKS_FOR_ASSISTANTS);
    await forgetEarlier();
    return { link: links.office, sent: false, reason: "Link only" };
  }
  const channel = body.channel;
  const admin = adminClient(s.env);
  const { data: onFile } = await s.db.from("clients").select("id, display_name, email, phone, sms_opt_out_at, locale").eq("id", record.client_id).maybeSingle();
  const client = onFile ?? { id: record.client_id, display_name: record.client?.display_name ?? "This client", email: record.client?.email ?? null, phone: record.client?.phone ?? null, sms_opt_out_at: null };
  // What the client reads: their own language, else the business's, with usted. The same for everyone it goes to.
  const t = clientTranslator((onFile as { locale?: unknown } | null)?.locale, company.settings);
  const defaults = typeof defaultsFor === "function" ? await defaultsFor(t) : defaultsFor;
  const label = kind === "quote" ? t("Quote #{number}", { number: `${record.number}` }) : t("Invoice #{number}", { number: `${record.number}` });
  const money = formatter(t.locale, { currency: company.currency }).moneyCents(Number(kind === "quote" ? record.total ?? 0 : record.balance_due ?? 0));
  const amount = record.recurrence_rule ? t("{amount} per visit", { amount: money }) : money;
  const greeting = t("Hi {name},", { name: firstName(record.client?.display_name) });
  const intro =
    body.message?.trim() ||
    defaults.intro ||
    (kind === "quote" ? quoteIntroText(amount, t) : [t("Here's your invoice for {amount}.", { amount }), defaults.note ? t(defaults.note) : "", await invoiceLinkLine(s, t)].filter(Boolean).join(" "));
  const people = await sendTo(admin, s.companyId, channel, client, body, company.settings, s.assistant === true);
  // The invoice as a PDF on its email, when the business attaches one (Settings → Company) or the
  // person sending ticked it for this one: made once for everyone it goes to, now that who that is
  // is settled. Never from someone who doesn't see the money: their own copy would carry it.
  const paper = kind === "invoice" && channel === "email" && !s.noMoney && (body.attach_pdf ?? attachesInvoicePdf(company.settings)) ? await attachedInvoice(s, record.id, t) : null;
  const attached = paper?.attachment ? `${t("The invoice is attached as a PDF.")}\n\n` : "";
  // The business's own invoice email, as the send dialog filled it in: the whole email, in its own
  // words, with each person's own link (and the timeline's none) where it says {{link}}.
  const own = kind === "invoice" && channel === "email" && body.message_is_body && body.message?.trim() ? body.message.trim() : null;
  const message = (link: string) => (own ? withLink(own, link) : `${greeting}\n\n${intro}\n\n${link}\n\n${attached}${t("Thanks,")}\n${company.name}`);
  await forgetEarlier();
  const offered = t("{label} from {company}", { label, company: company.name });
  const subject = body.subject_as_offered ? offered : body.subject || defaults.subject || offered;
  const footer = [company.name, companyAddress(company.address as Record<string, string>), company.phone].filter(Boolean).join(" · ");
  const email = (to: string, text: string) =>
    sendEmail(s.env, { to, subject, ...renderEmail({ companyName: company.name, logo: logoImage(s.baseUrl, s.companyId, company.settings), text, footer, locale: t.locale }), replyTo: company.email ?? undefined, fromName: company.name, ...(paper?.attachment && { attachments: [paper.attachment] }) }, s.companyId);
  const delivery =
    channel === "email"
      ? await sendToEach(people, (person) => email(person.to, message(linkFor("email", person.to))))
      : await sendToEach(people, async (person) => {
          const result = await textWithStopLine(admin, s.companyId, person.to, `${company.name}: ${intro} ${linkFor("sms", person.to)}`, (text) => sendSms(s.env, { to: person.to, body: text, company: s.companyId, kept: true }), { stopLine: t("Reply STOP to opt out.") });
          await noteRefusedText(admin, client, person.to, result, s.companyId);
          return result;
        });
  if (delivery.went.length) {
    // It went either way: a timeline entry that isn't saved doesn't undo the send.
    await noteFailedWrite(s.db.from("messages").insert({
      company_id: s.companyId,
      client_id: record.client_id,
      channel,
      subject: channel === "email" ? body.subject || defaults.subject || label : label,
      // No working link: everyone who reads the timeline (an AI assistant connected as someone
      // among them) would otherwise hold one that opens the client's page as the client (lib/links KEPT_LINK).
      body: message(links.kept),
      related_type: kind,
      related_id: record.id,
      external_id: delivery.id,
      // A text keeps each person's own id, so a report that one of them failed marks that person (services/quo.ts).
      recipients: recipientsColumn(delivery, channel === "sms"),
    }), `put the ${kind} sent on the client's timeline`, { company_id: s.companyId, related_id: record.id });
  }
  // A separate email, not a Bcc: the client's own link says yes and pays as them, so the sender's
  // copy carries the office's, marked as theirs: looking at it isn't the client opening it (lib/links `cc`).
  // It isn't put on the timeline, and one that doesn't go never undoes the send.
  let copy: Delivered["copy"];
  if (channel === "email" && s.copyTo !== undefined && delivery.went.length) {
    const to = s.copyTo;
    if (!isEmail(to)) copy = { to, sent: false, reason: "There's no email address on your profile to send the copy to." };
    else if (delivery.went.some((person) => emailMatchKey(person.to) === emailMatchKey(to))) copy = { to, sent: true };
    else {
      const went = delivery.went.map((person) => person.to).join(", ");
      const result = await email(to, `Your copy of what was sent to ${went}.\n\n${message(links.copy)}`).catch((error: unknown) => ({ sent: false, reason: error instanceof Error ? error.message : undefined }));
      copy = result.sent ? { to, sent: true } : { to, sent: false, reason: result.reason || msg("The copy couldn't be sent.") };
    }
  }
  const first = delivery.failed[0];
  return {
    link: links.office,
    sent: delivery.went.length > 0,
    ...(delivery.id ? { id: delivery.id } : {}),
    // Sent to nobody: why, and the provider's status and code with it, as a send to one address gave them.
    ...(!delivery.went.length && first ? { reason: first.reason, ...(first.result.status ? { status: first.result.status } : {}), ...(first.result.code ? { code: first.result.code } : {}) } : {}),
    sent_to: delivery.went.map((person) => person.to),
    // Reached some and not others: who it didn't reach, and why.
    ...(delivery.went.length && delivery.failed.length ? { not_sent: delivery.failed.map((person) => ({ to: person.to, reason: person.reason })) } : {}),
    ...(copy ? { copy } : {}),
    ...(paper && { pdf: paper.attachment ? { attached: true } : { attached: false, reason: paper.reason } }),
  };
}

/**
 * What a send must save once its message has gone, for a draft the client can't open until it's
 * marked sent. The message can't be taken back, so a fault here mustn't answer "Something went
 * wrong. Try again.": the office would send it again and the client would get it twice. Everything
 * that can refuse the send is checked before it goes (sendQuote, sendInvoice, roofPackages.ts
 * sendRange), which leaves the database itself failing: the save gets a second try, and if that
 * fails too the error says who the message went to and how to finish without another one (Copy
 * link marks it sent and sends nothing). When only the link was taken nothing went, so the plain
 * error stands and trying again is safe.
 */
export async function saveAfterSend(result: Delivered, what: "quote" | "invoice" | "estimate", context: Record<string, unknown>, save: () => Promise<unknown>): Promise<void> {
  if (!result.sent) {
    await save();
    return;
  }
  try {
    await save();
    return;
  } catch {
    // Once more below: most faults between the send and this are over in a moment.
  }
  try {
    await save();
  } catch (error) {
    console.error(`Couldn't mark the ${what} sent after its message went`, error);
    reportError(error, context);
    // What the database said, when it's something a person can act on (dbError).
    const why = error instanceof HttpError && error.status < 500 ? ` (${error.message.replace(/\.$/, "")})` : "";
    const to = result.sent_to?.length ? ` to ${result.sent_to.join(", ")}` : "";
    throw new HttpError(500, `It went${to}, but the ${what} couldn't be marked sent${why}, so its link doesn't show it yet. Don't send it again: choose Copy link, which marks it sent and sends nothing.`);
  }
}

/**
 * A draft going out is new to the client, or going out again after it was moved back to draft and
 * changed. When they opened the earlier version (hub_opens) is forgotten, so "Opened" is about what
 * they're sent now and their next open is a first one again: the line in its history, and the rules
 * that follow an open. Done before anything goes: nothing opens a draft (routes/public.ts,
 * hub_opened), so no open of the new one is lost. With the server's key, as only the server writes
 * hub_opens; one that can't be cleared never stops the send.
 */
async function forgetOpens(s: SalesScope, kind: "quote" | "invoice", id: string) {
  const { error } = await adminClient(s.env).from("hub_opens").delete().eq("company_id", s.companyId).eq(kind === "quote" ? "quote_id" : "invoice_id", id);
  if (error) console.error("Couldn't forget when an earlier version was opened", error.message);
}

type SendClient = { id: string; display_name: string; email: string | null; phone: string | null; sms_opt_out_at: string | null };

/**
 * Who a quote or invoice goes to. The addresses or numbers named for this send (`recipients`, as
 * the Send dialog ticks and types them, and `to`, the one address older callers give) are the only
 * ones it goes to: every one is checked, and there are MAX_RECIPIENTS at most. With none named: the
 * client's own, and their contacts ticked for emails or texts (services/recipients.ts). Never a
 * number that texted STOP. Refuses, with what to fix, when that leaves nobody. `onFileOnly` (an AI
 * assistant sending) refuses any named address that isn't the client's own or a contact's, and
 * leaves out (or, named, refuses) one an assistant put on file itself (recipients.ts addedByAssistant).
 */
async function sendTo(admin: Db, companyId: string, channel: "email" | "sms", client: SendClient, body: SendBody, settings: unknown, onFileOnly = false): Promise<Recipient[]> {
  const reach = await clientReach(admin, companyId, client, settings);
  const named = uniqueAddresses(channel, [...(body.recipients ?? []), body.to]);
  // An assistant's send leaves out the addresses an assistant put on file itself.
  const added = onFileOnly ? await addedByAssistant(admin, companyId, [client.id]) : null;
  const byAssistant = (person: Recipient) => Boolean(added && (person.contact_id ? added.contacts.has(person.contact_id) : added.clients.has(client.id)));
  if (!named.length) {
    const everyone = clientRecipients(channel, client, reach.contacts, reach);
    const people = everyone.filter((person) => !byAssistant(person));
    if (people.length) return people.slice(0, MAX_RECIPIENTS);
    if (everyone.length) throw new HttpError(400, addedByAssistantRefusal(everyone.length === 1 ? everyone[0]!.to : null));
    if (channel === "email") throw new HttpError(400, "Add a valid email address for this client first.");
    throw new HttpError(400, client.phone ? textsOffRefusal(client.display_name) : "This client has no phone number.");
  }
  if (named.length > MAX_RECIPIENTS) throw new HttpError(400, `Send it to ${MAX_RECIPIENTS} people at most.`);
  // Whose each address or number is, for the timeline: the client's, a contact's, or one typed in.
  const key = channel === "email" ? emailMatchKey : phoneMatchKey;
  const whose = (to: string): Recipient => {
    if (sentToClient(channel, to, client)) return { to, name: client.display_name, contact_id: null };
    const contact = reach.contacts.find((c) => key(channel === "email" ? c.email : c.phone) === key(to));
    return contact ? { to, name: contact.name, contact_id: contact.id } : { to, name: to, contact_id: null };
  };
  if (onFileOnly) {
    const onFileTo = (to: string) => Boolean(key(to)) && (sentToClient(channel, to, client) || reach.contacts.some((c) => key(channel === "email" ? c.email : c.phone) === key(to)));
    const elsewhere = named.find((to) => !onFileTo(to));
    if (elsewhere) throw new HttpError(400, notOnFile(elsewhere));
    const putThere = named.map(whose).find(byAssistant);
    if (putThere) throw new HttpError(400, addedByAssistantRefusal(putThere.to));
  }
  if (channel === "email") {
    const wrong = named.find((to) => !isEmail(to));
    if (wrong) throw new HttpError(400, named.length === 1 ? "Add a valid email address for this client first." : `${wrong} isn't a valid email address.`);
    return named.map(whose);
  }
  const wrong = named.find((to) => !phoneMatchKey(to));
  if (wrong) throw new HttpError(400, `${wrong} isn't a phone number.`);
  // A client who texted STOP isn't texted at their own phone, a quote or invoice included; nor is
  // any other number that texted STOP.
  if (named.some((to) => textsOffTo(client, to))) throw new HttpError(400, textsOffRefusal(client.display_name));
  const stopped = new Set(await stoppedNumbers(admin, companyId, named));
  const refused = named.find((to) => stopped.has(phoneMatchKey(to)));
  if (refused) throw new HttpError(400, numberStoppedRefusal(refused));
  return named.map(whose);
}

/**
 * The people the Send dialog offers for a quote's or invoice's client, by email and by text: the
 * client and their contacts, with who starts ticked (services/recipients.ts sendChoicesFor).
 */
export async function sendChoicesOf(s: SalesScope, kind: "quote" | "invoice", id: string) {
  const record = must(await s.db.from(kind === "quote" ? "quotes" : "invoices").select("id, client_id").eq("id", id).eq("company_id", s.companyId).maybeSingle(), kind === "quote" ? msg("Quote not found.") : msg("Invoice not found."));
  if (!record.client_id) throw new HttpError(400, TEMPLATE_NOT_SENT);
  const client = must(await s.db.from("clients").select("id, display_name, email, phone, sms_opt_out_at").eq("id", record.client_id).eq("company_id", s.companyId).maybeSingle(), "Client not found.");
  return { ...(await sendChoicesFor(adminClient(s.env), s.companyId, client)), max: MAX_RECIPIENTS };
}

/**
 * Start a draft quote from a request, carrying over the client, property and any measurement. The
 * request becomes Quoted, unless `keepRequest`: a draft made by itself as the request came in
 * (services/quoteDrafts.ts) leaves it as it is, still new and still bookable, until someone sends
 * that quote (20261113001650_drafts_leave_requests.sql).
 */
export async function quoteFromRequest(s: SalesScope, requestId: string, options: { keepRequest?: boolean } = {}) {
  const request = must(await s.db.from("requests").select("id, client_id, property_id, title, details").eq("id", requestId).eq("company_id", s.companyId).maybeSingle(), "Request not found.");
  const company = must(await adminClient(s.env).from("companies").select("settings").eq("id", s.companyId).maybeSingle());
  const taxRate = Number((company.settings as { default_tax_rate?: number } | null)?.default_tax_rate ?? 0);
  const quote = must(
    await s.db
      .from("quotes")
      .insert({ company_id: s.companyId, client_id: request.client_id, property_id: request.property_id, request_id: request.id, title: request.title, tax_rate: taxRate })
      .select("id, number")
      .single(),
  );
  // The quote is made either way, so these don't stop it from opening.
  await Promise.all([
    ...(options.keepRequest ? [] : [noteFailedWrite(s.db.from("requests").update({ status: "quoted" }).eq("id", requestId), "mark a request quoted", { company_id: s.companyId, request_id: requestId })]),
    noteFailedWrite(s.db.from("measurements").update({ quote_id: quote.id }).eq("request_id", requestId).is("quote_id", null), "put a request's measurements on its quote", { company_id: s.companyId, quote_id: quote.id }),
  ]);
  return quote;
}

/**
 * Send a quote (or take its link to share): it's then with the client. A roof estimate that's out as
 * a price range goes out with the range's words, so the message never gives away the exact total
 * its link hides. A quote that offers options says so, with the lowest price, rather than the total
 * of whichever option is shown.
 */
export async function sendQuote(s: SalesScope, id: string, body: SendBody) {
  const quote = must(
    await s.db
      .from("quotes")
      .select(
        "id, number, status, total, tax_rate, discount_amount, client_id, range_low, range_high, range_accepted_at, priced_on_site_at, exact_sent_at, recurrence_rule, client:clients(display_name, email, phone), promo:promo_codes(kind, value), lines:quote_line_items(id, option_id, quantity, unit_price, taxable, optional, selected), options:quote_options!quote_options_quote_fkey(id)",
      )
      .eq("id", id)
      .eq("company_id", s.companyId)
      .maybeSingle(),
    "Quote not found.",
  );
  const CANT_SEND: Record<string, string> = {
    converted: msg("This quote is converted, so it can't be sent."),
    lost: msg("This quote is lost, so it can't be sent."),
    archived: msg("This quote is archived, so it can't be sent."),
  };
  if (CANT_SEND[quote.status]) throw new HttpError(400, CANT_SEND[quote.status]!);
  if (!quote.lines.length) throw new HttpError(400, "Add at least one line item before sending.");
  // A payment schedule with a day still to set, or one already gone: the database won't mark the
  // quote sent (20261113001640_schedule_dates.sql), so nothing goes to the client for it either.
  const { data: problem } = await s.db.rpc("quote_send_problem", { p_quote: id });
  if (typeof problem === "string" && problem) throw new HttpError(400, problem);
  let defaults: DefaultsFor = {};
  const prices = optionPrices(quote);
  if (inRangeMode(quote) || prices.length >= 2) {
    const company = must(await s.db.from("companies").select("name, currency").eq("id", s.companyId).maybeSingle());
    // Made once deliver knows the client's language.
    defaults = (t) => (inRangeMode(quote) ? rangeMessage(company, Number(quote.range_low), Number(quote.range_high), prices.length, t) : (optionsMessage(company.currency, prices, t) ?? {}));
  }
  const result = await deliver(s, "quote", quote, body, defaults);
  // Sent, or the office took the link to share themselves: the quote is now with the client.
  if (result.sent || body.channel === "link") {
    const markSent = () => s.db.from("quotes").update({ status: "sent", sent_at: new Date().toISOString() }).eq("id", id).in("status", ["draft", "changes_requested"]);
    // Left a draft, the client couldn't open it or say yes to it: the office hears it didn't take,
    // in words that don't have them send it twice (saveAfterSend). One they could already open
    // (they'd asked for changes) went either way, so there it's only noted.
    if (quote.status === "draft") await saveAfterSend(result, "quote", { company_id: s.companyId, quote_id: id }, () => mustWrite(markSent()));
    else await noteFailedWrite(markSent(), "mark a quote sent again", { company_id: s.companyId, quote_id: id });
    // The exact price after their yes to the range (or one set on site): the follow-up that yes stopped starts again.
    if (quote.status === "sent" && !inRangeMode(quote) && (quote.range_accepted_at || quote.priced_on_site_at)) {
      const { error } = await s.db.rpc("quote_exact_sent", { p_quote: id });
      if (error) console.error("Couldn't start the follow-up for an exact price sent", error.message);
    }
  }
  return result;
}

/** Quotes the client hasn't answered yet: what convertQuote keeps the contract of first. */
const UNSIGNED = ["draft", "sent", "changes_requested"];

/**
 * Turn a quote into a job (convert_quote_to_job), as the office's "Convert to job" and "Create the
 * job now" and the assistants do it. A quote the client never signed (the office heard yes another
 * way and converts it straight from sent) first gets the approval "Mark approved" would keep
 * (contracts.ts manualApproval, `by` its name): the template and the contract it was sent with,
 * filled in, so its signed copy prints those words and not today's. Only the approval is written,
 * not the status, so a change order still joins its job in the database's one step; and only while
 * it's unsigned, so a signature that came in meanwhile keeps its own. One that offers options is
 * approved with the option chosen first (the database refuses it otherwise). One that says how often
 * becomes a recurring job, and its next visits are made now. Returns the job's id.
 */
export async function convertQuote(s: Pick<SalesScope, "db" | "companyId" | "env">, quoteId: string, by: string): Promise<string> {
  const quote = must(await s.db.from("quotes").select("id, status, approval, recurrence_rule, change_order_for, is_template").eq("id", quoteId).eq("company_id", s.companyId).maybeSingle(), "Quote not found.");
  if (quote.is_template) throw new HttpError(400, "A quote template can't be made a job. Make a quote from it first.");
  const before = quote.approval;
  const kept = UNSIGNED.includes(quote.status) && !(await loadOptions(s.db, s.companyId, quoteId)).length;
  if (kept) {
    const approval = await manualApproval(s.db, s.companyId, quoteId, { name: by, optionId: null });
    const { error } = await s.db.from("quotes").update({ approval: asJson(approval) }).eq("id", quoteId).eq("company_id", s.companyId).in("status", UNSIGNED);
    if (error) throw dbError(error);
  }
  const { data, error } = await s.db.rpc("convert_quote_to_job", { p_quote: quoteId });
  if (error) {
    // Not a job after all: it's still unsigned, so it goes back to the approval it had.
    if (kept) await noteFailedWrite(s.db.from("quotes").update({ approval: before }).eq("id", quoteId).eq("company_id", s.companyId).in("status", UNSIGNED), "put back a quote's approval", { company_id: s.companyId, quote_id: quoteId });
    throw dbError(error);
  }
  if (quote.recurrence_rule && !quote.change_order_for) {
    // The same visits the daily recurrence task would make (tasks.ts), so a role that sells but doesn't
    // dispatch still gets them now. The job is made either way: that task catches up if this fails.
    const admin = adminClient(s.env);
    try {
      // Loaded here: tasks.ts loads every service, so importing it up top makes a cycle through this one.
      const { materializeJob, recurringJob } = await import("../tasks");
      const job = await recurringJob(admin, data);
      if (job) await materializeJob(admin, job);
    } catch (error) {
      console.error("Couldn't make the converted job's visits", error);
    }
  }
  return data;
}

/**
 * Send an invoice (or take its link): a draft becomes sent, and goes to Stripe so the Pay button is
 * ready. `defaults` are for a send nobody wrote a message for (DeliverDefaults).
 */
export async function sendInvoice(s: SalesScope, id: string, body: SendBody, defaults: DefaultsFor = {}) {
  const invoice = must(
    await s.db.from("invoices").select("id, number, status, total, balance_due, client_id, client:clients(display_name, email, phone), lines:invoice_line_items(id)").eq("id", id).eq("company_id", s.companyId).maybeSingle(),
    "Invoice not found.",
  );
  if (invoice.status === "void") throw new HttpError(400, "This invoice is void.");
  if (!invoice.lines.length) throw new HttpError(400, "Add at least one line item before sending.");
  const result = await deliver(s, "invoice", invoice, body, defaults);
  if (invoice.status === "draft" && (result.sent || body.channel === "link")) {
    // A draft's link shows the client nothing, so the office hears when it didn't take, in words
    // that don't have them send it twice (saveAfterSend).
    await saveAfterSend(result, "invoice", { company_id: s.companyId, invoice_id: id }, () => mustWrite(s.db.from("invoices").update({ status: "sent" }).eq("id", id)));
    // Put it in Stripe now rather than at the next outbox run, so the client's Pay button is ready.
    void syncStripeInvoice(s.env, adminClient(s.env), s.companyId, id).catch((error) => console.error("Stripe sync failed", error));
  }
  return result;
}

/**
 * One job's invoice (create_invoice_for_job): the invoices page's Create invoice and the assistants'
 * invoice_job. `month` (its first day) is a monthly job's invoice for that month, once. A one-off
 * job's final invoice bills everything that's left, so a deposit or progress invoice after it would
 * bill the same work twice (the database only counts those against each other), and is refused here.
 * Returns the invoice's id.
 */
export async function invoiceJob(
  s: Pick<SalesScope, "db">,
  jobId: string,
  bill: { kind: "standard" | "deposit" | "progress" | "visits" | "retainage"; amount?: number; month?: string },
  t: Translate = translator("en"),
): Promise<string> {
  if (bill.kind === "deposit" || bill.kind === "progress") {
    const [job, final] = await Promise.all([
      s.db.from("jobs").select("kind").eq("id", jobId).maybeSingle(),
      s.db.from("invoices").select("number").eq("job_id", jobId).eq("kind", "standard").neq("status", "void").order("number").limit(1),
    ]);
    if (job.error) throw dbError(job.error);
    if (final.error) throw dbError(final.error);
    if (job.data && job.data.kind !== "recurring" && final.data?.length) {
      throw new HttpError(
        400,
        t(msg("This job already has its final invoice (#{number}), which bills everything that was left. Void it first to bill {what}."), {
          number: final.data[0]!.number,
          what: bill.kind === "deposit" ? t(msg("a deposit")) : t(msg("part of the job")),
        }),
      );
    }
  }
  const { data, error } = await s.db.rpc("create_invoice_for_job", { p_job: jobId, p_kind: bill.kind, ...(bill.amount ? { p_amount: bill.amount } : {}), ...(bill.month ? { p_month: bill.month } : {}) });
  if (error) throw dbError(error);
  return data;
}

/** The most jobs invoiceJobs takes in one call (each can send an email), and what's said for more: for a person, and for an assistant. */
export const BATCH_JOBS = 50;
export const TOO_MANY_JOBS = `Invoice at most ${BATCH_JOBS} jobs at a time: send the first ${BATCH_JOBS}, then the next.`;

/**
 * One invoice per finished job (completed visits for per-visit jobs), and optionally email each. A
 * monthly job gets one for each month that's due (due_invoices: the month's visits, or a fixed
 * price's lines once), and a fixed price invoiced as needed its lines. Each invoice succeeds or fails
 * on its own. A job whose autopay charge is waiting is left to it: autopay bills and charges those
 * visits (or that month) itself (services/autopay.ts), and billing them here first would leave it
 * nothing to charge. With `work`, each invoice also gets its job's logged work (addLoggedWork)
 * before it's sent; an assistant is told what stayed off for want of a price (`not_billed`).
 */
export async function invoiceJobs(s: SalesScope, jobIds: readonly string[], send: boolean, work?: { rateId?: string }) {
  const jobs = must(await s.db.from("jobs").select("id, number, title, kind, billing_mode, pricing").eq("company_id", s.companyId).in("id", [...jobIds]));
  const ids = jobs.map((j) => j.id);
  const clock = work ? must(await s.db.from("companies").select("timezone, country").eq("id", s.companyId).maybeSingle()) : null;
  const timeZone = clock?.timezone || "UTC";
  const [{ data: waiting }, { data: due }] = await Promise.all([
    s.db.from("autopay_charges").select("job_id").eq("company_id", s.companyId).eq("status", "waiting").in("job_id", ids),
    s.db.from("due_invoices").select("job_id, month").eq("company_id", s.companyId).in("job_id", ids).order("month"),
  ]);
  const autopay = new Set((waiting ?? []).map((row) => row.job_id));
  const results: Array<{ job_id: string; number: number | null; month?: string; ok: boolean; invoice_id?: string; sent?: boolean; error?: string; not_billed?: string[] }> = [];
  for (const job of jobs) {
    if (autopay.has(job.id)) {
      results.push({ job_id: job.id, number: job.number, ok: false, error: "This job is charged automatically tonight." });
      continue;
    }
    const kind = job.kind === "recurring" && job.pricing === "fixed" ? "standard" : job.billing_mode === "per_visit" || job.kind === "recurring" ? "visits" : "standard";
    const months = (due ?? []).filter((d) => d.job_id === job.id).map((d) => d.month as string);
    for (const month of months.length ? months : [undefined]) {
      const created = await s.db.rpc("create_invoice_for_job", { p_job: job.id, p_kind: kind, ...(month && { p_month: month }) });
      if (created.error) {
        results.push({ job_id: job.id, number: job.number, ...(month && { month }), ok: false, error: dbError(created.error).message });
        continue;
      }
      const invoiceId = created.data as string;
      let notBilled: string[] = [];
      if (work) {
        try {
          notBilled = await addLoggedWork(s, invoiceId, job.id, work.rateId, timeZone, clock?.country);
        } catch (e) {
          // Not sent without it: the draft is there to finish by hand.
          results.push({ job_id: job.id, number: job.number, ...(month && { month }), ok: false, invoice_id: invoiceId, error: `Its logged work couldn't be added (${e instanceof Error ? e.message : "try again"}). The invoice is in Drafts.` });
          continue;
        }
      }
      let sent = false;
      let error: string | undefined;
      if (send) {
        const invoice = must(await s.db.from("invoices").select("id, number, status, total, balance_due, client_id, client:clients(display_name, email, phone)").eq("id", invoiceId).maybeSingle());
        try {
          const result = await deliver(s, "invoice", invoice, { channel: "email" });
          sent = result.sent;
          // Emailed either way, which is what this job's result says.
          if (sent) await noteFailedWrite(s.db.from("invoices").update({ status: "sent" }).eq("id", invoiceId), "mark an invoice sent", { company_id: s.companyId, invoice_id: invoiceId });
          else error = result.reason ?? "Not sent";
        } catch (e) {
          error = e instanceof HttpError ? e.message : "Couldn't send it";
        }
      }
      results.push({ job_id: job.id, number: job.number, ...(month && { month }), ok: true, invoice_id: invoiceId, sent, error, ...(s.assistant && notBilled.length && { not_billed: notBilled }) });
    }
  }
  return { results };
}

/**
 * A job's logged hours and materials no invoice bills yet (core workToBill, as the invoice's Add
 * logged work step reads them), with the price list items hours can be billed at.
 */
export async function loggedWork(db: Db, companyId: string, jobId: string) {
  const [time, materials, invoices, services] = await Promise.all([
    db.from("time_entries").select("id, user_id, started_at, ended_at, category, approved_at").eq("company_id", companyId).eq("job_id", jobId).not("ended_at", "is", null).order("started_at").limit(2000),
    db.from("job_materials").select("id, name, quantity, unit, service_id, logged_at").eq("company_id", companyId).eq("job_id", jobId).order("logged_at").limit(2000),
    db.from("invoices").select("lines:invoice_line_items(time_entry_ids, material_ids)").eq("company_id", companyId).eq("job_id", jobId).neq("status", "void").limit(500),
    db.from("services").select("id, name, unit, unit_price, taxable, active").eq("company_id", companyId),
  ]);
  const prices = must(services);
  return { ...workToBill({ time: must(time), materials: must(materials), billed: must(invoices).flatMap((i) => i.lines), services: prices }), rates: laborRates(prices) };
}

/**
 * Batch invoicing's "Add logged hours and materials": a job's logged work on its new invoice, as Add
 * logged work starts out ticked (core workLines): the hours at `rateId` (else the first item sold by
 * the hour; none without one), and the materials that have a price. Returns what stayed off for want
 * of a price, by name.
 */
export async function addLoggedWork(s: Pick<SalesScope, "db" | "companyId">, invoiceId: string, jobId: string, rateId: string | undefined, timeZone: string, country?: string | null): Promise<string[]> {
  const work = await loggedWork(s.db, s.companyId, jobId);
  const rate = work.rates.find((r) => r.id === rateId) ?? work.rates[0] ?? null;
  const leftOff = [...(work.hours.length && !rate ? ["Logged hours"] : []), ...work.materials.filter((m) => m.unit_price === null).map((m) => m.name)];
  const lines = workLines({ hours: rate ? work.hours : [], rate, materials: work.materials.filter((m) => m.unit_price !== null), timeZone, country });
  if (!lines.length) return leftOff;
  const sort = Math.max(0, ...must(await s.db.from("invoice_line_items").select("sort").eq("invoice_id", invoiceId)).map((l) => l.sort));
  must(await s.db.from("invoice_line_items").insert(lines.map((l, i) => ({ ...l, company_id: s.companyId, invoice_id: invoiceId, sort: sort + i + 1 }))).select("id"));
  return leftOff;
}

/** An assistant doesn't remind a client about an invoice they heard about within this many days, unless it's told to. */
export const REMINDER_GAP_DAYS = 3;

/**
 * When each invoice's client was last emailed or texted about it, by invoice id: it going out, a
 * reminder and an automation's message alike, from the client's timeline. Not the office's own notes,
 * nor a text that failed. With `days`, only what went out within that many days. `about` quotes, the
 * ids are quotes'.
 */
export async function lastContacted(db: Db, companyId: string, invoiceIds: readonly string[], days?: number, about: "invoice" | "quote" = "invoice"): Promise<Map<string, string>> {
  const last = new Map<string, string>();
  // 100 at a time: the ids go in the address, which only takes so many.
  for (let k = 0; k < invoiceIds.length; k += 100) {
    let query = db
      .from("messages")
      .select("related_id, created_at")
      .eq("company_id", companyId)
      .eq("related_type", about)
      .eq("direction", "out")
      .in("channel", ["email", "sms"])
      .neq("status", "failed")
      .in("related_id", invoiceIds.slice(k, k + 100));
    if (days) query = query.gte("created_at", new Date(Date.now() - days * 86_400_000).toISOString());
    for (const row of must(await query.order("created_at", { ascending: false }).limit(1000))) {
      if (row.related_id && !last.has(row.related_id)) last.set(row.related_id, row.created_at);
    }
  }
  return last;
}

/**
 * Friendly reminders for unpaid invoices, by email; not while a bank payment is on its way, nor
 * while autopay is charging it or will try the card again (its own notice already went). With
 * `skipContactedDays` (an assistant's, which may ask every day), nor when the client was emailed or
 * texted about it within that many days; the screens' own buttons go ahead either way.
 */
export async function remindInvoices(s: SalesScope, invoiceIds: readonly string[], options: { skipContactedDays?: number } = {}) {
  const company = must(await s.db.from("companies").select("name, currency, timezone, country").eq("id", s.companyId).maybeSingle());
  const today = localDate(new Date(), company.timezone || "UTC");
  const invoices = must(
    await s.db
      .from("invoices")
      .select("id, number, status, total, balance_due, due_on, client_id, client:clients(display_name, email, phone)")
      .eq("company_id", s.companyId)
      .in("id", [...invoiceIds])
      .in("status", ["sent", "partially_paid", "overdue"]),
  );
  let sent = 0;
  const skipped: Array<{ number: number | null; reason: string }> = [];
  // Don't ask again while a bank payment is on its way.
  const { data: paying } = await s.db.from("stripe_invoices").select("invoice_id").eq("company_id", s.companyId).eq("status", "processing").in("invoice_id", invoices.map((i) => i.id));
  const processing = new Set((paying ?? []).map((row) => row.invoice_id));
  const { data: charges } = await s.db
    .from("autopay_charges")
    .select("invoice_id, status")
    .eq("company_id", s.companyId)
    .in("status", ["charging", "processing", "failed"])
    .in("invoice_id", invoices.map((i) => i.id));
  const autopay = new Map((charges ?? []).map((row) => [row.invoice_id, row.status]));
  const contacted = options.skipContactedDays ? await lastContacted(s.db, s.companyId, invoices.map((i) => i.id), options.skipContactedDays) : null;
  for (const invoice of invoices) {
    if (Number(invoice.balance_due) <= 0) continue;
    if (processing.has(invoice.id) || autopay.get(invoice.id) === "processing") {
      skipped.push({ number: invoice.number, reason: "A bank payment is on its way" });
      continue;
    }
    if (autopay.has(invoice.id)) {
      skipped.push({ number: invoice.number, reason: autopay.get(invoice.id) === "charging" ? "It's being charged automatically" : "Autopay will try the card again" });
      continue;
    }
    const heard = contacted?.get(invoice.id);
    if (heard) {
      skipped.push({ number: invoice.number, reason: `They were already emailed or texted about it on ${formatter("en", { country: company.country }).date(heard, { timeZone: company.timezone || "UTC" })}` });
      continue;
    }
    try {
      // In the client's language (deliver makes the words once it knows it), as words nobody typed.
      const result = await deliver(s, "invoice", invoice, { channel: "email" }, async (t) => {
        const amount = formatter(t.locale, { currency: company.currency }).moneyCents(Number(invoice.balance_due));
        const number = `${invoice.number}`;
        const day = invoice.due_on ? formatter(t.locale, { country: company.country }).date(`${invoice.due_on}T12:00:00Z`, { month: "long", year: undefined, timeZone: "UTC" }) : null;
        // An early reminder says when it's due; once that day has passed, when it was.
        const owed = !day
          ? t("A friendly reminder that {amount} is still owed on invoice #{number}.", { amount, number })
          : invoice.due_on! < today
            ? t("A friendly reminder that {amount} is still owed on invoice #{number}, which was due {date}.", { amount, number, date: day })
            : t("A friendly reminder that {amount} is still owed on invoice #{number}, which is due {date}.", { amount, number, date: day });
        return { subject: t("Reminder: invoice #{number} from {company}", { number, company: company.name }), intro: `${owed} ${await invoiceLinkLine(s, t)}` };
      });
      if (result.sent) sent++;
      else skipped.push({ number: invoice.number, reason: result.reason ?? "Not sent" });
    } catch (e) {
      skipped.push({ number: invoice.number, reason: e instanceof HttpError ? e.message : "Couldn't send it" });
    }
  }
  return { sent, skipped };
}
