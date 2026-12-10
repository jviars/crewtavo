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

/** As the server's services/memberships.ts sends it. Servers before memberships send none. */
export interface HubMembership {
  id: string;
  plan: string;
  description: string | null;
  included: Array<{ name: string; count: number }>;
  visits: { included: number; used: number; left: number };
  next_visit: string | null;
  term_starts_on: string;
  term_ends_on: string;
  renews: boolean;
  /** Left out (null, empty) on an office copy by someone who doesn't see the money. */
  discount_percent: number | null;
  member_prices: Array<{ name: string; price: number }>;
  price: number | null;
  billing: "monthly" | "term" | null;
  can_cancel: boolean;
}

type Fetch = <T>(path: string, body?: unknown) => Promise<T>;

const longDay = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(dateLocale(), { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
const shortDay = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(dateLocale(), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
/** The day after the term's last: when the next term starts. */
const dayAfter = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const termWords = (m: HubMembership) => {
  const months = Math.round((Date.parse(`${dayAfter(m.term_ends_on)}T12:00:00Z`) - Date.parse(`${m.term_starts_on}T12:00:00Z`)) / (30.44 * 86_400_000));
  return months === 12 ? "a year" : months === 1 ? "a month" : `${months} months`;
};

export function PlanCard({ token, membership: m, preview, company, hubFetch, onChanged }: { token: string; membership: HubMembership; preview?: boolean; company: string; hubFetch: Fetch; onChanged: () => void }) {
  const [cancelling, setCancelling] = useState(false);
  const steps = m.visits.included;
  const done = Math.min(m.visits.used, steps);
  const cost = m.price !== null ? `${formatMoneyCents(m.price)}${m.billing === "monthly" ? " a month" : ` for ${termWords(m)}`}` : null;
  const perks = [
    ...m.included.map((i) => ({ key: `i:${i.name}`, text: i.count > 1 ? `${i.name} · ${i.count} times` : i.name })),
    ...m.member_prices.map((p) => ({ key: `p:${p.name}`, text: `${p.name} at ${formatMoneyCents(p.price)}, a member's price` })),
    ...(m.discount_percent ? [{ key: "pct", text: `${Number(m.discount_percent)}% off other services` }] : []),
  ];
  return (
    <article className="hub-card hub-plan" aria-label={`Your plan: ${m.plan}`}>
      <div className="hub-plan-head">
        <span className="hub-plan-mark" aria-hidden><Icon name="star" size={18} /></span>
        <span className="hub-plan-name">
          <strong className="hub-title">{m.plan}</strong>
          {/* Two lines rather than "·" between them, which a phone wraps onto a line of its own. */}
          <span className="hub-sub">{m.renews ? `Renews ${longDay(dayAfter(m.term_ends_on))}` : `Ends ${longDay(m.term_ends_on)}`}</span>
          {cost && <span className="hub-sub">{cost}</span>}
        </span>
        <span className="hub-tag" data-tone={m.renews ? "brand" : undefined}>{m.renews ? "Member" : "Not renewing"}</span>
      </div>

      {steps > 0 && (
        <div className="hub-plan-use">
          <div className="hub-plan-count">
            <strong>{done} of {steps}</strong>
            <span>{m.visits.left === 0 ? "visits done this term" : `visits done · ${m.visits.left} to go`}</span>
          </div>
          {steps <= 12 ? (
            <ol className="hub-plan-steps" aria-hidden>{Array.from({ length: steps }, (_, i) => <li key={i} data-done={i < done || undefined} />)}</ol>
          ) : (
            <div className="hub-plan-bar" aria-hidden><span style={{ width: `${(done / steps) * 100}%` }} /></div>
          )}
          {m.next_visit && <span className="hub-sub">Next visit {shortDay(m.next_visit)}</span>}
        </div>
      )}

      {perks.length > 0 && (
        <ul className="hub-plan-perks" aria-label="What's included">
          {perks.map((p) => <li key={p.key}><Icon name="check" size={16} />{p.text}</li>)}
        </ul>
      )}
      {m.description && <p className="hub-plan-about">{m.description}</p>}

      {m.can_cancel && (
        <button type="button" className="hub-link hub-link-start" disabled={preview} onClick={() => setCancelling(true)}>Cancel my plan</button>
      )}
      {cancelling && <CancelPlan token={token} membership={m} company={company} hubFetch={hubFetch} onClose={() => setCancelling(false)} onDone={onChanged} />}
    </article>
  );
}

function CancelPlan({ token, membership: m, company, hubFetch, onClose, onDone }: { token: string; membership: HubMembership; company: string; hubFetch: Fetch; onClose: () => void; onDone: () => void }) {
  const cancel = useMutation({
    mutationFn: () => hubFetch<{ ends_on: string }>(`${token}/memberships/${m.id}/cancel`, {}),
    onSuccess: (r) => {
      toast.success("Your plan won't renew", { description: `It runs to ${longDay(r.ends_on ?? m.term_ends_on)}. ${company} has been told.` });
      onDone();
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title="Cancel your plan?" description={m.plan}>
      <form className="hub-dialog-form" onSubmit={(e: FormEvent) => { e.preventDefault(); cancel.mutate(); }}>
        <p className="hub-sub">
          Your plan stays on until {longDay(m.term_ends_on)}
          {m.visits.left > 0 ? `, with the ${m.visits.left === 1 ? "visit" : `${m.visits.left} visits`} left this term` : ""}, and then ends instead of renewing.
          {m.billing === "monthly" ? " Monthly payments stop when it ends." : ""}
        </p>
        <FormError error={cancel.error} />
        <div className="form-actions">
          <Button onClick={onClose}>Keep my plan</Button>
          <Button type="submit" variant="danger" loading={cancel.isPending}>Cancel plan</Button>
        </div>
      </form>
    </Dialog>
  );
}
