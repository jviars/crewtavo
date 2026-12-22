/**
 * Rule builder: WHEN (trigger) → WAIT (optional delay) → IF (conditions) → THEN (actions), with a
 * plain-language summary, validation, and a preview against a real recent record. The steps run down
 * a quiet rail of round markers (features.css, Automations builder), not boxed; each action is its own
 * hairline block. The test and the rule's recent runs sit in the side column.
 */
import {
  ASK_TAVO_MOST,
  actionsFor,
  actionsForTrigger,
  describeRuleSentence,
  fieldsFor,
  isVisitNotice,
  OP_LABELS,
  ROLE_GROUP_LABELS,
  STATUS_ACTION_CHOICES,
  statusChoices,
  textQuietHint,
  TRIGGERS,
  triggerAllowed,
  triggerDef,
  TRIGGER_GROUP_LABELS,
  validateRule,
  variablesForTrigger,
  VISIT_MOVED_WORDS,
  VISIT_NOTICE_SETTLE_MIN,
  type Action,
  type ActionType,
  type Condition,
  type ConditionOp,
  type SubjectKind,
} from "@crewtavo/core/automations";
import { AUTOMATED_CAMPAIGNS, campaignKeyOf } from "@crewtavo/core/campaigns";
import { marketingOn, ordinal, RECURRING_TRIGGER, reviewSettings, RULE_EMAIL_HINT, RULE_TEXT_CONSENT_HINT } from "@crewtavo/core/marketing";
import { STAFF } from "@crewtavo/core/roles";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link, useBlocker, useNavigate, useParams } from "react-router-dom";
import { Button, useJustDone } from "@/components/ui/Button";
import { TokenButtons } from "@/components/ui/TokenButtons";
import { confirm } from "@/components/ui/Confirm";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Field, FormError } from "@/components/ui/Field";
import { Icon, type IconName } from "@/components/ui/Icon";
import { DetailColumns, DetailHeader } from "@/components/ui/DetailPage";
import { Menu } from "@/components/ui/Menu";
import { BackLink } from "@/components/ui/PageHeader";
import { Section } from "@/components/ui/Section";
import { LanguageTabs, SpanishEditNote, SpanishNote, TranslateButton, type MessageLanguage } from "./LanguageTabs";
import { languageChoice, msg, T, t } from "@/lib/i18n";
import { DetailSkeleton } from "@/components/ui/Skeleton";
import { NoAccess, PageError } from "@/components/ui/States";
import { TagInput } from "@/components/ui/TagInput";
import { api, supabase, unwrap, unwrapOne } from "@/lib/api";
import { currencySymbol } from "@/lib/format";
import { can, hasRole, useSession } from "@/lib/session";
import { useAssistantOffered } from "../assistant/data";
import { useClientTags } from "../clients/ClientForm";
import { useTeam } from "../kb/kbData";
import styles from "./Automations.module.css";
import { RunHistory, type RuleRow } from "./AutomationsPage";
import { Select } from "@/components/ui/Select";
import { NumberInput } from "@/components/ui/NumberInput";

interface Draft {
  name: string;
  description: string;
  trigger: string;
  delay_minutes: number;
  conditions: Condition[];
  actions: Action[];
  enabled: boolean;
}

const BLANK: Draft = {
  name: "",
  description: "",
  trigger: "quote.sent",
  delay_minutes: 0,
  conditions: [],
  actions: [{ type: "notify", roles: ["owner", "admin", "office"], title: "", body: "" }],
  enabled: true,
};

// Who a rule can notify: the team's levels (automations never notify subs).
const ROLE_OPTIONS: Array<[string, string]> = STAFF.map((r) => [r, ROLE_GROUP_LABELS[r] ?? r]);
const ACTION_ICON: Record<ActionType, IconName> = { notify: "bell", send_email: "mail", send_sms: "messages", add_tag: "tag", remove_tag: "tag", add_note: "note", create_task: "calendarCheck", request_review: "star", request_referral: "gift", update_status: "archive", invite_autopay: "card", ask_tavo: "sparkle" };

function blankAction(type: ActionType, subject: SubjectKind, userId: string): Action {
  switch (type) {
    case "notify": return { type, roles: ["owner", "admin", "office"], title: "", body: "" };
    case "send_email": return { type, subject: "", body: "Hi {{client.first_name}},\n\n\n\nThanks,\n{{company.name}}" }; // i18n-ignore
    case "send_sms": return { type, body: "Hi {{client.first_name}}, " }; // i18n-ignore
    case "add_tag": case "remove_tag": return { type, tag: "" };
    case "add_note": return { type, body: "" };
    case "create_task": return { type, title: "", days_from_now: 1 };
    case "request_review": return { type, channel: "email" };
    case "request_referral": return { type };
    case "update_status": return { type, status: STATUS_ACTION_CHOICES[subject]?.[0]?.value ?? "archived" };
    case "invite_autopay": return { type, channel: "email" };
    case "ask_tavo": return { type, prompt: "", user_id: userId };
  }
}

function delayParts(minutes: number): { amount: number; unit: "minutes" | "hours" | "days" } {
  if (!minutes) return { amount: 0, unit: "days" };
  if (minutes % 1440 === 0) return { amount: minutes / 1440, unit: "days" };
  if (minutes % 60 === 0) return { amount: minutes / 60, unit: "hours" };
  return { amount: minutes, unit: "minutes" };
}
const UNIT_MINUTES = { minutes: 1, hours: 60, days: 1440 };

/** The test panel's "a recent …", the record a rule runs on: a noun phrase of its own, so Spanish can inflect it. */
const RECENT_SUBJECT: Record<SubjectKind, string> = {
  client: msg("a recent client", "test subject"), request: msg("a recent request", "test subject"), quote: msg("a recent quote", "test subject"),
  job: msg("a recent job", "test subject"), visit: msg("a recent visit", "test subject"), invoice: msg("a recent invoice", "test subject"),
};
/** And its "no … yet", the same way ("ninguna cotización todavía"). */
const NO_SUBJECT: Record<SubjectKind, string> = {
  client: msg("no client", "test subject"), request: msg("no request", "test subject"), quote: msg("no quote", "test subject"),
  job: msg("no job", "test subject"), visit: msg("no visit", "test subject"), invoice: msg("no invoice", "test subject"),
};

export function RulePage() {
  const session = useSession();
  return hasRole(session, "admin", "office") && can(session, "automations") ? <RulePageScreen /> : <NoAccess title={t("Automation")} />;
}

function RulePageScreen() {
  const { id = "new" } = useParams();
  const isNew = id === "new";
  const session = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Ask Tavo is offered with Tavo's beta on, to someone who has Tavo: it works as them.
  const beta = session.config?.features?.tavoBeta === true;
  const tavo = useAssistantOffered(beta) && beta;
  const [draft, setDraft] = useState<Draft>(BLANK);
  const [saved, setSaved] = useState<string>(JSON.stringify(BLANK));
  const [touched, setTouched] = useState(false);

  const rule = useQuery({
    queryKey: ["automation-rule", id],
    enabled: !isNew,
    queryFn: async () => unwrapOne(await supabase().from("automation_rules").select("id, name, description, trigger, delay_minutes, conditions, actions, enabled, run_count, last_run_at, template_key").eq("id", id).maybeSingle(), t("This rule")) as unknown as RuleRow,
  });
  useEffect(() => {
    if (rule.data) {
      const d: Draft = { name: rule.data.name, description: rule.data.description ?? "", trigger: rule.data.trigger, delay_minutes: rule.data.delay_minutes, conditions: rule.data.conditions ?? [], actions: rule.data.actions ?? [], enabled: rule.data.enabled };
      setDraft(d);
      setSaved(JSON.stringify(d));
    }
  }, [rule.data]);

  const dirty = JSON.stringify(draft) !== saved;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    void confirm({ title: t("Leave without saving?"), body: t("Your changes to this rule will be lost."), confirmLabel: t("Leave"), danger: true }).then((ok) => (ok ? blocker.proceed() : blocker.reset()));
  }, [blocker]);
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty]);

  const trigger = triggerDef(draft.trigger);
  const subject: SubjectKind = trigger?.subject ?? "quote";
  // A rule that's an automated campaign (Marketing → Campaigns): any on client.inactive is Re-engage.
  const campaignKey = campaignKeyOf({ template_key: isNew ? null : rule.data?.template_key, trigger: draft.trigger });
  const campaign = campaignKey ? AUTOMATED_CAMPAIGNS[campaignKey] : null;
  // Only an email to the client goes as the campaign's, tracked (a notice to the team doesn't).
  const emailsClient = draft.actions.some((a) => a.type === "send_email");
  // Rules about subs' offers (their prices) are for people with the Subcontractors area, and rules
  // about autopay (clients' cards) for people with the invoices area.
  const triggers = TRIGGERS.filter((t) => t.verb === draft.trigger || ((!t.beta || beta) && triggerAllowed(t.verb, (area) => can(session, area))));
  const errors = useMemo(() => validateRule(draft), [draft]);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  const save = useMutation({
    // A new rule opens as itself, so that's said; a change saves in place, and its button says so.
    meta: { inline: true, success: isNew ? t("Rule created") : undefined },
    mutationFn: async () => {
      const row = {
        name: draft.name.trim(),
        description: draft.description.trim() || null,
        trigger: draft.trigger,
        delay_minutes: trigger?.delayable ? draft.delay_minutes : 0,
        conditions: draft.conditions as never,
        actions: draft.actions as never,
        enabled: draft.enabled,
      };
      if (isNew) return unwrap(await supabase().from("automation_rules").insert({ ...row, company_id: session.company.id }).select("id").single()).id;
      unwrap(await supabase().from("automation_rules").update(row).eq("id", id));
      return id;
    },
    onSuccess: (ruleId) => {
      // Drawn before the page moves on, or it asks about leaving changes it has just saved.
      flushSync(() => setSaved(JSON.stringify(draft)));
      queryClient.invalidateQueries({ queryKey: ["automation-rules", session.company.id] });
      queryClient.invalidateQueries({ queryKey: ["automation-rule", ruleId] });
      if (isNew) setTimeout(() => navigate(`/automations/${ruleId}`, { replace: true }), 0);
    },
  });
  const remove = useMutation({
    meta: { success: t("Rule deleted") },
    mutationFn: async () => unwrap(await supabase().from("automation_rules").delete().eq("id", id)),
    onSuccess: () => {
      flushSync(() => setSaved(JSON.stringify(draft)));
      queryClient.invalidateQueries({ queryKey: ["automation-rules", session.company.id] });
      setTimeout(() => navigate("/automations", { replace: true }), 0);
    },
  });
  const justSaved = useJustDone(save) && !isNew;
  // The language the rule's messages are being written in, English or Spanish (only while people may
  // choose one): every message's tabs follow it, and Test shows what a client who reads it gets.
  const [lang, setLang] = useState<MessageLanguage>("en");
  const preview = useMutation({
    meta: { inline: true },
    mutationFn: () =>
      api.post<{ record: { type: string; id: string; label: string; path: string } | null; pass: boolean; failed: string | null; previews: Array<{ type: string; to?: string | null; title?: string; body?: string }>; warnings?: string[] }>(
        "/automations/preview",
        { ...draft, delay_minutes: trigger?.delayable ? draft.delay_minutes : 0, ...(languageChoice() && lang === "es" && { lang }) },
      ),
  });

  // A failed save's message is stale as soon as the rule changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => save.reset(), [draft]);
  const submit = () => {
    setTouched(true);
    if (!errors.length) save.mutate();
  };

  if (!isNew && rule.isPending) return <DetailSkeleton />;
  if (!isNew && (rule.error || !rule.data)) return <PageError error={rule.error} onRetry={() => rule.refetch()} back={<BackLink to="/automations">{t("Automations")}</BackLink>} />;

  const delay = delayParts(draft.delay_minutes);

  const side = (
    <>
      <Section title={t("Test this rule")} flush>
        <div className={styles.test}>
          <p className={styles.note}>{t("Runs it against {subject} to show what it would do. Nothing is sent.", { subject: t(RECENT_SUBJECT[subject]) })}</p>
          <div><Button size="sm" icon="eye" loading={preview.isPending} disabled={errors.length > 0} onClick={() => preview.mutate()}>{t("Test with {subject}", { subject: t(RECENT_SUBJECT[subject]) })}</Button></div>
          <FormError error={preview.error} />
          {preview.data && !preview.data.record && <p className={styles.note}>{t("There's {subject} to test with yet.", { subject: t(NO_SUBJECT[subject]) })}</p>}
          {preview.data?.record && (
            <>
              <span className={styles.testRecord}><T text="Using <link>{record}</link>" link={(s) => <Link to={preview.data.record!.path}>{s}</Link>} record={preview.data.record.label} /></span>
              {preview.data.pass ? (
                <span className={styles.verdict} data-tone="good"><Icon name="check" size={14} />{t("Conditions met: it would run")}</span>
              ) : (
                <span className={styles.verdict} data-tone="warning"><Icon name="alert" size={14} />{t("Skipped: {problem} isn't true", { problem: (preview.data.failed ?? "").charAt(0).toLowerCase() + (preview.data.failed ?? "").slice(1) })}</span>
              )}
              {preview.data.warnings?.map((w) => <p key={w} className={styles.note} data-tone="warning">{w}</p>)}
              {preview.data.previews.map((p, i) => (
                <div key={i} className={styles.sample}>
                  <span className={styles.sampleHead}><Icon name={ACTION_ICON[p.type as ActionType] ?? "bolt"} size={13} /> {t(actionsFor(subject).find((a) => a.type === p.type)?.label ?? "")}{p.to ? ` → ${p.to}` : ""}</span>
                  {p.title && <span className={styles.sampleTitle}>{p.title}</span>}
                  {p.body && <p className={styles.sampleBody}>{p.body}</p>}
                </div>
              ))}
            </>
          )}
        </div>
      </Section>
      {!isNew && (
        <Section title={t("Recent runs")} flush>
          <RunHistory ruleId={id} />
        </Section>
      )}
    </>
  );

  return (
    <>
      <DetailHeader
        crumb={{ to: "/automations", label: t("Automations") }}
        title={isNew ? t("New rule") : draft.name || t("Rule")}
        meta={!isNew && rule.data && (rule.data.last_run_at ? t.plural(rule.data.run_count, { one: "Ran {count} time", other: "Ran {count} times" }, { count: rule.data.run_count }) : t("Hasn't run yet"))}
        actions={
          <>
            <label className={styles.toggle}>
              <input type="checkbox" className="switch" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
              {draft.enabled ? t("On") : t("Off")}
            </label>
            <Button icon="eye" loading={preview.isPending} disabled={errors.length > 0} onClick={() => preview.mutate()}>{t("Test")}</Button>
            <Button variant="primary" icon="check" loading={save.isPending} done={justSaved} disabled={!dirty && !isNew && !justSaved} onClick={submit}>{isNew ? t("Create rule") : t("Save changes")}</Button>
          </>
        }
        more={isNew ? undefined : [{ label: t("Delete rule"), icon: "trash", danger: true, onSelect: async () => (await confirm({ title: t("Delete this rule?"), body: t("Follow-ups it has waiting are cancelled."), confirmLabel: t("Delete"), danger: true })) && remove.mutate() }]}
      />
      <p className={styles.summary}><Icon name="bolt" size={16} />{describeRuleSentence(draft, t)}</p>
      {campaign && (
        <div className="callout callout-info">
          <Icon name="mail" size={16} />
          <div className="grow">
            {campaign.marketing && !marketingOn(session.company.settings) && <div>{t("Marketing is off, so this rule is skipped.")}</div>}
            <span style={{ fontWeight: 400 }}>
              <T text={rule.data?.template_key === campaign.templateKey ? "This is {campaign} in <link>Marketing → Campaigns</link>." : "Rules on this trigger are part of {campaign} in <link>Marketing → Campaigns</link>."} campaign={t(campaign.name)} link={(s) => <Link to="/marketing?tab=campaigns">{s}</Link>} />{" "}
              {emailsClient
                ? campaign.marketing
                  ? t("Its email to the client goes as a marketing email with an unsubscribe link, and opens and clicks are counted.")
                  : t("Its email's opens and clicks are counted.")
                : campaign.marketing
                  ? t("It runs only while Marketing is installed, and not for clients who unsubscribed from marketing. Nothing is emailed to the client unless you add Email the client.")
                  : null}
            </span>
          </div>
        </div>
      )}

      <DetailColumns grouped side={side}>
        <Section title={t("Rule")} flush>
          <div className={styles.nameFields}>
            <Field label={t("Rule name")}><input className="input" value={draft.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} placeholder={t("Follow up on quotes after 3 days")} /></Field>
            <Field label={t("Description")} optional><input className="input" value={draft.description} onChange={(e) => set({ description: e.target.value })} maxLength={300} /></Field>
          </div>
        </Section>

        <Section title={t("Steps")} flush>
          <div className="rule-flow">
            <Step icon="bolt" title={t("When")}>
              <Select className="select" value={draft.trigger} onChange={(e) => {
                const next = triggerDef(e.target.value);
                // Who can be told about it may be fewer (a sub's offer or autopay: the office only).
                const actions = draft.actions.map((a) => (a.type === "notify" && next?.notifyRoles ? { ...a, roles: (a.roles ?? []).filter((r) => next.notifyRoles!.includes(r)) } : a));
                const conditions = next?.subject === subject ? draft.conditions : [];
                // client.inactive needs to know how many days: a year, until it's changed.
                const days = e.target.value === "client.inactive" && !conditions.some((c) => c.field === "days_since_visit")
                  ? [...conditions, { field: "days_since_visit", op: "gte" as const, value: 365 }]
                  : conditions;
                set({ trigger: e.target.value, conditions: days, delay_minutes: next?.delayable ? draft.delay_minutes : 0, actions });
              }} aria-label={t("Trigger")}>
                {[...new Set(triggers.map((tr) => tr.group))].map((group) => (
                  <optgroup key={group} label={t(TRIGGER_GROUP_LABELS[group] ?? group)}>
                    {triggers.filter((tr) => tr.group === group).map((tr) => <option key={tr.verb} value={tr.verb}>{t(tr.label)}</option>)}
                  </optgroup>
                ))}
              </Select>
              {draft.trigger === "client.inactive" && (
                <p className={styles.note}>{t("Checked each morning at 10. Set the number of days under Only if.")}</p>
              )}
              {trigger?.hint && <p className={styles.note}>{t(trigger.hint)}</p>}
              {isVisitNotice(draft.trigger) && (
                <p className={styles.note}>
                  {t("Runs {minutes} minutes after the change, with the visit as it is then: a visit changed twice is one message, and one put back is none. Not for the visits a recurring job's schedule makes or changes, or a change the client asked for in the Client Hub.", { minutes: VISIT_NOTICE_SETTLE_MIN })}{draft.trigger === "visit.rescheduled" ? ` ${t(VISIT_MOVED_WORDS)}` : ""}
                  {draft.trigger === "visit.cancelled" ? t(" Cancelled, deleted or taken off the schedule all count.") : ""}
                </p>
              )}
              {draft.trigger === RECURRING_TRIGGER && (
                <p className={styles.note}>
                  <T text="The {ordinal} visit, set in <link>Marketing → Reviews</link>." ordinal={t.locale === "en" ? ordinal(reviewSettings(session.company.settings).recurringAfterVisits) : String(reviewSettings(session.company.settings).recurringAfterVisits)} link={(s) => <Link to="/marketing?tab=reviews">{s}</Link>} />
                </p>
              )}
            </Step>

            {trigger?.delayable && (
              <Step icon="clock" title={t("Wait")}>
                <div className="rule-line">
                  <Select className="select" value={draft.delay_minutes ? "later" : "now"} onChange={(e) => set({ delay_minutes: e.target.value === "now" ? 0 : 3 * 1440 })} aria-label={t("When to run")}>
                    <option value="now">{t("Run right away")}</option>
                    <option value="later">{t("Wait first")}</option>
                  </Select>
                  {draft.delay_minutes > 0 && (
                    <>
                      <NumberInput className="input" min={1} max={365} style={{ maxWidth: 90 }} value={delay.amount} aria-label={t("Wait amount")} onChange={(e) => set({ delay_minutes: Math.max(1, Math.min(525600, Number(e.target.value) || 1)) * UNIT_MINUTES[delay.unit] })} />
                      <Select className="select" style={{ maxWidth: 140 }} value={delay.unit} aria-label={t("Wait unit")} onChange={(e) => set({ delay_minutes: Math.max(1, delay.amount) * UNIT_MINUTES[e.target.value as keyof typeof UNIT_MINUTES] })}>
                        <option value="minutes">{t("minutes", { context: "unit" })}</option>
                        <option value="hours">{t("hours", { context: "unit" })}</option>
                        <option value="days">{t("days", { context: "unit" })}</option>
                      </Select>
                    </>
                  )}
                </div>
                {!isNew && <p className={styles.note}>{t("Runs already waiting move to the new wait.")}</p>}
              </Step>
            )}

            <Step icon="filter" title={t("Only if")} optional>
              {draft.conditions.length === 0 && <p className={styles.note}>{t("Runs every time.")}</p>}
              {draft.conditions.map((c, i) => (
                <ConditionRow
                  key={i}
                  subject={subject}
                  value={c}
                  invalid={touched && !String(Array.isArray(c.value) ? c.value.join("") : c.value ?? "").trim()}
                  onChange={(next) => set({ conditions: draft.conditions.map((x, j) => (j === i ? next : x)) })}
                  onRemove={() => set({ conditions: draft.conditions.filter((_, j) => j !== i) })}
                />
              ))}
              {draft.conditions.length < 10 && (
                <Button size="sm" variant="ghost" icon="plus" style={{ justifySelf: "start" }} onClick={() => {
                  const f = fieldsFor(subject)[0];
                  set({ conditions: [...draft.conditions, { field: f.field, op: f.ops[0], value: f.kind === "status" ? statusChoices(subject)[0].value : "" }] });
                }}>{t("Add condition")}</Button>
              )}
            </Step>

            <Step icon="check" title={t("Then")}>
              {draft.actions.map((a, i) => (
                <ActionEditor
                  key={i}
                  index={i}
                  count={draft.actions.length}
                  subject={subject}
                  verb={draft.trigger}
                  campaign={Boolean(campaign)}
                  lang={lang}
                  onLang={setLang}
                  value={a}
                  onChange={(next) => set({ actions: draft.actions.map((x, j) => (j === i ? next : x)) })}
                  onRemove={() => set({ actions: draft.actions.filter((_, j) => j !== i) })}
                  onMove={(dir) => {
                    const next = [...draft.actions];
                    [next[i], next[i + dir]] = [next[i + dir], next[i]];
                    set({ actions: next });
                  }}
                />
              ))}
              {draft.actions.length < 10 && (
                <div>
                  <Menu
                    label={t("Add action")}
                    title={t("Add action")}
                    align="start"
                    triggerClassName="btn btn-sm btn-ghost"
                    trigger={<><Icon name="plus" size={14} />{t("Add action")}</>}
                    items={actionsForTrigger(draft.trigger).filter((a) => a.type !== "ask_tavo" || tavo).map((a) => ({ label: t(a.label), icon: ACTION_ICON[a.type], onSelect: () => set({ actions: [...draft.actions, blankAction(a.type, subject, session.userId)] }) }))}
                  />
                </div>
              )}
            </Step>
          </div>
          {touched && errors.length > 0 && (
            <div className="form-error" role="alert"><Icon name="alert" size={16} /><div>{errors.map((e) => <div key={e}>{e}</div>)}</div></div>
          )}
          <FormError error={save.error} />
        </Section>
      </DetailColumns>
    </>
  );
}

function Step({ icon, title, optional, children }: { icon: IconName; title: string; optional?: boolean; children: React.ReactNode }) {
  return (
    <section className="rule-step" aria-label={title}>
      <span className="rule-step-mark" aria-hidden="true"><Icon name={icon} size={14} /></span>
      <h3 className="rule-step-head">
        {title}
        {optional && <span className="optional">{t("(optional)")}</span>}
      </h3>
      <div className="rule-step-body">{children}</div>
    </section>
  );
}

/** What a rule asks Tavo. It works as whoever wrote it (the database holds it to them), so changing someone else's words makes it yours. */
function AskTavoFields({ value, subject, onChange }: { value: Extract<Action, { type: "ask_tavo" }>; subject: SubjectKind; onChange: (a: Action) => void }) {
  const session = useSession();
  const mine = value.user_id === session.userId;
  const team = useTeam(!mine);
  const name = team.data?.find((m) => m.user_id === value.user_id)?.profile?.full_name;
  const who = mine
    ? t("Tavo looks up the record that started the rule. You get an alert when it's done or needs your OK, and nothing changes or goes out before you say so.")
    : name
      ? t("Tavo does this as {name}, and writes to them in Tavo Bot. Change what it says and it works as you.", { name })
      : t("Tavo does this as whoever wrote it, and writes to them in Tavo Bot. Change what it says and it works as you.");
  return (
    <Field label={t("What should Tavo do?")} hint={`${who} ${t("Each run uses your company's AI, up to 20 times an hour, and doesn't search the web.")}`}>
      <textarea className="textarea" rows={4} maxLength={ASK_TAVO_MOST} value={value.prompt} onChange={(e) => onChange({ ...value, prompt: e.target.value, user_id: session.userId })} placeholder={askExample(subject)} />
    </Field>
  );
}

/** What someone might ask about the kind of record that starts the rule. */
function askExample(subject: SubjectKind): string {
  if (subject === "request") return t("e.g. Read the request, work out what the job needs from our price list, and draft a quote.");
  if (subject === "quote") return t("e.g. Look at what this client asked for before, and write me a short follow-up to send them.");
  if (subject === "invoice") return t("e.g. Check what they've paid late before, and draft a polite reminder that fits.");
  if (subject === "client") return t("e.g. Sum up our history with this client and suggest what to offer them next.");
  return t("e.g. Read its notes, and write a short summary I can send the client.");
}

function ConditionRow({ subject, value, invalid, onChange, onRemove }: { subject: SubjectKind; value: Condition; invalid: boolean; onChange: (c: Condition) => void; onRemove: () => void }) {
  const fields = fieldsFor(subject);
  const def = fields.find((f) => f.field === value.field) ?? fields[0];
  const tags = useClientTags();
  const choices = def.kind === "status" ? statusChoices(subject) : def.choices;
  const multi = value.op === "in" || def.kind === "tags";
  const asList = Array.isArray(value.value) ? value.value : String(value.value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return (
    <div className="rule-line" data-invalid={invalid || undefined}>
      <Select className="select" value={def.field} aria-label={t("Field")} onChange={(e) => {
        const f = fields.find((x) => x.field === e.target.value)!;
        const firstChoice = f.kind === "status" ? statusChoices(subject)[0].value : f.choices?.[0]?.value ?? "";
        onChange({ field: f.field, op: f.ops[0], value: f.kind === "tags" ? [] : f.kind === "days" ? 365 : firstChoice });
      }}>
        {fields.map((f) => <option key={f.field} value={f.field}>{t(f.label)}</option>)}
      </Select>
      <Select className="select" style={{ maxWidth: 150 }} value={value.op} aria-label={t("Comparison")} onChange={(e) => onChange({ ...value, op: e.target.value as ConditionOp, value: e.target.value === "in" ? asList : Array.isArray(value.value) ? value.value[0] ?? "" : value.value })}>
        {def.ops.map((op) => <option key={op} value={op}>{t(OP_LABELS[op])}</option>)}
      </Select>
      {def.kind === "tags" ? (
        <span style={{ flex: "1 1 200px" }}><TagInput value={asList} onChange={(t) => onChange({ ...value, value: t })} suggestions={tags.data} placeholder={t("Tag")} /></span>
      ) : choices && multi ? (
        <span className={styles.chips} style={{ flex: "1 1 220px" }}>
          {choices.map((c) => {
            const on = asList.includes(c.value);
            return <button key={c.value} type="button" className="tab" aria-pressed={on} onClick={() => onChange({ ...value, value: on ? asList.filter((x) => x !== c.value) : [...asList, c.value] })}>{t(c.label)}</button>;
          })}
        </span>
      ) : choices ? (
        <Select className="select" value={String(value.value)} aria-label={t("Value")} onChange={(e) => onChange({ ...value, value: e.target.value })}>
          {choices.map((c) => <option key={c.value} value={c.value}>{t(c.label)}</option>)}
        </Select>
      ) : def.kind === "days" ? (
        <span className="row" style={{ flex: "0 1 180px", gap: 6 }}>
          <NumberInput className="input" min={30} max={730} style={{ maxWidth: 100 }} value={String(value.value ?? "")} aria-label={t("Days")}
            onChange={(e) => onChange({ ...value, value: e.target.value === "" ? "" : Math.round(Number(e.target.value)) })} />
          <span className="muted small">{t("days", { context: "unit" })}</span>
        </span>
      ) : def.kind === "money" ? (
        <span className="input-group" style={{ flex: "0 1 160px" }}><span className="addon">{currencySymbol()}</span><DecimalInput className="input" inputMode="decimal" style={{ paddingLeft: 22 }} value={String(value.value ?? "")} aria-label={t("Amount")} onChange={(e) => onChange({ ...value, value: e.target.value.replace(/[^0-9.]/g, "") })} /></span>
      ) : (
        <input className="input" value={String(value.value ?? "")} aria-label={t("Value")} maxLength={200} onChange={(e) => onChange({ ...value, value: e.target.value })} placeholder={def.field === "line_items" ? t("e.g. sealcoat") : ""} />
      )}
      <Button size="sm" variant="ghost" icon="x" aria-label={t("Remove condition")} onClick={onRemove} />
    </div>
  );
}

/**
 * Who a notice can go to: the team's levels, and the people on the visit (or the job's next visits).
 * About a sub's offer or autopay, only the office: never the crew, who don't see subs' prices or clients' cards.
 */
function whoToTell(verb: string, subject: SubjectKind): Array<[string, string]> {
  const only = triggerDef(verb)?.notifyRoles;
  if (only) return ROLE_OPTIONS.filter(([role]) => only.includes(role));
  return [...ROLE_OPTIONS, ...(subject === "visit" || subject === "job" ? [["assigned", subject === "job" ? t("People on its next visits") : t("People on the visit")] as [string, string]] : [])];
}

/** Clickable {{variables}} that insert at the cursor of the field they belong to. A task (on the schedule) gets no office-only ones. */
function Tokens({ verb, forTask = false, target, onInsert }: { verb: string; forTask?: boolean; target: React.RefObject<HTMLInputElement | HTMLTextAreaElement>; onInsert: (text: string) => void }) {
  return <TokenButtons tokens={variablesForTrigger(verb, forTask)} target={target} onInsert={onInsert} />;
}

function ActionEditor({ index, count, subject, verb, campaign = false, lang, onLang: setLang, value, onChange, onRemove, onMove }: { index: number; count: number; subject: SubjectKind; verb: string; lang: MessageLanguage; onLang: (lang: MessageLanguage) => void; /** The rule is an automated campaign's, whose email goes as one (tracked, with an unsubscribe link). */ campaign?: boolean; value: Action; onChange: (a: Action) => void; onRemove: () => void; onMove: (dir: -1 | 1) => void }) {
  const tags = useClientTags();
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  // Variables go into whichever field (title/subject or message) was used last.
  const [target, setTarget] = useState<"title" | "body">("body");
  const tokenTarget = target === "title" ? titleRef : bodyRef;
  const spanish = languageChoice() && lang === "es" && (value.type === "send_email" || value.type === "send_sms");
  const hasSpanish = (value.type === "send_email" && Boolean(value.es?.subject?.trim() || value.es?.body?.trim())) || (value.type === "send_sms" && Boolean(value.es?.body?.trim()));
  // The Spanish version, dropped when both its fields are empty so a rule without one saves as it always has.
  const setSpanish = (a: Action, es: { subject?: string; body?: string }): Action => {
    if (a.type === "send_email") {
      const next = { subject: es.subject ?? a.es?.subject ?? "", body: es.body ?? a.es?.body ?? "" };
      const { es: _dropped, ...rest } = a;
      return next.subject || next.body ? { ...rest, es: next } : rest;
    }
    if (a.type === "send_sms") {
      const body = es.body ?? a.es?.body ?? "";
      const { es: _dropped, ...rest } = a;
      return body ? { ...rest, es: { body } } : rest;
    }
    return a;
  };
  const insertToken = (text: string) => {
    if (spanish) onChange(setSpanish(value, target === "title" ? { subject: text } : { body: text }));
    else if (target === "title" && "title" in value) onChange({ ...value, title: text } as Action);
    else if (target === "title" && "subject" in value) onChange({ ...value, subject: text } as Action);
    else if ("body" in value) onChange({ ...value, body: text } as Action);
  };
  const def = actionsFor(subject).find((a) => a.type === value.type);
  const session = useSession();
  return (
    <div className="rule-action">
      <div className="rule-action-head">
        <Icon name={ACTION_ICON[value.type]} size={15} />
        <span className="grow">{def?.label ? t(def.label) : value.type}</span>
        <Button size="sm" variant="ghost" icon="chevronUp" aria-label={t("Move up")} disabled={index === 0} onClick={() => onMove(-1)} />
        <Button size="sm" variant="ghost" icon="chevronDown" aria-label={t("Move down")} disabled={index === count - 1} onClick={() => onMove(1)} />
        <Button size="sm" variant="ghost" icon="trash" aria-label={t("Remove action")} disabled={count === 1} onClick={onRemove} />
      </div>

      {value.type === "notify" && (
        <>
          <div className="field">
            <span>{t("Who")}</span>
            <div className={styles.chips} role="group" aria-label={t("Who")}>
              {whoToTell(verb, subject).map(([role, label]) => {
                const on = value.roles?.includes(role) ?? false;
                return <button key={role} type="button" className="tab" aria-pressed={on} onClick={() => onChange({ ...value, roles: on ? (value.roles ?? []).filter((r) => r !== role) : [...(value.roles ?? []), role] })}>{t(label)}</button>;
              })}
            </div>
          </div>
          <Field label={t("Title")}><input ref={titleRef} className="input" value={value.title} maxLength={200} onFocus={() => setTarget("title")} onChange={(e) => onChange({ ...value, title: e.target.value })} placeholder={t("Quote #{{number}} approved")} /></Field>
          <Field label={t("Details")} optional><textarea ref={bodyRef} className="textarea" style={{ minHeight: 60 }} value={value.body ?? ""} maxLength={1000} onFocus={() => setTarget("body")} onChange={(e) => onChange({ ...value, body: e.target.value })} /></Field>
          <Tokens verb={verb} target={tokenTarget} onInsert={insertToken} />
        </>
      )}

      {value.type === "send_email" && (
        <>
          <LanguageTabs value={lang} onChange={setLang} />
          {spanish && <SpanishNote />}
          {spanish && value.type === "send_email" && <TranslateButton english={{ subject: value.subject, text: value.body }} spanish={{ subject: value.es?.subject, text: value.es?.body ?? "" }} onFill={(es) => onChange(setSpanish(value, { subject: es.subject ?? "", body: es.text }))} />}
          {!spanish && <SpanishEditNote show={hasSpanish} />}
          <Field label={t("Subject")}><input ref={titleRef} className="input" value={spanish ? value.es?.subject ?? "" : value.subject} maxLength={200} onFocus={() => setTarget("title")} onChange={(e) => onChange(spanish ? setSpanish(value, { subject: e.target.value }) : { ...value, subject: e.target.value })} /></Field>
          <Field label={t("Message")}><textarea ref={bodyRef} className="textarea" style={{ minHeight: 140 }} value={spanish ? value.es?.body ?? "" : value.body} maxLength={8000} onFocus={() => setTarget("body")} onChange={(e) => onChange(spanish ? setSpanish(value, { body: e.target.value }) : { ...value, body: e.target.value })} /></Field>
          <Tokens verb={verb} target={tokenTarget} onInsert={insertToken} />
          {/* A rule's own email has no unsubscribe link, so promotions belong in Campaigns. */}
          {!campaign && <p className={styles.note}>{t(RULE_EMAIL_HINT)}</p>}
        </>
      )}

      {value.type === "send_sms" && (
        <>
          <LanguageTabs value={lang} onChange={setLang} />
          {spanish && <SpanishNote />}
          {spanish && value.type === "send_sms" && <TranslateButton english={{ text: value.body }} spanish={{ text: value.es?.body ?? "" }} onFill={(es) => onChange(setSpanish(value, { body: es.text }))} />}
          {!spanish && <SpanishEditNote show={hasSpanish} />}
          {(() => {
            const text = spanish ? value.es?.body ?? "" : value.body;
            return (
              <Field label={t("Message")} hint={`${t("{count}/640 characters", { count: text.length })}${text.length > 160 ? t(" · sent as {count} texts", { count: Math.ceil(text.length / 153) }) : ""}`}>
                <textarea ref={bodyRef} className="textarea" style={{ minHeight: 80 }} value={text} maxLength={640} onChange={(e) => onChange(spanish ? setSpanish(value, { body: e.target.value }) : { ...value, body: e.target.value })} />
              </Field>
            );
          })()}
          <Tokens verb={verb} target={bodyRef} onInsert={(text) => onChange(spanish ? setSpanish(value, { body: text }) : { ...value, body: text })} />
          <p className={styles.note}>{t(RULE_TEXT_CONSENT_HINT)}{textQuietHint(verb) ? ` ${textQuietHint(verb)}` : ""}</p>
        </>
      )}

      {(value.type === "add_tag" || value.type === "remove_tag") && (
        <Field label={t("Tag")}>
          <input className="input" list={`tags-${index}`} value={value.tag} maxLength={40} onChange={(e) => onChange({ ...value, tag: e.target.value })} placeholder={t("Repeat client")} />
          <datalist id={`tags-${index}`}>{tags.data?.map((t) => <option key={t} value={t} />)}</datalist>
        </Field>
      )}

      {value.type === "add_note" && (
        <>
          <Field label={t("Note")}><textarea ref={bodyRef} className="textarea" style={{ minHeight: 60 }} value={value.body} maxLength={2000} onChange={(e) => onChange({ ...value, body: e.target.value })} /></Field>
          <Tokens verb={verb} target={bodyRef} onInsert={(text) => onChange({ ...value, body: text })} />
        </>
      )}

      {value.type === "create_task" && (
        <div className="form-grid">
          <Field label={t("Task")}><input ref={titleRef} className="input" value={value.title} maxLength={200} onFocus={() => setTarget("title")} onChange={(e) => onChange({ ...value, title: e.target.value })} placeholder={t("Call {{client.name}} about quote #{{number}}")} /></Field>
          <Field label={t("Due")}>
            <Select className="select" value={value.days_from_now} onChange={(e) => onChange({ ...value, days_from_now: Number(e.target.value) })}>
              {[0, 1, 2, 3, 5, 7, 14, 30].map((d) => <option key={d} value={d}>{d === 0 ? t("Same day") : d === 1 ? t("Next day") : t("In {count} days", { count: d })}</option>)}
            </Select>
          </Field>
          <div style={{ gridColumn: "1 / -1" }}><Tokens verb={verb} forTask target={titleRef} onInsert={(text) => onChange({ ...value, title: text })} /></div>
        </div>
      )}

      {value.type === "request_review" && (
        <>
          {!marketingOn(session.company.settings) && (
            <div className="callout callout-info"><Icon name="info" size={16} /><div className="grow">{t("Marketing is off, so this action is skipped.")}</div></div>
          )}
          <Field label={t("Send by")}>
            <Select className="select" value={value.channel} onChange={(e) => onChange({ ...value, channel: e.target.value as "email" | "sms" | "both" })}>
              <option value="email">{t("Email")}</option>
              <option value="sms">{t("Text message")}</option>
              <option value="both">{t("Text and email")}</option>
            </Select>
          </Field>
          <p className={styles.note}><T text="Uses your <link>review settings</link>, and asks each client at most once every 6 months." link={(s) => <Link to="/marketing?tab=reviews">{s}</Link>} /></p>
        </>
      )}

      {value.type === "request_referral" && (
        <>
          {!marketingOn(session.company.settings) && (
            <div className="callout callout-info"><Icon name="info" size={16} /><div className="grow">{t("Marketing is off, so this action is skipped.")}</div></div>
          )}
          <p className={styles.note}>
            <T text="Emails each client their referral link, at most once every 6 months. The message is in your <link>referral settings</link>." link={(s) => <Link to="/marketing?tab=referrals">{s}</Link>} />
          </p>
        </>
      )}

      {value.type === "invite_autopay" && (
        <>
          <Field label={t("Send by")}>
            <Select className="select" value={value.channel} onChange={(e) => onChange({ ...value, channel: e.target.value as "email" | "sms" })}>
              <option value="email">{t("Email")}</option>
              <option value="sms">{t("Text message")}</option>
            </Select>
          </Field>
          <p className={styles.note}><T text="Skipped for clients already on autopay or invited in the last week. Uses your <link>autopay settings</link>." link={(s) => <Link to="/settings?tab=payments">{s}</Link>} /></p>
        </>
      )}

      {value.type === "ask_tavo" && <AskTavoFields value={value} subject={subject} onChange={onChange} />}

      {value.type === "update_status" && (
        <Field label={t("Change it to")}>
          <Select className="select" value={value.status} onChange={(e) => onChange({ ...value, status: e.target.value })}>
            {(STATUS_ACTION_CHOICES[subject] ?? []).map((s) => <option key={s.value} value={s.value}>{t(s.label)}</option>)}
          </Select>
        </Field>
      )}
    </div>
  );
}
