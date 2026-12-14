/**
 * The discount lines in a quote's or invoice's totals: a promo code (applied, or a box to enter
 * one) or a plain dollar discount. The database checks each code's rules and recalculates totals.
 */
import { translateError } from "@crewtavo/core/i18n/patterns";
import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { api } from "@/lib/api";
import { formatMoneyCents } from "@/lib/format";
import { offerLabel } from "../marketing/PromoCodes";
import { getLocale, T, t } from "@/lib/i18n";

/** `every_visit`: on a quote, whether it comes off every visit of recurring work or once (older pages leave it out). */
export type AppliedPromo = { code: string; kind: string; value: number; description: string | null; every_visit?: boolean | null } | null;

/** A sentence carried on after a colon, as the sentence it is. */
const lowerFirst = (sentence: string) => `${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`;

export function DiscountRows({
  kind,
  id,
  promo,
  discount,
  subtotal,
  canEditDiscount,
  canChangePromo,
  suggestedCode,
  suggestedFrom = "booking",
  rejected,
  onSaveDiscount,
  onEditDiscount,
  onUnchangedDiscount,
  onChanged,
}: {
  kind: "quote" | "invoice";
  id: string;
  promo: AppliedPromo;
  discount: number;
  subtotal: number;
  /** A plain dollar discount can be typed in (drafts). */
  canEditDiscount: boolean;
  /** A promo code can be added or removed (the database has the final say). */
  canChangePromo: boolean;
  /** A code the client typed on the booking form or a website form, not applied yet. */
  suggestedCode?: string | null;
  /** Where they typed it: a booking form (or the Client Hub), or a website form. */
  suggestedFrom?: "booking" | "website";
  /** A code they typed on a website form that wasn't valid, and why: shown, with no Apply. */
  rejected?: { code: string; problem: string | null } | null;
  onSaveDiscount: (amount: number) => void;
  /** Each keystroke in the discount, for the page's save status. */
  onEditDiscount?: () => void;
  /** The discount left without a change (or with one it turned down), for the page's save status. */
  onUnchangedDiscount?: () => void;
  onChanged: () => void;
}) {
  const [entering, setEntering] = useState(false);
  const [code, setCode] = useState("");
  const path = `/${kind === "quote" ? "quotes" : "invoices"}/${id}/promo`;
  const apply = useMutation({
    meta: { inline: true, success: (r: { code: string }) => t("{code} applied", { code: r.code }), tone: kind },
    mutationFn: (value: string) => api.post<{ code: string; discount_amount: number }>(path, { code: value }),
    onSuccess: () => {
      setEntering(false);
      setCode("");
      onChanged();
    },
  });
  const remove = useMutation({
    meta: { success: t("Promo code removed"), tone: kind },
    mutationFn: () => api.delete(path),
    onSuccess: onChanged,
  });
  const shown = Math.min(discount, Math.max(subtotal, 0));

  if (promo) {
    return (
      <div className="line" style={{ alignItems: "flex-start" }}>
        <span className="promo-applied">
          <span className="promo-code">{promo.code}</span>
          <span className="muted small">{kind === "quote" && promo.every_visit != null ? (promo.every_visit ? t("{offer} · off every visit", { offer: offerLabel(promo) }) : t("{offer} · one-time discount", { offer: offerLabel(promo) })) : offerLabel(promo)}</span>
          {canChangePromo && <Button size="sm" variant="ghost" loading={remove.isPending} onClick={() => remove.mutate()}>{t("Remove")}</Button>}
        </span>
        <span className="nowrap">−{formatMoneyCents(shown)}</span>
      </div>
    );
  }

  return (
    <>
      {(canEditDiscount || discount > 0) && (
        <div className="line">
          <span>{t("Discount")}</span>
          {canEditDiscount ? <MoneyInput label={t("Discount")} value={discount} max={Math.max(subtotal, 0)} onSave={onSaveDiscount} onEdit={onEditDiscount} onUnchanged={onUnchangedDiscount} /> : <span>−{formatMoneyCents(shown)}</span>}
        </div>
      )}
      {canChangePromo && suggestedCode && !entering && (
        <div className="callout callout-info" style={{ margin: "4px 0", padding: "8px 10px" }}>
          <div className="grow small">{suggestedFrom === "website" ? <T text="The client entered <mono>{code}</mono> on your website form." mono={(s) => <strong className="mono">{s}</strong>} code={suggestedCode} /> : <T text="The client entered <mono>{code}</mono> when they booked." mono={(s) => <strong className="mono">{s}</strong>} code={suggestedCode} />}</div>
          <Button size="sm" loading={apply.isPending} onClick={() => apply.mutate(suggestedCode)}>{t("Apply")}</Button>
        </div>
      )}
      {canChangePromo && !suggestedCode && rejected && !entering && (
        <div className="callout" style={{ margin: "4px 0", padding: "8px 10px" }}>
          <div className="grow small muted">
            <T text="The client entered <mono>{code}</mono> on your website form." mono={(s) => <strong className="mono">{s}</strong>} code={rejected.code} />{" "}
            {rejected.problem ? t("It wasn't applied: {problem}", { problem: lowerFirst(translateError(getLocale(), rejected.problem)) }) : t("It wasn't applied.")}
          </div>
        </div>
      )}
      {canChangePromo && (
        entering ? (
          <form className="promo-entry" onSubmit={(e: FormEvent) => { e.preventDefault(); if (code.trim()) apply.mutate(code.trim()); }}>
            <input className="input input-sm mono grow" aria-label={t("Promo code")} placeholder={t("Promo code")} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={24} autoFocus />
            {/* Outlined: inside the totals, the page's next step keeps the only solid button. */}
            <Button size="sm" type="submit" loading={apply.isPending} disabled={!code.trim()}>{t("Apply")}</Button>
            <Button size="sm" variant="ghost" onClick={() => { setEntering(false); apply.reset(); }}>{t("Cancel")}</Button>
          </form>
        ) : (
          <div className="line"><Button size="sm" variant="ghost" icon="tag" onClick={() => setEntering(true)}>{t("Add promo code")}</Button></div>
        )
      )}
      <FormError error={apply.error} />
    </>
  );
}
