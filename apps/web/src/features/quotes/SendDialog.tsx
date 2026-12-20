/**
 * Email, text or copy a client link for a quote or invoice. It can go to several people at once:
 * the client and their contacts are listed to tick (the client's own address starts ticked, and so
 * do contacts ticked for reminders once the company sends to contacts), and another address can
 * still be typed in. An invoice's email starts in the business's own words when it wrote some
 * (Settings → Company → Invoice email, core invoiceEmail.ts), filled in with the invoice's details,
 * and can carry the invoice as a PDF, ticked to start with when the business attaches it to every one.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { useEmailTypo } from "@/components/ui/EmailTypo";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { api, ApiError } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { companyCountry } from "@/lib/format";
import { useSession } from "@/lib/session";
import { formatPhoneTyping } from "@/lib/validate";
import { listWords, ownChoices, sendList, sendListProblem, sendPayload, type SendChannel, type SendChoices } from "./sendRecipients";
import { attachesInvoicePdf } from "@crewtavo/core/billing";
import { fillInvoiceEmail, invoiceEmail, type InvoiceEmailValues } from "@crewtavo/core/invoiceEmail";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { phoneExample } from "@crewtavo/core/phone";
import { getLocale, t } from "@/lib/i18n";

type Channel = SendChannel | "link";
/** The most an email's message may be, as the server takes it (services/sales.ts sendSchema). */
const MESSAGE_MAX = 4000;

interface Sent {
  link: string;
  sent: boolean;
  reason?: string;
  /** Who it went to, and anyone it didn't reach (a server from before it sent to several says neither). */
  sent_to?: string[];
  not_sent?: Array<{ to: string; reason: string }>;
  /** The sender's own copy, when they asked for one. */
  copy?: { to: string; sent: boolean; reason?: string };
  /** The invoice's PDF, when the business attaches it to the email (Settings → Company). */
  pdf?: { attached: boolean; reason?: string };
}

// "Send me a copy" stays as this person last left it, on this device: there's no per-person setting to keep it in.
const copyKey = (companyId: string, userId: string) => `crewtavo.send-copy.${companyId}.${userId}`;
function readCopy(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}
function storeCopy(key: string, on: boolean) {
  try {
    if (on) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {
    // Private mode: it starts unticked next time.
  }
}

export function SendDialog({
  kind,
  id,
  number,
  email,
  phone,
  textsOffSince,
  fill,
  onClose,
  onSent,
}: {
  kind: "quote" | "invoice";
  id: string;
  number?: number | null;
  email: string | null;
  phone: string | null;
  /** When the client's texts went off: Crewtavo doesn't text their number, though another one can be texted. */
  textsOffSince?: string | null;
  /** The invoice's details, for an email in the business's own words: without them, the email is Crewtavo's usual one. */
  fill?: InvoiceEmailValues;
  onClose: () => void;
  onSent?: () => void;
}) {
  const { company, config, userId } = useSession();
  const copyAt = copyKey(company.id, userId);
  const [copyMe, setCopyMe] = useState(() => readCopy(copyAt));
  const [channel, setChannel] = useState<Channel>(email ? "email" : phone && !textsOffSince ? "sms" : "link");
  const label = (kind === "quote" ? t("Quote #{number}", { number: number ?? "" }) : t("Invoice #{number}", { number: number ?? "" })).trim();
  // The subject as it's offered, in the sender's language. Left as it is, the server writes the same
  // subject in the client's own language (subject_as_offered, services/sales.ts deliver); edited, it goes as typed.
  const offeredSubject = t("{label} from {company}", { label, company: company.name });
  // The business's own invoice email, filled in with this invoice's details: the whole email, which
  // the server sends as written, with each person's own link where it says {{link}}. A text starts empty.
  const own = kind === "invoice" && fill ? invoiceEmail(company.settings) : null;
  const ownSubject = own && fill && own.subject.trim() ? fillInvoiceEmail(own.subject, fill, t).replace(/\s+/g, " ") : null;
  const [subject, setSubject] = useState(ownSubject ?? offeredSubject);
  const [messages, setMessages] = useState<Record<SendChannel, string>>(() => ({ email: own && fill ? fillInvoiceEmail(own.body, fill, t) : "", sms: "" }));
  const message = channel === "link" ? "" : messages[channel];
  const setMessage = (text: string) => channel !== "link" && setMessages({ ...messages, [channel]: text });
  // The business's own words go as the whole email while there are some: emptied, it's Crewtavo's usual one.
  const ownWords = Boolean(own) && channel === "email" && message.trim() !== "";
  // Starts as the business attaches it to every invoice email (Settings → Company). Until the person
  // changes it, the server goes by the business's switch as saved: the copy here is from signing in.
  const [pdfChoice, setPdfChoice] = useState<boolean | null>(null);
  const pdf = pdfChoice ?? attachesInvoicePdf(company.settings);
  // The client and their contacts, from the server. Until it answers (or if it can't: offline, or
  // a server from before this), the client's own email and phone, as the dialog always offered.
  const choices = useQuery({
    queryKey: ["send-choices", kind, id],
    queryFn: () => api.get<SendChoices>(`/${kind}s/${id}/recipients`),
    retry: false,
    staleTime: 0,
    meta: { silent: true },
  });
  const offered = choices.data ?? ownChoices({ email, phone, textsOffSince });
  // Who's ticked by email and by text, once the person has changed it; before that, who starts ticked.
  const [picked, setPicked] = useState<Partial<Record<SendChannel, string[]>>>({});
  const [typed, setTyped] = useState<Record<SendChannel, string>>({ email: "", sms: "" });
  // A slip in the address typed ("gmial.com"): the quote would bounce where nobody sees it.
  const typo = useEmailTypo(typed.email, (email) => setTyped((was) => ({ ...was, email })));
  const people = channel === "link" ? [] : offered[channel];
  const ticked = channel === "link" ? [] : (picked[channel] ?? people.filter((p) => p.ticked).map((p) => p.to));
  const list = channel === "link" ? [] : sendList(channel, ticked, typed[channel]);
  const problem = channel === "link" ? null : sendListProblem(channel, list, offered.max);
  const [tried, setTried] = useState(false);
  const toggle = (to: string, on: boolean) => {
    if (channel === "link") return;
    setPicked({ ...picked, [channel]: on ? [...ticked, to] : ticked.filter((t) => t !== to) });
  };

  const send = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      // A field typed into the business's own words is filled in too, as the ones it started with were.
      const words = ownWords && fill ? { subject: fillInvoiceEmail(subject, fill, t).replace(/\s+/g, " "), message: fillInvoiceEmail(message, fill, t) } : { subject, message };
      // A long invoice's line items can take the business's words past what an email may say.
      if (words.message.length > MESSAGE_MAX) throw new ApiError(t("With the invoice's details filled in, the message is over {max} characters. Shorten it to send it.", { max: MESSAGE_MAX.toLocaleString(t.locale) }), 400);
      const result = await api.post<Sent>(`/${kind}s/${id}/send`, {
        ...sendPayload({ channel, list, ...words }),
        ...(channel === "email" && !ownWords && subject === offeredSubject ? { subject_as_offered: true } : {}),
        ...(ownWords ? { message_is_body: true } : {}),
        ...(kind === "invoice" && channel === "email" && pdfChoice !== null ? { attach_pdf: pdfChoice } : {}),
        ...(channel === "email" && copyMe ? { copy: true } : {}),
      });
      // It reached nobody (email isn't set up, the provider is down): nothing was sent and it isn't
      // marked sent, so its link shows the client nothing yet. The form stays, to try again or to
      // take the link from "Copy link", which makes it theirs to open.
      if (!result.sent && channel !== "link") throw new ApiError([result.reason ? translateError(getLocale(), result.reason) : "", t("Copy the link and send it yourself.")].filter(Boolean).join(" "), 409);
      return result;
    },
    onSuccess: (r) => {
      onSent?.();
      if (channel === "link") void copyText(r.link, t("Link copied. Paste it into a message to your client."));
    },
  });

  const unavailable = (channel === "email" && !config.features.email) || (channel === "sms" && !config.features.sms);
  // The invoice goes as a PDF with this email.
  const pdfToo = kind === "invoice" && channel === "email" && pdf;
  const done = send.data;
  // A server from before it sent to several sent to the first one only, and doesn't say who.
  const reached = done?.sent_to ?? list.slice(0, 1);
  // Contacts who aren't ticked to start with only because the company hasn't turned that on.
  const contactsHeld = !offered.contacts_on && people.some((p) => p.contact_id);

  return (
    <Dialog open onClose={onClose} title={done ? (done.sent ? t("Sent") : t("Link ready")) : kind === "quote" ? t("Send quote") : t("Send invoice")} description={done ? undefined : kind === "quote" ? t("{label} for your client to review and approve online.", { label }) : t("{label} for your client to view and pay online.", { label })}>
      {done ? (
        <div className="dialog-body">
          {done.sent ? (
            <div className="stack-sm" style={{ justifyItems: "center", textAlign: "center", padding: "8px 0" }}>
              <span className="success-mark"><Icon name="check" size={30} bold /></span>
              <strong style={{ fontSize: 16 }}>{channel === "email" ? t("Emailed to {who}", { who: listWords(reached) }) : t("Texted to {who}", { who: listWords(reached) })}</strong>
              {done.copy?.sent && <span className="muted small">{t("A copy went to {who}.", { who: done.copy.to })}</span>}
              {done.pdf?.attached && <span className="muted small">{t("The invoice's PDF went with it.")}</span>}
              {config.features.devMail && <span className="muted small">{t("Development mode: it's in the local Mailpit inbox.")}</span>}
            </div>
          ) : null}
          {done.not_sent?.map((missed) => (
            <div key={missed.to} className="callout callout-warning"><Icon name="alert" size={16} /><div className="grow">{t("It didn't reach {who}.", { who: missed.to })} <span style={{ fontWeight: 400 }}>{translateError(getLocale(), missed.reason)}</span></div></div>
          ))}
          {done.sent && done.pdf && !done.pdf.attached && (
            <div className="callout callout-warning"><Icon name="alert" size={16} /><div className="grow">{t("It went without the PDF, which couldn't be made just then.")} <span style={{ fontWeight: 400 }}>{t("Use “Print or save PDF” on the invoice to send it yourself.")}</span></div></div>
          )}
          {done.copy && !done.copy.sent && (
            <div className="callout callout-warning"><Icon name="alert" size={16} /><div className="grow">{t("Your copy didn't go.")} <span style={{ fontWeight: 400 }}>{translateError(getLocale(), done.copy.reason ?? "")}</span></div></div>
          )}
          <div className="field">
            <span>{t("Client link")}</span>
            <div className="row">
              <input className="input" readOnly value={done.link} onFocus={(e) => e.target.select()} />
              <Button icon="copy" onClick={() => copyText(done.link, t("Link copied"))}>{t("Copy")}</Button>
            </div>
          </div>
          <div className="form-actions">
            <a className="btn" href={done.link} target="_blank" rel="noreferrer"><Icon name="external" size={16} />{t("Preview")}</a>
            <Button variant="primary" onClick={onClose}>{t("Done")}</Button>
          </div>
        </div>
      ) : (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            setTried(true);
            if (!problem) send.mutate();
          }}
        >
          <div className="segmented" role="group" aria-label={t("How to send")}>
            <button type="button" aria-pressed={channel === "email"} onClick={() => setChannel("email")}>{t("Email")}</button>
            <button type="button" aria-pressed={channel === "sms"} onClick={() => setChannel("sms")}>{t("Text")}</button>
            <button type="button" aria-pressed={channel === "link"} onClick={() => setChannel("link")}>{t("Copy link")}</button>
          </div>
          {textsOffSince && <p className="muted small" style={{ margin: 0 }}>{t("Their texts are off, so their own number can't be texted. You can text a different one.")}</p>}
          {unavailable && (
            <div className="callout callout-info">
              <Icon name="info" size={16} />
              <div className="grow">{channel === "email" ? t("Email isn't turned on yet. Use “Copy link” and send it yourself.") : t("Texting isn't turned on yet. Use “Copy link” and send it yourself.")}</div>
            </div>
          )}
          {channel !== "link" && people.length > 0 && (
            <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0, gap: 6 }}>
              <legend className="strong small" style={{ padding: 0, marginBottom: 4 }}>{t("Send to")}</legend>
              {people.map((p) => (
                <label key={p.to} className="checkbox" style={{ alignItems: "flex-start" }}>
                  <input type="checkbox" checked={!p.blocked && ticked.includes(p.to)} disabled={Boolean(p.blocked)} onChange={(e) => toggle(p.to, e.target.checked)} />
                  <span style={{ minWidth: 0 }}>
                    {p.name}
                    <span className="muted small" style={{ display: "block", overflowWrap: "anywhere" }}>
                      {[p.to, p.contact_id ? t("Contact", { context: "recipient" }) : "", p.blocked ? t("{reason}, so they can't be texted", { reason: translateError(getLocale(), p.blocked) }) : ""].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </label>
              ))}
              {contactsHeld && <span className="muted small">{t("Contacts aren't ticked to start with. Tick anyone this should go to.")}</span>}
            </fieldset>
          )}
          {channel !== "link" && (
            <Field
              label={people.length ? (channel === "email" ? t("Another address") : t("Another number")) : channel === "email" ? t("To") : t("Mobile number")}
              optional={people.length > 0}
              hint={channel === "email" ? (typo.hint ?? (people.length > 0 ? t("For more than one, put a comma between them.") : undefined)) : undefined}
              requiredMessage={channel === "email" ? t("Add the email to send it to.") : t("Add the number to text it to.")}
            >
              <input
                className="input"
                type={channel === "email" ? "email" : "tel"}
                multiple={channel === "email"}
                value={typed[channel]}
                onChange={(e) => setTyped({ ...typed, [channel]: channel === "sms" ? formatPhoneTyping(e.target.value) : e.target.value })}
                required={people.length === 0}
                onBlur={channel === "email" ? typo.onBlur : undefined}
                placeholder={channel === "email" ? "client@example.com" : (phoneExample(companyCountry()) ?? "(555) 555-0123")}
              />
            </Field>
          )}
          {channel !== "link" && tried && problem && <span className="field-error" role="alert">{problem}</span>}
          {channel === "email" && <Field label={t("Subject")}><input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} required /></Field>}
          {channel !== "link" && (
            <Field
              label={t("Message")}
              optional
              hint={ownWords ? t("{link} is where the link to the invoice goes. Take it out and the link goes at the end.", { link: "{{link}}" }) : pdfToo ? t("The link and the invoice's PDF are added automatically.") : t("The link is added automatically.")}
            >
              <textarea className="textarea" rows={own && channel === "email" ? 9 : undefined} value={message} onChange={(e) => setMessage(e.target.value)} maxLength={channel === "sms" ? 400 : MESSAGE_MAX} placeholder={kind === "quote" ? t("Thanks for having us out. Here's what we recommend…") : t("Thanks for your business.")} />
            </Field>
          )}
          {kind === "invoice" && channel === "email" && (
            <label className="checkbox">
              <input type="checkbox" checked={pdf} onChange={(e) => setPdfChoice(e.target.checked)} />
              {t("Attach the invoice as a PDF")}
            </label>
          )}
          {channel === "email" && (
            <label className="checkbox">
              <input
                type="checkbox"
                checked={copyMe}
                onChange={(e) => {
                  setCopyMe(e.target.checked);
                  storeCopy(copyAt, e.target.checked);
                }}
              />
              {t("Send me a copy")}
            </label>
          )}
          {channel === "link" && <p className="muted" style={{ margin: 0 }}>{kind === "quote" ? t("Copies a link you can paste into any message, and marks the quote as sent.") : t("Copies a link you can paste into any message, and marks the invoice as sent.")}</p>}
          <FormError error={send.error} />
          <div className="form-actions">
            <FormChecks />
            <Button onClick={onClose}>{t("Cancel")}</Button>
            <Button type="submit" variant="primary" icon={channel === "link" ? "copy" : "send"} loading={send.isPending} disabled={unavailable}>
              {channel === "link"
                ? t("Copy link")
                : channel === "email"
                  ? pdfToo
                    ? list.length > 1 ? t("Send {count} emails with PDF", { count: list.length }) : t("Send email with PDF")
                    : list.length > 1 ? t("Send {count} emails", { count: list.length }) : t("Send email")
                  : list.length > 1 ? t("Send {count} texts", { count: list.length }) : t("Send text")}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
