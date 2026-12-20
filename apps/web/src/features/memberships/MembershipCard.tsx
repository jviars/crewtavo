/**
 * A client's plans on their page, docs/memberships.md: the plan they're on, when it renews or ends,
 * the visits done and left this term and the next one, and the plans they were on. The office with
 * invoices adds them to a plan (here, or from an approved quote), stops or restarts the renewal, or
 * ends a plan now. Joining makes the plan's job (its billing, and its visits when it has a
 * schedule) through the API; the job is linked from here.
 */
import { buildSimpleRule, parseSimpleRule } from "@crewtavo/core/recurrence";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { RelatedList, RelatedRow, Section } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { api, supabase, unwrap } from "@/lib/api";
import { addDaysIso, addressLine, formatDate, formatDay, formatMoneyCents, todayIn } from "@/lib/format";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { RecurrenceEditor, type Recurrence } from "../jobs/RecurrenceEditor";
import { clientMembershipsKey, clientMembershipsQuery, dayAfter, includedCount, membershipPlanName, planPriceWords, plansQuery, type ClientMembership, type Plan } from "./plans";
import styles from "./memberships.module.css";
import { msg, t } from "@/lib/i18n";

interface ClientLike {
  id: string;
  display_name: string;
  properties: Array<{ id: string; line1: string | null; line2?: string | null; city?: string | null; region?: string | null; postal_code?: string | null }>;
}

/** "Member" by the client's name, while they're on a plan (its name on hover). */
export function MemberChip({ clientId }: { clientId: string }) {
  const memberships = useQuery(clientMembershipsQuery(clientId));
  const active = memberships.data?.filter((m) => m.status === "active") ?? [];
  if (!active.length) return null;
  return (
    <span className="chip chip-green" title={active.map((m) => membershipPlanName(m.plan)).join(", ")}>
      <Icon name="star" size={13} />
      {active.length === 1 ? t("Member · {plan}", { plan: membershipPlanName(active[0]!.plan) }) : t.plural(active.length, { one: "Member · {count} plan", other: "Member · {count} plans" })}
    </span>
  );
}

const endWords: Record<string, string> = { lapsed: msg("didn't renew"), office: msg("ended by the office"), client: msg("cancelled from their Client Hub") };

/**
 * The client page's Membership section. `canManage`: the office with invoices, who add, renew and
 * end plans and see what they cost. Shows nothing when they've never been on a plan and the
 * business sells none (or the person can't add one).
 */
export function MembershipCard({ client, canManage, quoteId }: { client: ClientLike; canManage: boolean; quoteId?: string }) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const memberships = useQuery(clientMembershipsQuery(client.id));
  const plans = useQuery({ ...plansQuery(company.id), enabled: canManage });
  const [adding, setAdding] = useState(false);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: clientMembershipsKey(client.id) });
    void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === "jobs" || (q.queryKey[0] === "client" && q.queryKey[1] === client.id) });
  };
  const renews = useMutation({
    meta: { success: (_: unknown, v: { renews: boolean }) => (v.renews ? t("It renews at the end of the term") : t("It ends with this term")) },
    mutationFn: ({ id, renews }: { id: string; renews: boolean }) => api.post(`/memberships/${id}/renews`, { renews }),
    onSettled: refresh,
  });
  const end = useMutation({
    meta: { success: t("Plan ended") },
    mutationFn: (id: string) => api.post(`/memberships/${id}/end`),
    onSettled: refresh,
  });

  const offered = (plans.data ?? []).filter((p) => !p.archived_at);
  const section = (body: ReactNode) => (
    <Section title={t("Membership")} action={canManage && offered.length > 0 && <button type="button" onClick={() => setAdding(true)}>{t("Add to a plan")}</button>}>
      {body}
      {adding && <EnrollDialog client={client} plans={offered} quoteId={quoteId} onClose={() => setAdding(false)} onDone={refresh} />}
    </Section>
  );
  if (memberships.isPending) return section(<div aria-busy="true" className={styles.loading}><Skeleton width="60%" /><Skeleton width="40%" /></div>);
  if (memberships.error) return section(<ErrorState compact title={t("Plans couldn't load")} error={memberships.error} onRetry={() => memberships.refetch()} />);
  const active = memberships.data.filter((m) => m.status === "active");
  const past = memberships.data.filter((m) => m.status !== "active");
  if (!active.length && !past.length && !(canManage && offered.length)) return null;

  const askEnd = async (m: ClientMembership) => {
    const ok = await confirm({
      title: t("End {plan} now?", { plan: membershipPlanName(m.plan) }),
      body: t("{client} stops being a member today: their plan's visits after today come off the schedule, and it isn't billed again. Invoices already made stay as they are.", { client: client.display_name }),
      confirmLabel: t("End it now"),
      danger: true,
    });
    if (ok) end.mutate(m.id);
  };

  return section(
    <>
      {active.length === 0 && <p className={styles.none}>{t("Not on a plan.")}</p>}
      {active.map((m) => (
        <div key={m.id} className={styles.plan}>
          <div className={styles.planHead}>
            <div className={styles.planName}>
              {m.job_id ? <Link to={`/jobs/${m.job_id}`}>{membershipPlanName(m.plan)}</Link> : <strong>{membershipPlanName(m.plan)}</strong>}
              <span className={styles.planWhen}>
                {(() => {
                  const renewal = m.renews
                    ? t("Renews {date}", { date: formatDate(dayAfter(m.term_ends_on)) })
                    : m.client_cancelled_at
                      ? t("Ends {date}, cancelled from their Client Hub", { date: formatDate(m.term_ends_on) })
                      : t("Ends {date}, won't renew", { date: formatDate(m.term_ends_on) });
                  if (!canManage) return renewal;
                  const price = m.billing === "monthly" ? t("{price} a month", { price: formatMoneyCents(m.price) }) : t("{price} a term", { price: formatMoneyCents(m.price) });
                  return t("{renewal} · {price}", { renewal, price });
                })()}
              </span>
            </div>
            {canManage && (
              <Menu
                label={t("More for {plan}", { plan: membershipPlanName(m.plan) })}
                title={membershipPlanName(m.plan)}
                triggerClassName="btn btn-sm btn-ghost btn-icon"
                items={[
                  m.renews
                    ? { label: t("Don't renew"), icon: "x", onSelect: () => renews.mutate({ id: m.id, renews: false }) }
                    : { label: t("Renew at the end of the term"), icon: "refresh", onSelect: () => renews.mutate({ id: m.id, renews: true }) },
                  { separator: true },
                  { label: t("End it now"), icon: "stop", danger: true, onSelect: () => void askEnd(m) },
                ]}
              />
            )}
          </div>
          <Usage m={m} />
        </div>
      ))}
      {past.length > 0 && (
        <RelatedList label={t("Past plans")} className={styles.past}>
          {past.map((m) => (
            <RelatedRow key={m.id} to={m.job_id ? `/jobs/${m.job_id}` : undefined} title={membershipPlanName(m.plan)} sub={[t("{from} to {to}", { from: formatDate(m.starts_on), to: formatDate(m.ended_on ?? m.term_ends_on) }), endWords[m.end_reason ?? ""] ? t(endWords[m.end_reason ?? ""]!) : null]} />
          ))}
        </RelatedList>
      )}
    </>,
  );
}

/** Visits done and left this term, as steps when there are a few, and the next one. */
function Usage({ m }: { m: ClientMembership }) {
  const u = m.usage;
  if (!u || u.included === 0) return u?.next_visit ? <span className={styles.usageLine}>{t("Next visit {date}", { date: formatDay(`${u.next_visit}T12:00:00`) })}</span> : null;
  const done = Math.min(u.used, u.included);
  const left = Math.max(0, u.included - u.used);
  return (
    <div className={styles.usage}>
      {u.included <= 12 && (
        <ol className={styles.steps} aria-hidden>{Array.from({ length: u.included }, (_, i) => <li key={i} data-done={i < done || undefined} />)}</ol>
      )}
      <span className={styles.usageLine}>
        {(() => {
          let line = t.plural(u.included, { one: "{done} of {included} visits done", other: "{done} of {included} visits done" }, { done, included: u.included });
          if (left) line = t("{line}, {left}", { line, context: "membership usage", left: t.plural(left, { one: "{count} left", other: "{count} left" }, { count: left }) });
          if (u.next_visit) return t("{line} · next {date}", { line, date: formatDay(`${u.next_visit}T12:00:00`) });
          return left > 0 && u.scheduled === 0 ? t("{line} · none scheduled", { line }) : line;
        })()}
      </span>
    </div>
  );
}

/** The last day of a term that starts on `start` and runs `months` months. */
export function termEnd(start: string, months: number): string {
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return addDaysIso(target.toISOString().slice(0, 10), -1);
}

/** Today, or for a plan billed monthly started on the 29th to the 31st, the 1st of next month (each month needs its billing day). */
function firstStart(today: string, plan: Plan | undefined) {
  if (plan?.billing !== "monthly" || Number(today.slice(8, 10)) <= 28) return today;
  const [y, m] = today.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
}

/** Add the client to a plan: which one, where, from when, and when its visits come. */
export function EnrollDialog({ client, plans, quoteId, onClose, onDone }: { client: ClientLike; plans: Plan[]; quoteId?: string; onClose: () => void; onDone: () => void }) {
  const { company } = useSession();
  const today = todayIn(company.timezone);
  const [planId, setPlanId] = useState(plans[0]?.id ?? "");
  const plan = plans.find((p) => p.id === planId);
  const [propertyId, setPropertyId] = useState(client.properties[0]?.id ?? "");
  const start0 = firstStart(today, plans[0]);
  const [schedule, setSchedule] = useState(Boolean(plans[0] && includedCount(plans[0].items) > 0));
  const [rec, setRec] = useState<Recurrence>({ rule: buildSimpleRule({ ...parseSimpleRule("FREQ=MONTHLY"), monthDay: Math.min(28, Number(start0.slice(8, 10))) }), months: null, starts_on: start0, ends_on: null });
  const [time, setTime] = useState("");
  const [crewId, setCrewId] = useState("");
  const crews = useQuery({
    queryKey: ["crews", company.id],
    queryFn: async () => unwrap(await supabase().from("crews").select("id, name").eq("company_id", company.id).eq("active", true).order("name")),
  });
  const startsOn = rec.starts_on;
  const lateDay = plan?.billing === "monthly" && Number(startsOn.slice(8, 10)) > 28;

  const pickPlan = (id: string) => {
    setPlanId(id);
    const next = plans.find((p) => p.id === id);
    setSchedule(Boolean(next && includedCount(next.items) > 0));
    if (next?.billing === "monthly" && Number(rec.starts_on.slice(8, 10)) > 28) setRec({ ...rec, starts_on: firstStart(rec.starts_on, next) });
  };

  const save = useMutation({
    meta: { inline: true },
    mutationFn: () =>
      api.post<{ id: string; job_id: string; invoice_id: string | null; visits: number }>("/memberships", {
        plan_id: planId,
        client_id: client.id,
        property_id: propertyId || undefined,
        starts_on: startsOn,
        quote_id: quoteId,
        ...(schedule ? { rule: rec.rule, active_months: rec.months ?? undefined, visit_start_time: time || undefined, crew_id: crewId || undefined } : {}),
      }),
    onSuccess: (r) => {
      toast.success(t("{client} joined {plan}", { client: client.display_name, plan: plan?.name ?? t("the plan", { context: "membership" }) }), {
        description: [
          r.visits ? t.plural(r.visits, { one: "{count} visit on the schedule.", other: "{count} visits on the schedule." }) : schedule ? null : t("No visits scheduled: add them on the plan's job."),
          r.invoice_id ? t("The term's invoice is ready to send.") : plan?.billing === "monthly" ? t("Billed monthly from the plan's job.") : null,
        ].filter(Boolean).join(" "),
      });
      onDone();
      onClose();
    },
  });

  return (
    <Dialog open onClose={onClose} title={t("Add {client} to a plan", { client: client.display_name })} size="lg">
      <form className={styles.form} onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <div className={styles.pair}>
          <Field label={t("Plan", { context: "membership" })}>
            <Select className="select" value={planId} onChange={(e) => pickPlan(e.target.value)} required>
              {plans.map((p) => <option key={p.id} value={p.id}>{p.name} · {planPriceWords(p.price, p.billing, p.term_months)}</option>)}
            </Select>
          </Field>
          {client.properties.length > 0 && (
            <Field label={t("Property")}>
              <Select className="select" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
                {client.properties.map((p) => <option key={p.id} value={p.id}>{addressLine(p)}</option>)}
              </Select>
            </Field>
          )}
        </div>
        {plan && (
          <p className="set-note">
            {plan.billing === "monthly"
              ? t("Billed {price} on the plan's job, charged with autopay when {client} has it.", { price: planPriceWords(plan.price, plan.billing, plan.term_months), client: client.display_name })
              : t("An invoice for {price} is made now, ready to send.", { price: planPriceWords(plan.price, plan.billing, plan.term_months) })}
            {" "}
            {plan.renewal === "auto"
              ? t("The term runs to {date}, then renews.", { date: formatDate(termEnd(startsOn, plan.term_months)) })
              : t("The term runs to {date}, then ends.", { date: formatDate(termEnd(startsOn, plan.term_months)) })}
            {plan.discount_percent ? ` ${t("Members get {percent}% off other work.", { percent: plan.discount_percent })}` : ""}
          </p>
        )}

        <label className="switch-row"><input type="checkbox" className="switch" checked={schedule} onChange={(e) => setSchedule(e.target.checked)} />{t("Put its visits on the schedule")}</label>
        {schedule ? (
          <>
            <RecurrenceEditor value={rec} onChange={setRec} startLabel={t("Starts")} endsWith={plan ? t("With the term, {date}", { date: formatDate(termEnd(startsOn, plan.term_months)) }) : undefined} />
            <div className={styles.pair}>
              <Field label={t("Time")} optional><input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
              <Field label={t("Crew")} optional>
                <Select className="select" value={crewId} onChange={(e) => setCrewId(e.target.value)}>
                  <option value="">{t("Not picked yet")}</option>
                  {(crews.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
            </div>
          </>
        ) : (
          <Field label={t("Starts")}>
            <input className="input" type="date" value={startsOn} min={addDaysIso(today, -31)} onChange={(e) => setRec({ ...rec, starts_on: e.target.value })} required />
          </Field>
        )}
        {lateDay && <p className="text-danger" role="alert">{t("A plan billed monthly starts on the 1st to the 28th, so each month has its billing day.")}</p>}

        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" icon="star" loading={save.isPending} disabled={!plan || lateDay}>{t("Add to plan")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
