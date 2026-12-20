/**
 * Offer a job, from a sub's page: pick one of the active jobs and the visits it covers, see what
 * their rates come to, and it's added to the job as their pay (the same draft Add pay makes on the
 * job's page, POST /api/job-pay). Then the offer goes out as it does from the job (SendOfferDialog),
 * or, when their rates don't cover it, the job opens to fill in the price first.
 */
import { isLivePay } from "@crewtavo/core/jobPay";
import { insuranceWarning } from "@crewtavo/core/subOffers";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { statusText } from "@/components/ui/StatusPill";
import { supabase, unwrap } from "@/lib/api";
import { formatDate, formatMoneyCents, todayIn } from "@/lib/format";
import { everyRow } from "@/lib/paging";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { SendOfferDialog } from "../jobs/OfferDialogs";
import type { PaperworkRow } from "./paperwork";
import { formatRate, quantityWords } from "./pay";
import { refreshPay, startPay, useSuggestion, type JobPay } from "./payData";
import type { Sub } from "./subsData";
import styles from "./Subs.module.css";
import { t } from "@/lib/i18n";

interface OpenJob { id: string; number: number | null; title: string; client: { display_name: string | null } | null }
interface JobVisitRow { id: string; title: string | null; status: string; scheduled_on: string | null }

const jobLabel = (j: OpenJob) => [j.number ? `#${j.number}` : null, j.title, j.client?.display_name ? `· ${j.client.display_name}` : null].filter(Boolean).join(" ");

export function OfferJobDialog({ sub, pays, paperwork, onClose }: {
  sub: Sub;
  /** Their pay already on jobs: a job they have live pay on opens there instead. */
  pays: readonly JobPay[];
  paperwork: readonly PaperworkRow[];
  onClose: () => void;
}) {
  const session = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const cid = session.company.id;
  const [jobId, setJobId] = useState("");
  const [covered, setCovered] = useState<string[] | null>(null);
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState<JobPay | null>(null);

  const jobs = useQuery({
    queryKey: ["jobs", cid, "open-for-offer"],
    queryFn: async () =>
      (await everyRow(() => supabase().from("jobs").select("id, number, title, client:clients(display_name)").eq("company_id", cid).eq("status", "active"), { order: { column: "created_at", ascending: false } })) as unknown as OpenJob[],
  });
  const visits = useQuery({
    queryKey: ["jobs", cid, "visits-for-offer", jobId],
    enabled: Boolean(jobId),
    queryFn: async () => unwrap(await supabase().from("visits").select("id, title, status, scheduled_on").eq("job_id", jobId).neq("status", "cancelled").order("scheduled_on", { nullsFirst: false }).limit(500)) as unknown as JobVisitRow[],
  });
  const existing = pays.find((p) => p.job_id === jobId && isLivePay(p.status));
  // Until the office ticks visits, the ones not done yet.
  const open = (visits.data ?? []).filter((v) => v.status !== "completed").map((v) => v.id);
  const chosen = covered ?? open;
  const suggestion = useSuggestion({ job_id: jobId, subcontractor_id: sub.id, visit_ids: chosen }, Boolean(jobId) && !existing && Boolean(visits.data));
  const job = jobs.data?.find((j) => j.id === jobId);
  const days = (visits.data ?? []).filter((v) => chosen.includes(v.id)).map((v) => v.scheduled_on);
  const workUntil = days.filter(Boolean).sort().at(-1) ?? todayIn(session.company.timezone);
  const warning = insuranceWarning(paperwork as unknown as Parameters<typeof insuranceWarning>[0], workUntil);

  const start = useMutation({
    meta: { inline: true },
    mutationFn: () => startPay({ job_id: jobId, subcontractor_id: sub.id, visit_ids: chosen }),
    onSuccess: async (pay) => {
      await refreshPay(queryClient, jobId);
      // With a price from their rates the offer goes out from here; without one, the price is filled in on the job.
      if (pay.lines.length && Number(pay.total) > 0) setSending(pay);
      else {
        toast.success(t("Pay added to the job as a draft"), { description: t("Add what you'll pay them, then send the offer from Sub and crew pay.") });
        navigate(`/jobs/${jobId}`);
      }
    },
  });

  if (sending && job) {
    return <SendOfferDialog pay={sending} name={sub.name} jobTitle={job.title} dates={days} warning={warning} onClose={onClose} />;
  }

  return (
    <Dialog open onClose={onClose} title={t("Offer a job to {name}", { name: sub.name })} size="lg" description={t("Filled in from their rates. It's added to the job as their pay, then you choose when they answer by and send it.")}>
      <div className="dialog-body">
        <Field label={t("Job")} error={tried && !jobId ? t("Choose the job to offer them.") : null} hint={jobs.data && !jobs.data.length ? undefined : t("Active jobs, newest first.")}>
          {jobs.isPending ? (
            <Skeleton height="var(--control)" radius={8} />
          ) : jobs.error ? (
            <ErrorState compact error={jobs.error} onRetry={() => jobs.refetch()} />
          ) : (
            <Select className="select" value={jobId} onChange={(e) => { setJobId(e.target.value); setCovered(null); }}>
              <option value="">{t("Choose a job")}</option>
              {(jobs.data ?? []).map((j) => <option key={j.id} value={j.id}>{jobLabel(j)}</option>)}
            </Select>
          )}
        </Field>
        {jobs.data && !jobs.data.length && <p className={styles.hint}>{t("No active jobs right now. Offer them work from a job's page once there is one.")}</p>}

        {existing ? (
          <div className="callout callout-info">
            <Icon name="info" size={16} />
            <div className="grow">{t("They already have pay on this job. Open the job to change it or send it.")}</div>
            <Link className="btn btn-sm" to={`/jobs/${jobId}`}>{t("Open the job")}</Link>
          </div>
        ) : jobId ? (
          <>
            <div className={styles.offerGroup} role="group" aria-label={t("Visits it covers")}>
              <div className={styles.offerLabel}>
                <span>{t("Visits it covers")}</span>
                {visits.data && visits.data.length > 0 && <span>{t("{picked} of {total}", { picked: visits.data.filter((v) => chosen.includes(v.id)).length, total: visits.data.length })}</span>}
              </div>
              {visits.isPending ? (
                <Skeleton width="60%" />
              ) : visits.error ? (
                <ErrorState compact error={visits.error} onRetry={() => visits.refetch()} />
              ) : !visits.data.length ? (
                <p className={styles.hint}>{t("This job has no visits yet. They won't be put on any until it does.")}</p>
              ) : (
                <div className={styles.offerVisits}>
                  {visits.data.map((v) => (
                    <label key={v.id} className="checkbox">
                      <input type="checkbox" checked={chosen.includes(v.id)} onChange={(e) => setCovered(e.target.checked ? [...chosen, v.id] : chosen.filter((x) => x !== v.id))} />
                      <span>
                        {v.title || job?.title}
                        <small className={styles.offerSmall}>{v.scheduled_on ? formatDate(v.scheduled_on) : t("Not scheduled")} · {statusText("visit", v.status)}</small>
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>
            <div className={styles.offerGroup}>
              <div className={styles.offerLabel}><span>{t("What their rates come to")}</span></div>
              {suggestion.isPending ? (
                <Skeleton width="55%" />
              ) : suggestion.error ? (
                <ErrorState compact error={suggestion.error} onRetry={() => suggestion.refetch()} />
              ) : !suggestion.data?.lines.length ? (
                <p className={styles.hint}>{t("None of their rates fit this job, so it starts with no price: you'll add it on the job before sending.")}</p>
              ) : (
                <ul className={styles.offerLines} role="list">
                  {suggestion.data.lines.map((l) => (
                    <li key={l.pay_rate_id ?? l.sort}>
                      <span>{l.description}<small className={styles.offerSmall}>{quantityWords(l.quantity, l.unit)} × {formatRate(l.rate)}{l.note ? ` · ${l.note}` : ""}</small></span>
                      <b>{formatMoneyCents(l.amount)}</b>
                    </li>
                  ))}
                  <li className={styles.offerTotal}><span>{t("Total")}</span><b>{formatMoneyCents(suggestion.data.total)}</b></li>
                </ul>
              )}
            </div>
          </>
        ) : null}
        <FormError error={start.error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" icon="send" disabled={Boolean(existing)} loading={start.isPending} onClick={() => (jobId ? start.mutate() : setTried(true))}>
            {jobId && suggestion.data && !suggestion.data.lines.length ? t("Add to the job") : t("Next: send the offer")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
