/**
 * Writing a marketing email, shared by a one-off campaign (CampaignPage) and the automated
 * campaigns' Edit email (AutomatedCampaigns): the subject, the message with its {{tokens}} to
 * insert where the cursor is, a preview with sample values, and sending yourself a test. The preview
 * draws a link on a line of its own as the button clients get (lib/email.ts on the server).
 */
import { useMutation } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import styles from "./Marketing.module.css";

export interface Token {
  token: string;
  label: string;
}

/** The message with sample values in place of its tokens. */
export const renderSample = (text: string, vars: Record<string, string>) => text.replace(/\{\{\s*([a-z_.]+)\s*\}\}/gi, (_, key: string) => vars[key] ?? "");

export function SubjectField({ value, onChange, placeholder, disabled }: { value: string; onChange: (subject: string) => void; placeholder?: string; disabled?: boolean }) {
  return (
    <Field label={t("Subject line")}>
      <input className="input" value={value} maxLength={200} disabled={disabled} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </Field>
  );
}

export function MessageField({ value, onChange, tokens, hint, disabled, label, maxLength = 20000, minHeight = 240, error }: {
  value: string; onChange: (body: string) => void; tokens: Token[]; hint?: ReactNode; disabled?: boolean; label?: string; maxLength?: number; minHeight?: number; error?: string | null;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const insert = (token: string) => {
    const el = ref.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? start;
    onChange(value.slice(0, start) + token + value.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };
  return (
    <>
      <Field label={label ?? t("Message")} hint={hint} error={error}>
        <textarea ref={ref} className="textarea" style={{ minHeight }} value={value} maxLength={maxLength} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
      </Field>
      {!disabled && (
        <div className="token-list">
          {tokens.map((tok) => (
            <button key={tok.token} type="button" className="token" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(`{{${tok.token}}}`)}>{t(tok.label)}</button>
          ))}
        </div>
      )}
    </>
  );
}

const LINK_TOKEN = /^\{\{\s*link\s*\}\}$/i;

/**
 * The message as paragraphs, as the email has them: {{link}} on a line of its own is a button named
 * `linkLabel`, and another link on its own line is an "Open" button.
 */
export function previewParagraphs(body: string, vars: Record<string, string>, linkLabel: string): Array<{ text: string; button?: string }> {
  return body
    .trim()
    .split(/\n{2,}/)
    .filter((p) => p.trim())
    .map((p) => {
      const text = renderSample(p, vars).trim();
      if (LINK_TOKEN.test(p.trim())) return { text, button: linkLabel };
      if (/^https?:\/\/\S+$/.test(text)) return { text, button: t("Open", { context: "email-button" }) };
      return { text: renderSample(p, vars) };
    });
}

/** The company's address on one line, as the server writes it under every marketing email (lib/email.ts companyAddress). */
export function companyAddressLine(address: { line1?: string; line2?: string; city?: string; region?: string; postal_code?: string } | null | undefined): string {
  if (!address) return "";
  return [address.line1, address.line2, [address.city, address.region].filter(Boolean).join(", "), address.postal_code].filter(Boolean).join(", ");
}

/** The line under the email, as the server writes it: the company's name and address, then Unsubscribe for marketing. */
export const previewFooter = (companyName: string, address: string | null | undefined, unsubscribe: boolean) =>
  [companyName, address || null, unsubscribe ? t("Unsubscribe") : null].filter(Boolean).join(" · ");

/** `heading={false}` where a section above already names it (a campaign's page has a Preview section). */
export function EmailPreview({ companyName, address, subject, body, vars, unsubscribe, linkLabel, heading = true }: { companyName: string; address?: string | null; subject: string; body: string; vars: Record<string, string>; unsubscribe: boolean; linkLabel: string; heading?: boolean }) {
  const paragraphs = previewParagraphs(body, vars, t(linkLabel));
  return (
    <div className="stack-sm">
      {heading && <span className={styles.label}>{t("Preview")}</span>}
      <div className="email-preview">
        {/* The sheet stays white in dark mode too, as the email does: its words keep their own dark colours (features.css). */}
        <div className="sheet-inner">
          <div className="email-subject small" style={{ marginBottom: 6 }}>{t("Subject:")} <strong>{renderSample(subject, vars) || t("No subject")}</strong></div>
          <div style={{ fontWeight: 700, marginBottom: 12 }}>{companyName}</div>
          {paragraphs.length ? (
            paragraphs.map((p, i) => (p.button ? <p key={i} className="email-button-row"><span className="email-button" title={p.text}>{p.button}</span></p> : <p key={i} className="email-paragraph">{p.text}</p>))
          ) : (
            <span className="email-placeholder">{t("Your message appears here.")}</span>
          )}
        </div>
        <div className="email-foot">{previewFooter(companyName, address, unsubscribe)}</div>
      </div>
    </div>
  );
}

/**
 * Send yourself (or whoever's typed) a test copy, posted to `path` with what's being written. Over
 * another dialog, `onSent` says it went there instead of a toast, which would sit on its buttons.
 */
export function TestEmailDialog({ path, body, defaultTo, onClose, onSent }: { path: string; body?: Record<string, unknown>; defaultTo: string; onClose: () => void; onSent?: (to: string) => void }) {
  const [to, setTo] = useState(defaultTo);
  const test = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ to: string }>(path, { ...body, to: to.trim() }),
    onSuccess: (r) => {
      if (onSent) onSent(r.to);
      else toast.success(t("Test sent to {to}", { to: r.to }));
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={t("Send a test")} size="sm">
      <form onSubmit={(e) => { e.preventDefault(); test.mutate(); }}>
        <Field label={t("Send to")}><input className="input" type="email" value={to} onChange={(e) => setTo(e.target.value)} required /></Field>
        <FormError error={test.error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="mail" loading={test.isPending}>{t("Send test")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
