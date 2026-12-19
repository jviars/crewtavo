/**
 * Marketing → Campaigns' automated campaigns, Jobber's way: Re-engage past clients, Win back lost
 * quotes and Close pending quotes. Each is a row: its switch (saved at once), when it goes, emails
 * waiting, what it brought in, who gets it (folded away), and Edit email (the days, the subject and
 * message, a preview and a test, saved without touching the switch).
 *
 * Each is an automation rule underneath (PUT /api/campaigns/automated/:key edits it), so it still
 * shows in Automations. A rule someone changed there into something the card can't show keeps its
 * shape, with a link to it, and only the switch turns it on and off. Office staff without the
 * Automations area see each one's state (automated_campaign_states) and results, not its switch.
 */
import { variablesForTrigger } from "@crewtavo/core/automations";
import { useSenderAddress } from "./SenderAddress";
import {
  AUTOMATED_KEYS,
  backlogWords,
  hasTrackableLink,
  inactiveDays,
  linkButton,
  qualifyWords,
  REENGAGE_DAILY_CAP,
  type AutomatedKey,
  type AutomatedState,
  type CampaignResults,
} from "@crewtavo/core/campaigns";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button, cx, useJustDone } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { Section } from "@/components/ui/Section";
import { SectionSkeleton, Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { api, supabase, unwrap } from "@/lib/api";
import { can, hasRole, useSession } from "@/lib/session";
import { ConnectEmailHint } from "../settings/ConnectEmailHint";
import { automatedBody, automatedRules, campaignTokens, dayChoices, daysError, daysWords, lowerWords, sampleVars, timingLine, turnOffWords, waitingLine, type AutomatedCard, type AutomatedRuleRow } from "./automatedForm";
import { CampaignSteps, resultsSummary } from "./CampaignResults";
import { companyAddressLine, EmailPreview, MessageField, SubjectField, TestEmailDialog } from "./EmailEditor";
import styles from "./Marketing.module.css";
import { Select } from "@/components/ui/Select";
import { msg, t, T } from "@/lib/i18n";

const TEMPLATE_KEYS = ["reengage_past_clients", "win_back_lost_quotes", "quote_followup"];

/** Who each one leaves out, and how it paces itself: folded away under "Who gets it". */
const NOTES: Record<AutomatedKey, string> = {
  reengage:
    msg("Not sent to clients you're working with (recurring work, a job or visit still to do, an open request, or a quote approved or waiting on them), or anyone sent a quote in the last 6 months, which Win back looks after. Nor to anyone emailed this in the last 6 months, or whose last visit was over 3 years ago. Up to 100 a day, those who passed it most recently first."),
  win_back: msg("Not if the quote isn't lost anymore, or they've since approved another quote, had a job, sent a request or been sent a newer quote. Once for each quote."),
  close_quotes:
    msg("It follows up a quote they asked for, so it keeps going while Marketing is uninstalled. It has an unsubscribe link like every campaign email, and isn't sent to clients who unsubscribed from marketing."),
};
/** Beside the days in Edit email. */
const DAYS_HINTS: Record<AutomatedKey, string> = {
  reengage: msg("A year by default, so it reaches them at the same time of year as their last visit, when that work comes round again."),
  win_back: msg("Quotes already waiting move to the new wait."),
  close_quotes: msg("Quotes already waiting move to the new wait."),
};
/** What turning it on covers: the quotes from then on, not the ones before. */
const FROM_NOW: Partial<Record<AutomatedKey, string>> = {
  win_back: msg("Turning it on starts with quotes marked lost from now on."),
  close_quotes: msg("Turning it on starts with quotes sent from now on."),
};

const noLinkNote = () => <p className={styles.autoNote} data-tone="warning">{t("Add a link so clicks and bookings can be counted.")}</p>;

/** Each automated campaign as its rule has it, with emails waiting, for every card (MarketingPage's off screen too). */
export function useAutomatedStates(enabled = true) {
  const session = useSession();
  return useQuery({
    queryKey: ["automated-states", session.company.id],
    enabled,
    queryFn: async () => unwrap(await supabase().rpc("automated_campaign_states", { p_company: session.company.id })) as unknown as AutomatedState[],
  });
}

export function AutomatedCampaigns({ results }: { results: UseQueryResult<CampaignResults[]> }) {
  const session = useSession();
  // Rules a person can't see (no Automations area) don't come back, so the rows wait on knowing.
  const allowed = can(session, "automations");
  const rules = useQuery({
    queryKey: ["automation-rules", session.company.id, "campaigns"],
    enabled: allowed,
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("automation_rules")
          .select("id, name, description, enabled, template_key, trigger, delay_minutes, conditions, actions")
          .eq("company_id", session.company.id)
          .in("template_key", TEMPLATE_KEYS),
      ) as unknown as AutomatedRuleRow[],
  });
  const states = useAutomatedStates();
  const cards = rules.data ? automatedRules(rules.data) : allowed ? null : automatedRules([]);
  const loading = allowed ? rules : states;
  const stateOf = (key: AutomatedKey) => states.data?.find((x) => x.template_key === cards![key].campaign.templateKey);
  // "2 on" beside the heading (App-Marketing.dc.html), once it's known.
  const on = loading.isSuccess && cards ? AUTOMATED_KEYS.filter((key) => (allowed ? cards[key].form.enabled : stateOf(key)?.enabled)).length : null;

  return (
    <Section title={t("Automated campaigns")} count={on === null ? undefined : t.plural(on, { one: "{count} on", other: "{count} on" }, { count: on })}>
      {loading.isPending ? (
        <SectionSkeleton rows={3} />
      ) : loading.error ? (
        <ErrorState compact error={loading.error} onRetry={() => loading.refetch()} />
      ) : (
        <ul className="rel" aria-label={t("Automated campaigns")}>
          {AUTOMATED_KEYS.map((key) =>
            allowed ? (
              <CampaignCard key={key} card={cards![key]} state={stateOf(key)} results={results} />
            ) : (
              <ReadOnlyCard key={key} card={cards![key]} state={stateOf(key)} results={results} />
            ),
          )}
        </ul>
      )}
    </Section>
  );
}

/** What it brought in, and who got it: a placeholder while the numbers load, and a retry if they don't. */
function ResultsLine({ templateKey, results }: { templateKey: string; results: UseQueryResult<CampaignResults[]> }) {
  if (results.isPending) return <Skeleton width="60%" height={12} />;
  if (results.error) {
    return (
      <p className={styles.autoNote}>
        <T text="Couldn't load its results. <retry>Try again</retry>" retry={<button type="button" className="link-btn" disabled={results.isFetching} onClick={() => void results.refetch()} />} />
      </p>
    );
  }
  const mine = results.data?.find((r) => r.kind === "automated" && r.template_key === templateKey);
  // Once it's sent something, its steps as tiles, with who got it under them.
  if (mine?.sent) {
    return (
      <>
        <CampaignSteps r={mine} />
        <p className={styles.autoNote}><Link to={`/marketing/campaigns/${mine.campaign_id}`}>{t("See who got it")}</Link></p>
      </>
    );
  }
  return <p className={styles.autoNote}>{resultsSummary(mine)}</p>;
}

/** Who it leaves out, folded away so the row leads with when it goes and what it brought in. */
const WhoGetsIt = ({ campaignKey }: { campaignKey: AutomatedKey }) => (
  <details className={styles.who}>
    <summary>{t("Who gets it")}</summary>
    <p>{t(NOTES[campaignKey])}</p>
  </details>
);

/** For someone without the Automations area: whether it's on, when it goes and what it brought in, not its switch. */
function ReadOnlyCard({ card, state, results }: { card: AutomatedCard; state: AutomatedState | undefined; results: UseQueryResult<CampaignResults[]> }) {
  const on = state?.enabled ?? false;
  return (
    <li className={cx(styles.auto, styles.autoRead)}>
      <div className={styles.autoBody}>
        <span className={styles.autoName}>{t(card.campaign.name)}</span>
        <p className={styles.autoLine}>{state?.days != null ? timingLine(card.key, state.days) : state ? t("Its timing was changed in Automations.") : t("It isn't set up.")}</p>
        {Boolean(state?.waiting) && <p className={styles.autoNote}>{waitingLine(state!.waiting)}</p>}
        <ResultsLine templateKey={card.campaign.templateKey} results={results} />
        <WhoGetsIt campaignKey={card.key} />
        <p className={styles.autoNote}>{t("Owners and admins with the Automations area choose these.")}</p>
      </div>
      <div className={styles.autoEnd}>
        <StatusPill label={on ? t("On") : t("Off")} tone={on ? "good" : "muted"} />
      </div>
    </li>
  );
}

/**
 * One automated campaign as a row (App-Marketing.dc.html): its switch (saved at once), its name, when
 * it goes, what's waiting and what it brought in, who it leaves out folded away, and Edit email on the
 * right with a menu for the rest. On a phone the switch moves to the right (Mobile-Apps.dc.html).
 */
function CampaignCard({ card, state, results }: { card: AutomatedCard; state: AutomatedState | undefined; results: UseQueryResult<CampaignResults[]> }) {
  const session = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { key, campaign, rule, custom, missing, form } = card;
  const canSave = hasRole(session, "admin") && can(session, "automations");
  const emailReady = session.config.features.email;
  const [editing, setEditing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  // A rule changed in Automations waits as long as its own days condition says.
  const days = custom && rule ? inactiveDays(rule.conditions) : form.days;
  const backlog = useQuery({
    queryKey: ["inactive-count", session.company.id, days],
    enabled: key === "reengage",
    meta: { silent: true },
    queryFn: async () => unwrap(await supabase().rpc("inactive_client_count", { p_company: session.company.id, p_days: days })) as number,
  });
  const save = useMutation({
    meta: { inline: true, success: (r: { enabled: boolean }) => (r.enabled ? t("{name} turned on", { name: t(campaign.name) }) : t("{name} turned off", { name: t(campaign.name) })) },
    mutationFn: (body: { enabled: boolean; backlog?: "send" | "skip" }) => api.put<{ kept: Array<{ id: string; name: string }> }>(`/campaigns/automated/${key}`, body).then((r) => ({ ...r, enabled: body.enabled })),
    onSettled: () => {
      for (const k of ["automation-rules", "automated-states", "campaign-results", "inactive-count"]) queryClient.invalidateQueries({ queryKey: [k, session.company.id] });
    },
  });
  const on = save.isPending ? save.variables.enabled : form.enabled;
  const waiting = backlog.data ?? 0;
  // Re-engage turns on only once it knows how many past clients already qualify now, so it can ask
  // first. Without a choice the server counts again and refuses if any do (the count is shown then).
  const counting = key === "reengage" && !on && (!backlog.isSuccess || backlog.isFetching);
  const queued = state?.waiting ?? 0;
  const sent = results.data?.find((r) => r.kind === "automated" && r.template_key === campaign.templateKey);

  const toggle = async (next: boolean) => {
    // A long list of past clients: email them too, or only those who reach it from now on.
    if (next && key === "reengage" && waiting > 0) return setChoosing(true);
    // Turning off calls off the emails still waiting, and turning it on again doesn't bring them back.
    // Counted fresh, as the row counts them: only those that would still send (the quote still
    // awaiting a response, or still lost), not runs whose quote was approved or lost since.
    if (!next && key !== "reengage" && rule) {
      const { data, error } = await supabase().rpc("automated_campaign_states", { p_company: session.company.id });
      const count = error ? null : ((data as unknown as AutomatedState[] | null)?.find((x) => x.template_key === campaign.templateKey)?.waiting ?? 0);
      if ((count === null || count > 0) && !(await confirm({ title: t("Turn off {name}?", { name: t(campaign.name) }), body: turnOffWords(key, count), confirmLabel: t("Turn off"), cancelLabel: t("Leave it on"), danger: true }))) return;
    }
    save.mutate({ enabled: next });
  };

  return (
    <li className={styles.auto}>
      <span className={styles.autoSwitch}>
        <input type="checkbox" className="switch" aria-label={t(campaign.name)} checked={on} disabled={!canSave || save.isPending || counting || (!on && !emailReady)} onChange={(e) => void toggle(e.target.checked)} />
      </span>
      <div className={styles.autoBody}>
        <span className={styles.autoName}>{t(campaign.name)}</span>
        {custom ? (
          <p className={styles.autoLine}><T text="You changed “{name}” in Automations, so only its switch turns it on and off here. <link>Open the rule</link>" name={rule!.name} link={(inner) => <Link to={`/automations/${rule!.id}`}>{inner}</Link>} /></p>
        ) : (
          <p className={styles.autoLine}>{timingLine(key, form.days)}</p>
        )}
        {canSave && !on && !emailReady && <p className={styles.autoNote}>{t("Email isn't connected yet.")}<ConnectEmailHint /></p>}
        {key === "reengage" && !on && backlog.error && (
          <p className={styles.autoNote} data-tone="warning">
            <T text="Couldn't count the past clients who already qualify, so it can't be turned on yet. <retry>Try again</retry>" retry={<button type="button" className="link-btn" disabled={backlog.isFetching} onClick={() => void backlog.refetch()} />} />
          </p>
        )}
        {key === "reengage" && on && waiting > 0 && <BacklogLine count={waiting} />}
        {key === "reengage" && !on && canSave && waiting > 0 && (
          <p className={styles.autoReach}><Icon name="users" size={15} />{t("{qualify}. Turning it on asks whether to email them too.", { qualify: qualifyWords(waiting) })}</p>
        )}
        {queued > 0 && <p className={styles.autoNote}>{waitingLine(queued)}</p>}
        {!on && FROM_NOW[key] && <p className={styles.autoNote}>{t(FROM_NOW[key])}</p>}
        {!custom && !hasTrackableLink(form.body) && noLinkNote()}
        <ResultsLine templateKey={campaign.templateKey} results={results} />
        <WhoGetsIt campaignKey={key} />
        {canSave && missing && <p className={styles.autoNote}>{t("Turning it on puts the rule back in Automations.")}</p>}
        {!canSave && <p className={styles.autoNote}>{t("Only owners and admins can change these.")}</p>}
        <FormError error={save.error} />
      </div>
      <div className={styles.autoEnd}>
        {canSave && !custom && (
          <Button size="sm" icon="edit" onClick={() => setEditing(true)}>{t("Edit email")}</Button>
        )}
        {(rule || sent?.sent) && (
          <Menu
            triggerClassName="btn btn-sm btn-ghost btn-icon"
            label={t("More for {name}", { name: t(campaign.name) })}
            title={t(campaign.name)}
            items={[
              { label: t("See who got it"), icon: "users", hidden: !sent?.sent, onSelect: () => navigate(`/marketing/campaigns/${sent!.campaign_id}`) },
              { label: t("See it in Automations"), icon: "bolt", hidden: !rule, onSelect: () => navigate(`/automations/${rule!.id}`) },
            ]}
          />
        )}
      </div>
      {editing && <EditEmailDialog card={card} backlog={waiting} onClose={() => setEditing(false)} />}
      {choosing && (
        <BacklogDialog
          count={waiting}
          onClose={() => setChoosing(false)}
          onChoose={(choice) => {
            setChoosing(false);
            save.mutate({ enabled: true, backlog: choice });
          }}
        />
      )}
    </li>
  );
}

const BacklogLine = ({ count }: { count: number }) => (
  <p className={styles.autoNote}>{t("{qualify}: they get it {backlog}.", { qualify: qualifyWords(count), backlog: backlogWords(count) })}</p>
);

/** Turning Re-engage on with past clients who already qualify: email them too, 100 a day, or only those who reach it from now on. */
function BacklogDialog({ count, onChoose, onClose }: { count: number; onChoose: (choice: "send" | "skip") => void; onClose: () => void }) {
  const paced = count > REENGAGE_DAILY_CAP;
  return (
    <Dialog open onClose={onClose} title={t("Turn on Re-engage past clients?")} size="sm">
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>
          {paced
            ? t("{qualify}. They'd get it {backlog}, those who passed it most recently first.", { qualify: qualifyWords(count), backlog: backlogWords(count) })
            : t("{qualify}. They'd get it {backlog}.", { qualify: qualifyWords(count), backlog: backlogWords(count) })}
        </p>
        <p className="muted small" style={{ margin: 0 }}>{t("Only new ones for now? Turning it off and on again later asks again, so these can still be emailed.")}</p>
        <div className="stack-sm">
          <Button variant="primary" onClick={() => onChoose("send")}>{paced ? t("Email them too, {cap} a day", { cap: REENGAGE_DAILY_CAP }) : t("Email them too")}</Button>
          <Button onClick={() => onChoose("skip")}>{t("Only clients who reach it from now on")}</Button>
          <Button variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
        </div>
      </div>
    </Dialog>
  );
}

/** The days, the subject and the message, with a preview and a test. Saving never changes the switch. */
function EditEmailDialog({ card, backlog, onClose }: { card: AutomatedCard; backlog: number; onClose: () => void }) {
  const session = useSession();
  const hasAddress = useSenderAddress();
  const queryClient = useQueryClient();
  const { key, campaign, form } = card;
  const [draft, setDraft] = useState({ days: form.days, subject: form.subject, body: form.body });
  const [testing, setTesting] = useState(false);
  const [testedTo, setTestedTo] = useState<string | null>(null);
  const [counted, setCounted] = useState<unknown>(null);
  const set = (patch: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...patch }));
  const emailReady = session.config.features.email;
  const tokens = campaignTokens(key, variablesForTrigger(campaign.trigger));
  const vars = sampleVars(key, { name: session.profile.full_name, email: session.profile.email, company: session.company.name, phone: session.company.phone }, draft.days, window.location.origin);
  const problem = daysError(key, draft.days) ?? (!draft.subject.trim() ? t("Add a subject line.") : draft.body.trim().length < 10 ? t("Write the email.") : null);
  const save = useMutation({
    meta: { inline: true },
    mutationFn: () => api.put(`/campaigns/automated/${key}`, automatedBody(draft)),
    onSuccess: () => {
      for (const k of ["automation-rules", "automated-states", "inactive-count"]) queryClient.invalidateQueries({ queryKey: [k, session.company.id] });
    },
  });
  const saved = useJustDone(save);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (problem) return;
    setCounted(null);
    // A shorter wait while it's on brings in clients who already passed it: say how many first.
    if (key === "reengage" && form.enabled && draft.days < form.days) {
      let more: number;
      try {
        more = unwrap(await supabase().rpc("inactive_client_count", { p_company: session.company.id, p_days: draft.days })) as number;
      } catch (error) {
        return setCounted(error);
      }
      if (more > backlog && !(await confirm({ title: t("Lower it to {days}?", { days: daysWords(key, draft.days) }), body: lowerWords(draft.days, more - backlog, more), confirmLabel: t("Lower it") }))) return;
    }
    save.mutate();
  };

  return (
    <Dialog open onClose={onClose} title={t(campaign.name)} size="lg">
      <form className="stack" onSubmit={submit}>
        <Field label={key === "reengage" ? t("No visit in") : key === "win_back" ? t("After a quote is marked lost") : t("After a quote is sent")} hint={t(DAYS_HINTS[key])} error={daysError(key, draft.days)}>
          <Select className="select" style={{ maxWidth: 220 }} value={draft.days} onChange={(e) => set({ days: Number(e.target.value) })}>
            {dayChoices(key, draft.days).map((c) => <option key={c.days} value={c.days}>{c.label}</option>)}
          </Select>
        </Field>
        <SubjectField value={draft.subject} onChange={(subject) => set({ subject })} />
        <MessageField
          value={draft.body}
          onChange={(body) => set({ body })}
          tokens={tokens}
          hint={
            campaign.marketing
              ? hasAddress
                ? t("Your address and an unsubscribe link are added at the bottom. The Client Hub link is theirs, where they can ask for work.")
                : t("An unsubscribe link is added at the bottom. Your address goes there too, once it's filled in: until then this isn't sent. The Client Hub link is theirs, where they can ask for work.")
              : hasAddress
                ? t("Your address and an unsubscribe link are added at the bottom.")
                : t("An unsubscribe link is added at the bottom, and your address once it's filled in (Settings → Company).")
          }
        />
        {!hasTrackableLink(draft.body) && noLinkNote()}
        <EmailPreview companyName={session.company.name} address={companyAddressLine(session.company.address)} subject={draft.subject} body={draft.body} vars={vars} unsubscribe linkLabel={linkButton(key)} />
        <FormError error={save.error ?? counted} />
        {!emailReady && <p className="muted small" style={{ margin: 0 }}>{t("Email isn't connected yet, so a test can't be sent.")}<ConnectEmailHint then="to send one" /></p>}
        {testedTo && <p className="small" role="status" style={{ margin: 0 }}><Icon name="check" size={14} /> {t("Test sent to {email}.", { email: testedTo })}</p>}
        <div className="form-actions">
          <Button icon="mail" onClick={() => setTesting(true)} disabled={Boolean(problem) || !emailReady}>{t("Send a test")}</Button>
          <Button onClick={onClose}>{t("Close")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending} done={saved} disabled={Boolean(problem)}>{t("Save")}</Button>
        </div>
      </form>
      {testing && (
        <TestEmailDialog
          path={`/campaigns/automated/${key}/test`}
          body={{ subject: draft.subject, body: draft.body, days: draft.days }}
          defaultTo={session.profile.email ?? ""}
          onClose={() => setTesting(false)}
          onSent={setTestedTo}
        />
      )}
    </Dialog>
  );
}
