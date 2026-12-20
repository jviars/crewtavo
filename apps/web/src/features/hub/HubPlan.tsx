/**
 * A client's plan (membership) on their Client Hub home, docs/memberships.md: its name, when it
 * renews or ends and what it costs, the visits done and left this term as steps (a 6-step program
 * shows six), what's included and the member prices, and Cancel when the business lets clients
 * cancel online. Cancelling stops the renewal: the plan runs to the end of the term it's in.
 */
import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { dateLocale, formatMoneyCents } from "@/lib/format";
import { toast } from "@/lib/toast";
import { t } from "@/lib/i18n";

/** As the server's services/memberships.ts sends it. Servers before memberships send none. */
export interface HubMembership {
  id: string;
  plan: string | null;
  description: string | null;
  included: Array<{ name: string | null; count: number }>;
  visits: { included: number; used: number; left: number };
  next_visit: string | null;
  term_starts_on: string;
  term_ends_on: string;
  renews: boolean;
  /** Left out (null, empty) on an office copy by someone who doesn't see the money. */
  discount_percent: number | null;
  member_prices: Array<{ name: string | null; price: number }>;
  price: number | null;
  billing: "monthly" | "term" | null;
  can_cancel: boolean;
}

type Fetch = <T>(path: string, body?: unknown) => Promise<T>;

const longDay = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(dateLocale(), { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
const shortDay = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(dateLocale(), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
/** The day after the term's last: when the next term starts. */
const dayAfter = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const termMonths = (m: HubMembership) => Math.round((Date.parse(`${dayAfter(m.term_ends_on)}T12:00:00Z`) - Date.parse(`${m.term_starts_on}T12:00:00Z`)) / (30.44 * 86_400_000));
const termCost = (m: HubMembership, price: number) => {
  if (m.billing === "monthly") return t("{price} a month", { price: formatMoneyCents(price) });
  const months = termMonths(m);
  if (months === 12) return t("{price} for a year", { price: formatMoneyCents(price) });
  if (months === 1) return t("{price} for a month", { price: formatMoneyCents(price) });
  return t("{price} for {count} months", { price: formatMoneyCents(price), count: months });
};

export function PlanCard({ token, membership: m, preview, company, hubFetch, onChanged }: { token: string; membership: HubMembership; preview?: boolean; company: string; hubFetch: Fetch; onChanged: () => void }) {
  const [cancelling, setCancelling] = useState(false);
  const steps = m.visits.included;
  const done = Math.min(m.visits.used, steps);
  const cost = m.price !== null ? termCost(m, m.price) : null;
  const planName = m.plan ?? t("Your plan");
  const perks = [
    ...m.included.map((i) => {
      const name = i.name ?? t("Service");
      return { key: `i:${i.name ?? "missing"}`, text: i.count > 1 ? t("{name} · {count} times", { name, count: i.count }) : name };
    }),
    ...m.member_prices.map((p) => ({ key: `p:${p.name ?? "missing"}`, text: t("{name} at {price}, a member's price", { name: p.name ?? t("Service"), price: formatMoneyCents(p.price) }) })),
    ...(m.discount_percent ? [{ key: "pct", text: t("{percent}% off other services", { percent: Number(m.discount_percent) }) }] : []),
  ];
  return (
    <article className="hub-card hub-plan" aria-label={t("Your plan: {plan}", { plan: planName })}>
      <div className="hub-plan-head">
        <span className="hub-plan-mark" aria-hidden><Icon name="star" size={18} /></span>
        <span className="hub-plan-name">
          <strong className="hub-title">{planName}</strong>
          {/* Two lines rather than "·" between them, which a phone wraps onto a line of its own. */}
          <span className="hub-sub">{m.renews ? t("Renews {date}", { date: longDay(dayAfter(m.term_ends_on)) }) : t("Ends {date}", { date: longDay(m.term_ends_on), context: "plan" })}</span>
          {cost && <span className="hub-sub">{cost}</span>}
        </span>
        <span className="hub-tag" data-tone={m.renews ? "brand" : undefined}>{m.renews ? t("Member", { context: "plan" }) : t("Not renewing")}</span>
      </div>

      {steps > 0 && (
        <div className="hub-plan-use">
          <div className="hub-plan-count">
            <strong>{t("{done} of {steps}", { done, steps })}</strong>
            <span>{m.visits.left === 0 ? t("visits done this term") : t("visits done · {count} to go", { count: m.visits.left })}</span>
          </div>
          {steps <= 12 ? (
            <ol className="hub-plan-steps" aria-hidden>{Array.from({ length: steps }, (_, i) => <li key={i} data-done={i < done || undefined} />)}</ol>
          ) : (
            <div className="hub-plan-bar" aria-hidden><span style={{ width: `${(done / steps) * 100}%` }} /></div>
          )}
          {m.next_visit && <span className="hub-sub">{t("Next visit {date}", { date: shortDay(m.next_visit) })}</span>}
        </div>
      )}

      {perks.length > 0 && (
        <ul className="hub-plan-perks" aria-label={t("What's included")}>
          {perks.map((p) => <li key={p.key}><Icon name="check" size={16} />{p.text}</li>)}
        </ul>
      )}
      {m.description && <p className="hub-plan-about">{m.description}</p>}

      {m.can_cancel && (
        <button type="button" className="hub-link hub-link-start" disabled={preview} onClick={() => setCancelling(true)}>{t("Cancel my plan")}</button>
      )}
      {cancelling && <CancelPlan token={token} membership={m} company={company} hubFetch={hubFetch} onClose={() => setCancelling(false)} onDone={onChanged} />}
    </article>
  );
}

function CancelPlan({ token, membership: m, company, hubFetch, onClose, onDone }: { token: string; membership: HubMembership; company: string; hubFetch: Fetch; onClose: () => void; onDone: () => void }) {
  const cancel = useMutation({
    mutationFn: () => hubFetch<{ ends_on: string }>(`${token}/memberships/${m.id}/cancel`, {}),
    onSuccess: (r) => {
      toast.success(t("Your plan won't renew"), { description: t("It runs to {date}. {company} has been told.", { date: longDay(r.ends_on ?? m.term_ends_on), company }) });
      onDone();
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={t("Cancel your plan?")} description={m.plan ?? t("Your plan")}>
      <form className="hub-dialog-form" onSubmit={(e: FormEvent) => { e.preventDefault(); cancel.mutate(); }}>
        <p className="hub-sub">
          {m.visits.left > 0
            ? t.plural(m.visits.left, {
                one: "Your plan stays on until {date}, with the visit left this term, and then ends instead of renewing.",
                other: "Your plan stays on until {date}, with the {count} visits left this term, and then ends instead of renewing.",
              }, { date: longDay(m.term_ends_on) })
            : t("Your plan stays on until {date}, and then ends instead of renewing.", { date: longDay(m.term_ends_on) })}
          {m.billing === "monthly" ? ` ${t("Monthly payments stop when it ends.")}` : ""}
        </p>
        <FormError error={cancel.error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Keep my plan")}</Button>
          <Button type="submit" variant="danger" loading={cancel.isPending}>{t("Cancel plan")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
