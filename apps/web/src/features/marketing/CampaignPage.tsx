/**
 * Write, target, preview, test and send a campaign by email, by text or both; after sending, what
 * it brought in and who got it (CampaignResults). Its text (TextCampaign) goes only to clients who
 * agreed in writing to marketing texts. An automated campaign's page is its results, with a link to
 * where it's set (Marketing → Campaigns).
 */
import { greetingName } from "@crewtavo/core/automations";
import { audienceKeys, hasTrackableLink, HUB_HOME_BUTTON, recurringChoice, renderCampaignText, TEXT_LIMIT_DEFAULT, textCampaignEstimate, textLinkSample, textProblems, type CampaignAudience, type CampaignChannel, type TextEstimate } from "@crewtavo/core/campaigns";
import { inTextQuietHours } from "@crewtavo/core/marketing";
import { businessCountry } from "@crewtavo/core/countries";
import { hasPostalAddress } from "@crewtavo/core/postcards";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { featureOn } from "@/components/shell/nav";
import { Button, cx } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { DetailColumns, DetailHeader } from "@/components/ui/DetailPage";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { InfoTip } from "@/components/ui/InfoTip";
import { Menu } from "@/components/ui/Menu";
import { SaveStatus, useSaveStatus } from "@/components/ui/SaveStatus";
import { BackLink } from "@/components/ui/PageHeader";
import { Section } from "@/components/ui/Section";
import { DetailSkeleton } from "@/components/ui/Skeleton";
import { NoAccess, PageError } from "@/components/ui/States";
import { EntityStatus, statusText } from "@/components/ui/StatusPill";
import { api, supabase, unwrap, unwrapOne } from "@/lib/api";
import { addDaysIso, formatDateTime, todayIn } from "@/lib/format";
import { can, hasRole, useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { AudienceFields, labelOf, useAudienceChoices, VISIT_OPTIONS, type Choice } from "./AudienceFields";
import { CampaignRecipients, CampaignStats } from "./CampaignResults";
import { companyAddressLine, EmailPreview, MessageField, SubjectField, TestEmailDialog } from "./EmailEditor";
import { MarketingPage } from "./MarketingPage";
import { ConnectEmailHint } from "../settings/ConnectEmailHint";
import styles from "./Marketing.module.css";
import { NameInput } from "./NameInput";
import { SenderAddressNote } from "./SenderAddress";
import { segmentWords, TestTextDialog, TEXT_TEMPLATES, TextingOffNote, TextLimitField, TextMessageField, TextPreview, WHO_IS_TEXTED } from "./TextCampaign";
import { UsingChatGptPlan } from "@/features/apps/UsingChatGptPlan";
import { languageChoice, msg, t, T } from "@/lib/i18n";

interface Draft {
  name: string;
  subject: string;
  body: string;
  audience: CampaignAudience;
  channels: CampaignChannel[];
  sms_body: string;
  sms_limit: number;
}

/** How a campaign goes: by email, by text or both. */
const CHANNEL_CHOICES: Array<{ label: string; channels: CampaignChannel[] }> = [
  { label: msg("Email"), channels: ["email"] },
  { label: msg("Text"), channels: ["sms"] },
  { label: msg("Email and text"), channels: ["email", "sms"] },
];
const sameChannels = (a: CampaignChannel[], b: CampaignChannel[]) => a.length === b.length && a.every((x) => b.includes(x));
/** A campaign's saved fields as the page writes them. */
const draftOf = (c: { name: string; subject: string; body: string; audience: unknown; channels?: string[] | null; sms_body?: string | null; sms_limit?: number | null }): Draft => ({
  name: c.name,
  subject: c.subject,
  body: c.body,
  audience: (c.audience ?? {}) as CampaignAudience,
  channels: (["email", "sms"] as const).filter((x) => (c.channels ?? ["email"]).includes(x)),
  sms_body: c.sms_body ?? "",
  sms_limit: c.sms_limit ?? TEXT_LIMIT_DEFAULT,
});

const TOKENS = [
  { token: "client.first_name", label: msg("First name") },
  { token: "client.name", label: msg("Full name") },
  { token: "company.name", label: msg("Your company") },
  { token: "company.phone", label: msg("Your phone") },
  { token: "link", label: msg("Client Hub link") },
];
const TEMPLATES = [
  { label: msg("Seasonal reminder"), icon: "calendar" as const, subject: msg("Time to book your {{season}} service"), body: msg("Hi {{client.first_name}},\n\nThe season is almost here and our schedule fills up quickly. Book online, reply to this email or call us to get on the calendar.\n\n{{link}}\n\nThanks,\n{{company.name}}\n{{company.phone}}") },
  { label: msg("We miss you"), icon: "history" as const, subject: msg("It's been a while, {{client.first_name}}"), body: msg("Hi {{client.first_name}},\n\nIt's been a while since we last worked together, and we'd love to help again. If anything around the property needs attention, you can ask for a visit online, or just reply and we'll put together a quote.\n\n{{link}}\n\nThanks,\n{{company.name}}") },
  { label: msg("Thank you"), icon: "thumbsUp" as const, subject: msg("Thank you from {{company.name}}"), body: msg("Hi {{client.first_name}},\n\nThank you for trusting us with your property this year. If you know anyone who could use our help, we'd be grateful for the introduction.\n\nThanks again,\n{{company.name}}") },
];

/** Who a sent campaign went to, in words: the audience it was sent with, its cities and services as the business writes them. */
export function audienceSummary(audience: CampaignAudience, choices?: { cities?: Choice[]; services?: Choice[] }): string {
  const a = audienceKeys(audience);
  const cities = (a.cities ?? []).map(labelOf(choices?.cities));
  const services = (a.services ?? []).map(labelOf(choices?.services));
  const statuses = a.statuses?.length ? a.statuses.map((s) => statusText("client", s)).join(", ") : t("Every status");
  const visitChoice = VISIT_OPTIONS.find(([d]) => Number(d) === a.no_visit_days);
  const visitDays = visitChoice ? t(visitChoice[1]) : t("{count} days", { count: a.no_visit_days ?? 0, context: "audience" });
  const parts = [
    statuses,
    a.tags_any?.length ? t("tagged {tags}", { tags: a.tags_any.join(", ") }) : null,
    a.tags_none?.length ? t("not tagged {tags}", { tags: a.tags_none.join(", ") }) : null,
    a.no_visit_days ? t("no completed visit in {days}", { days: visitDays }) : null,
    cities.length ? t("in {cities}", { cities: cities.join(", ") }) : null,
    services.length ? t("had {services}", { services: services.join(", ") }) : null,
    recurringChoice(a) === "has" ? t("has an active recurring job", { context: "audience clause" }) : recurringChoice(a) === "ending" ? t("recurring job ends in the next 30 days", { context: "audience clause" }) : recurringChoice(a) === "none" ? t("no active recurring job", { context: "audience clause" }) : null,
  ];
  return parts.filter(Boolean).join(" · ");
}

export function CampaignPage() {
  const session = useSession();
  if (!hasRole(session, "admin", "office") || !can(session, "marketing")) return <NoAccess title={t("Campaign")} />;
  // Uninstalled, Marketing's pages say so, as Drive's do.
  if (!featureOn(session.company.settings, "marketing")) return <MarketingPage />;
  return <CampaignPageScreen />;
}

function CampaignPageScreen() {
  const { id = "" } = useParams();
  const session = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dialog, setDialog] = useState<null | "send" | "ai" | "ai-text" | "test" | "test-text">(null);

  const campaign = useQuery({
    queryKey: ["campaign", id],
    // Also for half a minute after it stops: an email that was going out then still finishes and is counted.
    refetchInterval: (q) => {
      const d = q.state.data as { status?: string; finished_at?: string | null } | undefined;
      const settling = d?.status === "cancelled" && d.finished_at && Date.now() - Date.parse(d.finished_at) < 30_000;
      return d?.status === "sending" || settling ? 3000 : false;
    },
    queryFn: async () =>
      unwrapOne(
        await supabase()
          .from("campaigns")
          .select("id, kind, template_key, name, subject, body, audience, channels, sms_body, sms_limit, status, scheduled_at, started_at, finished_at, recipients_count, sent_count, failed_count")
          .eq("id", id)
          .maybeSingle(),
        t("This campaign"),
      ),
  });
  const c = campaign.data;
  useEffect(() => {
    if (c && !draft && c.kind !== "automated") setDraft(draftOf(c));
  }, [c, draft]);
  const editable = c?.status === "draft";
  const audience = useDeferredValue(draft?.audience);
  // Sending just finished, or an email counted after a stop: the numbers and the list are fetched
  // once more, so they end where the header does instead of stopping at the last look while it sent.
  const last = useRef({ status: c?.status, sent: c?.sent_count, failed: c?.failed_count });
  useEffect(() => {
    const was = last.current;
    last.current = { status: c?.status, sent: c?.sent_count, failed: c?.failed_count };
    const ended = was.status === "sending" && c?.status !== "sending";
    const late = was.status === "cancelled" && c?.status === "cancelled" && (was.sent !== c.sent_count || was.failed !== c.failed_count);
    if (ended || late) {
      for (const key of [["campaign-results", session.company.id, id], ["campaign-recipients", id], ["campaign-results", session.company.id]]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    }
  }, [c?.status, c?.sent_count, c?.failed_count, id, queryClient, session.company.id]);

  const emailing = (draft?.channels ?? ["email"]).includes("email");
  const texting = Boolean(draft?.channels.includes("sms"));
  const recipients = useQuery({
    queryKey: ["campaign-audience", session.company.id, JSON.stringify(audience)],
    enabled: Boolean(audience) && editable && emailing,
    meta: { silent: true },
    queryFn: async () => unwrap(await supabase().rpc("campaign_audience", { p_company_id: session.company.id, p_audience: audienceKeys(audience) as never })),
  });
  // Who of them can be texted: agreed in writing, a mobile number, no STOP; one per number.
  const textRecipients = useQuery({
    queryKey: ["campaign-text-audience", session.company.id, JSON.stringify(audience)],
    enabled: Boolean(audience) && editable && texting,
    meta: { silent: true },
    queryFn: async () => unwrap(await supabase().rpc("campaign_text_audience", { p_company_id: session.company.id, p_audience: audienceKeys(audience) as never })),
  });
  // A sent campaign's preview greets someone who got it, not a made-up name.
  const firstRecipient = useQuery({
    queryKey: ["campaign-first-recipient", id],
    enabled: Boolean(c) && c?.kind !== "automated" && !editable,
    meta: { silent: true },
    queryFn: async () => unwrap(await supabase().from("campaign_recipients").select("name").eq("campaign_id", id).order("id").limit(1))[0]?.name ?? null,
  });
  // A sent campaign's summary reads its cities and services with the business's own spelling too.
  const choices = useAudienceChoices(Boolean(c) && c?.kind !== "automated");

  // Autosave drafts a moment after typing stops, and say so beside the status.
  const saving = useSaveStatus();
  const save = useMutation({
    meta: { inline: true },
    mutationFn: async (d: Draft) => {
      unwrap(await supabase().from("campaigns").update({ name: d.name.trim() || t("Untitled campaign"), subject: d.subject, body: d.body, audience: audienceKeys(d.audience) as never, channels: d.channels, sms_body: d.sms_body, sms_limit: d.sms_limit }).eq("id", id));
      return d;
    },
    onSuccess: (d) => {
      // The page's own copy says what was saved too, so a draft built from it again (after Send) isn't the one from when the page opened.
      queryClient.setQueryData<typeof c>(["campaign", id], (old) => (old ? { ...old, name: d.name.trim() || "Untitled campaign", subject: d.subject, body: d.body, audience: audienceKeys(d.audience) as never, channels: d.channels, sms_body: d.sms_body, sms_limit: d.sms_limit } : old));
      void queryClient.invalidateQueries({ queryKey: ["campaigns", session.company.id] });
    },
  });
  const savedRef = useRef<string>("");
  useEffect(() => {
    if (!draft || !editable) return;
    const json = JSON.stringify(draft);
    if (!savedRef.current) {
      savedRef.current = json;
      return;
    }
    if (json === savedRef.current) return;
    saving.edited();
    const t = setTimeout(() => {
      savedRef.current = json;
      void saving.track(save.mutateAsync(draft));
    }, 700);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, editable]);

  const cancel = useMutation({
    meta: { success: (r: { status: string }) => (r.status === "draft" ? t("Campaign unscheduled") : t("Sending stopped")) },
    mutationFn: () => api.post<{ status: string }>(`/campaigns/${id}/cancel`),
    onSuccess: () => {
      setDraft(null);
      savedRef.current = "";
      queryClient.invalidateQueries({ queryKey: ["campaign", id] });
      queryClient.invalidateQueries({ queryKey: ["campaigns", session.company.id] });
    },
  });
  const duplicate = useMutation({
    meta: { success: t("Copied as a new draft") },
    mutationFn: async () => unwrap(await supabase().from("campaigns").insert({ company_id: session.company.id, name: `${c!.name} (copy)`.slice(0, 120), subject: c!.subject, body: c!.body, audience: c!.audience, channels: c!.channels, sms_body: c!.sms_body, sms_limit: c!.sms_limit }).select("id").single()),
    onSuccess: (row) => {
      setDraft(null);
      savedRef.current = "";
      navigate(`/marketing/campaigns/${row.id}`);
    },
  });
  const remove = useMutation({
    meta: { success: t("Campaign deleted") },
    mutationFn: async () => unwrap(await supabase().from("campaigns").delete().eq("id", id)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["campaigns", session.company.id] });
      navigate("/marketing", { replace: true });
    },
  });

  if (c?.kind === "automated") return <AutomatedCampaignView id={c.id} name={c.name} />;
  if (campaign.isPending || (c && !draft)) return <DetailSkeleton />;
  if (campaign.error || !c || !draft) return <PageError error={campaign.error} onRetry={() => campaign.refetch()} back={<BackLink to="/marketing">{t("Marketing")}</BackLink>} />;

  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  // Once it's sent (or sending, or scheduled), what it says is the campaign's own, as saved.
  const shown: Draft = editable ? draft : draftOf(c);
  const byEmail = shown.channels.includes("email");
  const byText = shown.channels.includes("sms");
  const count = recipients.data?.length ?? 0;
  const textPeople = textRecipients.data ?? [];
  const texts = textPeople.length;
  const sampleName = editable ? (emailing ? recipients.data?.[0]?.display_name : textPeople[0]?.display_name) : firstRecipient.data;
  const vars = {
    "client.first_name": sampleName ? greetingName(sampleName) : "Jordan",
    "client.name": sampleName ?? t("Jordan Rivera"),
    "company.name": session.company.name,
    // As the email has it: the phone as the business saved it (GET /me sends it).
    "company.phone": session.company.phone ?? "",
    link: window.location.origin,
  };
  // No marketing email goes without the company's postal address under it.
  const hasAddress = hasPostalAddress(session.company.address, businessCountry(session.company));
  // The text as it goes, for the sample client: the business's name first, the STOP line last.
  const textCompany = { name: session.company.name, phone: session.company.phone ?? "" };
  const textLink = textLinkSample(window.location.origin);
  // Greeting someone who can be texted, not the email's first client.
  const textSampleName = (editable ? textPeople[0]?.display_name : null) ?? sampleName ?? t("Jordan Rivera");
  const textSample = renderCampaignText(shown.sms_body, textSampleName, textCompany, textLink);
  const estimate: TextEstimate = textCampaignEstimate(draft.sms_body, textPeople, textCompany, textLink);
  const emailProblems = emailing ? ([!draft.subject.trim() && t("Add a subject line."), draft.body.trim().length < 10 && t("Write the email.")].filter(Boolean) as string[]) : [];
  const textWriting = texting ? textProblems(draft.sms_body) : [];
  const problems = [
    ...emailProblems,
    ...textWriting,
    editable && emailing && recipients.data && !count && t("No one matches this audience."),
    editable && texting && textRecipients.data && !texts && t("No one in this audience can be texted."),
    editable && texting && texts > draft.sms_limit && t("This would text {count} clients, over this campaign's limit of {limit}.", { count: texts.toLocaleString("en-US"), limit: draft.sms_limit.toLocaleString("en-US") }),
  ].filter(Boolean) as string[];
  const canEmail = session.config.features.email && hasAddress;
  const canText = session.config.features.sms;
  const emailTestOff = !canEmail || emailProblems.length > 0;
  const textTestOff = !canText || textWriting.length > 0;
  const sendOff = problems.length > 0 || (emailing && !canEmail) || (texting && !canText) || recipients.isFetching || textRecipients.isFetching;

  const stopOrUnschedule = async () =>
    (await confirm({ title: c.status === "scheduled" ? t("Unschedule this campaign?") : t("Stop sending?"), body: c.status === "sending" ? t("What has already gone can't be recalled.") : t("It goes back to being a draft."), confirmLabel: c.status === "scheduled" ? t("Unschedule") : t("Stop"), danger: c.status === "sending" })) && cancel.mutate();

  return (
    <>
      <DetailHeader
        crumb={{ to: "/marketing", label: t("Marketing") }}
        title={editable ? <h1 className="page-title"><NameInput value={draft.name} onChange={(name) => set({ name })} label={t("Campaign name")} /></h1> : c.name}
        documentTitle={c.name}
        status={<EntityStatus kind="campaign" status={c.status} />}
        meta={[
          editable && <SaveStatus status={saving.status} />,
          c.status === "scheduled" && c.scheduled_at && t("Sends {when}", { when: formatDateTime(c.scheduled_at) }),
          c.status !== "draft" && (c.failed_count
            ? t("{sent} of {total} sent · {failed}", { sent: c.sent_count, total: c.recipients_count, failed: t.plural(c.failed_count, { one: "{count} failed", other: "{count} failed" }, { count: c.failed_count, context: "campaign emails" }) })
            : t("{sent} of {total} sent", { sent: c.sent_count, total: c.recipients_count })),
        ]}
        actions={
          <>
            {editable && emailing && texting && (
              <Menu
                label={t("Send test")}
                title={t("Send a test")}
                triggerClassName="btn"
                trigger={<><Icon name="send" size={14} />{t("Send test")}</>}
                items={[
                  { label: t("Email me a test"), icon: "mail", disabled: emailTestOff, onSelect: () => setDialog("test") },
                  { label: t("Text me a test"), icon: "messages", disabled: textTestOff, onSelect: () => setDialog("test-text") },
                ]}
              />
            )}
            {editable && emailing && !texting && <Button icon="mail" onClick={() => setDialog("test")} disabled={emailTestOff}>{t("Send test")}</Button>}
            {editable && texting && !emailing && <Button icon="messages" onClick={() => setDialog("test-text")} disabled={textTestOff}>{t("Text a test")}</Button>}
            {editable && <Button variant="primary" icon="send" onClick={() => setDialog("send")} disabled={sendOff}>{t("Send")}</Button>}
            {(c.status === "scheduled" || c.status === "sending") && <Button variant="danger" icon="x" loading={cancel.isPending} onClick={stopOrUnschedule}>{c.status === "scheduled" ? t("Unschedule") : t("Stop sending")}</Button>}
          </>
        }
        moreTitle={c.name}
        more={[
          { label: t("Duplicate"), icon: "copy", kbd: "D", onSelect: () => duplicate.mutate() },
          { separator: true, hidden: c.status === "sending" },
          { label: t("Delete"), icon: "trash", danger: true, hidden: c.status === "sending", onSelect: async () => (await confirm({ title: t("Delete this campaign?"), confirmLabel: t("Delete"), danger: true })) && remove.mutate() },
        ]}
      />
      {!session.config.features.email && editable && emailing && <div className="callout callout-info"><Icon name="info" size={16} /><div className="grow">{t("Email isn't connected yet, so this can't be sent.")}<ConnectEmailHint /></div></div>}
      {editable && emailing && <SenderAddressNote what="this can't be sent or tested" />}
      {editable && texting && !canText && <TextingOffNote />}
      {c.status === "sending" && <div className="progress"><span style={{ width: `${c.recipients_count ? (c.sent_count / c.recipients_count) * 100 : 0}%` }} /></div>}
      {/* Across the page, so the five numbers sit in one row. */}
      {!editable && <CampaignStats campaignId={c.id} live={c.status === "sending"} />}

      <DetailColumns
        grouped
        side={
          <>
            <Section title={t("Audience")} count={editable && !(emailing && texting) ? ((emailing ? recipients : textRecipients).isFetching ? "…" : (emailing ? count : texts).toLocaleString("en-US")) : undefined} flush={editable}>
              {editable ? (
                <div className="stack">
                  <AudienceFields audience={draft.audience} onChange={(audience) => set({ audience })} choices={choices.data} />
                  <div className="stack-sm">
                    {emailing && <p className={styles.count}><b>{count.toLocaleString("en-US")}</b> {texting
                      ? t.plural(count, { one: "client will get the email.", other: "clients will get the email." })
                      : t.plural(count, { one: "client will get this.", other: "clients will get this." })}</p>}
                    {texting && <p className={styles.count}><b>{texts.toLocaleString("en-US")}</b> {t.plural(texts, { one: "client can be texted.", other: "clients can be texted." })}<InfoTip text={WHO_IS_TEXTED} /></p>}
                    {(() => {
                      // A few who get it: their email, or their number when it only goes by text.
                      const rows = emailing ? (recipients.data ?? []).map((r) => ({ id: r.client_id, name: r.display_name, to: r.email })) : textPeople.map((r) => ({ id: r.client_id, name: r.display_name, to: r.phone }));
                      return (
                        <>
                          {rows.length > 0 && (
                            <ul className={styles.sample} aria-label={t("Who gets it")}>
                              {rows.slice(0, 5).map((r) => <li key={r.id}><span>{r.name}</span><span>{r.to}</span></li>)}
                            </ul>
                          )}
                          {rows.length > 5 && <p className={styles.fine}>{t("and {count} more", { count: (rows.length - 5).toLocaleString("en-US") })}</p>}
                        </>
                      );
                    })()}
                  </div>
                </div>
              ) : (
                <div className="stack-sm">
                  <p className={styles.audienceLine}>{audienceSummary(shown.audience, choices.data)}</p>
                  {byText && <p className={styles.fine}>{t("Texted only to those who agreed in writing to marketing texts.")}</p>}
                </div>
              )}
            </Section>
            {editable && problems.length > 0 && (
              <div className="callout callout-warning" role="note">
                <Icon name="alert" size={16} />
                <ul className={`grow ${styles.problems}`}>{problems.map((p) => <li key={p}>{p}</li>)}</ul>
              </div>
            )}
          </>
        }
      >
        {editable && (
          <div className={styles.channels} role="group" aria-label={t("Send by")}>
            <span className={styles.label}>{t("Send by")}</span>
            <div className="segmented">
              {CHANNEL_CHOICES.map((choice) => (
                <button key={choice.label} type="button" aria-pressed={sameChannels(draft.channels, choice.channels)} onClick={() => set({ channels: choice.channels })}>{t(choice.label)}</button>
              ))}
            </div>
          </div>
        )}
        {editable && emailing && (
          <Section
            title={t("Email")}
            flush
            action={
              <>
                <UsingChatGptPlan />
                <Menu label={t("Start from a template")} title={t("Templates")} triggerClassName="btn btn-sm btn-ghost" trigger={<><Icon name="file" size={14} />{t("Templates")}</>} items={TEMPLATES.map((tpl) => ({ label: tpl.label, icon: tpl.icon, onSelect: async () => { if (draft.body.trim().length > 20 && !(await confirm({ title: t("Replace your email?"), body: t("The template replaces the subject and message."), confirmLabel: t("Replace") }))) return; set({ subject: tpl.subject.replace("{{season}}", "spring"), body: tpl.body }); } }))} />
                {session.config.features.ai && <Button size="sm" variant="ghost" icon="sparkle" onClick={() => setDialog("ai")}>{t("Write with AI")}</Button>}
              </>
            }
          >
            <div className={cx("stack", styles.editor)}>
              <SubjectField value={draft.subject} onChange={(subject) => set({ subject })} placeholder={t("Spring cleanup spots are filling up")} />
              <MessageField
                value={draft.body}
                onChange={(body) => set({ body })}
                tokens={TOKENS}
                hint={hasAddress
                  ? t("Your address and an unsubscribe link are added at the bottom. Client Hub link is each client's own, where they can ask for work.")
                  : t("An unsubscribe link is added at the bottom. Your address goes there too, once it's filled in. Client Hub link is each client's own, where they can ask for work.")}
              />
              {!hasTrackableLink(draft.body) && <p className={styles.autoNote} data-tone="warning">{t("Add a link so clicks and bookings can be counted.")}</p>}
              {!texting && <FormError error={save.error} />}
            </div>
          </Section>
        )}
        {editable && texting && (
          <Section
            title={t("Text")}
            flush
            action={
              <>
                <Menu label={t("Start from a template")} title={t("Templates")} triggerClassName="btn btn-sm btn-ghost" trigger={<><Icon name="file" size={14} />{t("Templates")}</>} items={TEXT_TEMPLATES.map((tpl) => ({ label: tpl.label, icon: tpl.icon, onSelect: async () => { if (draft.sms_body.trim().length > 20 && !(await confirm({ title: t("Replace your text?"), body: t("The template replaces what's written."), confirmLabel: t("Replace") }))) return; set({ sms_body: tpl.text }); } }))} />
                {session.config.features.ai && <Button size="sm" variant="ghost" icon="sparkle" onClick={() => setDialog("ai-text")}>{t("Write with AI")}</Button>}
              </>
            }
          >
            <div className={cx("stack", styles.editor)}>
              <TextMessageField value={draft.sms_body} onChange={(sms_body) => set({ sms_body })} sample={textSample} most={estimate.most} />
              {!/\{\{\s*link\s*\}\}/i.test(draft.sms_body) && <p className={styles.autoNote}>{t("Add the Client Hub link so clients can ask for work from the text, and taps are counted.")}</p>}
              <p className={styles.fine}>
                {texts
                  ? t("Texts go from your own Twilio or Quo number, and that account bills each segment: about {segments} for {clients}. None go between 9pm and 8am your time; those wait for the morning.", { segments: segmentWords(estimate.segments), clients: t.plural(texts, { one: "{count} client", other: "{count} clients" }, { count: texts.toLocaleString("en-US") }) })
                  : t("Texts go from your own Twilio or Quo number, and that account bills each segment. None go between 9pm and 8am your time; those wait for the morning.")}
              </p>
              <TextLimitField value={draft.sms_limit} onChange={(sms_limit) => set({ sms_limit })} />
              <FormError error={save.error} />
            </div>
          </Section>
        )}
        {!editable && <CampaignRecipients campaignId={c.id} live={c.status === "sending"} channels={shown.channels} />}

        <Section title={t("Preview")} flush>
          <div className="stack">
            {byEmail && (
              <div className="stack-sm">
                {byText && <span className={styles.label}>{t("Email")}</span>}
                <EmailPreview companyName={session.company.name} address={companyAddressLine(session.company.address)} subject={shown.subject} body={shown.body} vars={vars} unsubscribe linkLabel={HUB_HOME_BUTTON} heading={false} />
              </div>
            )}
            {byText && (
              <div className="stack-sm">
                {byEmail && <span className={styles.label}>{t("Text")}</span>}
                <TextPreview companyName={session.company.name} text={textSample} />
              </div>
            )}
          </div>
        </Section>
      </DetailColumns>

      {dialog === "send" && (
        <SendCampaignDialog
          id={id}
          emails={emailing ? count : null}
          texts={texting ? estimate : null}
          onStale={() => void queryClient.invalidateQueries({ queryKey: ["campaign-text-audience", session.company.id] })}
          onClose={() => setDialog(null)}
          onDone={async () => {
            // Fresh from the server first, so nothing is drawn from an older copy meanwhile.
            await campaign.refetch();
            setDraft(null);
            savedRef.current = "";
          }}
        />
      )}
      {dialog === "test" && <TestEmailDialog path={`/campaigns/${id}/test`} defaultTo={session.profile.email ?? ""} onClose={() => setDialog(null)} />}
      {dialog === "test-text" && <TestTextDialog path={`/campaigns/${id}/test-text`} defaultTo={session.profile.phone ?? ""} onClose={() => setDialog(null)} />}
      {dialog === "ai" && <AiDialog channel="email" onClose={() => setDialog(null)} onDraft={(d) => { set(d); setDialog(null); }} />}
      {dialog === "ai-text" && <AiDialog channel="sms" onClose={() => setDialog(null)} onDraft={(d) => { set(d); setDialog(null); }} />}
    </>
  );
}

/** An automated campaign's page: what it brought in and who got it. It's set on Marketing → Campaigns. */
function AutomatedCampaignView({ id, name }: { id: string; name: string }) {
  return (
    <>
      <DetailHeader
        crumb={{ to: "/marketing", label: t("Marketing") }}
        title={name}
        status={<EntityStatus kind="campaign" status="automated" />}
        meta={<span><T text="Sends by itself. <link>Edit on Marketing → Campaigns</link>" link={<Link to="/marketing?tab=campaigns" />} /></span>}
      />
      <CampaignStats campaignId={id} />
      <DetailColumns grouped>
        <CampaignRecipients campaignId={id} />
      </DetailColumns>
    </>
  );
}

/**
 * Send now or at a time, once the office has seen what it comes to: how many get the email, how many
 * the text and about how many segments that bills. The count of texts goes with it, so a text audience
 * that changed since is refused (409) and counted again instead of texting more than was confirmed.
 */
function SendCampaignDialog({ id, emails, texts, onStale, onClose, onDone }: { id: string; emails: number | null; texts: TextEstimate | null; onStale: () => void; onClose: () => void; onDone: () => void }) {
  const session = useSession();
  const [when, setWhen] = useState<"now" | "later">("now");
  // 9 AM today, or tomorrow once that's gone, so picking Schedule doesn't open on "Pick a time in the future".
  const [date, setDate] = useState(() => {
    const today = todayIn(session.company.timezone);
    return new Date(`${today}T09:00:00`).getTime() > Date.now() + 60_000 ? today : addDaysIso(today, 1);
  });
  const [time, setTime] = useState("09:00");
  const at = new Date(`${date}T${time}:00`);
  const past = when === "later" && at.getTime() < Date.now() + 60_000;
  const quiet = Boolean(texts?.texts) && inTextQuietHours(when === "now" ? new Date() : at, session.company.timezone || "UTC");
  const total = Math.max(emails ?? 0, texts?.texts ?? 0);
  const send = useMutation({
    meta: {
      inline: true,
      success: (r: { status: string; recipients: number; texts_wait_until?: string }) =>
        r.status === "scheduled" ? t("Campaign scheduled") : r.texts_wait_until ? t("Sending: the texts wait until 8am") : t("Sending now"),
    },
    mutationFn: () => api.post<{ status: string; recipients: number; texts_wait_until?: string }>(`/campaigns/${id}/send`, { ...(when === "later" ? { scheduled_at: at.toISOString() } : {}), ...(texts ? { texts: texts.texts } : {}) }),
    onSuccess: () => {
      onDone();
      onClose();
    },
    // The text audience changed since it was counted: count it again, so the numbers here are now's.
    onError: onStale,
  });
  const people = (n: number) => t.plural(n, { one: "{count} client", other: "{count} clients" }, { count: n.toLocaleString("en-US") });
  return (
    <Dialog open onClose={onClose} title={t("Send campaign")} size="sm">
      <form onSubmit={(e) => { e.preventDefault(); if (!past) send.mutate(); }}>
        <ul className={styles.sendLines} aria-label={t("What goes")}>
          {emails !== null && <li><b>{t("Email")}</b><span>{people(emails)}</span></li>}
          {texts && <li><b>{t("Text")}</b><span>{texts.texts ? t("{people} · about {segments}", { people: people(texts.texts), segments: segmentWords(texts.segments) }) : people(0)}</span></li>}
        </ul>
        {texts && texts.texts > 0 && <p className={styles.fine}>{t("Your Twilio or Quo account bills each segment. Each number gets the text once.")}</p>}
        <div className={cx("segmented", styles.segStart)} role="group" aria-label={t("When")}>
          <button type="button" aria-pressed={when === "now"} onClick={() => setWhen("now")}>{t("Send now")}</button>
          <button type="button" aria-pressed={when === "later"} onClick={() => setWhen("later")}>{t("Schedule")}</button>
        </div>
        {when === "later" && (
          <div className="form-grid">
            <Field label={t("Date")}><input className="input" type="date" value={date} min={todayIn(session.company.timezone)} onChange={(e) => setDate(e.target.value)} required /></Field>
            <Field label={t("Time")}><input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} required /></Field>
          </div>
        )}
        {past && <p className="error-text">{t("Pick a time in the future.")}</p>}
        {quiet && !past && (
          <p className={styles.autoNote} data-tone="warning">
            {!emails
              ? t("That's between 9pm and 8am, so the texts wait until 8am.")
              : when === "now"
                ? t("That's between 9pm and 8am, so the texts wait until 8am; the email goes at once.")
                : t("That's between 9pm and 8am, so the texts wait until 8am; the email goes on time.")}
          </p>
        )}
        <FormError error={send.error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon={when === "now" ? "send" : "calendar"} loading={send.isPending} disabled={past || !total}>{when === "now" ? t("Send to {count}", { count: total.toLocaleString("en-US") }) : t("Schedule")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

const TONE_WORDS = { friendly: msg("Friendly", "tone"), professional: msg("Professional", "tone"), urgent: msg("Urgent", "tone") } as const;

function AiDialog({ channel, onClose, onDraft }: { channel: CampaignChannel; onClose: () => void; onDraft: (d: { subject: string; body: string } | { sms_body: string }) => void }) {
  const [goal, setGoal] = useState("");
  const [tone, setTone] = useState<"friendly" | "professional" | "urgent">("friendly");
  // Which language to write it in: only while people may choose one, starting from the business's own.
  const session = useSession();
  const [language, setLanguage] = useState<"en" | "es">(() => ((session.company.settings as { locale?: unknown } | null)?.locale === "es" ? "es" : "en"));
  const draft = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ subject: string; body: string } | { sms_body: string }>("/campaigns/draft", { goal: goal.trim(), tone, channel, ...(languageChoice() && { language }) }),
    onSuccess: (d) => {
      toast.success(t("Draft ready"), { description: t("Read it over before sending.") });
      onDraft(d);
    },
  });
  return (
    <Dialog open onClose={onClose} title={channel === "sms" ? t("Write the text with AI") : t("Write with AI")}>
      <form onSubmit={(e) => { e.preventDefault(); draft.mutate(); }}>
        <Field label={channel === "sms" ? t("What's this text for?") : t("What's this email for?")}><textarea className="textarea" value={goal} onChange={(e) => setGoal(e.target.value)} maxLength={600} required minLength={5} placeholder={t("Remind past sealcoating clients to book before June, 10% off if they book this month")} /></Field>
        <div className={cx("segmented", styles.segStart)} role="group" aria-label={t("Tone")}>
          {(["friendly", "professional", "urgent"] as const).map((kind) => <button key={kind} type="button" aria-pressed={tone === kind} onClick={() => setTone(kind)}>{t(TONE_WORDS[kind])}</button>)}
        </div>
        {languageChoice() && (
          <div className={cx("segmented", styles.segStart)} role="group" aria-label={t("Language")}>
            {(["en", "es"] as const).map((code) => <button key={code} type="button" aria-pressed={language === code} onClick={() => setLanguage(code)}>{code === "en" ? t("English") : t("Español")}</button>)}
          </div>
        )}
        <FormError error={draft.error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="sparkle" loading={draft.isPending}>{t("Write draft")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
