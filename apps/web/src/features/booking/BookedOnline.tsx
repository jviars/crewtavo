/**
 * A request or job a client booked themselves on a form with priced services: the price they
 * booked at, and the deposit they paid on Stripe's page. Only those who can read the booking
 * (owners, admins, office, estimators) see it; for anyone else it isn't there.
 */
import { repeatWords } from "@crewtavo/core/bookOnline";
import { useQuery } from "@tanstack/react-query";
import { Fact } from "@/components/ui/Section";
import { supabase, unwrap } from "@/lib/api";
import { formatMoneyCents } from "@/lib/format";
import { useSession } from "@/lib/session";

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
  const every = repeatWords(b.every_weeks);
  const paid = b.paid_at !== null && Number(b.deposit) > 0;
  return (
    <>
      <Fact label="Booked online">{every && b.per_visit !== null ? `${formatMoneyCents(Number(b.per_visit))} a visit, ${every.toLowerCase()}` : formatMoneyCents(Number(b.total))}</Fact>
      {paid && <Fact label="Deposit" tone="good">{formatMoneyCents(Number(b.deposit))} paid when booked</Fact>}
    </>
  );
}
