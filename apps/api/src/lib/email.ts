import { greetingName } from "@crewtavo/core";
import { intlLocaleOf, msg, translator, type Locale, type Translate } from "@crewtavo/core/i18n";
import { LINK_PATTERN } from "@crewtavo/core/campaigns";
/**
 * Plain-text messages rendered as a simple, readable HTML email: paragraphs, clickable links,
 * the company's logo or name, and (for marketing) the address and an unsubscribe link. A campaign
 * email's links can go through tracked links (`href`) and it can carry a tracking image (`pixel`):
 * the text and button labels stay the links as written, and the unsubscribe link is never tracked.
 */

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const asIs = (url: string) => url;

function linkify(text: string, href: (url: string) => string): string {
  let html = "";
  let last = 0;
  for (const match of text.matchAll(LINK_PATTERN)) {
    const url = match[0];
    html += `${escape(text.slice(last, match.index))}<a href="${escape(href(url))}" style="color:#2c611a;font-weight:600;word-break:break-all">${escape(url)}</a>`;
    last = match.index + url.length;
  }
  return html + escape(text.slice(last));
}

/** A link on its own line becomes a button; the label depends on where it goes. */
function buttonLabel(url: string): string {
  // Autopay's receipt and notices (services/autopay.ts): the invoice's tip, and the client's autopay page.
  if (/[?&]tip=1\b/.test(url)) return msg("Add a tip");
  if (/[?&]view=autopay\b/.test(url)) return msg("Manage autopay");
  if (url.includes("/hub/")) return msg("View online");
  if (url.includes("/refer/")) return msg("Request a quote");
  if (url.includes("/api/public/r/")) return msg("Leave a review");
  // A website form's message, to the office (services/websiteForms.ts).
  if (/\/requests\/[0-9a-f-]{36}$/.test(url)) return msg("Open the request");
  // A careers form's application, to the office (services/careers.ts).
  if (/\/applicants\/[0-9a-f-]{36}$/.test(url)) return msg("Open the application");
  return msg("Open");
}

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/** Whether a link on its own line may be a button: any link, with `base` only one to that address, and with `base` null none. */
const buttonFor = (url: string, base: string | null | undefined) => base === undefined || (base !== null && originOf(url) === originOf(base));

function paragraph(p: string, code: string | null | undefined, href: (url: string) => string, buttons: Record<string, string> | undefined, shown: readonly string[] | undefined, label: string | null | undefined, base: string | null | undefined, t: Translate): string {
  const trimmed = p.trim();
  if (code && trimmed === code) {
    return `<p style="margin:0 0 20px;font-size:32px;font-weight:800;letter-spacing:0.2em;font-variant-numeric:tabular-nums">${escape(code)}</p>`;
  }
  if (/^https?:\/\/\S+$/.test(trimmed) && buttonFor(trimmed, base)) {
    const url = escape(href(trimmed));
    const button = `<p style="margin:0 0 20px"><a href="${url}" style="display:inline-block;background:#3b7d23;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:8px">${escape(t(buttons?.[trimmed] ?? label ?? buttonLabel(trimmed)))}</a></p>`;
    // A link the client is meant to pass on (their referral link) is written out under it, to copy.
    return shown?.includes(trimmed) ? `${button}<p style="margin:-8px 0 20px;font-size:13px">${linkify(trimmed, href)}</p>` : button;
  }
  return `<p style="margin:0 0 16px">${linkify(p, href).replace(/\n/g, "<br>")}</p>`;
}

export interface EmailParts {
  companyName: string;
  /** The company's logo (services/logo.ts logoImage), shown in place of its name. */
  logo?: { src: string; width: number; height: number } | null;
  text: string;
  /** Shown under the message, e.g. the company's postal address (required for marketing email). */
  footer?: string | null;
  unsubscribeUrl?: string | null;
  /** A one-time code (signing in by email): the paragraph that is just this code is shown large. */
  code?: string | null;
  /** Where each link in the text goes (a campaign's tracked link); shown as written. */
  href?: (url: string) => string;
  /** A campaign email's tracking image, after the footer. */
  pixel?: string | null;
  /** A button's label for a link on its own line, by the link as written, where its address can't say (a Client Hub home). */
  buttons?: Record<string, string>;
  /** Links on their own line written out under their button too, so they can be copied (a client's own referral link). */
  showUrls?: readonly string[];
  /** The label for the message's link buttons, in place of the one the link's address picks (an autopay invite's "Save your card"). */
  button?: string | null;
  /**
   * This Crewtavo's own address (APP_URL), for an email that carries what an outsider typed (a
   * website form's message, a job application): only a link to it becomes a button, and any other
   * link stays a link in the text, so nobody can make their own link look like the email's button.
   * Null when the address isn't known (no APP_URL): then no link is a button.
   */
  base?: string | null;
  /** The recipient's language: the html lang and the email's own button and unsubscribe words. */
  locale?: Locale | string | null;
}

export function renderEmail({ companyName, logo, text, footer, unsubscribeUrl, code, href = asIs, pixel, buttons, showUrls, button, base, locale }: EmailParts): { html: string; text: string } {
  const t = translator(locale);
  const paragraphs = text.trim().split(/\n{2,}/).map((p) => paragraph(p, code, href, buttons, showUrls, button, base, t)).join("");
  const unsubscribe = t("Unsubscribe");
  const foot = [footer ? escape(footer) : null, unsubscribeUrl ? `<a href="${escape(unsubscribeUrl)}" style="color:#5f6f76">${escape(unsubscribe)}</a>` : null].filter(Boolean).join(" · ");
  const html = `<!doctype html><html lang="${intlLocaleOf(t.locale)}"><body style="margin:0;padding:24px 12px;background:#f6f5f1;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:#0f2a35">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;border:1px solid #e3e2dd">
<tr><td style="padding:20px 24px 0;font-weight:800;font-size:17px">${logo ? `<img src="${escape(logo.src)}" width="${logo.width}" height="${logo.height}" alt="${escape(companyName)}" style="display:block;border:0;width:${logo.width}px;height:${logo.height}px">` : escape(companyName)}</td></tr>
<tr><td style="padding:16px 24px 8px;font-size:15px;line-height:1.6">${paragraphs}</td></tr>
</table>
${foot ? `<p style="max-width:560px;margin:12px auto 0;font-size:12px;color:#5f6f76;text-align:center">${foot}</p>` : ""}
${pixel ? `<img src="${escape(pixel)}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">` : ""}
</td></tr></table></body></html>`;
  const plain = [text.trim().replace(LINK_PATTERN, (url) => href(url)), footer, unsubscribeUrl ? `${unsubscribe}: ${unsubscribeUrl}` : null].filter(Boolean).join("\n\n");
  return { html, text: plain };
}

/** "Jane Smith" -> "Jane". Businesses and longer names ("Town of Rocky Mount") stay whole. */
export const firstName = greetingName;

export const isEmail = (value: string | null | undefined) => Boolean(value && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value.trim()));

/** A company's postal address on one line: "1 Main St, Radford, VA, 24141". */
export function companyAddress(address: Record<string, string | undefined> | null | undefined): string {
  if (!address) return "";
  return [address.line1, address.line2, [address.city, address.region].filter(Boolean).join(", "), address.postal_code].filter(Boolean).join(", ");
}

/** Under an email: the company's name and postal address, which every marketing email carries. */
export function companyFooter(company: { name: string; address?: unknown }) {
  return [company.name, companyAddress(company.address as Record<string, string | undefined> | null | undefined)].filter(Boolean).join(" · ");
}

// ---------------------------------------------------------------------------------------------
// Designed campaign emails: a board piece's HTML, sent as the email. The piece's styles are inlined
// (juice) because mail apps strip <style>; its links go through the same tracked links as a plain
// campaign's; and the company's postal address, unsubscribe link and tracking image are added here,
// never inside the piece, so no design can drop them.
// ---------------------------------------------------------------------------------------------

import juice from "juice";

/** The links an href carries, in order of first use: what renew_campaign_recipient allows the tracked links to go to. */
export function htmlLinks(html: string): string[] {
  const links: string[] = [];
  for (const match of html.matchAll(/<a\s[^>]*href="([^"]+)"/gi)) {
    const url = match[1];
    if (/^https?:\/\//i.test(url) && !links.includes(url)) links.push(url);
    if (links.length >= 30) break;
  }
  return links;
}

/**
 * A piece is a whole HTML document (it is drawn as one on the board), but the email's own document
 * is the wrapper's: the piece's body content is what goes inside, its body's own style kept on a
 * div so a background or font set there still holds. Done after juicing, so the head's styles have
 * already become inline and nothing they shaped is lost with the envelope.
 */
function bodyContent(html: string): string {
  const body = /<body([^>]*)>([\s\S]*?)<\/body>/i.exec(html);
  if (!body) return html;
  const style = /style="([^"]*)"/i.exec(body[1] ?? "")?.[1];
  const inner = (body[2] ?? "").trim();
  return style ? `<div style="${style}">${inner}</div>` : inner;
}

/**
 * The piece ready to send: styles inlined, links tracked, the unsubscribe and postal address
 * underneath. Returns the HTML and the text part (the piece's words, with the links it carried).
 */
export function renderDesignedEmail({ html, footer, unsubscribeUrl, href = asIs, pixel, locale }: { html: string; footer: string; unsubscribeUrl: string; href?: (url: string) => string; pixel: string | null; locale?: string }): { html: string; text: string } {
  const t = translator(locale);
  const inlined = juice(html, {
    applyStyleTags: true,
    removeStyleTags: true,
    preserveMediaQueries: true,
    preserveFontFaces: true,
    applyWidthAttributes: true,
    applyHeightAttributes: true,
    applyAttributesTableElements: true,
    xmlMode: false,
  });
  const tracked = bodyContent(inlined).replace(/(<a\s[^>]*href=")([^"]+)(")/gi, (whole, before, url, after) => (url.startsWith("http") ? `${before}${href(url)}${after}` : whole));
  const unsubscribe = t("Unsubscribe");
  const foot = `<p style="max-width:600px;margin:14px auto 0;font-size:12px;color:#5f6f76;text-align:center;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif">${escape(footer)} · <a href="${escape(unsubscribeUrl)}" style="color:#5f6f76">${escape(unsubscribe)}</a></p>`;
  const out = `<!doctype html><html lang="${intlLocaleOf(t.locale)}"><body style="margin:0;padding:24px 12px;background:#f6f5f1">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<div style="max-width:600px;margin:0 auto">${tracked}</div>
${foot}
${pixel ? `<img src="${escape(pixel)}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">` : ""}
</td></tr></table></body></html>`;
  const text = [designedText(tracked), footer, `${unsubscribe}: ${unsubscribeUrl}`].filter(Boolean).join("\n\n");
  return { html: out, text };
}

/** The piece as plain words, for the text part. As the plain pipeline's text is, its links are the tracked ones the HTML carries, so reading it aloud still leads where the send leads. */
function designedText(html: string): string {
  // Links first become their label and the address, so a button reads where it goes.
  const linked = html.replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (whole, url, label) => {
    const words = label.replace(/<[^>]+>/g, "").trim();
    return url.startsWith("http") ? `${words}${words ? ": " : ""}${url}` : words;
  });
  return linked
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
