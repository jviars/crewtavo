/**
 * A campaign's text (CampaignPage): writing it with its merge fields; what it comes to as it goes
 * (the business's name first, "Reply STOP to opt out." last), counted in characters and segments as
 * the texting service bills them; the bubble a client sees; texting yourself a test; and who can be
 * texted at all (public.campaign_text_audience): clients who agreed in writing to marketing texts,
 * with a mobile number, who haven't texted STOP.
 */
import { TEXT_LIMIT_MAX } from "@crewtavo/core/campaigns";
import { smsPlain, smsSegments } from "@crewtavo/core/marketing";
import { useMutation } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import { MessageField } from "./EmailEditor";
import styles from "./Marketing.module.css";
import { msg, t, T } from "@/lib/i18n";

export const TEXT_TOKENS = [
  { token: "client.first_name", label: msg("First name") },
  { token: "client.name", label: msg("Full name") },
  { token: "company.phone", label: msg("Your phone") },
  { token: "link", label: msg("Client Hub link") },
];

export const TEXT_TEMPLATES = [
  { label: msg("Seasonal reminder"), icon: "calendar" as const, text: msg("Hi {{client.first_name}}, spring spots are filling up. Book yours here: {{link}}") },
  { label: msg("We miss you"), icon: "history" as const, text: msg("Hi {{client.first_name}}, it's been a while! If anything around the property needs a hand, ask for a visit here: {{link}}") },
  { label: msg("Thank you"), icon: "thumbsUp" as const, text: msg("Thanks for trusting us this year, {{client.first_name}}. Know someone who could use our help? We'd be grateful for the intro.") },
];

/** Who a campaign's text reaches, said where the count is. */
export const WHO_IS_TEXTED =
  msg("Clients who agreed in writing to marketing texts (recorded on their page), with a mobile number, who haven't texted STOP or had texts turned off. One text per number.");

/** The characters a text of `segments` segments holds: 160 in one, 153 a part; 70 and 67 with an emoji or a curly quote. */
const roomFor = (segments: number, plain: boolean) => (segments === 1 ? (plain ? 160 : 70) : segments * (plain ? 153 : 67));

/** "142/160 · 1 segment", as the text goes with the sample client's name. */
export function textCount(text: string) {
  const segments = smsSegments(text);
  const plain = smsPlain(text);
  return { segments, plain, chars: [...text].length, room: roomFor(segments, plain) };
}

export const segmentWords = (n: number) => t.plural(n, { one: "{count} segment", other: "{count} segments" }, { count: n.toLocaleString("en-US") });

/** The text being written, with its merge fields and how long it comes to as it goes. */
export function TextMessageField({ value, onChange, sample, most, disabled }: { value: string; onChange: (text: string) => void; sample: string; most: number; disabled?: boolean }) {
  const count = textCount(sample);
  return (
    <div className="stack-sm">
      <MessageField
        label={t("Text")}
        value={value}
        onChange={onChange}
        tokens={TEXT_TOKENS}
        maxLength={1000}
        minHeight={120}
        disabled={disabled}
        hint={
          <span className={styles.textCount}>
            <span className={styles.textCountFigures}>{count.chars}/{count.room} · {segmentWords(count.segments)}</span>
            <span>{t("Your business name goes first and “Reply STOP to opt out.” last, counted here.")}</span>
          </span>
        }
      />
      {!count.plain && <p className={styles.autoNote} data-tone="warning">{t("An emoji or a curly quote makes each segment 70 characters instead of 160.")}</p>}
      {most > count.segments && <p className={styles.autoNote}>{t("Up to {segments} for clients with longer names.", { segments: segmentWords(most) })}</p>}
    </div>
  );
}

/** A link in the text drawn as one, as the phone shows it. */
function withLinks(text: string) {
  return text.split(/(https?:\/\/\S+)/g).map((part, i) => (i % 2 ? <span key={i} className={styles.bubbleLink}>{part}</span> : <Fragment key={i}>{part}</Fragment>));
}

/** The text as a client's phone shows it. */
export function TextPreview({ companyName, text }: { companyName: string; text: string }) {
  const initials = companyName.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
  return (
    <figure className={styles.textPreview} aria-label={t("Text preview")}>
      <figcaption className={styles.textFrom}>
        <span className={styles.textAvatar} aria-hidden>{initials || "?"}</span>
        <span>{companyName}</span>
      </figcaption>
      <div className={styles.bubble}>{text.trim() ? withLinks(text) : <span className={styles.bubbleEmpty}>{t("Your text appears here.")}</span>}</div>
      <span className={styles.textWhen}>{t("Text message")}</span>
    </figure>
  );
}

/** The most clients one campaign texts, kept beside the text. */
export function TextLimitField({ value, onChange }: { value: number; onChange: (limit: number) => void }) {
  return (
    <Field label={t("Text at most")} hint={t("A guard against texting more clients than you meant. Up to {max}.", { max: TEXT_LIMIT_MAX.toLocaleString("en-US") })}>
      <span className={styles.limitRow}>
        <input className="input" type="number" inputMode="numeric" min={1} max={TEXT_LIMIT_MAX} value={value} onChange={(e) => onChange(Math.max(1, Math.min(TEXT_LIMIT_MAX, Math.round(Number(e.target.value) || 1))))} />
        <span>{t("clients")}</span>
      </span>
    </Field>
  );
}

/** Why a campaign can't be texted here: no Twilio or Quo. */
export function TextingOffNote() {
  return (
    <div className="callout callout-info">
      <Icon name="info" size={16} />
      <div className="grow"><T text="Texting isn't set up yet, so this can't be texted. An admin can connect <twilio>Twilio</twilio> or <quo>Quo</quo> in Apps." twilio={(inner) => <Link to="/apps/twilio">{inner}</Link>} quo={(inner) => <Link to="/apps/quo">{inner}</Link>} /></div>
    </div>
  );
}

/** Text yourself the campaign's text: your own mobile number, unless another is typed. */
export function TestTextDialog({ path, defaultTo, onClose }: { path: string; defaultTo: string; onClose: () => void }) {
  const [to, setTo] = useState(defaultTo);
  const test = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ to: string }>(path, { to: to.trim() }),
    onSuccess: (r) => {
      toast.success(t("Test texted to {to}", { to: r.to }));
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={t("Text a test")} description={t("It reads as clients will get it, with [Test] in front. Your texting service bills it like any text.")} size="sm">
      <form onSubmit={(e) => { e.preventDefault(); test.mutate(); }}>
        <Field label={t("Text to")}><input className="input" type="tel" autoComplete="tel" value={to} onChange={(e) => setTo(e.target.value)} required minLength={7} maxLength={40} /></Field>
        <FormError error={test.error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="messages" loading={test.isPending}>{t("Text test")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
