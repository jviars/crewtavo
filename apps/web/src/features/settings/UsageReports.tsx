/**
 * Settings → Your data → Usage reports: the owner's switch for the anonymous daily report this
 * business sends crewtavo.com (apps/api/src/services/usageReports.ts), and the report itself, exactly
 * as it would go now (GET /api/usage-reports). On unless the owner turns it off; the server's host
 * can turn them off for everyone (CREWTAVO_USAGE_REPORTS=off), and the demo and development copies
 * never send any.
 */
import type { UsageReport } from "@crewtavo/core/usageReport";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { FormError } from "@/components/ui/Field";
import { Section } from "@/components/ui/Section";
import { SectionSkeleton } from "@/components/ui/Skeleton";
import { api } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { SwitchRow } from "./SettingsKit";

interface UsageReportsState {
  on: boolean;
  /** "on", or why this server sends none. */
  server: "on" | "off" | "demo" | "dev";
  notice_at: string | null;
  docs: string;
  preview: UsageReport;
}

const KEY = ["usage-reports"];
const WEEK = 7 * 86_400_000;

const SERVER_OFF: Record<Exclude<UsageReportsState["server"], "on">, string> = {
  off: "Turned off for this whole server by whoever runs it (CREWTAVO_USAGE_REPORTS=off), so nothing is sent.",
  demo: "This is a demo, so nothing is sent.",
  dev: "This is a development copy of Crewtavo, so nothing is sent.",
};

export function UsageReports() {
  const queryClient = useQueryClient();
  const [showing, setShowing] = useState(false);
  const state = useQuery({ queryKey: KEY, queryFn: () => api.get<UsageReportsState>("/usage-reports") });
  const change = useMutation({
    meta: { inline: true, success: (_: unknown, on: boolean) => (on ? "Usage reports are on" : "Usage reports are off") },
    mutationFn: (on: boolean) => api.post<{ on: boolean }>("/usage-reports", { on }),
    onSuccess: (next) => queryClient.setQueryData<UsageReportsState>(KEY, (old) => (old ? { ...old, on: next.on } : old)),
  });

  const s = state.data;
  const first = s?.notice_at ? new Date(Date.parse(s.notice_at) + WEEK) : null;
  return (
    <Section level={3} title="Usage reports">
      {!s ? (
        state.isPending ? <SectionSkeleton rows={2} /> : <FormError error={state.error} />
      ) : (
        <div className="set-stack">
          <p className="set-note">
            Once a day, Crewtavo sends crewtavo.com an anonymous report: which parts of Crewtavo you use and where people hit problems, as counts and ranges, so the next version fixes what trips people up. Never names, clients, addresses, amounts, messages or error details.
          </p>
          <SwitchRow
            label="Send usage reports"
            hint={s.server !== "on" ? SERVER_OFF[s.server] : s.on && first && first > new Date() ? `The first one goes after ${formatDate(first)}.` : undefined}
            checked={s.on && s.server === "on"}
            disabled={s.server !== "on" || change.isPending}
            onChange={(on) => change.mutate(on)}
          />
          <FormError error={change.error} />
          <div className="usage-report-actions">
            <Button size="sm" icon="eye" onClick={() => setShowing(true)}>See what&apos;s sent</Button>
            <a className="btn btn-sm btn-ghost" href={s.docs} target="_blank" rel="noopener noreferrer">What each part means</a>
          </div>
        </div>
      )}
      {s && (
        <Dialog open={showing} onClose={() => setShowing(false)} title="Today's usage report" description="Exactly what goes to crewtavo.com, as it stands now. Its id is made up at random for this business and stands for nothing else." size="lg">
          <pre className="usage-report-preview">{JSON.stringify(s.preview, null, 2)}</pre>
        </Dialog>
      )}
    </Section>
  );
}
