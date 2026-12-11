/**
 * A saved report's emails, stopped by the team member they're sent to (/reports/stop/:token, the
 * link in each one: services/savedReports.ts). Opening it stops them; they can start them again here
 * or in Metrics → Saved. It works without signing in.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useParams } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { linkToken } from "@/lib/linkToken";
import { publicFetch } from "@/lib/publicApi";
import { Broken, ClientBody, ClientHeader, ClientPage, ClientSkeleton, Done, kit as k } from "./ClientKit";

interface Status { company: string; report: string; stopped: boolean; logo?: string | null; color?: string | null }

export function ReportStopPage() {
  const { token: raw = "" } = useParams();
  const token = linkToken(raw);
  const status = useQuery({ queryKey: ["report-stop", token], retry: false, queryFn: () => publicFetch<Status>(`/public/report-stop/${token}`) });
  const change = useMutation({
    mutationFn: (start: boolean) => publicFetch<{ stopped: boolean }>(`/public/report-stop/${token}`, { start }),
    onSuccess: () => status.refetch(),
  });
  // Stopping is one click: done as soon as the page opens.
  useEffect(() => {
    if (status.data && !status.data.stopped && !change.isPending && !change.isSuccess) change.mutate(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.data]);
  useEffect(() => {
    document.title = "Report emails";
  }, []);

  return (
    <ClientPage color={status.data?.color}>
      {status.data && <ClientHeader name={status.data.company} logo={status.data.logo} sub="Report emails" />}
      <ClientBody width="narrow">
        {status.isPending ? (
          <ClientSkeleton lines={1} />
        ) : status.error ? (
          <Broken title="This link isn't working">{(status.error as Error).message}</Broken>
        ) : status.data?.stopped ? (
          <Done title="You won't get this report anymore">
            <p className={k.doneText}>{status.data.report} won't be emailed to you. You can still open it in Crewtavo, in Metrics → Saved.</p>
            <Button className={k.soft} loading={change.isPending} onClick={() => change.mutate(true)}>Email it to me again</Button>
            <FormError error={change.error} />
          </Done>
        ) : (
          <Done icon="mail" tone="brand" title="You get this report">
            <p className={k.doneText}>{status.data?.report} is emailed to you.</p>
            <Button className={k.soft} loading={change.isPending} onClick={() => change.mutate(false)}>Stop these emails</Button>
            <FormError error={change.error} />
          </Done>
        )}
      </ClientBody>
    </ClientPage>
  );
}
