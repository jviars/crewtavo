/**
 * Marketing → Reviews, Jobber's way: when clients are asked for a Google review automatically, by
 * which channels, after which recurring visit, and the reminders that follow every ask; the review
 * link and its two messages; asking a client now; and recent asks. With Google Business Profile
 * connected in Apps, the reviews themselves too (GoogleReviews.tsx): their numbers across the top,
 * the trend beside Ask a client now, and the list under the ask settings, so on a phone the form
 * people use comes before a long list. On a phone the numbers wait under the forms too: Marketing's
 * own numbers are already above the tabs.
 *
 * Laid out as App-Marketing.dc.html's sections: each part a heading on a hairline, never a box, the
 * settings in the wide column and Ask a client now (the tab's one green button) in the narrow one.
 * On a phone it's the grouped screen of Mobile-Apps.dc.html: each section an inset card.
 *
 * "Ask automatically" edits the two starter rules (review_after_job, review_recurring) through PUT
 * /api/reviews/asks, so they're still where asking is set and still show in Automations. A rule
 * someone changed there into something this can't show keeps its shape, with a link to it, and only
 * the switch turns it on and off.
 */
import { ASK_WHEN_CLAUSE,
  askChannels,
  askError,
  askRefusal,
  askStatus,
  askTiming,
  ASK_WHEN,
  DEFAULT_REVIEW_MESSAGE,
  MAX_RECURRING_VISITS,
  MAX_REMINDER_DAYS,
  notAsked,
  ordinal,
  reachOf,
  reminderLines,
  REVIEW_GAP_DAYS,
  reviewSettings,
  STOP_LINE,
  REVIEW_ASK_POLICY_URL,
  REVIEW_ASK_RULES,
  type AskChannel,
  type AskWhen,
} from "@crewtavo/core/marketing";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button, cx, useJustDone } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { DetailColumns } from "@/components/ui/DetailPage";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Section } from "@/components/ui/Section";
import { SectionSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { api, supabase, unwrap } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { formatDate, formatDateTime, timeAgo } from "@/lib/format";
import { can, hasRole, useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { ClientPicker, type PickedClient } from "../clients/ClientForm";
import { ConnectEmailHint } from "../settings/ConnectEmailHint";
import { ReviewLinkOffer } from "../apps/GoogleBusinessPanel";
import { askBody, askRules, askSendProblems, askSummary, askToastKind, daysInOrder, reminderDropWords, remindersDroppedWords, type AskForm, type AskResult, type AskRuleRow } from "./askForm";
import { MessageField, renderSample, type Token } from "./EmailEditor";
import { GoogleNumbers, GoogleReviewList, GoogleSide, useGoogleState, useReviewStats } from "./GoogleReviews";
import { hasNumbers, hasReviews, showsList, type GoogleState } from "./googleReviewData";
import styles from "./Presence.module.css";
import tabs from "./Tabs.module.css";
import { useStacked } from "./useStacked";
import { ReviewCompare } from "./ReviewCompare";
import { useSettingsSaver } from "./useSettingsSaver";
import { Select } from "@/components/ui/Select";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { T, languageChoice, msg, t } from "@/lib/i18n";
import { LanguageTabs, SpanishEditNote, SpanishNote, TranslateButton, type MessageLanguage } from "../automations/LanguageTabs";

/** Email, Text, Both: the same order wherever a review ask's channel is picked. */
const CHANNELS: Array<{ value: AskChannel; label: string }> = [
  { value: "email", label: msg("Email") },
  { value: "sms", label: msg("Text") },
  { value: "both", label: msg("Both") },
];
const WHEN_HINTS: Record<AskWhen, string> = {
  "job.completed": msg("When a job moves to Requires invoicing or Completed. A one-off job does when its last visit is finished, unless that's off in Settings → Jobs and costing."),
  "visit.completed": msg("Each visit of a one-off job, not assessments or tasks."),
  "invoice.paid": msg("Not deposits or progress billing: the work isn't done yet."),
};
/** What a review ask can say, as the server fills it in (services/reviews.ts vars). */
const REVIEW_TOKENS: Token[] = [
  { token: "client.first_name", label: msg("First name") },
  { token: "client.name", label: msg("Full name") },
  { token: "company.name", label: msg("Your company") },
  { token: "company.phone", label: msg("Your phone") },
  { token: "link", label: msg("Review link") },
];

export function Reviews() {
  const session = useSession();
  // Rules a person can't see (no Automations area) don't come back, so the form waits on knowing.
  const rules = useQuery({
    queryKey: ["automation-rules", session.company.id, "review"],
    enabled: can(session, "automations"),
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("automation_rules")
          .select("id, name, description, enabled, template_key, trigger, delay_minutes, conditions, actions")
          .eq("company_id", session.company.id)
          .in("template_key", ["review_after_job", "review_recurring"]),
      ) as unknown as AskRuleRow[],
  });

  const google = useGoogleState();
  const g = google.data;
  const connected = hasReviews(g);
  const stats = useReviewStats(connected);
  const stacked = useStacked();
  const numbers = hasNumbers(g) && <GoogleNumbers g={g!} stats={stats} />;
  // With no review link there's nothing to send, so its form leads the page until it's saved.
  const linked = Boolean((session.company.settings as { review_url?: string }).review_url);

  // Asking happens every day and is set up once: asking, how it's gone and the asks come first, and
  // the setup sits in the narrow column, each part a line or two with its form in a dialog. On a phone
  // the columns stack with asking first.
  return (
    <div className={cx("m-grouped", styles.tab)}>
      {!stacked && numbers}
      <DetailColumns
        side={
          <>
            {!can(session, "automations") ? (
              <Section title={t("Ask automatically")}>
                <p className={styles.note}>{t("Owners and admins with the Automations area choose when clients are asked for a review.")}</p>
              </Section>
            ) : rules.isPending ? (
              <SectionSkeleton rows={2} />
            ) : rules.error ? (
              <ErrorState compact error={rules.error} onRetry={() => rules.refetch()} />
            ) : (
              <AskAutomatically rules={rules.data} google={g} />
            )}
            {linked && <ReviewLink google={g} />}
            {google.error ? <ErrorState compact error={google.error} onRetry={() => google.refetch()} /> : <GoogleSide g={g} stats={stats} />}
          </>
        }
      >
        {!linked && <ReviewLink google={g} />}
        <AskNow />
        <AskFunnel google={connected} />
        <RecentRequests />
        <ReviewCompare />
      </DetailColumns>
      {stacked && numbers}
      {showsList(g) && <GoogleReviewList g={g!} />}
    </div>
  );
}

/** A starter rule changed in Automations into something the form can't show. */
function CustomRule({ rule }: { rule: AskRuleRow }) {
  return (
    <div className="callout callout-info">
      <Icon name="info" size={16} />
      <div className="grow">
        {t("You changed “{name}” in Automations, so only the switch above turns it on and off here.", { name: rule.name })}{" "}
        <Link to={`/automations/${rule.id}`}>{t("Open the rule")}</Link>
      </div>
    </div>
  );
}

function AskAutomatically({ rules, google }: { rules: AskRuleRow[]; google: GoogleState | undefined }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const settings = session.company.settings as { review_url?: string };
  const { afterRule, recurringRule, afterCustom, recurringCustom, onlyRecurring, missing, form: initial } = askRules(rules, session.company.settings);
  const [form, setForm] = useState<AskForm>(initial);
  const set = (patch: Partial<AskForm>) => setForm((f) => ({ ...f, ...patch }));
  const canSave = hasRole(session, "admin") && can(session, "automations");
  const inOrder = daysInOrder(form);
  const [counted, setCounted] = useState<unknown>(null);
  // A line or two in the narrow column; Change opens the form in a dialog.
  const [open, setOpen] = useState(false);
  const save = useMutation({
    meta: { inline: true },
    mutationFn: (f: AskForm) => api.put<{ kept: Array<{ id: string; name: string }>; reminders_dropped?: number }>("/reviews/asks", askBody(f)),
    onSuccess: async (r) => {
      setOpen(false);
      queryClient.invalidateQueries({ queryKey: ["automation-rules", session.company.id] });
      // New reminder days move the reminders still to come.
      queryClient.invalidateQueries({ queryKey: ["review-requests", session.company.id] });
      const dropped = remindersDroppedWords(r.reminders_dropped ?? 0);
      if (dropped) toast.success(dropped);
      await session.refresh();
    },
  });
  // Fewer reminders than now stops the ones still waiting for good: say how many first.
  const submit = async () => {
    setCounted(null);
    const before = reviewSettings(session.company.settings).reminderDays.length;
    if (form.reminders < before) {
      const { count, error } = await supabase()
        .from("review_requests")
        .select("id", { count: "exact", head: true })
        .eq("company_id", session.company.id)
        .eq("status", "sent")
        .is("clicked_at", null)
        .not("next_reminder_at", "is", null)
        .gte("reminders_sent", form.reminders);
      if (error) return setCounted(error);
      const words = reminderDropWords(before, form.reminders, count ?? 0);
      if (words && !(await confirm({ ...words, danger: true }))) return;
    }
    save.mutate(form);
  };
  // The switch saves at once: there's no Save to press.
  const switchNow = (enabled: boolean) => {
    const next = { ...initial, enabled };
    setForm(next);
    save.mutate(next, { onSuccess: () => toast.success(enabled ? t("Review asks turned on") : t("Review asks turned off")) });
  };
  const saved = useJustDone(save);
  // With the after-job rule changed in Automations, Send by is the recurring rule's alone.
  const channelShown = !afterCustom || !recurringCustom;
  // Asks that can't go out as Send by says: under Send by in the dialog.
  const cantSend = channelShown ? askSendProblems(form.channel, session.config.features) : { text: null, email: null };
  const sendWarnings = [cantSend.text, cantSend.email && <>{cantSend.email}<ConnectEmailHint /></>];
  const timingOf = (f: AskForm) => !afterCustom
    ? askTiming("after_job", f.when, afterRule?.delay_minutes ?? 1440)
    : channelShown && f.recurring ? askTiming("recurring", f.when, recurringRule?.delay_minutes ?? 1440) : "";
  const timing = timingOf(form);
  const savedCantSend = channelShown ? askSendProblems(initial.channel, session.config.features) : { text: null, email: null };
  const disabled = !canSave;
  // A rule changed in Automations may ask on recurring work itself, so then this says only what the recurring rule does.
  const recurringHint = form.recurring
    ? afterCustom ? t("Asks once for each recurring job, after this visit.") : t("Recurring jobs wait for this visit instead.")
    : afterCustom ? t("Nothing asks after a recurring job's visits.") : t("Recurring work isn't asked automatically.");

  // Changed in the dialog and not saved yet: said by Save.
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const on = save.isPending && !open ? Boolean(save.variables?.enabled) : initial.enabled;
  const close = () => { setForm(initial); setOpen(false); };

  return (
    <Section
      title={t("Ask automatically")}
      action={
        <label className={styles.headSwitch}>
          <span>{on ? t("On") : t("Off")}</span>
          <input type="checkbox" role="switch" className="switch" aria-label={t("Ask automatically")} checked={on} disabled={disabled || save.isPending} onChange={(e) => switchNow(e.target.checked)} />
        </label>
      }
    >
      <div className={tabs.setting}>
        <p>{on ? timingOf(initial) : t("Off. Once on, clients are asked for a Google review after their work is done.")}</p>
        <p className={tabs.note}>{askSummary(initial)}</p>
        {[savedCantSend.text, savedCantSend.email && <>{savedCantSend.email}<ConnectEmailHint /></>].map((w, i) => w && <p key={i} className={styles.warnLine}>{w}</p>)}
        {!settings.review_url && <p className={styles.warnLine}>{google?.review_link.suggested ? t("Use the link Google gives, under Your review link, first. Until then there's nothing to send.") : t("Add your Google review link first. Until then there's nothing to send.")}</p>}
        {(afterCustom || recurringCustom) && <p className={tabs.note}>{t("Changed in Automations: only the switch turns it on and off here.")}</p>}
        <button type="button" className={tabs.link} onClick={() => { setForm(initial); setOpen(true); }}>{canSave ? t("Change when and how") : t("See when and how")}</button>
        {!open && <FormError error={save.error} />}
      </div>
      <Dialog open={open} onClose={close} title={t("Ask automatically")} size="lg" description={on ? t("On: these say when and how clients are asked.") : t("Off: these take effect once it's on.")}>
      <form className={styles.form} onSubmit={(e: FormEvent) => { e.preventDefault(); if (inOrder) void submit(); }}>
        {!settings.review_url && (
          <div className="callout callout-warning">
            <Icon name="alert" size={16} />
            <div className="grow">{google?.review_link.suggested ? t("Use the link Google gives under Your review link first. Until then there's nothing to send.") : t("Add your Google review link first. Until then there's nothing to send.")}</div>
          </div>
        )}
        {form.enabled && onlyRecurring && !afterCustom && (
          <p className={styles.note}>{t("Only recurring work is asked right now. Saving with this on asks after {when} too.", { when: t(ASK_WHEN_CLAUSE[form.when]) })}</p>
        )}

        <div className={styles.grid2}>
          {afterCustom ? (
            <div className={styles.full}><CustomRule rule={afterRule!} /></div>
          ) : (
            <Field label={t("Ask when")} hint={t(WHEN_HINTS[form.when])}>
              <Select className="select" value={form.when} disabled={disabled} onChange={(e) => set({ when: e.target.value as AskWhen })}>
                {ASK_WHEN.map((w) => <option key={w.verb} value={w.verb}>{t(w.label)}</option>)}
              </Select>
            </Field>
          )}
          {channelShown && (
            <Field label={t("Send by")} hint={afterCustom ? t("For recurring work. The rule you changed keeps its own.") : undefined}>
              <div className="segmented" role="group" aria-label={t("Send by")} style={{ justifySelf: "start" }}>
                {CHANNELS.map((c) => (
                  <button key={c.value} type="button" aria-pressed={form.channel === c.value} disabled={disabled} onClick={() => set({ channel: c.value })}>{t(c.label)}</button>
                ))}
              </div>
            </Field>
          )}
        </div>
        {sendWarnings.map((warning, i) => warning && (
          <div key={i} className="callout callout-warning"><Icon name="alert" size={16} /><div className="grow">{warning}</div></div>
        ))}

        {recurringCustom ? (
          <CustomRule rule={recurringRule!} />
        ) : (
          <Field label={t("Recurring work")} hint={recurringHint}>
            <div className={styles.inline}>
              <label className="checkbox">
                <input type="checkbox" checked={form.recurring} disabled={disabled} onChange={(e) => set({ recurring: e.target.checked })} />
                {t("Ask after the")}
              </label>
              <Select className="select" style={{ width: "auto" }} aria-label={t("Visit to ask after")} value={form.visits} disabled={disabled || !form.recurring} onChange={(e) => set({ visits: Number(e.target.value) })}>
                {Array.from({ length: MAX_RECURRING_VISITS }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{t("{ordinal} visit", { ordinal: t.locale === "en" ? ordinal(n) : String(n) })}</option>)}
              </Select>
            </div>
          </Field>
        )}

        {/* Reminders follow every ask, by hand too, so they're set here whether or not asking is on. */}
        <Field label={t("Reminders")} hint={t("For every ask, automatic or by hand. At 1:30pm, to anyone who hasn't opened the link.")} error={inOrder ? null : t("The second reminder comes after the first.")}>
          <div className={styles.inline}>
            <div className="segmented" role="group" aria-label={t("Reminders")}>
              {(["None", "One", "Two"] as const).map((label, n) => (
                <button key={label} type="button" aria-pressed={form.reminders === n} disabled={disabled} onClick={() => set({ reminders: n })}>{label}</button>
              ))}
            </div>
            {[0, 1].filter((i) => i < form.reminders).map((i) => (
              <Select key={i} className="select" style={{ width: "auto" }} aria-label={i === 0 ? t("First reminder") : t("Second reminder")} value={form.days[i]} disabled={disabled}
                onChange={(e) => set({ days: (i === 0 ? [Number(e.target.value), form.days[1]] : [form.days[0], Number(e.target.value)]) as [number, number] })}>
                {Array.from({ length: MAX_REMINDER_DAYS }, (_, d) => d + 1).map((d) => <option key={d} value={d}>{t.plural(d, { one: "{count} day after", other: "{count} days after" }, { count: d })}</option>)}
              </Select>
            ))}
          </div>
        </Field>

        <p className={styles.fine}>
          {timing} {t("At most once every 6 months per client. Between 9pm and 9am the first ask goes by email.")}
          {/* Underlined: in grey text a link told apart by colour alone can't be seen by everyone. */}
          {(afterRule || recurringRule) && ` ${t("In Automations:")} `}
          {afterRule && <Link to={`/automations/${afterRule.id}`} style={{ textDecoration: "underline" }}>{afterRule.name}</Link>}
          {afterRule && recurringRule && " · "}
          {recurringRule && <Link to={`/automations/${recurringRule.id}`} style={{ textDecoration: "underline" }}>{recurringRule.name}</Link>}
          {(afterRule || recurringRule) && "."}
        </p>
        {canSave && missing && <p className={styles.fine}>{t("Saving puts the rules back in Automations.")}</p>}
        <FormError error={save.error ?? counted} />
        <div className={styles.saveBar}>
          {canSave ? (
            <>
              <Button type="submit" variant="primary" loading={save.isPending} done={saved} disabled={!inOrder}>{t("Save")}</Button>
              <Button onClick={close}>{t("Cancel")}</Button>
              {dirty && !save.isPending && <span className={styles.saveNote}>{t("Not saved yet")}</span>}
            </>
          ) : (
            <>
              <span className={styles.saveNote}>{t("Only owners and admins can change these.")}</span>
              <Button onClick={close}>{t("Close")}</Button>
            </>
          )}
        </div>
      </form>
      </Dialog>
    </Section>
  );
}

function ReviewLink({ google }: { google: GoogleState | undefined }) {
  const session = useSession();
  const settings = session.company.settings as { review_url?: string; review_message?: string; review_message_es?: string };
  const canSave = hasRole(session, "admin");
  const [url, setUrl] = useState(settings.review_url ?? "");
  // Google's own link for the location, when it would change this one: offered, never used without asking.
  const offer = canSave ? google?.review_link.suggested : null;
  const saveLink = useSettingsSaver();
  const [message, setMessage] = useState(settings.review_message ?? DEFAULT_REVIEW_MESSAGE);
  // The Spanish version of the message, for clients who read Spanish (only while people may choose a language).
  const [messageEs, setMessageEs] = useState(settings.review_message_es ?? "");
  const [lang, setLang] = useState<MessageLanguage>("en");
  const spanish = languageChoice() && lang === "es";
  const [reminder, setReminder] = useState(reviewSettings(session.company.settings).reminderMessage);
  const save = useSettingsSaver();
  const saved = useJustDone(save);
  const validUrl = /^https:\/\/\S+\.\S+/.test(url.trim());
  const linked = message.includes("{{link}}") && reminder.includes("{{link}}") && (!languageChoice() || !messageEs.trim() || messageEs.includes("{{link}}"));
  // The link and how the message reads in the column; the form opens in a dialog.
  const [open, setOpen] = useState(false);
  const saved_ = settings.review_url ?? "";
  const reset = () => { setUrl(saved_); setMessage(settings.review_message ?? DEFAULT_REVIEW_MESSAGE); setMessageEs(settings.review_message_es ?? ""); setLang("en"); setReminder(reviewSettings(session.company.settings).reminderMessage); setOpen(false); };
  const vars = {
    "client.first_name": "Jordan",
    "client.name": t("Jordan Rivera"),
    "company.name": session.company.name,
    "company.phone": session.company.phone ?? "",
    link: url.trim() || "https://g.page/r/…/review",
  };
  const sample = renderSample(spanish ? messageEs : message, vars).trim();
  const savedSample = renderSample(settings.review_message ?? DEFAULT_REVIEW_MESSAGE, { ...vars, link: saved_ || vars.link }).trim();

  return (
    <Section title={t("Your review link")}>
      <div className={tabs.setting}>
        {/* Google's own link for the location, when it would change this one: offered here too, so it isn't missed. */}
        {offer && !open && (
          <ReviewLinkOffer
            link={offer}
            title={google?.location?.title ?? null}
            onUse={async () => {
              await saveLink.mutateAsync({ review_url: offer });
              setUrl(offer);
            }}
          />
        )}
        {saved_ ? (
          <div className={tabs.linkBox}>
            <span className={tabs.grow} title={saved_}>{saved_.replace(/^https?:\/\//, "")}</span>
            <Button size="sm" icon="copy" onClick={() => copyText(saved_, t("Review link copied"))}>{t("Copy")}</Button>
          </div>
        ) : (
          <p className={tabs.note}>{t("The Google link clients are sent to leave a review. Asks wait for it.")}</p>
        )}
        {saved_ && savedSample && <p className={tabs.bubble}>{savedSample.length > 220 ? `${savedSample.slice(0, 220).trimEnd()}…` : savedSample}</p>}
        <button type="button" className={tabs.link} onClick={() => setOpen(true)}>{!canSave ? t("See the message") : saved_ ? t("Change the link or message") : t("Add your review link")}</button>
      </div>
      <Dialog open={open} onClose={reset} title={t("Your review link")} size="lg">
      <form
        className={styles.form}
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          // settings.reviews is also saved by Ask automatically: what's there now is kept.
          save.mutate(
            (current) => ({
              review_url: url.trim(),
              review_message: message.trim(),
              ...(languageChoice() && { review_message_es: messageEs.trim() }),
              reviews: { ...((current.reviews as Record<string, unknown> | undefined) ?? {}), reminder_message: reminder.trim() },
            }),
            { onSuccess: () => setOpen(false) },
          );
        }}
      >
        {offer && open && (
          <ReviewLinkOffer
            link={offer}
            title={google?.location?.title ?? null}
            onUse={async () => {
              await saveLink.mutateAsync({ review_url: offer });
              setUrl(offer);
            }}
          />
        )}
        <Field label={t("Google review URL")} error={url && !validUrl ? t("Paste the full link, starting with https://") : null} hint={<a href="https://support.google.com/business/answer/3474122" target="_blank" rel="noreferrer">{t("Where to find it")}</a>}>
          <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://g.page/r/…/review" disabled={!canSave} />
        </Field>
        {/* The campaign editor's fields (EmailEditor), so a name or the link goes in with a tap. */}
        <div className={styles.grid2}>
          <div className="stack-sm">
            <LanguageTabs value={lang} onChange={setLang} />
            {spanish && <SpanishNote />}
            {spanish && canSave && <TranslateButton english={{ text: message }} spanish={{ text: messageEs }} onFill={(es) => setMessageEs(es.text)} />}
            {!spanish && <SpanishEditNote show={Boolean(messageEs.trim())} />}
            <MessageField label={t("Message")} value={spanish ? messageEs : message} onChange={spanish ? setMessageEs : setMessage} tokens={REVIEW_TOKENS} maxLength={1000} minHeight={132} disabled={!canSave}
              hint={<>{t("{{link}} is replaced with your review link. Texts end with “{stop}” unless yours already says how, like “Reply STOP”.", { stop: t(STOP_LINE) })} {t(REVIEW_ASK_RULES)} <a href={REVIEW_ASK_POLICY_URL} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>{t("Google's policy")}</a></>} />
          </div>
          <div className="stack-sm">
            <MessageField label={t("Reminder message")} value={reminder} onChange={setReminder} tokens={REVIEW_TOKENS} maxLength={1000} minHeight={132} disabled={!canSave}
              hint={t("Sent to anyone who hasn't opened the link, with the same link.")} />
          </div>
        </div>
        {!linked && <p className="error-text" style={{ margin: 0 }}>{t("Include the review link in both messages so clients can click through.")}</p>}
        {sample && (
          <div className="stack-sm">
            <span className={styles.label}>{t("How it reads")}</span>
            <p className={styles.sample}>{sample}</p>
          </div>
        )}
        <FormError error={save.error} />
        <div className={styles.saveBar}>
          {canSave ? <Button type="submit" variant="primary" loading={save.isPending} done={saved} disabled={!validUrl || !linked}>{t("Save")}</Button> : <span className={styles.saveNote}>{t("Only owners and admins can change these.")}</span>}
          <Button onClick={reset}>{canSave ? t("Cancel") : t("Close")}</Button>
        </div>
      </form>
      </Dialog>
    </Section>
  );
}

/** How an ask went, as a round quiet icon at the start of its row: by text, email, both, or a copied link. */
function ChannelIcon({ channel }: { channel: string }) {
  const label = channel === "both" ? t("Text and email") : channel === "sms" ? t("Text") : channel === "email" ? t("Email") : t("Link copied");
  return (
    <span className="rel-icon" role="img" aria-label={label}>
      <Icon name={channel === "both" ? "send" : channel === "sms" ? "messages" : channel === "email" ? "mail" : "link"} size={15} />
    </span>
  );
}

const RECENT_SHOWN = 10;

function RecentRequests() {
  const session = useSession();
  const [all, setAll] = useState(false);
  const requests = useQuery({
    queryKey: ["review-requests", session.company.id],
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("review_requests")
          .select("id, channel, status, sent_at, clicked_at, error, reminders_sent, reminders_failed, next_reminder_at, reminder_note, reminder_error, reviewed_at, client:clients(id, display_name)")
          .eq("company_id", session.company.id)
          .order("sent_at", { ascending: false })
          .limit(50),
      ),
  });
  const timeZone = session.company.timezone;
  const remindersSet = reviewSettings(session.company.settings).reminderDays.length;
  const rows = requests.data ?? [];
  return (
    <Section
      title={t("Recent asks")}
      count={rows.length || undefined}
      action={rows.length > RECENT_SHOWN && <button type="button" onClick={() => setAll(!all)}>{all ? t("Show less") : t("Show all {count}", { count: rows.length })}</button>}
    >
      {requests.isPending && <SectionSkeleton rows={3} />}
      {requests.error && <ErrorState compact error={requests.error} onRetry={() => requests.refetch()} />}
      {requests.data?.length === 0 && <EmptyState inline title={t("No review requests yet")} />}
      {rows.length > 0 && (
        <ul className={tabs.asks} aria-label={t("Review requests")}>
          {(all ? rows : rows.slice(0, RECENT_SHOWN)).map((r) => {
            const client = r.client as { id: string; display_name: string } | null;
            const notes = [timeAgo(r.sent_at), askError(r), ...reminderLines(r, remindersSet, (iso) => formatDateTime(iso, timeZone))].filter(Boolean);
            const opened = Boolean(r.clicked_at) || r.status === "clicked";
            return (
              <li key={r.id} className={tabs.ask}>
                <ChannelIcon channel={r.channel} />
                <div className={tabs.askWho}>
                  {client ? <Link to={`/clients/${client.id}`}>{client.display_name}</Link> : <b>{t("Client")}</b>}
                  <span>{notes.join(" · ")}</span>
                </div>
                {/* Where it got to, as three steps; one that failed says so instead. */}
                {r.status === "failed" ? <StatusPill {...askStatus(r)} /> : (
                  <span className={tabs.steps} data-color="review" role="img" aria-label={askStatus(r).label}>
                    <span data-on>{r.channel === "link" ? t("Copied") : t("Sent")}</span>
                    <span data-on={opened || undefined}>{t("Opened")}</span>
                    <span data-on={Boolean(r.reviewed_at) || undefined}>{t("Reviewed")}</span>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

/**
 * Asking a client by hand: right away, whatever the time and however lately they were asked, unless
 * they opted out or are archived. The channels this Crewtavo can't send by aren't offered.
 */
function AskNow() {
  const session = useSession();
  const queryClient = useQueryClient();
  const settings = session.company.settings as { review_url?: string };
  const ready = { email: session.config.features.email, sms: session.config.features.sms };
  const [client, setClient] = useState<PickedClient>(null);
  const [channel, setChannel] = useState<AskChannel | "link">(ready.email ? "email" : ready.sms ? "sms" : "link");
  const remindersOn = reviewSettings(session.company.settings).reminderDays.length > 0;
  // The picked client's opt-outs, and when they were last asked as the 6 months count it.
  const picked = useQuery({
    queryKey: ["review-ask", client?.id],
    enabled: Boolean(client),
    queryFn: async () => {
      const [who, last] = await Promise.all([
        supabase().from("clients").select("display_name, email, phone, status, review_opt_out, marketing_opt_out, sms_opt_out_at, reviewed_at").eq("id", client!.id).maybeSingle(),
        supabase().rpc("last_review_ask", { p_company: session.company.id, p_client: client!.id }),
      ]);
      return { client: unwrap(who), last: unwrap(last) ?? null };
    },
  });
  const ask = useMutation({
    mutationFn: () => api.post<AskResult>("/reviews/request", { client_id: client!.id, channel }),
    onSuccess: (r) => {
      if (channel === "link") void copyText(r.link, t("Review link copied"));
      // One way went and the other didn't: a warning that says why, so it isn't missed.
      else toast[askToastKind(r)](translateError(t.locale, r.detail));
      setClient(null);
    },
    // An ask that failed is listed too, saying why.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["review-requests", session.company.id] });
      queryClient.invalidateQueries({ queryKey: ["marketing-summary", session.company.id] });
      // Picked again, the client says they were just asked.
      queryClient.invalidateQueries({ queryKey: ["review-ask"] });
    },
  });

  const who = picked.data?.client;
  const refusal = !who ? null : channel === "link" ? notAsked(who) : askRefusal(who, channel, ready);
  // By text and email, but only one of them can go: which, and why not the other.
  const oneWay = who && channel === "both" && !refusal ? askChannels("both", reachOf(who, ready), false).send : [];
  const only = oneWay.length === 1 ? oneWay[0]! : null;
  const last = picked.data?.last;
  const waitsUntil = last ? new Date(Date.parse(last) + REVIEW_GAP_DAYS * 86_400_000) : null;

  // A client who already left a Google review isn't asked at all, so the rest of the form is moot.
  const reviewed = Boolean(client && who?.reviewed_at);

  return (
    <Section title={t("Ask a client now")}>
      <form className={styles.form} onSubmit={(e: FormEvent) => { e.preventDefault(); if (client && !refusal && !reviewed) ask.mutate(); }}>
        <div className={tabs.compose}>
          <div className={tabs.composePick}><ClientPicker value={client} onChange={setClient} allowCreate={false} /></div>
          {!reviewed && (
            <>
              <div className="segmented" role="group" aria-label={t("Send by")}>
                {CHANNELS.map((c) => (
                  <button key={c.value} type="button" aria-pressed={channel === c.value} disabled={c.value === "both" ? !ready.email && !ready.sms : !ready[c.value]} onClick={() => setChannel(c.value)}>{t(c.label)}</button>
                ))}
                <button type="button" aria-pressed={channel === "link"} onClick={() => setChannel("link")}>{t("Copy link")}</button>
              </div>
              <Button type="submit" variant="primary" icon={channel === "link" ? "link" : "star"} loading={ask.isPending} disabled={!client || !settings.review_url || Boolean(refusal)}>
                {channel === "link" ? t("Copy review link") : t("Ask for a review")}
              </Button>
            </>
          )}
        </div>
        {reviewed ? (
          <p className={styles.warnLine}>
            <T text="{name} already left a Google review, so they aren't asked again. Not them? <link>See their review</link> and undo the match." name={who!.display_name} link={(x) => <Link to={`/marketing?tab=reviews&client=${client!.id}`}>{x}</Link>} />
          </p>
        ) : (
          <div className={styles.notes}>
            {client && picked.data && (
              <p className={styles.note}>
                {last
                  ? waitsUntil && waitsUntil > new Date()
                    ? t("Last asked {when}, so automatic asks wait until {until}.", { when: timeAgo(last), until: formatDate(waitsUntil) })
                    : t("Last asked {when}.", { when: timeAgo(last) })
                  : t("Not asked yet")}
              </p>
            )}
            {!ready.sms && <p className={styles.note}>{t("Texting isn't set up on this Crewtavo.")}</p>}
            {!ready.email && <p className={styles.note}>{t("Email isn't connected yet.")}<ConnectEmailHint /></p>}
            {!settings.review_url && <p className={styles.warnLine}>{t("Save your Google review link first.")}</p>}
            {refusal && <p className={styles.warnLine}>{refusal}</p>}
            {only && <p className={styles.note}>{t("Goes by {channel} only.", { channel: only === "email" ? t("email", { context: "channel" }) : t("text", { context: "channel" }) })} {askRefusal(who!, only === "email" ? "sms" : "email", ready)}</p>}
            {channel === "link" && !refusal && <p className={styles.note}>{t("Automatic asks don't count it until the link is opened.")}</p>}
            {!refusal && channel !== "link" && remindersOn && <p className={styles.note}>{t("Reminders follow if they don't open it.")}</p>}
          </div>
        )}
      </form>
    </Section>
  );
}

/** How asking has gone, every ask so far: asked, opened the link, and (with Google connected) left a review. */
function AskFunnel({ google }: { google: boolean }) {
  const session = useSession();
  const counts = useQuery({
    queryKey: ["review-requests", session.company.id, "funnel"],
    queryFn: async () => {
      // Asks that went: one that failed never reached anyone.
      const went = () => supabase().from("review_requests").select("id", { count: "exact", head: true }).eq("company_id", session.company.id).neq("status", "failed");
      const [asked, opened, reviewed] = await Promise.all([went(), went().not("clicked_at", "is", null), went().not("reviewed_at", "is", null)]);
      for (const r of [asked, opened, reviewed]) if (r.error) throw r.error;
      return { asked: asked.count ?? 0, opened: opened.count ?? 0, reviewed: reviewed.count ?? 0 };
    },
  });
  const c = counts.data;
  if (!c?.asked) return null;
  const bar = (label: string, n: number, shade: number, first = false) => (
    <div>
      <span>{label}</span>
      <span className={tabs.funnelTrack}><i style={{ width: `${Math.max((n / c.asked) * 100, n ? 2 : 0)}%`, opacity: shade }} /></span>
      <b>{n.toLocaleString()}{!first && <small>{Math.round((n / c.asked) * 100)}%</small>}</b>
    </div>
  );
  return (
    <Section title={t("How asking has gone")}>
      <div className={tabs.funnel} role="group" aria-label={t("How asking has gone")}>
        {bar(t("Asked"), c.asked, 0.4, true)}
        {bar(t("Opened the link"), c.opened, 0.7)}
        {(google || c.reviewed > 0) && bar(t("Left a review"), c.reviewed, 1)}
      </div>
      {!google && !c.reviewed && <p className={tabs.note} style={{ marginTop: 10 }}>{t("With Google Business Profile connected in Apps, who left a review shows here too.")}</p>}
    </Section>
  );
}
