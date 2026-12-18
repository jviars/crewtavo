/**
 * Marketing → Referrals, Jobber's way: what referrals brought in and the credits they earned; when
 * clients are asked for referrals automatically (the referral_after_job starter rule's switch, PUT
 * /api/referrals/asks); the credit for each friend who becomes a client, the line shown to friends
 * and the referral email; asking a client now; the top referrers; and every referral with its credit.
 *
 * A credit is earned when the friend pays their first invoice, and goes on the referrer's next
 * invoice by itself (supabase/migrations/20261031000100_referral_credits.sql). From a referral's
 * menu the office can put it on an invoice they choose, keep it off invoices, mark it given outside
 * Crewtavo, or say no credit (and overrule a "they referred themselves" or "already a client").
 */
import {
  creditLine,
  creditMoney,
  isReferralRule,
  referralAskRefusal,
  REFERRAL_EMAIL_NOT_CONNECTED,
  REFERRAL_GAP_DAYS,
  referralPill,
  referralRewards,
  referralSettings,
  referralRuleTiming,
  referralsReady,
  REFERRAL_LINK_BUTTON,
  REFERRALS_NOT_SET_UP,
  type CreditPart,
} from "@crewtavo/core/marketing";
import { keepPreviousData, useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button, useJustDone } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { DetailColumns } from "@/components/ui/DetailPage";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { ListFoot } from "@/components/ui/InboxList";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { RelatedList, RelatedRow, Section } from "@/components/ui/Section";
import { SectionSkeleton, StatsSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { statusText } from "@/components/ui/StatusPill";
import { api, supabase, unwrap } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { currencySymbol, formatDate, formatMoneyCents, timeAgo } from "@/lib/format";
import { can, hasRole, useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { undoable } from "@/lib/undo";
import { ClientPicker, type PickedClient } from "../clients/ClientForm";
import { BOOKS, creditRoom, takesCredit } from "../invoices/creditRules";
import { ConnectEmailHint } from "../settings/ConnectEmailHint";
import styles from "./Marketing.module.css";
import tabs from "./Tabs.module.css";
import { SplitBar } from "./Bars";
import { useStacked } from "./useStacked";
import { companyAddressLine, EmailPreview, MessageField, type Token } from "./EmailEditor";
import { messageError, referralForm, referralPatch, rewardChanged, rewardError, type ReferralForm } from "./referralForm";
import { useSettingsSaver } from "./useSettingsSaver";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { msg, T, t } from "@/lib/i18n";

interface Stats {
  leads: number;
  won: number;
  revenue: number | null;
  credits: { pending: number; pending_count: number; pending_percent: number; earned: number; applied: number; given: number };
  top_referrers: Array<{ client_id: string; name: string; referrals: number; won: number; revenue: number | null }>;
}

/** What a referral email can say, as the server fills it in (services/referrals.ts). */
const REFERRAL_TOKENS: Token[] = [
  { token: "client.first_name", label: msg("First name") },
  { token: "client.name", label: msg("Full name") },
  { token: "company.name", label: msg("Your company") },
  { token: "company.phone", label: msg("Your phone") },
  { token: "link", label: msg("Their referral link") },
  { token: "rewards", label: msg("What they get") },
];

/** "Maria" from "Maria Lopez". */
const firstWord = (name: string) => name.trim().split(/\s+/)[0] ?? "";

/** Every place on the tab that changes when a referral or its credit does. */
function useRefresh() {
  const session = useSession();
  const queryClient = useQueryClient();
  return () => {
    for (const key of ["referrals", "referral-stats", "marketing-summary", "referral-asks"]) queryClient.invalidateQueries({ queryKey: [key, session.company.id] });
  };
}

export function Referrals() {
  const session = useSession();
  const stacked = useStacked();
  const stats = useQuery({
    queryKey: ["referral-stats", session.company.id],
    queryFn: async () => unwrap(await supabase().rpc("referral_stats", { p_company: session.company.id })) as unknown as Stats,
  });

  // What referrals brought in and every referral in the wide column; the offer, asking and who sends
  // the most in the narrow one. On a phone the offer and Ask for referrals come first (asking happens
  // every day), then the money and the list, then the rest.
  const later = (
    <>
      <AskAutomatically />
      <RecentAsks />
      <TopReferrers stats={stats} />
    </>
  );
  return (
    <DetailColumns
      grouped
      sideFirst
      side={
        <>
          <OfferCard />
          <AskNow />
          {!stacked && later}
        </>
      }
    >
      <Numbers stats={stats} />
      <ReferralList />
      {stacked && later}
    </DetailColumns>
  );
}

/** Under credits earned, as Marketing's overview has it: that figure is credit not on an invoice yet. */
export const EARNED_HINT = msg("Not on an invoice yet");

const STAGES = [
  { status: "new", label: msg("New", "referral-count"), color: "color-mix(in srgb, var(--mk-referral) 35%, transparent)" },
  { status: "quoted", label: msg("Quoted", "referral-count"), color: "color-mix(in srgb, var(--mk-referral) 65%, transparent)" },
  { status: "won", label: msg("Became clients", "referral-count"), color: "var(--mk-referral)" },
  { status: "lost", label: msg("Lost", "referral-count"), color: "var(--border-strong)" },
] as const;

function Numbers({ stats }: { stats: UseQueryResult<Stats> }) {
  const session = useSession();
  const stages = useQuery({
    queryKey: ["referrals", session.company.id, "stages"],
    // Counted by the database, one status at a time, so a list past a thousand still adds up.
    queryFn: async () => {
      const results = await Promise.all(STAGES.map((st) => supabase().from("referrals").select("id", { count: "exact", head: true }).eq("company_id", session.company.id).eq("status", st.status)));
      const counts: Record<string, number> = {};
      results.forEach((r, i) => {
        if (r.error) throw r.error;
        counts[STAGES[i]!.status] = r.count ?? 0;
      });
      return counts;
    },
  });
  if (stats.isPending) return <StatsSkeleton count={3} />;
  if (stats.error || !stats.data) return <ErrorState compact error={stats.error} onRetry={() => stats.refetch()} />;
  const { revenue, credits, leads, won, top_referrers: top } = stats.data;
  const best = top.find((x) => (x.revenue ?? 0) > 0);
  const { reward } = referralSettings(session.company.settings);
  const currency = session.company.currency;
  // A percent credit isn't a figure until the friend pays, so then it's how many are waiting.
  const waiting = t.plural(credits.pending_count, { one: "{count} friend pays", other: "{count} friends pay" }, { count: credits.pending_count.toLocaleString() });
  const anyCredit = credits.earned + credits.applied + credits.given + credits.pending > 0 || credits.pending_count > 0;
  return (
    <>
      <section className={tabs.hero} aria-label={t("What referrals brought in")}>
        {revenue !== null ? (
          <>
            <span className={tabs.figLabel}>{t("Paid by the clients your clients sent you, before tax")}</span>
            <span className={tabs.heroValue}>{formatMoneyCents(revenue)}</span>
            <p className={tabs.lead}>
              {leads
                ? t.plural(leads, { one: "came from {won} of the {count} person referred so far.", other: "came from {won} of the {count} people referred so far." }, { won: won.toLocaleString(), count: leads.toLocaleString() })
                : t("Nobody has been referred yet. Ask a client, or share their link.")}
              {best && " "}
              {best && t.plural(best.referrals, { one: "{name}'s {count} referral brought in {revenue} of it.", other: "{name}'s {count} referrals brought in {revenue} of it." }, { name: best.name, count: best.referrals.toLocaleString(), revenue: formatMoneyCents(best.revenue) })}
            </p>
          </>
        ) : (
          <>
            <span className={tabs.figLabel}>{t("People referred so far")}</span>
            <span className={tabs.heroValue}>{leads.toLocaleString()}</span>
            <p className={tabs.lead}>{t("{count} became clients.", { count: won.toLocaleString() })}</p>
          </>
        )}
        {leads > 0 && stages.data && <SplitBar label={t("Referrals by where they are")} parts={STAGES.map((st) => ({ key: st.status, label: t(st.label), value: stages.data[st.status] ?? 0, color: st.color }))} />}
      </section>
      <Section title={t("Credits you owe and gave")} action={reward.value > 0 && <span className={tabs.note}>{reward.kind === "percent" ? t("{percent}% of a first job", { percent: Number(reward.value.toFixed(2)) }) : t("{amount} a friend", { amount: creditMoney(reward.value, currency) })}</span>}>
        {anyCredit ? (
          <SplitBar
            label={t("Referral credits")}
            parts={[
              { key: "earned", label: t("Earned, not on an invoice yet"), value: credits.earned, color: "var(--mk-review)", shown: formatMoneyCents(credits.earned) },
              { key: "applied", label: t("On their invoices"), value: credits.applied, color: "var(--mk-referral)", shown: formatMoneyCents(credits.applied) },
              { key: "given", label: t("Given outside Crewtavo"), value: credits.given, color: "color-mix(in srgb, var(--mk-referral) 50%, transparent)", shown: formatMoneyCents(credits.given) },
              ...(credits.pending_count
                ? [{ key: "pending", label: t("Once {waiting}", { waiting }), value: credits.pending_percent ? 0 : credits.pending, color: "", hatched: true, shown: credits.pending_percent ? t("a share of their first job") : formatMoneyCents(credits.pending) }]
                : []),
            ]}
          />
        ) : (
          <p className={tabs.note}>{t("No credits yet. A client earns theirs when the friend they sent pays their first invoice, and it goes on their next one by itself.")}</p>
        )}
      </Section>
    </>
  );
}

interface RuleRow {
  id: string;
  name: string;
  enabled: boolean;
  trigger: string;
  delay_minutes: number;
  conditions: unknown;
  actions: unknown;
}

/** The starter rule's switch. A rule changed in Automations keeps its shape; only the switch turns it on and off here. */
function AskAutomatically() {
  const session = useSession();
  const queryClient = useQueryClient();
  const allowed = can(session, "automations");
  const rule = useQuery({
    queryKey: ["automation-rules", session.company.id, "referral"],
    enabled: allowed,
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("automation_rules")
          .select("id, name, enabled, trigger, delay_minutes, conditions, actions")
          .eq("company_id", session.company.id)
          .eq("template_key", "referral_after_job")
          .maybeSingle(),
      ) as RuleRow | null,
  });
  const ready = referralsReady(session.company.settings);
  const emailReady = session.config.features.email;
  const canSave = hasRole(session, "admin") && allowed;
  const save = useMutation({
    meta: { inline: true, success: (r: { enabled: boolean }) => (r.enabled ? t("Referral asks turned on") : t("Referral asks turned off")) },
    mutationFn: (enabled: boolean) => api.put<{ kept: Array<{ id: string; name: string }>; rule_id: string }>("/referrals/asks", { enabled }).then((r) => ({ ...r, enabled })),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["automation-rules", session.company.id] }),
  });

  if (!allowed) {
    return (
      <Section title={t("Ask automatically")}>
        <p className={styles.fine}>{t("Owners and admins with the Automations area choose when clients are asked for referrals.")}</p>
      </Section>
    );
  }
  if (rule.isPending) return <Section title={t("Ask automatically")}><SectionSkeleton rows={2} /></Section>;
  if (rule.error) return <Section title={t("Ask automatically")}><ErrorState compact error={rule.error} onRetry={() => rule.refetch()} /></Section>;
  const r = rule.data;
  const on = save.isPending ? save.variables : Boolean(r?.enabled);
  const custom = r && !isReferralRule(r);

  return (
    <Section
      title={t("Ask automatically")}
      action={
        <label className={`switch-row ${styles.switchLabel}`}>
          <input type="checkbox" className="switch" aria-label={t("Ask for referrals automatically")} checked={on} disabled={!canSave || save.isPending || (!on && (!ready || !emailReady))}
            onChange={(e) => save.mutate(e.target.checked)} />
          {on ? t("On") : t("Off")}
        </label>
      }
    >
      <div className="stack-sm">
        {!ready && (
          // Your offer, the card above, says how to set one.
          <div className="callout callout-warning"><Icon name="alert" size={16} /><div className="grow">{t("Set up the offer first. Until then there's nothing to tell them.")}</div></div>
        )}
        {!emailReady && (
          <div className="callout callout-warning">
            <Icon name="alert" size={16} />
            <div className="grow">
              {on ? t("Email isn't connected, so referral asks won't go out until it is.") : t("Email isn't connected yet, so referral asks can't go out.")}
              <ConnectEmailHint then={on ? "to send them" : "to turn them on"} />
            </div>
          </div>
        )}
        {custom && (
          <div className="callout callout-info">
            <Icon name="info" size={16} />
            <div className="grow">{t("You changed “{name}” in Automations, so only the switch above turns it on and off here.", { name: r.name })} <Link to={`/automations/${r.id}`}>{t("Open the rule")}</Link></div>
          </div>
        )}
        <p className={styles.autoLine}>
          {r ? referralRuleTiming(r) : t("Goes out a week after a job is completed.")} {t("By email, at most once every 6 months per client.")}
        </p>
        <p className={styles.fine}>
          {t("Recurring clients aren't asked automatically. Ask them with Ask for referrals.")}
          {r && <> {t("Change it in Automations:")} <Link to={`/automations/${r.id}`}>{r.name}</Link>.</>}
        </p>
        {canSave && !r && <p className={styles.fine}>{t("Turning it on puts the rule back in Automations.")}</p>}
        {!canSave && <p className={styles.fine}>{t("Only owners and admins can change this.")}</p>}
        <FormError error={save.error} />
      </div>
    </Section>
  );
}

/** The offer as a teal card: what clients get for each friend, and what friends see; its form opens in a dialog. */
function OfferCard() {
  const session = useSession();
  const settings = session.company.settings;
  const { reward, offer } = referralSettings(settings);
  const [open, setOpen] = useState(false);
  const canSave = hasRole(session, "admin");
  const ready = referralsReady(settings);
  const percent = reward.kind === "percent";
  return (
    <section className={tabs.offer} aria-label={t("Your offer")}>
      <span className={tabs.offerLabel}>{t("Your offer")}</span>
      <b>{reward.value > 0 ? (percent ? t("{percent}% credit", { percent: Number(reward.value.toFixed(2)) }) : t("{amount} credit", { amount: creditMoney(reward.value, session.company.currency) })) : offer ? t("An offer for friends") : t("No offer yet")}</b>
      <p>
        {reward.value > 0 ? (percent ? t("of each friend's first job, once they pay it.") : t("for each friend who becomes a client, once they pay.")) : ready ? t("Clients get no credit.") : t("Add a credit for clients, an offer for friends, or both. Asking waits for one.")}
        {offer && ` ${t("Friends see “{offer}”.", { offer })}`}
      </p>
      <button type="button" className={tabs.offerButton} onClick={() => setOpen(true)}>
        <Icon name="edit" size={15} />{ready ? (canSave ? t("Change the offer and email") : t("See the offer and email")) : t("Set up the offer")}
      </button>
      {open && <CreditAndOffer onClose={() => setOpen(false)} />}
    </section>
  );
}

function CreditAndOffer({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const settings = session.company.settings;
  const canSave = hasRole(session, "admin");
  const [form, setForm] = useState<ReferralForm>(() => referralForm(settings));
  const set = (patch: Partial<ReferralForm>) => setForm((f) => ({ ...f, ...patch }));
  const save = useSettingsSaver();
  const saved = useJustDone(save);
  const valueError = rewardError(form);
  const emailError = messageError(form);
  const percent = form.kind === "percent";
  const currency = session.company.currency;
  // The email as a client reads it, with what the form says now.
  const shown = { ...settings, ...referralPatch(form, settings ?? {}) };
  const vars = {
    "client.first_name": "Jordan",
    "client.name": t("Jordan Rivera"),
    "company.name": session.company.name,
    "company.phone": session.company.phone ?? "",
    link: `${window.location.origin}/r/…`,
    rewards: referralRewards(shown, currency),
  };

  return (
    <Dialog open onClose={onClose} title={t("Credit, offer and email")} size="lg">
      <form
        className="stack"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (valueError || emailError) return;
          // settings.referrals has more than this form: what's there now is kept.
          save.mutate((current) => referralPatch(form, current), { onSuccess: onClose });
        }}
      >
        <Field
          label={t("Credit for each friend who becomes a client")}
          error={valueError}
          hint={percent
            ? t("A percentage of the friend's first job, after discounts and before tax. It goes on the client's next invoice once their friend pays their first one.")
            : t("Goes on the client's next invoice once their friend pays their first one.")}
        >
          <div className="row wrap" style={{ gap: 8 }}>
            <div className="segmented" role="group" aria-label={t("Kind of credit")}>
              <button type="button" aria-pressed={!percent} disabled={!canSave} onClick={() => set({ kind: "amount" })}>{t("{symbol} amount", { symbol: currencySymbol() })}</button>
              <button type="button" aria-pressed={percent} disabled={!canSave} onClick={() => set({ kind: "percent" })}>{t("% of their first job")}</button>
            </div>
            <span className="input-group" style={{ width: 130 }}>
              {!percent && <span className="addon">{currencySymbol()}</span>}
              <DecimalInput className="input" inputMode="decimal" aria-label={percent ? t("Percent") : t("Amount")} value={form.value} disabled={!canSave}
                placeholder={percent ? "e.g. 10" : "e.g. 50"} onChange={(e) => set({ value: e.target.value.replace(/[^0-9.]/g, "") })} />
              {percent && <span className="addon addon-right">%</span>}
            </span>
          </div>
        </Field>
        {/* Examples say "e.g.", so an empty box never reads as a credit or an offer that's already set. */}
        <Field label={t("Offer shown to friends")} optional hint={t("Written to the friend. It's on their referral page, and quoted in the Client Hub and the referral email.")}>
          <input className="input" value={form.offer} maxLength={200} onChange={(e) => set({ offer: e.target.value })} disabled={!canSave} placeholder={t("e.g. 10% off your first service")} />
        </Field>
        {/* The campaign editor's field (EmailEditor), with the email as a client gets it beside it. */}
        <div className="stack-sm">
          <MessageField label={t("Referral email")} value={form.message} onChange={(message) => set({ message })} tokens={REFERRAL_TOKENS} maxLength={2000} minHeight={130} disabled={!canSave} error={emailError}
            hint={t("{{link}} is the client's own link. {{rewards}} says what they and their friend get.")} />
        </div>
        <EmailPreview companyName={session.company.name} address={companyAddressLine(session.company.address)} subject={t("Know someone who could use {company}?", { company: session.company.name })}
          body={form.message} vars={vars} unsubscribe={false} linkLabel={REFERRAL_LINK_BUTTON} />
        <FormError error={save.error} />
        <div className="form-actions" style={{ justifyContent: "flex-start", alignItems: "center" }}>
          {canSave ? (
            <>
              <Button type="submit" variant="primary" loading={save.isPending} done={saved} disabled={Boolean(valueError || emailError)}>{t("Save")}</Button>
              <Button onClick={onClose}>{t("Cancel")}</Button>
              {rewardChanged(form, settings) && <span className="muted small">{t("Friends already referred keep the credit they were offered.")}</span>}
            </>
          ) : (
            <>
              <span className="muted small">{t("Only owners and admins can change these.")}</span>
              <Button onClick={onClose}>{t("Close")}</Button>
            </>
          )}
        </div>
      </form>
    </Dialog>
  );
}

/** Asking a client by hand: right away, however lately they were asked, unless they opted out of marketing or are archived. */
function AskNow() {
  const session = useSession();
  const refresh = useRefresh();
  const queryClient = useQueryClient();
  const emailReady = session.config.features.email;
  const ready = referralsReady(session.company.settings);
  const [client, setClient] = useState<PickedClient>(null);
  const picked = useQuery({
    queryKey: ["referral-ask", client?.id],
    enabled: Boolean(client),
    queryFn: async () => {
      const [who, last] = await Promise.all([
        supabase().from("clients").select("display_name, email, status, marketing_opt_out").eq("id", client!.id).maybeSingle(),
        supabase().rpc("last_referral_ask", { p_company: session.company.id, p_client: client!.id }),
      ]);
      return { client: unwrap(who), last: unwrap(last) ?? null };
    },
  });
  const ask = useMutation({
    mutationFn: () => api.post<{ sent: boolean; detail: string }>("/referrals/request", { client_id: client!.id }),
    onSuccess: (r) => {
      toast.success(translateError(t.locale, r.detail));
      setClient(null);
    },
    // An ask that failed is listed too, saying why.
    onSettled: () => {
      refresh();
      queryClient.invalidateQueries({ queryKey: ["referral-ask"] });
    },
  });
  const link = useMutation({
    mutationFn: () => api.get<{ link: string }>(`/referrals/link/${client!.id}`),
    onSuccess: (r) => copyText(r.link, t("Referral link for {name} copied", { name: client!.display_name })),
  });

  const who = picked.data?.client;
  const refusal = who ? referralAskRefusal(who, emailReady) : null;
  const last = picked.data?.last;
  const waitsUntil = last ? new Date(Date.parse(last) + REFERRAL_GAP_DAYS * 86_400_000) : null;

  return (
    <Section title={t("Ask for referrals")} flush>
      <form className="stack-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); if (client && !refusal && ready) ask.mutate(); }}>
        <ClientPicker value={client} onChange={setClient} allowCreate={false} />
        {client && picked.data && (
          <p className={styles.fine}>
            {last
              ? waitsUntil && waitsUntil > new Date()
                ? t("Last asked {when}, so automatic asks wait until {until}.", { when: timeAgo(last), until: formatDate(waitsUntil) })
                : t("Last asked {when}.", { when: timeAgo(last) })
              : t("Not asked yet")}
          </p>
        )}
        {!ready && <p className={styles.autoNote} data-tone="warning">{REFERRALS_NOT_SET_UP}</p>}
        {refusal && <p className={styles.autoNote} data-tone="warning">{refusal}</p>}
        {!emailReady && refusal !== REFERRAL_EMAIL_NOT_CONNECTED && <p className={styles.fine}>{t("Email isn't connected yet.")}<ConnectEmailHint /></p>}
        <div className="row wrap" style={{ gap: 8 }}>
          <Button type="submit" variant="primary" icon="mail" loading={ask.isPending} disabled={!client || !ready || Boolean(refusal)}>{t("Email their link")}</Button>
          <Button icon="copy" loading={link.isPending} disabled={!client} onClick={() => link.mutate()}>{t("Copy link")}</Button>
        </div>
      </form>
    </Section>
  );
}

/** The last few asks, by hand or automatic, each with how it went. Nothing shows until there's one. */
function RecentAsks() {
  const session = useSession();
  const asks = useQuery({
    queryKey: ["referral-asks", session.company.id],
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("referral_asks")
          .select("id, automatic, status, error, sent_at, client:clients(id, display_name)")
          .eq("company_id", session.company.id)
          .order("sent_at", { ascending: false })
          .limit(5),
      ),
  });
  if (!asks.data?.length) return null;
  return (
    <Section title={t("Recent asks")}>
      <RelatedList label={t("Recent asks")}>
        {asks.data.map((a) => {
          const c = a.client as { id: string; display_name: string } | null;
          return (
            <RelatedRow
              key={a.id}
              to={c ? `/clients/${c.id}` : undefined}
              title={c?.display_name ?? t("Client")}
              sub={[timeAgo(a.sent_at), a.automatic && t("automatic"), a.status === "failed" && <span className={styles.failed}>{a.error ? t("Failed: {error}", { error: a.error }) : t("Failed")}</span>]}
            />
          );
        })}
      </RelatedList>
    </Section>
  );
}

function TopReferrers({ stats }: { stats: UseQueryResult<Stats> }) {
  const top = stats.data?.top_referrers;
  // By what their friends paid where that's shown; else by how many became clients.
  const money = top?.some((x) => x.revenue !== null) ?? false;
  const max = Math.max(...(top ?? []).map((x) => (money ? (x.revenue ?? 0) : x.won)), 0);
  return (
    <Section title={t("Who sends you the most")}>
      {stats.isPending && <SectionSkeleton rows={2} />}
      {stats.error && <ErrorState compact error={stats.error} onRetry={() => stats.refetch()} />}
      {top?.length === 0 && <p className={tabs.note}>{t("Nobody has referred a friend yet.")}</p>}
      {Boolean(top?.length) && (
        <ul className={tabs.leaders} aria-label={t("Who sends you the most")}>
          {top!.map((x) => {
            const value = money ? (x.revenue ?? 0) : x.won;
            return (
              <li key={x.client_id}>
                <span className={tabs.leaderName}><Link to={`/clients/${x.client_id}`}>{x.name}</Link> <span>{t.plural(x.referrals, { one: "{count} sent", other: "{count} sent" }, { count: x.referrals.toLocaleString() })} · {x.won ? t.plural(x.won, { one: "{count} client", other: "{count} clients" }, { count: x.won.toLocaleString() }) : t("none yet")}</span></span>
                {money && <b>{formatMoneyCents(x.revenue ?? 0)}</b>}
                <span className={tabs.leaderBar}><i style={{ width: `${max ? (value / max) * 100 : 0}%` }} /></span>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

interface Referral {
  id: string;
  referred_name: string;
  status: string;
  reward_kind: string;
  reward_value: number;
  reward_amount: number;
  given_amount: number;
  reward_status: string;
  no_reward_reason: string | null;
  auto_apply: boolean;
  created_at: string;
  referrer: { id: string; display_name: string } | null;
  referred: { id: string; display_name: string } | null;
  credits: Array<{ id: string; amount: number; invoice: { id: string; number: number | null; status: string } | null }>;
}

/** A page of the list, and how many referrals there are in all. */
type ReferralPage = { rows: Referral[]; total: number };

const SHOWN = 10;
const PAGE = 50;

/** What's left of a referral's credit to put on invoices: what was earned, less what was given and what's on invoices. */
function creditLeft(r: Referral) {
  const applied = r.credits.reduce((sum, c) => sum + Number(c.amount), 0);
  return Math.round((Number(r.reward_amount) - Number(r.given_amount) - applied) * 100) / 100;
}

/** A referral's menu, or a space as wide as its button when there's nothing in it, so the pills line up. */
function RowMenu({ items, title }: { items: MenuEntry[]; title: string }) {
  if (!items.some((i) => !i.hidden && "onSelect" in i)) return <span aria-hidden="true" className={styles.menuSpace} />;
  return <Menu triggerClassName="btn btn-sm btn-ghost btn-icon" label={t("Referral actions")} title={title} items={items} />;
}

/** creditLine, with the invoices it names linked. */
function CreditWords({ parts }: { parts: CreditPart[] }) {
  return <>{parts.map((p, i) => (typeof p === "string" ? <span key={i}>{p}</span> : <Link key={i} to={`/invoices/${p.invoice.id}`}>#{p.invoice.number}</Link>))}</>;
}

function ReferralList() {
  const session = useSession();
  const queryClient = useQueryClient();
  const refresh = useRefresh();
  const [limit, setLimit] = useState(SHOWN);
  // The dialog keeps its referral while it animates out.
  const [applying, setApplying] = useState<Referral | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const invoices = can(session, "invoices");
  const key = ["referrals", session.company.id, limit];
  const referrals = useQuery({
    queryKey: key,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error, count } = await supabase()
        .from("referrals")
        .select(
          "id, referred_name, status, reward_kind, reward_value, reward_amount, given_amount, reward_status, no_reward_reason, auto_apply, created_at, referrer:clients!referrals_company_id_referrer_client_id_fkey(id, display_name), referred:clients!referrals_company_id_referred_client_id_fkey(id, display_name), credits:referral_credits(id, amount, invoice:invoices(id, number, status))",
          { count: "exact" },
        )
        .eq("company_id", session.company.id)
        .order("created_at", { ascending: false })
        .order("id")
        .limit(limit);
      return { rows: unwrap({ data, error }) as unknown as Referral[], total: count ?? 0 };
    },
  });
  const call = useMutation({
    meta: { success: (_: unknown, v: { fn: string }) => ({ referral_no_reward: t("No credit for this one") })[v.fn] ?? null },
    mutationFn: async (v: { fn: "referral_no_reward" | "referral_give_credit" | "referral_auto_apply" | "referral_set_given"; id: string; on?: boolean; friend?: string; referrer?: string }) =>
      v.fn === "referral_auto_apply"
        ? unwrap(await supabase().rpc("referral_auto_apply", { p_referral: v.id, p_on: v.on ?? true }))
        : unwrap(await supabase().rpc(v.fn, { p_referral: v.id })),
    onSuccess: (result, v) => {
      if (v.fn === "referral_auto_apply") toast.success(v.on === false ? t("Kept off invoices") : Number(result) > 0 ? t("{amount} went on an invoice", { amount: creditMoney(Number(result), session.company.currency) }) : t("It goes on their next invoice"));
      // Nothing is given yet: the credit is earned once the friend pays, or now if they have.
      if (v.fn === "referral_give_credit") {
        const status = String(result);
        toast.success(status === "pending" ? t("{referrer} gets the credit when {friend} pays.", { referrer: v.referrer, friend: v.friend }) : status === "applied" ? t("{friend} has paid, so the credit went on {referrer}'s invoice.", { referrer: v.referrer, friend: v.friend }) : t("{friend} has paid, so {referrer} has earned the credit.", { referrer: v.referrer, friend: v.friend }));
      }
    },
    onSettled: refresh,
  });

  // Marked given at once, with Undo; saved once the toast leaves. What's given is what isn't on invoices.
  const given = (r: Referral): Referral => {
    if (r.reward_status === "pending") return { ...r, reward_status: "issued", reward_amount: r.reward_value, given_amount: r.reward_value };
    const applied = r.credits.reduce((sum, c) => sum + Number(c.amount), 0);
    return { ...r, reward_status: "issued", given_amount: Math.round((Number(r.reward_amount) - applied) * 100) / 100 };
  };
  const markGiven = (r: Referral) =>
    undoable({
      title: t("Credit marked as given"),
      hide: () => {
        void queryClient.cancelQueries({ queryKey: key });
        queryClient.setQueryData<ReferralPage>(key, (old) => old && { ...old, rows: old.rows.map((x) => (x.id === r.id ? given(r) : x)) });
      },
      restore: () => queryClient.setQueryData<ReferralPage>(key, (old) => old && { ...old, rows: old.rows.map((x) => (x.id === r.id ? r : x)) }),
      commit: () => call.mutateAsync({ fn: "referral_set_given", id: r.id }),
    });
  const noCredit = async (r: Referral) => {
    if (await confirm({ title: t("No credit for this referral?"), body: t("{referrer} won't get a credit for referring {friend}.", { referrer: r.referrer?.display_name ?? t("The client"), friend: r.referred_name }), confirmLabel: t("No credit"), danger: true })) {
      call.mutate({ fn: "referral_no_reward", id: r.id });
    }
  };
  const giveAnyway = async (r: Referral) => {
    if (await confirm({ title: t("Give a credit anyway?"), body: t("{referrer} gets the credit they were offered once {friend} pays their first invoice, or now if they already have.", { referrer: r.referrer?.display_name ?? t("The client"), friend: r.referred_name }), confirmLabel: t("Give a credit") })) {
      call.mutate({ fn: "referral_give_credit", id: r.id, friend: firstWord(r.referred_name), referrer: firstWord(r.referrer?.display_name ?? "") || t("The client") });
    }
  };

  const rows = referrals.data?.rows ?? [];
  const total = referrals.data?.total ?? 0;
  return (
    <Section title={t("Referrals")} count={total || undefined}>
      {referrals.isPending && <SectionSkeleton rows={2} />}
      {referrals.error && <ErrorState compact error={referrals.error} onRetry={() => referrals.refetch()} />}
      {referrals.data?.rows.length === 0 && <EmptyState inline title={t("No referrals yet")}>{t("Share a client's link, or ask for referrals with Ask for referrals.")}</EmptyState>}
      {rows.length > 0 && (
        <ul className={tabs.refs} aria-label={t("Referrals")}>
          {rows.map((r) => {
            const left = creditLeft(r);
            const earned = r.reward_status === "earned";
            const pill = referralPill(r);
            const friend = r.referred?.display_name ?? r.referred_name;
            const credited = ["earned", "applied", "issued"].includes(r.reward_status);
            return (
              <li key={r.id} className={tabs.ref}>
                <div className={tabs.askWho}>
                  <span className={tabs.refNames}>
                    {r.referred ? <Link to={`/clients/${r.referred.id}`}>{friend}</Link> : <b>{friend}</b>}
                    {" "}<span>{r.referrer ? <T text="from <link>{name}</link>" name={r.referrer.display_name} link={(x) => <Link to={`/clients/${r.referrer!.id}`}>{x}</Link>} /> : t("from a client")}</span>
                  </span>
                  <span>{timeAgo(r.created_at)} · <CreditWords parts={creditLine(r, r.credits, session.company.currency)} /></span>
                </div>
                {/* Where the friend got to, then their credit, as four steps. */}
                <span className={tabs.steps} data-color="referral" role="img" aria-label={`${statusText("referral", r.status)}. ${statusText(pill.kind, pill.status)}`}>
                  <span data-on>{t("Referred")}</span>
                  <span data-on={r.status === "quoted" || r.status === "won" || undefined}>{t("Quoted", { context: "referral" })}</span>
                  {r.status === "lost" ? <span data-lost>{t("Lost")}</span> : <span data-on={r.status === "won" || undefined}>{t("Client")}</span>}
                  <span data-on={credited || undefined}>{r.reward_status === "pending" ? t("Credit") : statusText("credit", r.reward_status)}</span>
                </span>
                {
                  <RowMenu
                    title={friend}
                    items={[
                      { label: t("Apply to an invoice…"), icon: "invoice", hidden: !invoices || !earned || left <= 0, onSelect: () => { setApplying(r); setDialogOpen(true); } },
                      { label: t("Apply automatically again"), icon: "refresh", hidden: !invoices || !earned || r.auto_apply, onSelect: () => call.mutate({ fn: "referral_auto_apply", id: r.id, on: true }) },
                      { label: t("Keep off invoices"), icon: "pause", hidden: !invoices || !earned || !r.auto_apply, onSelect: () => call.mutate({ fn: "referral_auto_apply", id: r.id, on: false }) },
                      { label: t("Mark given"), icon: "gift", hidden: !(earned || (r.reward_status === "pending" && r.reward_kind === "amount" && Number(r.reward_value) > 0)), onSelect: () => markGiven(r) },
                      {
                        label: t("Give a credit anyway"), icon: "gift",
                        hidden: !(r.reward_status === "none" && ["self", "already_client", "by_hand"].includes(r.no_reward_reason ?? "") && Number(r.reward_value) > 0 && r.referrer?.id !== r.referred?.id),
                        onSelect: () => giveAnyway(r),
                      },
                      { separator: true },
                      { label: t("No credit for this one"), icon: "x", danger: true, hidden: !(r.reward_status === "pending" || (earned && !r.credits.length && !Number(r.given_amount))), onSelect: () => noCredit(r) },
                    ]}
                  />
                }
              </li>
            );
          })}
        </ul>
      )}
      {total > SHOWN && (
        <ListFoot more={rows.length < total ? { onClick: () => setLimit((l) => (l < PAGE ? PAGE : l + PAGE)), loading: referrals.isFetching } : { onClick: () => setLimit(SHOWN), label: t("Show less") }}>
          {t("Showing {shown} of {total}", { shown: rows.length.toLocaleString(), total: total.toLocaleString() })}
        </ListFoot>
      )}
      <ApplyDialog referral={applying} open={dialogOpen} onClose={() => setDialogOpen(false)} onExited={() => setApplying(null)} onApplied={refresh} />
    </Section>
  );
}

/** The referrer's open invoices, to put what's left of the credit on one. */
function ApplyDialog({ referral: r, open: isOpen, onClose, onExited, onApplied }: { referral: Referral | null; open: boolean; onClose: () => void; onExited: () => void; onApplied: () => void }) {
  const session = useSession();
  const referrerId = r?.referrer?.id;
  const open = useQuery({
    queryKey: ["referral-invoices", referrerId],
    enabled: isOpen && Boolean(referrerId),
    queryFn: async () => {
      const rows = unwrap(
        await supabase()
          .from("invoices")
          .select("id, number, status, kind, subtotal, discount_amount, credit_amount, total, balance_due, payments(id), stripe:stripe_invoices(origin, status)")
          .eq("company_id", session.company.id)
          .eq("client_id", referrerId!)
          .in("status", ["draft", "sent", "overdue"])
          .order("issued_on"),
      );
      const ids = rows.map((i) => i.id);
      const books = ids.length
        ? unwrap(await supabase().from("sync_links").select("local_id, provider").eq("entity", "invoice").in("provider", Object.keys(BOOKS)).in("local_id", ids))
        : [];
      // Only invoices with room left after their discounts and credits: one they already cover can't take more.
      return rows.filter((i) => takesCredit(i) && creditRoom(i) > 0).map((i) => ({ ...i, books: books.find((b) => b.local_id === i.id)?.provider ?? null }));
    },
  });
  const apply = useMutation({
    meta: { success: (put: number) => t("{amount} referral credit applied", { amount: creditMoney(put, session.company.currency) }) },
    mutationFn: async (invoice: string) => Number(unwrap(await supabase().rpc("apply_referral_credit", { p_referral: r!.id, p_invoice: invoice }))),
    onSuccess: () => {
      onApplied();
      onClose();
    },
  });
  const first = r?.referrer?.display_name.split(/\s+/)[0] ?? t("They");
  const left = r ? creditLeft(r) : 0;
  return (
    <Dialog open={isOpen} onClose={onClose} onExited={onExited} title={t("Apply the referral credit")} description={r ? t("For referring {name}.", { name: r.referred_name }) : undefined}>
      {open.isPending ? (
        <SectionSkeleton rows={2} />
      ) : open.error ? (
        <ErrorState compact error={open.error} onRetry={() => open.refetch()} />
      ) : !open.data?.length ? (
        <EmptyState inline title={t("{name} has no open invoice with room for a credit", { name: first })}>
          {r?.auto_apply ? t("It goes on their next one.") : t("It's kept off invoices, so apply it from here once they have one, or turn on Apply automatically again.")}
        </EmptyState>
      ) : (
        <RelatedList label={t("Open invoices")}>
          {open.data.map((i) => (
            <RelatedRow
              key={i.id}
              title={t("Invoice #{number}", { number: i.number })}
              detail={statusText("invoice", i.status)}
              sub={[
                creditRoom(i) >= left ? t("Takes all {amount}", { amount: formatMoneyCents(left) }) : t("Takes {took} of {amount}", { took: formatMoneyCents(creditRoom(i)), amount: formatMoneyCents(left) }),
                t("Invoice total {total}", { total: formatMoneyCents(Number(i.total)) }),
                i.books && t("{books} has this invoice: the credit goes there too", { books: BOOKS[i.books] }),
              ]}
              actions={<Button size="sm" loading={apply.isPending && apply.variables === i.id} onClick={() => apply.mutate(i.id)}>{t("Apply")}</Button>}
            />
          ))}
        </RelatedList>
      )}
      <FormError error={apply.error} />
    </Dialog>
  );
}
