/**
 * Settings → Your data → Usage and error reports: the owner's switch for the anonymous daily report
 * this business sends crewtavo.com (apps/api/src/services/usageReports.ts), and for the server's
 * errors going to Crewtavo's error tracker (apps/api/src/lib/monitoring.ts), and the report itself,
 * exactly as it would go now (GET /api/usage-reports). On unless the owner turns it off; the server's
 * host can turn them off for everyone (CREWTAVO_USAGE_REPORTS=off), and the demo and development
 * copies never send any.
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
import { msg, t } from "@/lib/i18n";

interface UsageReportsState {
  on: boolean;
  /** "on", or why this server sends none. */
  server: "on" | "off" | "demo" | "dev";
  notice_at: string | null;
  /** Where this server's errors go: Crewtavo's tracker, its own (CREWTAVO_SENTRY_DSN), or nowhere. */
  errors: "crewtavo" | "own" | "off";
  docs: string;
  preview: UsageReport;
}

const KEY = ["usage-reports"];
const WEEK = 7 * 86_400_000;

const SERVER_OFF: Record<Exclude<UsageReportsState["server"], "on">, string> = {
  off: msg("Turned off for this whole server by whoever runs it (CREWTAVO_USAGE_REPORTS=off), so nothing is sent."),
  demo: msg("This is a demo, so nothing is sent."),
  dev: msg("This is a development copy of Crewtavo, so nothing is sent."),
};

export function UsageReports() {
  const queryClient = useQueryClient();
  const [showing, setShowing] = useState(false);
  const state = useQuery({ queryKey: KEY, queryFn: () => api.get<UsageReportsState>("/usage-reports") });
  const change = useMutation({
    meta: { inline: true, success: (_: unknown, on: boolean) => (on ? t("Usage and error reports are on") : t("Usage and error reports are off")) },
    mutationFn: (on: boolean) => api.post<{ on: boolean }>("/usage-reports", { on }),
    onSuccess: (next) => {
      queryClient.setQueryData<UsageReportsState>(KEY, (old) => (old ? { ...old, on: next.on } : old));
      // This page reads again whether its own errors are reported (lib/session.tsx), so it stops now.
      void queryClient.invalidateQueries({ queryKey: ["me"] });
    },
  });

  const s = state.data;
  const first = s?.notice_at ? new Date(Date.parse(s.notice_at) + WEEK) : null;
  return (
    <Section level={3} title={t("Usage and error reports")}>
      {!s ? (
        state.isPending ? <SectionSkeleton rows={2} /> : <FormError error={state.error} />
      ) : (
        <div className="set-stack">
          <p className="set-note">
            {t("Once a day, Crewtavo sends crewtavo.com an anonymous report: which parts of Crewtavo you use and where people hit problems, as counts and ranges. When something goes wrong, the error goes to Crewtavo's error tracker too, with emails, phone numbers and your web address taken out. Both are so the next version fixes what trips people up, and neither holds your clients' details, amounts or messages.")}
          </p>
          {s.errors === "own" && <p className="set-note">{t("This server sends its errors to its own error tracker (CREWTAVO_SENTRY_DSN), not to Crewtavo.")}</p>}
          <SwitchRow
            label={t("Send usage and error reports")}
            hint={s.server !== "on" ? t(SERVER_OFF[s.server]) : s.on && first && first > new Date() ? t("The first one goes after {date}.", { date: formatDate(first) }) : undefined}
            checked={s.on && s.server === "on"}
            disabled={s.server !== "on" || change.isPending}
            onChange={(on) => change.mutate(on)}
          />
          <FormError error={change.error} />
          <div className="usage-report-actions">
            <Button size="sm" icon="eye" onClick={() => setShowing(true)}>{t("See what's sent")}</Button>
            <a className="btn btn-sm btn-ghost" href={s.docs} target="_blank" rel="noopener noreferrer">{t("What each part means")}</a>
          </div>
        </div>
      )}
      {s && (
        <Dialog open={showing} onClose={() => setShowing(false)} title={t("Today's usage report")} description={t("Exactly what goes to crewtavo.com, as it stands now. Its id is made up at random for this business and stands for nothing else.")} size="lg">
          <pre className="usage-report-preview">{JSON.stringify(s.preview, null, 2)}</pre>
        </Dialog>
      )}
    </Section>
  );
}
