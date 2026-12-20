/**
 * A booking form that books priced services (a form with "Clients pick services" on): the price
 * list items to pick, what they come to, the deposit, and the page the client comes back to from
 * Stripe's. Prices are worked out here as the API books them (core bookOnline.ts). Card details are
 * only ever typed on Stripe's own page, never on this one.
 */
import { bookingPrice, measuredUnit, type BookableItem, type BookingPrice, type DepositKind } from "@crewtavo/core/bookOnline";
import type { OpenSlot } from "@crewtavo/core/slots";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { Icon } from "@/components/ui/Icon";
import { formatMoney, formatMoneyCents } from "@/lib/format";
import { publicFetch } from "@/lib/publicApi";
import { kit as k } from "../public/ClientKit";
import { t } from "@/lib/i18n";

export interface MenuItem {
  id: string;
  name: string;
  description: string | null;
  unit: string;
  price: number;
  taxable: boolean;
  every_weeks?: number | null;
  picture?: string | null;
}
/** What a form that books priced services offers (GET /public/forms/:company/:form, `menu`). */
export interface Menu {
  services: MenuItem[];
  /** The price list's "Add to every job" items: on every booking, as on every job. */
  every_job: MenuItem[];
  tax: { name: string; rate: number };
  minimum_charge: number | null;
  currency: string;
  /** Null when the form takes none, or the business has no Stripe to take it with. */
  deposit: { kind: DepositKind; value: number; least: number } | null;
  max: number;
}
/** A priced booking as the page it comes back to shows it: never who booked it. */
export interface BookingBack {
  id: string;
  status: "booked" | "held" | "released";
  confirmed: boolean;
  title: string;
  starts_at: string;
  ends_at: string;
  every_weeks: number | null;
  total: number;
  per_visit: number | null;
  deposit: number;
  paid: boolean;
  emailed: boolean;
  texted: boolean;
  calendar?: string;
}

/** "Every week", "Every 2 weeks"; null for one visit. */
export const bookingRepeat = (weeks: number | null | undefined) => (!weeks ? null : weeks === 1 ? t("Every week") : t("Every {count} weeks", { count: weeks }));
/** The same where a sentence already introduces it ("$45 a visit, every week"). */
export const bookingRepeatInText = (weeks: number | null | undefined) => (!weeks ? null : weeks === 1 ? t("every week") : t("every {count} weeks", { count: weeks }));

/** An amount as a price is written: "$45" when whole, "$45.50" when not. */
export const price = (n: number) => (Number.isInteger(n) ? formatMoney(n) : formatMoneyCents(n));
/** A unit after a price: "/ visit", "/ hr"; nothing for one of a thing. */
const per = (unit: string) => (!unit || ["ea", "each", "item", "job"].includes(unit.toLowerCase()) ? null : `/ ${unit}`);
const percent = (rate: number) => `${Number((rate * 100).toFixed(3))}%`;

const asItem = (s: MenuItem): BookableItem => ({ id: s.id, name: s.name, description: s.description, unit: s.unit, unit_price: s.price, taxable: s.taxable, every_weeks: s.every_weeks ?? null });

/** What the picked services come to, the same as the API will book them at. */
export function menuPrice(menu: Menu, picked: readonly string[]): BookingPrice | null {
  const items = menu.services.filter((s) => picked.includes(s.id));
  if (!items.length) return null;
  return bookingPrice(items.map(asItem), { everyJob: menu.every_job.map(asItem), settings: { minimum_charge: menu.minimum_charge }, taxRate: menu.tax.rate, deposit: menu.deposit });
}

/** A list of things the client is offered, in Spanish with its final "y" while English keeps the compact comma list the page already had. */
const clientItems = (items: readonly string[]) => (items.length <= 1 || t.locale !== "es" ? items.join(", ") : t("{others} and {last}", { others: items.slice(0, -1).join(", "), last: items.at(-1) }));

/**
 * A promo code's offer as check_promo_code writes it ("10% off: Spring deal", "$20.00 off"), with
 * only its fixed words translated. The description after the colon is the business's own text.
 */
export function clientPromoOfferText(offer: string): string {
  const match = /^([^:]+? off)(?:: ([\s\S]*))?$/.exec(offer);
  if (!match) return offer;
  const amount = match[1]!.slice(0, -4);
  const base = amount.endsWith("%") ? t("{percent}% off", { percent: amount.slice(0, -1) }) : t("{amount} off", { amount });
  return match[2] !== undefined ? t("{offer}: {description}", { offer: base, description: match[2] }) : base;
}

/** Picking a service, or putting it back. One that repeats on another schedule takes the place of the one picked: a booking repeats one way. */
export function toggleService(menu: Menu, picked: readonly string[], id: string): string[] {
  if (picked.includes(id)) return picked.filter((p) => p !== id);
  const weeks = menu.services.find((s) => s.id === id)?.every_weeks ?? null;
  const kept = weeks ? picked.filter((p) => { const other = menu.services.find((s) => s.id === p)?.every_weeks; return !other || other === weeks; }) : [...picked];
  return kept.length >= menu.max ? kept : [...kept, id];
}

/** The services the form offers, each with its price; picked ones are marked. */
export function ServicePicker({ menu, picked, onChange, invalid, disabled }: { menu: Menu; picked: string[]; onChange: (picked: string[]) => void; invalid: boolean; disabled: boolean }) {
  const errorId = useId();
  const full = picked.length >= menu.max;
  const schedules = new Set(menu.services.map((s) => s.every_weeks).filter(Boolean));
  return (
    <fieldset className={k.part} data-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}>
      <legend className={k.legend}>{t("What you'd like done")}</legend>
      {menu.services.length === 0 ? (
        <p className={k.note}>{t("Nothing can be booked online right now.")}</p>
      ) : (
        <ul className={k.services}>
          {menu.services.map((s) => {
            const on = picked.includes(s.id);
            const every = bookingRepeat(s.every_weeks);
            const unit = per(s.unit);
            return (
              <li key={s.id}>
                <button type="button" className={k.service} aria-pressed={on} disabled={disabled || (!on && full)} onClick={() => onChange(toggleService(menu, picked, s.id))}>
                  {s.picture && <img className={k.servicePic} src={s.picture} alt="" loading="lazy" />}
                  <span className={k.serviceText}>
                    <span className={k.serviceName}>{s.name}</span>
                    {s.description && <span className={k.serviceAbout}>{s.description}</span>}
                    {every && <span className={k.every}><Icon name="refresh" size={12} />{every}</span>}
                  </span>
                  <span className={k.servicePrice}>
                    {price(s.price)}
                    {unit && <small>{unit}</small>}
                  </span>
                  <span className={k.tick} aria-hidden="true"><Icon name="check" size={14} bold /></span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {schedules.size > 1 && <p className={k.note}>{t("Services that repeat on different schedules are booked one at a time.")}</p>}
      {menu.every_job.length > 0 && (
        <p className={k.note}>{t("Every visit includes {items}.", { items: clientItems(menu.every_job.map((s) => `${s.name} (${price(s.price)})`)) })}</p>
      )}
      {invalid && <span id={errorId} className="field-error" role="alert">{t("Pick what you'd like done.")}</span>}
    </fieldset>
  );
}

/** What the booking comes to: each line, the tax as the business charges it, and what's due now. */
export function PriceSummary({ menu, total }: { menu: Menu; total: BookingPrice }) {
  const id = useId();
  const every = bookingRepeat(total.every_weeks);
  const taxName = menu.tax.name.trim() === "Tax" ? t("Tax", { context: "invoice" }) : menu.tax.name;
  return (
    <section className={k.part} aria-labelledby={id}>
      <h2 id={id} className={k.legend}>{every ? t("Your first visit") : t("Your booking")}</h2>
      <dl className={k.receipt}>
        {total.lines.map((l) => {
          // Priced by a measure: one of its unit is what's booked, so the line says how much that is.
          const one = measuredUnit(l.unit);
          return (
            <div key={l.service_id}>
              <dt>{one ? t("{name} (1 {unit})", { name: l.name, unit: one }) : l.name}</dt>
              <dd>{formatMoneyCents(l.unit_price)}</dd>
            </div>
          );
        })}
        {total.minimum > 0 && <div><dt>{t("Minimum charge")}</dt><dd>{formatMoneyCents(total.minimum)}</dd></div>}
        {total.tax > 0 && <div><dt>{taxName} ({percent(menu.tax.rate)})</dt><dd>{formatMoneyCents(total.tax)}</dd></div>}
        <div className={k.sum}><dt>{t("Total")}</dt><dd>{formatMoneyCents(total.total)}</dd></div>
        {total.deposit > 0 && (
          <>
            <div className={k.due}><dt>{t("Deposit due now")}</dt><dd>{formatMoneyCents(total.deposit)}</dd></div>
            {total.later > 0 && <div><dt>{t("Due after the visit")}</dt><dd>{formatMoneyCents(total.later)}</dd></div>}
          </>
        )}
      </dl>
      {every && total.per_visit !== null && (
        <p className={k.then}><Icon name="refresh" size={16} />{t("Then {amount} a visit, {schedule}, billed after each one.", { amount: formatMoneyCents(total.per_visit), schedule: bookingRepeatInText(total.every_weeks) })}</p>
      )}
    </section>
  );
}

/** What was typed, kept while the client is on Stripe's page, so coming back without paying doesn't empty the form. */
export interface Draft {
  contact: { name: string; email: string; phone: string; line1: string; city: string; postal_code: string };
  answers: Record<string, unknown>;
  picked: string[];
  time: OpenSlot | null;
}
const draftKey = (path: string) => `crewtavo-booking:${path}`;
export function saveDraft(path: string, draft: Draft) {
  try {
    sessionStorage.setItem(draftKey(path), JSON.stringify(draft));
  } catch {
    // Storage off (private browsing, a frame): coming back starts afresh.
  }
}
export function readDraft(path: string): Draft | null {
  try {
    return JSON.parse(sessionStorage.getItem(draftKey(path)) ?? "null") as Draft | null;
  } catch {
    return null;
  }
}
export function dropDraft(path: string) {
  try {
    sessionStorage.removeItem(draftKey(path));
  } catch {
    // nothing kept
  }
}

/**
 * Back from Stripe's page (?booking=…&session=… once paid, ?booking=…&cancelled=1 when they left):
 * paid, it's booked (asked again for a minute while the payment goes through); left, the time is let go.
 */
export function useCameBack(path: string, params: URLSearchParams) {
  const id = params.get("booking") ?? "";
  const session = params.get("session") ?? "";
  const cancelled = params.get("cancelled") === "1";
  const back = useQuery({
    queryKey: ["booking-back", path, id, session, cancelled],
    enabled: Boolean(id && (session || cancelled)),
    retry: false,
    staleTime: Infinity,
    queryFn: () =>
      cancelled
        ? publicFetch<BookingBack>(`${path}/bookings/${encodeURIComponent(id)}/cancel`, {})
        : publicFetch<BookingBack>(`${path}/bookings/${encodeURIComponent(id)}?session=${encodeURIComponent(session)}`),
    refetchInterval: (q) => (!cancelled && q.state.data?.status === "held" && q.state.dataUpdateCount < 30 ? 2000 : false),
  });
  return { came: Boolean(id && (session || cancelled)), cancelled, back };
}
