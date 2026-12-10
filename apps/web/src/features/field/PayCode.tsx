/**
 * Getting paid on site (core fieldPay.ts, apps/api/src/routes/fieldPay.ts): a code on the crew's
 * phone that the client scans with their own, to pay the visit's invoice or save a card for autopay
 * on Stripe's own page. The card is never typed into this phone, and this phone never holds it: the
 * code opens the Client Hub on the client's phone, for that one thing, for a few hours. Here: what
 * the visit's Get paid card is told (useGetPaid), and the code's screen, which asks every few
 * seconds until the money or the card is in.
 *
 * Nothing here is kept on the phone: money never is (lib/offline.ts keeps only field-visit keys).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { encode } from "uqr";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Skeleton } from "@/components/ui/Skeleton";
import { api } from "@/lib/api";
import { formatMoneyCents, formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";

/** What a visit's invoice is to the crew: its number and amounts, never its lines. */
export interface PaidSummary {
  number: number;
  total: number;
  balance_due: number;
  status: string;
}

/** GET /visits/:id/get-paid. */
export interface GetPaidState {
  invoice: PaidSummary | null;
  /** The job is billed on site at all (not a fixed price billed by the month). */
  bills: boolean;
  /** Autopay bills this visit itself. */
  autopay: boolean;
  /** The business takes cards (Stripe is connected). */
  online: boolean;
  /** Save their card for autopay is offered: the business takes autopay and the client hasn't agreed to it. */
  cards: boolean;
  /** The client has agreed to autopay. */
  agreed: boolean;
}

export const getPaidKey = (visitId: string) => ["get-paid", visitId];

/** The visit's Get paid facts. `poll`: asked again every few seconds, while a code is up. */
export function useGetPaid(visitId: string, options: { enabled?: boolean; poll?: boolean } = {}) {
  return useQuery({
    queryKey: getPaidKey(visitId),
    enabled: options.enabled ?? true,
    queryFn: () => api.get<GetPaidState>(`/visits/${visitId}/get-paid`),
    refetchInterval: options.poll ? 3000 : false,
    meta: { silent: true },
  });
}

/** A QR code drawn as one path on white, with room around it, so a phone camera reads it off a screen in daylight. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const qr = useMemo(() => encode(text, { ecc: "L", border: 2 }), [text]);
  const path = useMemo(() => {
    let d = "";
    qr.data.forEach((row, y) => row.forEach((on, x) => (d += on ? `M${x} ${y}h1v1h-1z` : "")));
    return d;
  }, [qr]);
  return (
    <svg className="pay-code-qr" viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={qr.size} height={qr.size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

type Code = { link: string; expires_at: string; invoice?: PaidSummary };

/**
 * Makes a code: `pay` the visit's invoice (made now if it isn't yet), `card` save a card for autopay.
 * The button that opens the code starts it, once per press: each code is a fresh link, and making
 * the first may make the invoice.
 */
export function usePayCode(visitId: string) {
  return useMutation({
    meta: { inline: true },
    mutationFn: (what: "pay" | "card") => api.post<Code>(`/visits/${visitId}/get-paid`, { what }),
  });
}

/**
 * The code for the client to scan, as usePayCode made it. It says Paid, or Autopay is on, once the
 * server hears from Stripe.
 */
export function PayCodeDialog({ visitId, what, code, onClose }: { visitId: string; what: "pay" | "card"; code: ReturnType<typeof usePayCode>; onClose: () => void }) {
  const queryClient = useQueryClient();
  const state = useGetPaid(visitId, { enabled: code.isSuccess, poll: true });
  const owed = state.data?.invoice?.balance_due ?? code.data?.invoice?.balance_due ?? null;
  const done = code.isSuccess && (what === "pay" ? state.data?.invoice != null && state.data.invoice.balance_due <= 0 : state.data?.agreed === true);
  const paidAmount = code.data?.invoice?.balance_due ?? null;
  useEffect(() => {
    if (!done) return;
    // The visit's cards say Paid, or that autopay bills it now.
    for (const key of [["visit-invoice", visitId], ["field-visit", visitId, "autopay"], ["invoices"], ["dashboard"]]) void queryClient.invalidateQueries({ queryKey: key });
  }, [done, visitId, queryClient]);

  const title = what === "pay" ? t("Scan to pay") : t("Scan to save a card");
  return (
    <Dialog open onClose={onClose} title={title} size="sm" className="pay-code-dialog">
      {done ? (
        <div className="pay-code-done" role="status">
          <span className="pay-code-check"><Icon name="check" size={32} /></span>
          <strong>{what === "pay" ? (paidAmount != null ? t("Paid {amount}", { amount: formatMoneyCents(paidAmount) }) : t("Paid")) : t("Autopay is on")}</strong>
          <p>{what === "pay" ? t("The invoice shows it as paid.") : t("Their card is charged after each visit from now on.")}</p>
          <Button variant="primary" size="lg" onClick={onClose}>{t("Done")}</Button>
        </div>
      ) : code.isPending || code.isIdle ? (
        <div className="pay-code-body">
          <Skeleton width="min(100%, 300px)" height={300} radius={16} />
        </div>
      ) : code.isError ? (
        <div className="pay-code-body">
          <FormError error={code.error} />
          <Button onClick={onClose}>{t("Close")}</Button>
        </div>
      ) : (
        <div className="pay-code-body">
          {what === "pay" && owed != null && <div className="pay-code-amount tabular">{formatMoneyCents(owed)}</div>}
          {what === "pay" && code.data?.invoice && <div className="pay-code-for">{t("Invoice #{number}", { number: code.data.invoice.number })}</div>}
          <QrCode text={code.data!.link} label={title} />
          <p className="pay-code-how">
            {what === "pay"
              ? t("Point your phone's camera at the code. You pay on Stripe's secure page, and your card number goes only to Stripe.")
              : t("Point your phone's camera at the code. You save your card on Stripe's secure page, then agree to be charged after each visit. Your card number goes only to Stripe.")}
          </p>
          <p className="pay-code-wait"><span className="pay-code-dot" aria-hidden="true" />{what === "pay" ? t("Waiting for the payment…") : t("Waiting for their card…")}</p>
          <p className="field-hint">{t("The code works until {time}.", { time: formatTime(code.data!.expires_at) })}</p>
        </div>
      )}
    </Dialog>
  );
}
