/**
 * A request or job a client booked themselves on a form with priced services: the price they
 * booked at, and the deposit they paid on Stripe's page. Only those who can read the booking
 * (owners, admins, office, estimators) see it; for anyone else it isn't there.
 */
import { useQuery } from "@tanstack/react-query";
import { Fact } from "@/components/ui/Section";
import { supabase, unwrap } from "@/lib/api";
import { formatMoneyCents } from "@/lib/format";
import { useSession } from "@/lib/session";
import { t } from "@/lib/i18n";
import { bookingRepeat, bookingRepeatInText } from "./PricedBooking";

export function BookedOnlineFact({ requestId, jobId }: { requestId?: string; jobId?: string }) {
  const { company } = useSession();
  const booked = useQuery({
    queryKey: ["form-booking", company.id, requestId ?? null, jobId ?? null],
    meta: { silent: true },
    queryFn: async () => {
      const rows = supabase().from("form_bookings").select("total, per_visit, every_weeks, deposit, paid_at").eq("company_id", company.id).eq("status", "booked");
      return unwrap(await (jobId ? rows.eq("job_id", jobId) : rows.eq("request_id", requestId!)).order("booked_at", { ascending: false }).limit(1).maybeSingle());
    },
  });
  const b = booked.data;
  if (!b) return null;
  const every = bookingRepeat(b.every_weeks);
  const paid = b.paid_at !== null && Number(b.deposit) > 0;
  return (
    <>
      <Fact label={t("Booked online")}>{every && b.per_visit !== null ? t("{amount} a visit, {schedule}", { amount: formatMoneyCents(Number(b.per_visit)), schedule: bookingRepeatInText(b.every_weeks) }) : formatMoneyCents(Number(b.total))}</Fact>
      {paid && <Fact label={t("Deposit")} tone="good">{t("{amount} paid when booked", { amount: formatMoneyCents(Number(b.deposit)) })}</Fact>}
    </>
  );
}
