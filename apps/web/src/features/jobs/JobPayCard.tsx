/**
 * Sub and crew pay on a job (docs/subcontractors-plan.md, phase C): a sub's price for it, and what
 * someone on the team earns on it per square, per job or per day. Lines are filled in from their
 * rates (with where each quantity came from) and can be changed while the pay is a draft or agreed.
 * Agreeing puts a sub on the visits it covers; the work is done once they are, and a sub's pay is
 * then marked paid here (a team member's goes into their pay period).
 *
 * A sub who signs in can be sent their pay as an offer instead (phase D), with a time to answer by:
 * they take it or turn it down in the field app, and an agreed price is changed the same way, by
 * sending them the new one. Work agreed on the phone is still agreed here, with Agree.
 *
 * A sub's pay shows for the office with the Subcontractors area, a team member's with Job costs:
 * the database leaves out what the person can't see. A sub's paperwork only ever warns.
 */
import { isLivePay } from "@crewtavo/core/jobPay";
import { insuranceWarning, insuranceWarningItems, insuranceWarningText, isChangeOffer, type InsuranceWarningItem } from "@crewtavo/core/subOffers";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AnimatedNumber, MONEY_CENTS } from "@/components/ui/AnimatedNumber";
import { Button, cx, Spinner } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { DecimalInput } from "@/components/ui/DecimalInput";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { MetaLine, RowPerson } from "@/components/ui/InboxList";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { SaveStatus, useSaveStatus } from "@/components/ui/SaveStatus";
import { RelatedRow, Section } from "@/components/ui/Section";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { StatusPill, statusText } from "@/components/ui/StatusPill";
import { api, supabase, unwrap } from "@/lib/api";
import { companyCountry, currencySymbol, dateIn, formatDate, formatMoneyCents, todayIn } from "@/lib/format";
import { useListAnimation } from "@/lib/motion";
import { can, hasRole, useSession } from "@/lib/session";
import { visitTitleText } from "@/lib/visitText";
import { MarkPaidDialog, type ToPay } from "../subs/MarkPaidDialog";
import { RatesCard } from "../subs/RatesCard";
import {
  AGREE_CHANGE_LABEL,
  agreeChangeConfirm,
  agreedAmount,
  countsAsAgreed,
  offerActionLabel,
  offerActions,
  offerChip,
  offerLine,
  shownOnJob,
  subChoices,
  visitsForElsewhere,
  withdrawConfirm,
  withdrawnToast,
  type OfferAction,
} from "../subs/offers";
import { inOrder, type PaperworkRow } from "../subs/paperwork";
import {
  actionLabel,
  agreedToast,
  byPayOrder,
  cutShortNote,
  draftAmount,
  draftOf,
  finishedOn,
  formatRate,
  lastWorkDay,
  lineChange,
  lineNote,
  linesTotal,
  newLine,
  overCounted,
  payActions,
  payeeOf,
  payPaperworkWarning,
  payStatusLabel,
  payStatusLine,
  quantityWords,
  startingVisits,
  visitsHint,
  warnsPaperwork,
  type LineDraft,
  type PayLine,
} from "../subs/pay";
import {
  acceptPay,
  cancelPay,
  deletePay,
  handlesSubPay,
  handlesTeamPay,
  markPayDone,
  refreshPay,
  startPay,
  unmarkPaid,
  useJobPays,
  withdrawOffer,
  useSuggestion,
  type JobPay,
  type PayeeRef,
} from "../subs/payData";
import { loadSubs, useSubPaperwork } from "../subs/subsData";
import { RowsSkeleton } from "./JobMaterials";
import styles from "./jobMoney.module.css";
import { ChangePriceDialog, SendOfferDialog } from "./OfferDialogs";
import { Select } from "@/components/ui/Select";
import { msg, T, t } from "@/lib/i18n";

/** A pay's status as a word inside a sentence ("agreed"), each its own line so Spanish can agree with "pago". */
const PAY_STATUS_WORDS: Record<string, string> = {
  draft: msg("draft", "pay status"), offered: msg("offered", "pay status"), accepted: msg("agreed", "pay status"), declined: msg("declined", "pay status"),
  withdrawn: msg("withdrawn", "pay status"), expired: msg("expired", "pay status"), done: msg("work done", "pay status"), paid: msg("paid", "pay status"), cancelled: msg("cancelled", "pay status"),
};
const payStatusWord = (status: string) => (PAY_STATUS_WORDS[status] ? t(PAY_STATUS_WORDS[status]!) : payStatusLabel(status).toLowerCase());

/** A visit as the job page has it. */
export interface JobVisit { id: string; title: string; status: string; scheduled_on: string | null; completed_at: string | null; assignees: Array<{ user_id: string }> }
/** A job line, for comparing the pay's per-unit quantities with the job's. */
export interface JobLine { service_id: string | null; name: string; quantity: number | string; unit?: string | null; unit_price?: number | string | null }
interface TeamMember { user_id: string; active: boolean; profile: { full_name: string | null } | null }

/** Who the pay is for, by name. */
function usePayees(enabled: { subs: boolean; team: boolean }) {
  const session = useSession();
  const cid = session.company.id;
  const subs = useQuery({
    queryKey: ["subs", cid, "list"],
    enabled: enabled.subs,
    queryFn: () => loadSubs(cid),
  });
  const team = useQuery({ queryKey: ["team", cid], enabled: enabled.team, queryFn: () => api.get<TeamMember[]>("/team") });
  const paperwork = useSubPaperwork(cid, undefined, enabled.subs);
  const nameOf = (p: PayeeRef & { sub?: { name: string } | null }) =>
    p.subcontractor_id ? (p.sub?.name ?? subs.data?.find((s) => s.id === p.subcontractor_id)?.name ?? t("Sub")) : (team.data?.find((m) => m.user_id === p.user_id)?.profile?.full_name || (team.data ? t("Former team member") : t("Team member")));
  const statusesOf = (subId: string): PaperworkRow[] => inOrder((paperwork.data ?? []).filter((r) => r.subcontractor_id === subId));
  // Unknown (undefined) until the list is in; a sub who's been turned off has no paperwork status.
  const subActive = (subId: string) => subs.data?.find((s) => s.id === subId)?.active;
  // What's wrong with a sub's insurance for work through `workUntil`, as an offer records it (it only warns).
  const insuranceOf = (subId: string, workUntil: string | null): InsuranceWarningItem[] =>
    paperwork.data && subActive(subId) !== false ? insuranceWarning(statusesOf(subId) as unknown as Parameters<typeof insuranceWarning>[0], workUntil) : [];
  return { subs, team, paperwork, nameOf, statusesOf, subActive, insuranceOf };
}
type Payees = ReturnType<typeof usePayees>;

/**
 * The job page shows it once the job has pay, or opens it with Add pay up (startAdding) from its add
 * buttons; onAddClosed tells it that dialog has closed, so an empty card can go again.
 */
export function JobPayCard({ job, visits, lines = [], startAdding = false, onAddClosed }: { job: { id: string; number: number | null; title: string; archived: boolean }; visits: readonly JobVisit[]; lines?: readonly JobLine[]; startAdding?: boolean; onAddClosed?: () => void }) {
  const session = useSession();
  const subsArea = handlesSubPay(session);
  const teamArea = handlesTeamPay(session);
  const pays = useJobPays(session.company.id, job.id, subsArea || teamArea);
  const payees = usePayees({ subs: subsArea, team: teamArea });
  const [open, setOpen] = useState<string | null>(null);
  // Adding pay: for anyone, or for a sub (offering the job to someone else after an offer ended,
  // for the visits that offer covered).
  const [adding, setAdding] = useState<null | "any" | { elsewhere: readonly string[] }>(startAdding ? "any" : null);
  const [showOver, setShowOver] = useState(false);
  const listRef = useListAnimation<HTMLUListElement>();
  if (!subsArea && !teamArea) return null;

  const list = [...(pays.data ?? [])].sort(byPayOrder);
  const { shown: inPlay, hidden: over } = shownOnJob(list);
  const shown = showOver ? list : inPlay;
  const agreed = list.filter(countsAsAgreed);
  const total = Math.round(agreed.reduce((s, p) => s + agreedAmount(p) * 100, 0)) / 100;
  const openPay = list.find((p) => p.id === open);
  const twice = overCounted(list, lines);

  return (
    <Section className="rel-figures" title={t("Sub and crew pay")} count={list.length || undefined} action={!job.archived && <Button size="sm" icon="plus" onClick={() => setAdding("any")}>{t("Add pay")}</Button>}>
      <div className={styles.parts}>
        {twice.map((w) => (
          <div key={w} className="callout callout-warning"><Icon name="alert" size={16} /><div className="grow">{w}</div></div>
        ))}
        {pays.isPending ? (
          <RowsSkeleton rows={2} lead />
        ) : pays.error ? (
          <ErrorState compact error={pays.error} onRetry={() => pays.refetch()} />
        ) : list.length === 0 ? (
          <EmptyState inline title={t("No sub or crew pay yet")} />
        ) : (
          <div>
            {shown.length === 0 ? (
              <p className={styles.empty}>{t("Nothing in play: it was all cancelled or turned down.")}</p>
            ) : (
              <ul className="rel" role="list" aria-label={t("Sub and crew pay")} ref={listRef}>
                {shown.map((p) => {
                  const chip = offerChip(p, payeeOf(p));
                  const name = payees.nameOf(p);
                  const line = (p.subcontractor_id && offerLine(p, session.company.timezone)) || payStatusLine(p, session.company.timezone, finishedOn(visits, p.visits.map((v) => v.visit_id), session.company.timezone));
                  const warning = p.subcontractor_id && warnsPaperwork(p.status, payees.subActive(p.subcontractor_id)) && payees.paperwork.data
                    ? payPaperworkWarning(payees.statusesOf(p.subcontractor_id), lastWorkDay(visits, p.visits.map((v) => v.visit_id)), todayIn(session.company.timezone))
                    : null;
                  return (
                    <RelatedRow
                      key={p.id}
                      onClick={() => setOpen(p.id)}
                      lead={<RowPerson name={name} />}
                      title={name}
                      detail={p.subcontractor_id ? t("Sub") : t("Team")}
                      sub={[
                        <StatusPill key="s" label={chip.label} tone={chip.tone} />,
                        warning && <span key="w" className={styles.warn} title={warning}><Icon name="alert" size={12} /> {t("Paperwork")}</span>,
                        line,
                      ]}
                      end={<b>{formatMoneyCents(p.status === "paid" ? p.paid_amount : p.total)}</b>}
                    />
                  );
                })}
              </ul>
            )}
            {(agreed.length > 0 || over.length > 0) && (
              <div className={styles.total}>
                {over.length > 0 ? (
                  <button type="button" className="link-btn" onClick={() => setShowOver(!showOver)}>
                    {showOver ? t("Hide what's over") : over.every((p) => p.status === "cancelled") ? t("Show {count} cancelled", { count: over.length }) : t("Show {count} more", { count: over.length })}
                  </button>
                ) : <span />}
                {agreed.length > 0 && <span><T text="Agreed {amount}" amount={<b><AnimatedNumber value={total} format={MONEY_CENTS} /></b>} /></span>}
              </div>
            )}
          </div>
        )}
      </div>
      {adding && (
        <AddPayDialog
          job={job}
          visits={visits}
          pays={list}
          payees={payees}
          areas={adding !== "any" ? { subs: true, team: false } : { subs: subsArea, team: teamArea }}
          elsewhere={adding !== "any" ? adding.elsewhere : undefined}
          onClose={() => {
            setAdding(null);
            onAddClosed?.();
          }}
          onOpen={(id) => {
            setAdding(null);
            setOpen(id);
            onAddClosed?.();
          }}
        />
      )}
      {openPay && (
        <PayDialog
          pay={openPay}
          job={job}
          visits={visits}
          payees={payees}
          onClose={() => setOpen(null)}
          onOfferElsewhere={() => {
            setOpen(null);
            setAdding({ elsewhere: visitsForElsewhere(openPay.visits.map((v) => v.visit_id), visits) });
          }}
        />
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------
// Adding pay
// ---------------------------------------------------------------------------------------------

function AddPayDialog({ job, visits, pays, payees, areas, elsewhere, onClose, onOpen }: {
  job: { id: string };
  visits: readonly JobVisit[];
  pays: readonly JobPay[];
  payees: Payees;
  areas: { subs: boolean; team: boolean };
  /** After an offer ended: new pay for another sub, to send them, for the visits that offer covered. */
  elsewhere?: readonly string[];
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
  const session = useSession();
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<"sub" | "team">(areas.subs ? "sub" : "team");
  const [payeeId, setPayeeId] = useState("");
  // Offering it to someone else, the visits the last offer covered; otherwise theirs (below).
  const startCovered = elsewhere ? [...elsewhere] : null;
  const [covered, setCovered] = useState<string[] | null>(startCovered);
  const [rates, setRates] = useState(false);
  // Add pay stays pressable: pressed before choosing someone, the field says so.
  const [tried, setTried] = useState(false);
  const payee: PayeeRef = kind === "sub" ? { subcontractor_id: payeeId || null } : { user_id: payeeId || null };
  const existing = pays.find((p) => isLivePay(p.status) && (kind === "sub" ? p.subcontractor_id === payeeId : p.user_id === payeeId));
  // Until the office picks, the database covers the visits it says here (theirs, by sign-in or crew),
  // and the boxes show the same ones. The suggestion for the visits picked is asked for apart.
  const defaults = useSuggestion({ job_id: job.id, ...payee, visit_ids: null }, Boolean(payeeId) && !existing);
  const suggestion = useSuggestion({ job_id: job.id, ...payee, visit_ids: covered }, Boolean(payeeId) && !existing);
  const theyreOn = payeeId ? startingVisits(visits, defaults.data?.visit_ids) : [];
  const chosen = covered ?? theyreOn;
  const signIns = kind === "sub" ? defaults.data?.sign_ins : null;
  const peopleSettings = hasRole(session, "admin") && can(session, "team");
  const start = useMutation({
    meta: { inline: true, success: t("Pay added as a draft") },
    mutationFn: () => startPay({ job_id: job.id, ...payee, visit_ids: covered }),
    // Opened once the job's pay has it, so the pay dialog has something to show.
    onSuccess: async (pay) => {
      await refreshPay(queryClient, job.id);
      onOpen(pay.id);
    },
  });
  // Each sub with its paperwork, those in order first: it only warns, but it helps choose.
  const choices = kind === "sub"
    ? subChoices(payees.subs.data ?? [], payees.paperwork.data ? payees.statusesOf : null)
    : (payees.team.data ?? []).filter((m) => m.active).map((m) => ({ id: m.user_id, name: m.profile?.full_name || t("Invited user") })).sort((a, b) => a.name.localeCompare(b.name));
  const loadingChoices = kind === "sub" ? payees.subs.isPending : payees.team.isPending;
  const warning = kind === "sub" && payeeId && payees.paperwork.data ? payPaperworkWarning(payees.statusesOf(payeeId), lastWorkDay(visits, chosen), todayIn(session.company.timezone)) : null;
  const shownVisits = visits.filter((v) => v.status !== "cancelled");

  return (
    <Dialog open onClose={onClose} title={elsewhere ? t("Offer someone else") : t("Add pay")} size="lg" description={kind === "sub" ? t("Filled in from their rates. You can change the lines before you send it or agree it.") : t("Filled in from their rates. You can change the lines before you agree it.")}>
      <div className="dialog-body">
        {areas.subs && areas.team && (
          <div className="segmented" role="group" aria-label={t("Who it's for")} style={{ justifySelf: "start" }}>
            <button type="button" aria-pressed={kind === "sub"} onClick={() => { setKind("sub"); setPayeeId(""); setCovered(startCovered); }}>{t("A sub")}</button>
            <button type="button" aria-pressed={kind === "team"} onClick={() => { setKind("team"); setPayeeId(""); setCovered(startCovered); }}>{t("Someone on your team")}</button>
          </div>
        )}
        <Field
          label={kind === "sub" ? t("Sub") : t("Team member")}
          error={tried && !payeeId ? (kind === "sub" ? t("Choose the sub it's for.") : t("Choose who it's for.")) : null}
          hint={kind === "sub" && elsewhere ? t("Subs with their paperwork in order come first. It covers the same visits as the offer that ended.") : undefined}
        >
          {loadingChoices ? <Skeleton height="var(--control)" radius={8} /> : (
            <Select className="select" value={payeeId} onChange={(e) => { setPayeeId(e.target.value); setCovered(startCovered); }}>
              <option value="">{kind === "sub" ? t("Choose a sub") : t("Choose someone")}</option>
              {choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          )}
        </Field>
        {kind === "sub" && !loadingChoices && choices.length === 0 && (
          <p className={styles.hint}><T text="No subs yet. <link>Add one under Subcontractors</link>." link={(s) => <Link to="/subs?new=1">{s}</Link>} /></p>
        )}
        {existing ? (
          <div className="callout callout-info">
            <Icon name="info" size={16} />
            <div className="grow">{t("They already have pay on this job ({status}, {amount}).", { status: payStatusWord(existing.status), amount: formatMoneyCents(existing.total) })}</div>
            <Button size="sm" onClick={() => onOpen(existing.id)}>{t("Open it", { context: "pay" })}</Button>
          </div>
        ) : payeeId ? (
          <>
            {warning && (
              <div className="callout callout-warning">
                <Icon name="alert" size={16} />
                <div className="grow">{warning} <Link to={`/subs/${payeeId}`}>{t("Their paperwork")}</Link></div>
              </div>
            )}
            <VisitPicker
              visits={shownVisits}
              covered={chosen}
              disabled={covered === null && defaults.isPending}
              onToggle={(id, on) => setCovered(on ? [...chosen, id] : chosen.filter((x) => x !== id))}
              hint={visitsHint(kind, signIns)}
            />
            <div className={styles.group}>
              <div className={styles.label}>
                <span>{t("What their rates come to")}</span>
                {kind === "sub" ? <Link to={`/subs/${payeeId}`}>{t("Their rates")}</Link> : <button type="button" className="link-btn" onClick={() => setRates(true)}>{t("Their rates")}</button>}
              </div>
              <div className={styles.lines}>
                {suggestion.isPending ? (
                  <div className={styles.lineRead} aria-hidden="true"><Skeleton width="55%" /><Skeleton width={90} height={10} /><Skeleton width={70} /></div>
                ) : suggestion.error ? (
                  <ErrorState compact error={suggestion.error} onRetry={() => suggestion.refetch()} />
                ) : !suggestion.data?.lines.length ? (
                  <p className={styles.empty}>
                    {t("No rates for them yet, so it starts with no lines: add them on the next step.")}{" "}
                    {kind === "sub" ? <Link to={`/subs/${payeeId}`}>{t("Set their rates")}</Link> : <button type="button" className="link-btn" onClick={() => setRates(true)}>{t("Set their rates")}</button>}
                    {kind === "team" && peopleSettings && <>{" "}<T text="(they're also under <link>Settings → People</link>)" link={(s) => <Link to="/settings?tab=team">{s}</Link>} /></>}
                  </p>
                ) : (
                  <>
                    {suggestion.data.lines.map((l) => (
                      <div key={l.pay_rate_id ?? l.sort} className={styles.lineRead}>
                        <span className={styles.desc}>
                          <span>{l.description}</span>
                          {l.note && <span className={styles.note} data-check={l.check_it || undefined}>{l.check_it && <Icon name="alert" size={12} />}{l.note}</span>}
                        </span>
                        <span className={styles.how}>{quantityWords(l.quantity, l.unit)} × {formatRate(l.rate)}</span>
                        <span className={styles.amount}>{formatMoneyCents(l.amount)}</span>
                      </div>
                    ))}
                    <div className={styles.total}><span>{t("Total")}</span><b className={styles.grand}>{formatMoneyCents(suggestion.data.total)}</b></div>
                  </>
                )}
              </div>
            </div>
          </>
        ) : null}
        <FormError error={start.error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          {/* Someone who already has pay here gets Open it in the box above instead. */}
          <Button variant="primary" icon="plus" disabled={Boolean(existing)} loading={start.isPending} onClick={() => (payeeId ? start.mutate() : setTried(true))}>{t("Add pay")}</Button>
        </div>
      </div>
      {rates && kind === "team" && payeeId && <TeamRatesDialog userId={payeeId} name={payees.nameOf({ user_id: payeeId })} onClose={() => setRates(false)} />}
    </Dialog>
  );
}

/**
 * A team member's piece rates, from the pay itself: the office with Job costs sets them here, as it
 * may not reach Settings → People (an admin's). The suggestion is asked for again once they change.
 */
function TeamRatesDialog({ userId, name, onClose }: { userId: string; name: string; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title={t("Piece rates for {name}", { name })} size="lg" description={t("Pay per square, per job or per day. Pay on a job is filled in from these, and goes into their pay period once the work is done.")}>
      <div className="dialog-body">
        <RatesCard payee={{ user_id: userId }} bare />
        <div className="form-actions"><Button variant="primary" onClick={onClose}>{t("Done")}</Button></div>
      </div>
    </Dialog>
  );
}

function VisitPicker({ visits, covered, onToggle, disabled, hint }: { visits: readonly JobVisit[]; covered: readonly string[]; onToggle: (id: string, on: boolean) => void; disabled?: boolean; hint?: string }) {
  const count = visits.filter((v) => covered.includes(v.id)).length;
  return (
    <div className={styles.group} role="group" aria-label={t("Visits it covers")}>
      <div className={styles.label}><span>{t("Visits it covers")}</span>{visits.length > 0 && <span className={styles.count}>{t("{count} of {total}", { count, total: visits.length })}</span>}</div>
      {visits.length === 0 ? (
        <p className={styles.empty}>{t("This job has no visits yet. Mark the work done yourself when it's finished.")}</p>
      ) : (
        <div className={styles.rows}>
          {visits.map((v) => (
            <label key={v.id} className={styles.check} aria-disabled={disabled || undefined}>
              <input type="checkbox" checked={covered.includes(v.id)} disabled={disabled} onChange={(e) => onToggle(v.id, e.target.checked)} />
              <span className={styles.what}>
                <b>{visitTitleText(v.title)}</b>
                <small>{v.scheduled_on ? formatDate(v.scheduled_on) : t("Not scheduled")} · {statusText("visit", v.status)}</small>
              </span>
            </label>
          ))}
        </div>
      )}
      {hint && visits.length > 0 && <p className={styles.hint} style={{ marginTop: 4 }}>{hint}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// One pay
// ---------------------------------------------------------------------------------------------

function PayDialog({ pay, job, visits, payees, onClose, onOfferElsewhere }: {
  pay: JobPay;
  job: { id: string; number: number | null; title: string };
  visits: readonly JobVisit[];
  payees: Payees;
  onClose: () => void;
  /** Offer the job to another sub (after an offer was turned down or ran out). */
  onOfferElsewhere: () => void;
}) {
  const session = useSession();
  const queryClient = useQueryClient();
  const tz = session.company.timezone;
  const today = todayIn(tz);
  const who = payeeOf(pay);
  const name = payees.nameOf(pay);
  const editable = pay.status === "draft" || pay.status === "accepted";
  const covered = pay.visits.map((v) => v.visit_id);
  const [drafts, setDrafts] = useState<Record<string, LineDraft>>({});
  const [notes, setNotes] = useState(pay.notes ?? "");
  // An offer waiting for an answer stays as it went out, its notes too.
  const waiting = pay.status === "offered";
  const [dialog, setDialog] = useState<null | "done" | "paid" | "rates" | "send" | "change">(null);
  useEffect(() => setNotes(pay.notes ?? ""), [pay.notes]);
  const suggestion = useSuggestion({ job_id: job.id, subcontractor_id: pay.subcontractor_id, user_id: pay.user_id, visit_ids: covered }, editable);
  // An offer only goes to a sub with a sign-in, so one waiting for an answer is to someone who has one.
  const signIns = who === "sub" ? (suggestion.data?.sign_ins ?? (pay.status === "offered" ? 1 : undefined)) : null;
  const refresh = () => refreshPay(queryClient, job.id);
  const change = isChangeOffer(pay);
  // Lines and notes save as they lose focus: "Saving…", then "Saved" beside the status, no toast.
  const save = useSaveStatus();
  // A line or the notes left without a change takes back its "Edited".
  const unchanged = () => save.status === "edited" && save.reset();

  const updateLine = useMutation({
    meta: { inline: true },
    mutationFn: async ({ id, patch }: { id: string; patch: Partial<{ description: string; quantity: number; rate: number }> }) => unwrap(await supabase().from("job_pay_lines").update(patch).eq("id", id)),
    // The typed values stay up until the saved ones are back, so nothing flickers.
    onSuccess: async (_r, v) => {
      await refresh();
      setDrafts(({ [v.id]: _done, ...rest }) => rest);
    },
  });
  const addLine = useMutation({
    mutationFn: async () => unwrap(await supabase().from("job_pay_lines").insert({ ...newLine(pay.lines), company_id: session.company.id, job_pay_id: pay.id })),
    onSuccess: refresh,
  });
  const removeLine = useMutation({
    meta: { success: t("Line removed", { context: "pay" }) },
    mutationFn: async (id: string) => unwrap(await supabase().from("job_pay_lines").delete().eq("id", id)),
    onSuccess: refresh,
  });
  const toggleVisit = useMutation({
    mutationFn: async ({ id, on }: { id: string; on: boolean }) =>
      on
        ? unwrap(await supabase().from("job_pay_visits").insert({ company_id: session.company.id, job_pay_id: pay.id, visit_id: id }))
        : unwrap(await supabase().from("job_pay_visits").delete().eq("job_pay_id", pay.id).eq("visit_id", id)),
    onSuccess: refresh,
  });
  const saveNotes = useMutation({
    meta: { inline: true },
    mutationFn: async (value: string | null) => unwrap(await supabase().from("job_pay").update({ notes: value }).eq("id", pay.id)),
    onSuccess: refresh,
  });
  const act = useMutation({
    meta: {
      inline: true,
      success: (_: unknown, a: OfferAction) =>
        a === "accept" ? (change ? t("New price agreed. {name} has been told.", { name }) : agreedToast(who, name, signIns)) : a === "cancel" ? t("Pay cancelled") : a === "unpaid" ? t("Paid mark taken back") : a === "delete" ? t("Pay deleted") : a === "withdraw" ? withdrawnToast(name) : t("Saved"),
    },
    mutationFn: async (a: OfferAction) => {
      if (a === "accept") return acceptPay(pay.id);
      if (a === "withdraw") return withdrawOffer(pay.id);
      if (a === "cancel") return cancelPay(pay.id);
      if (a === "unpaid") return unmarkPaid([pay.id]);
      if (a === "delete") return deletePay(pay.id);
    },
    onSuccess: (_r, a) => {
      void refresh();
      if (a === "delete") onClose();
    },
  });

  const run = async (a: OfferAction) => {
    if (a === "done") return setDialog("done");
    if (a === "paid") return setDialog("paid");
    if (a === "send") return setDialog("send");
    if (a === "change") return setDialog("change");
    if (a === "other") return onOfferElsewhere();
    if (a === "withdraw" && !(await confirm(withdrawConfirm(pay, name)))) return;
    // Agreeing a new price for them sets it without their answer: asked first, and they're told.
    if (a === "accept" && change && !(await confirm(agreeChangeConfirm(pay, name)))) return;
    if (a === "cancel") {
      const body = who === "sub" && ["accepted", "done"].includes(pay.status) ? t("{name} comes off the visits it put them on that aren't done yet. It stays on the job as cancelled.", { name }) : t("It stays on the job as cancelled.");
      if (!(await confirm({ title: t("Cancel this pay?"), body, confirmLabel: t("Cancel pay"), cancelLabel: t("Keep it"), danger: true }))) return;
    }
    if (a === "delete" && !(await confirm({ title: t("Delete this pay?"), body: t("This can't be undone."), confirmLabel: t("Delete"), danger: true }))) return;
    if (a === "unpaid" && !(await confirm({ title: t("Take back the paid mark?"), body: t("It goes back to owed. Nothing is paid or refunded."), confirmLabel: t("Take it back") }))) return;
    act.mutate(a);
  };

  const actions: OfferAction[] = who === "sub" ? offerActions(pay, signIns) : payActions(pay.status, who);
  const label = (a: OfferAction) =>
    a === "send" || a === "withdraw" || a === "change" || a === "other" ? offerActionLabel(a, pay) : a === "accept" && change ? AGREE_CHANGE_LABEL : actionLabel(a, who, signIns);
  // Sent as an offer, agreeing stands for "they said yes on the phone", so it isn't the main button.
  const sends = actions.includes("send") || actions.includes("withdraw");
  const primary = actions.filter((a) => a === "send" || a === "done" || a === "paid" || a === "other" || (a === "accept" && !sends));
  const secondary = actions.filter((a) => a === "change" || (a === "accept" && sends));
  const lastDay = lastWorkDay(visits, covered);
  const insurance = who === "sub" && pay.subcontractor_id ? payees.insuranceOf(pay.subcontractor_id, lastDay) : [];
  const recorded = insuranceWarningItems(pay.insurance_warning);
  const chip = offerChip(pay, who);
  const offerNote = who === "sub" ? offerLine(pay, tz) : null;
  const total = linesTotal(pay.lines, drafts);
  const warning = who === "sub" && pay.subcontractor_id && warnsPaperwork(pay.status, payees.subActive(pay.subcontractor_id)) && payees.paperwork.data
    ? payPaperworkWarning(payees.statusesOf(pay.subcontractor_id), lastDay, today)
    : null;
  const shownVisits = visits.filter((v) => v.status !== "cancelled" || covered.includes(v.id));
  const lastDone = visits.filter((v) => covered.includes(v.id) && v.completed_at).map((v) => dateIn(v.completed_at!, tz)).sort().at(-1) ?? null;

  // Taking back, withdrawing, cancelling and deleting are in the foot's More menu, the dangerous ones last.
  const more: MenuEntry[] = [
    ...actions.filter((a) => a === "unpaid").map((a): MenuEntry => ({ label: label(a), icon: "undo", onSelect: () => void run(a) })),
    { separator: true },
    ...actions.filter((a) => a === "withdraw" || a === "cancel" || a === "delete").map((a): MenuEntry => ({ label: label(a), icon: a === "delete" ? "trash" : "x", danger: true, onSelect: () => void run(a) })),
  ];
  const hasMore = actions.some((a) => a === "cancel" || a === "delete" || a === "unpaid" || a === "withdraw");

  return (
    <Dialog open onClose={onClose} title={name} size="lg" description={t("Job #{number} · {title}", { number: job.number, title: job.title })}>
      <div className="dialog-body">
        <div className={styles.top}>
          <MetaLine parts={[<StatusPill key="s" label={chip.label} tone={chip.tone} />, who === "sub" ? t("Sub") : t("Team"), offerNote ?? payStatusLine(pay, tz, finishedOn(visits, covered, tz))]} />
          <SaveStatus status={save.status} />
          {who === "sub" && pay.subcontractor_id && <Link to={`/subs/${pay.subcontractor_id}`}>{t("Their page")}</Link>}
        </div>
        {warning && (
          <div className="callout callout-warning">
            <Icon name="alert" size={16} />
            <div className="grow">{warning}</div>
          </div>
        )}
        {cutShortNote(pay, visits) && (
          <div className="callout callout-info">
            <Icon name="info" size={16} />
            <div className="grow">{cutShortNote(pay, visits)}</div>
          </div>
        )}
        {pay.status === "offered" && recorded.length > 0 && (
          <p className={styles.hint}>{t("Noted on the offer when it went out: {notes}", { notes: recorded.map((i) => insuranceWarningText(i, "office", companyCountry())).join(" ") })}</p>
        )}

        <div className={styles.group} role="group" aria-label={t("Lines", { context: "pay" })}>
          <div className={styles.label}>
            <span>{t("Lines", { context: "pay" })}</span>
            {who === "team" && editable && pay.user_id && <button type="button" className="link-btn" onClick={() => setDialog("rates")}>{t("Their rates")}</button>}
          </div>
          <div className={styles.lines}>
            {editable && pay.lines.length > 0 && (
              <div className={styles.lineHead} aria-hidden="true"><span>{t("Description")}</span><span className={styles.num}>{t("Quantity")}</span><span className={styles.num}>{t("Rate")}</span><span className={styles.num}>{t("Amount")}</span><span /></div>
            )}
            {pay.lines.length === 0 && <p className={styles.empty}>{editable ? t("No lines yet. Add what they're paid for.") : t("No lines yet.")}</p>}
            {pay.lines.map((l) => (
              <LineRow
                key={l.id}
                line={l}
                editable={editable}
                draft={drafts[l.id]}
                note={lineNote(l, suggestion.data?.lines)}
                saving={updateLine.isPending && updateLine.variables?.id === l.id}
                onDraft={(d) => {
                  save.edited();
                  setDrafts((all) => ({ ...all, [l.id]: d }));
                }}
                onSave={(patch) => void save.track(updateLine.mutateAsync({ id: l.id, patch }))}
                onUnchanged={unchanged}
                onRemove={() => removeLine.mutate(l.id)}
              />
            ))}
            <div className={styles.linesFoot}>
              {editable && <Button size="sm" variant="ghost" icon="plus" loading={addLine.isPending} onClick={() => addLine.mutate()}>{t("Add a line")}</Button>}
              <div className={styles.total}><span>{t("Total")}</span><b className={styles.grand}>{formatMoneyCents(total)}</b></div>
            </div>
          </div>
          {who === "sub" && pay.status === "accepted" && (signIns ?? 0) > 0 && pay.lines.length > 0 && (
            <p className={styles.hint}>{t("Changing these lines here counts as agreed with them, say on the phone. To ask them first, use Change price.")}</p>
          )}
          <FormError error={updateLine.error ?? addLine.error ?? removeLine.error} />
        </div>

        <VisitPicker
          visits={shownVisits}
          covered={covered}
          disabled={!editable || toggleVisit.isPending}
          onToggle={(id, on) => toggleVisit.mutate({ id, on })}
          hint={editable ? visitsHint(who, signIns, pay.status === "accepted") : undefined}
        />
        <FormError error={toggleVisit.error} />

        <Field label={who === "sub" ? t("Notes for them") : t("Notes")} optional hint={who === "sub" ? (waiting ? t("They see these with the offer. Withdraw it to change them.") : t("They see these with the offer and their price.")) : undefined}>
          <textarea
            className="textarea"
            rows={2}
            maxLength={2000}
            value={notes}
            disabled={waiting}
            onChange={(e) => {
              save.edited();
              setNotes(e.target.value);
            }}
            onBlur={() => {
              if (notes.trim() !== (pay.notes ?? "")) void save.track(saveNotes.mutateAsync(notes.trim() || null));
              else unchanged();
            }}
          />
        </Field>

        {who === "sub" && pay.status === "draft" && signIns === 0 && (
          <p className={styles.hint}><T text="They don't sign in, so there's no offer to send them. Agree it with them on the phone and press Agree, or give them a sign-in on <link>their page</link>." link={(s) => <Link to={`/subs/${pay.subcontractor_id}`}>{s}</Link>} /></p>
        )}
        <FormError error={act.error ?? saveNotes.error} />
        <div className="form-actions">
          {hasMore && (
            <Menu
              label={t("More for this pay")}
              title={name}
              align="start"
              triggerClassName={cx("btn btn-icon", styles.footMore)}
              items={more}
            />
          )}
          {act.isPending && ["cancel", "delete", "unpaid", "withdraw"].includes(act.variables ?? "") && <Spinner size={16} label={t("Working…")} />}
          <span className="grow" />
          <Button onClick={onClose}>{t("Close")}</Button>
          {secondary.map((a) => (
            <Button key={a} icon={a === "change" ? "edit" : "check"} loading={act.isPending && act.variables === a} disabled={a === "accept" && pay.lines.length === 0} onClick={() => run(a)}>{label(a)}</Button>
          ))}
          {primary.map((a) => (
            <Button key={a} variant="primary" icon={a === "send" ? "send" : a === "other" ? "users" : a === "paid" ? "dollar" : "check"} loading={act.isPending && act.variables === a} disabled={(a === "accept" || a === "send") && pay.lines.length === 0} onClick={() => run(a)}>{label(a)}</Button>
          ))}
        </div>
      </div>
      {dialog === "done" && <DoneDialog pay={pay} suggested={lastDone ?? today} onClose={() => setDialog(null)} onSaved={refresh} />}
      {dialog === "rates" && pay.user_id && <TeamRatesDialog userId={pay.user_id} name={name} onClose={() => setDialog(null)} />}
      {dialog === "send" && (
        <SendOfferDialog
          pay={pay}
          name={name}
          jobTitle={job.title}
          dates={visits.filter((v) => covered.includes(v.id) && v.status !== "cancelled").map((v) => v.scheduled_on)}
          warning={insurance}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "change" && <ChangePriceDialog pay={pay} name={name} warning={insurance} onClose={() => setDialog(null)} />}
      {dialog === "paid" && <MarkPaidDialog pays={[{ id: pay.id, total: pay.total, label: t("{name}, job #{number}", { name, number: job.number }) } satisfies ToPay]} onClose={() => setDialog(null)} />}
    </Dialog>
  );
}

/** One line: description, quantity × rate and the amount. Each field saves when it loses focus (`onUnchanged` when there's nothing to save). */
function LineRow({ line, editable, draft, note, saving, onDraft, onSave, onUnchanged, onRemove }: {
  line: PayLine;
  editable: boolean;
  draft: LineDraft | undefined;
  note: { text: string; check: boolean } | null;
  saving: boolean;
  onDraft: (d: LineDraft) => void;
  onSave: (patch: Partial<{ description: string; quantity: number; rate: number }>) => void;
  onUnchanged: () => void;
  onRemove: () => void;
}) {
  const [problem, setProblem] = useState<{ text: string; field: "description" | "quantity" | "rate" } | null>(null);
  const d = draft ?? draftOf(line);
  const commit = () => {
    if (!draft) return;
    const change = lineChange(line, draft);
    setProblem(change.problem === null ? null : { text: change.problem, field: change.field });
    if (change.patch && Object.keys(change.patch).length) onSave(change.patch);
    else if (change.patch) onUnchanged();
  };
  const amount = draft ? draftAmount(draft) : Number(line.amount);
  const unit = line.basis === "per_unit" ? line.unit : line.basis === "per_day" ? "day" : "job";
  const noteLine = note && <span className={styles.note} data-check={note.check || undefined}>{note.check && <Icon name="alert" size={12} />}{note.text}</span>;
  if (!editable) {
    return (
      <div className={styles.lineRead}>
        <span className={styles.desc}><span>{line.description}</span>{noteLine}</span>
        <span className={styles.how}>{quantityWords(line.quantity, unit)} × {formatRate(line.rate)}</span>
        <span className={styles.amount}>{formatMoneyCents(Number(line.amount))}</span>
      </div>
    );
  }
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => e.key === "Enter" && e.currentTarget.blur();
  return (
    // On a phone the description has the line to itself, and the quantity, rate and amount share the next.
    <div className={styles.line} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && commit()}>
      <span className={styles.desc}>
        <input className="input input-sm" value={d.description} maxLength={200} aria-label={t("Description")} onChange={(e) => onDraft({ ...d, description: e.target.value })} onKeyDown={onKey} />
        {noteLine}
        {problem && <span className="field-error" role="alert">{t(problem.text)}</span>}
      </span>
      <span className={styles.qty}>
        <DecimalInput className="input input-sm tabular" inputMode="decimal" value={d.quantity} aria-label={t("Quantity for {description}", { description: line.description })} aria-invalid={problem?.field === "quantity" || undefined} onChange={(e) => onDraft({ ...d, quantity: e.target.value.replace(/[^0-9.]/g, "") })} onKeyDown={onKey} />
        <span>{quantityWords(Number(d.quantity) || 0, unit).replace(/^[\d.,]+ /, "")}</span>
      </span>
      <span className={cx("input-group", styles.rate)}>
        <span className="addon">{currencySymbol()}</span>
        <DecimalInput className="input input-sm tabular" style={{ paddingLeft: 22 }} inputMode="decimal" value={d.rate} aria-label={t("Rate for {description}", { description: line.description })} aria-invalid={problem?.field === "rate" || undefined} onChange={(e) => onDraft({ ...d, rate: e.target.value.replace(/[^0-9.]/g, "") })} onKeyDown={onKey} />
      </span>
      <span className={styles.amount}>{saving ? <Skeleton width={60} style={{ marginLeft: "auto" }} /> : amount === null ? null : formatMoneyCents(amount)}</span>
      <Button className={styles.remove} size="sm" variant="ghost" icon="trash" aria-label={t("Remove {description}", { description: line.description })} onClick={onRemove} />
    </div>
  );
}

/** Mark work done: on the day it finished (the last visit's, or today), never later than today. */
function DoneDialog({ pay, suggested, onClose, onSaved }: { pay: JobPay; suggested: string; onClose: () => void; onSaved: () => void }) {
  const session = useSession();
  const today = todayIn(session.company.timezone);
  const [day, setDay] = useState(suggested > today ? today : suggested);
  const save = useMutation({
    meta: { inline: true, success: t("Work marked done") },
    mutationFn: () => markPayDone(pay.id, day),
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  const team = !pay.subcontractor_id;
  return (
    <Dialog open onClose={onClose} title={t("Mark work done")} size="sm" description={team ? t("It goes into their pay period for that day.") : t("It's then owed, until you mark it paid.")}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t("Work finished on")}><input className="input" type="date" value={day} max={today} onChange={(e) => e.target.value && setDay(e.target.value)} required /></Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="check" loading={save.isPending}>{t("Mark work done")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Whether the person handles any job pay: a sub's (the subs area) or a team member's (job costs). */
export const seesJobPay = (session: Parameters<typeof handlesSubPay>[0]) => handlesSubPay(session) || handlesTeamPay(session);
