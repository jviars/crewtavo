/**
 * Settings → Your data → Database backups: Crewtavo saves its whole database every night
 * (apps/api/src/services/backups.ts). This shows when the last good backup was and whether the last
 * run worked (GET /api/backups), and, for the owner's password, the backups there are, a download of
 * each, and Back up now. Owners only, as the rest of the page.
 */
import { BACKUP_KEEP, type BackupEntry, type BackupStatus } from "@crewtavo/core/backups";
import { formatBytes } from "@crewtavo/core/storage";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { RelatedRow, Section } from "@/components/ui/Section";
import { EmptyState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { api } from "@/lib/api";
import { PASSWORD_HINT } from "../apps/catalog";
import { downloadBlob } from "@/lib/csv";
import { formatDateTime } from "@/lib/format";
import { useSession } from "@/lib/session";
import styles from "./settings.module.css";
import { T, t } from "@/lib/i18n";

export const BACKUPS_KEY = ["backups"] as const;

/** The file a backup downloads as: its date and time, so several sit side by side. */
export const backupFileName = (b: Pick<BackupEntry, "startedAt">) => `crewtavo-backup-${b.startedAt.slice(0, 16).replace(/[-:]/g, "").replace("T", "-")}.dump`;

/** One line on how the backups are doing. */
export function backupLine(status: BackupStatus): string {
  if (status.running && !status.lastGoodAt) return t("The first backup is being made now.");
  if (!status.lastGoodAt) return status.lastRun ? t("No backup has worked yet.") : t("No backup yet. The first one is made within the hour.");
  return status.running
    ? t("Last good backup: {date}. A new one is being made now.", { date: formatDateTime(status.lastGoodAt) })
    : t("Last good backup: {date}.", { date: formatDateTime(status.lastGoodAt) });
}

/** What's wrong, when something is: the last run's own reason, or how long it's been. */
export function backupProblem(status: BackupStatus): string | null {
  if (status.warning === "failed") return t("The last backup didn't work. {error}", { error: translateError(t.locale, status.lastRun?.error ?? "") }).trim();
  if (status.warning === "stale") return t("There's been no good backup for over two days.");
  return null;
}

/**
 * What else a restore needs, in the words of docs/deploy.md (Secrets to keep): which settings to
 * save, what stops working without them, and where they are. Their names only: the app never shows
 * a secret's value.
 */
export function secretsNote(platform: string | undefined): string {
  const without = t("Without JWT_SECRET, a restored Crewtavo can't read its connected apps, the owner's key file stops working, and links already sent to clients stop opening; without POSTGRES_PASSWORD, the services can't sign in to a database volume you kept.");
  return platform === "railway"
    ? t("Save JWT_SECRET (and ENCRYPTION_KEY, if you set one) and POSTGRES_PASSWORD somewhere outside Railway, such as a password manager. {without} In Railway they're under Variables: JWT_SECRET and ENCRYPTION_KEY on the crewtavo service, POSTGRES_PASSWORD on db.", { without })
    : t("Save a copy of the .env.instance file somewhere off this server. It holds JWT_SECRET and POSTGRES_PASSWORD (and ENCRYPTION_KEY, if you set one). {without}", { without });
}

export function BackupsCard() {
  const session = useSession();
  const client = useQueryClient();
  const [password, setPassword] = useState("");
  const [list, setList] = useState<BackupEntry[] | null>(null);
  const status = useQuery({
    queryKey: BACKUPS_KEY,
    queryFn: () => api.get<BackupStatus>("/backups"),
    // While one is being made, look again every few seconds.
    refetchInterval: (query) => (query.state.data?.running ? 4000 : false),
  });
  const show = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ backups: BackupEntry[] }>("/backups/list", { password }),
    onSuccess: (data) => setList(data.backups),
  });
  const backUp = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ id: string }>("/backups", { password }),
    onSuccess: () => client.invalidateQueries({ queryKey: BACKUPS_KEY }),
  });
  const download = useMutation({
    meta: { inline: true },
    mutationFn: async (backup: BackupEntry) => downloadBlob(backupFileName(backup), await api.download(`/backups/${backup.id}/download`, { password })),
  });
  // A backup that was being made is done: the list on screen gets it.
  const running = status.data?.running ?? false;
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running && list) show.mutate();
    wasRunning.current = running;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  const place = session.config.platform === "railway" ? t("the same Railway project as Crewtavo") : t("the same server as Crewtavo");
  const s = status.data;
  const problem = s ? backupProblem(s) : null;
  return (
    <Section level={3} title={t("Database backups")} action={s?.available ? <StatusPill tone={problem ? "danger" : s.lastGoodAt ? "good" : "muted"} label={problem ? t("Needs a look") : s.lastGoodAt ? t("Working") : t("None yet")} /> : undefined}>
      <div className="set-stack">
        <p className="set-note">
          {t("Every night Crewtavo saves a copy of its whole database: clients, quotes, jobs, invoices, payments, the team and everyone's sign-in. It keeps the last {daily} days and the last {weekly} weeks. A backup is what a new Crewtavo is restored from if this one is ever lost.", { daily: BACKUP_KEEP.daily, weekly: BACKUP_KEEP.weekly })}
        </p>
        {s && !s.available && <p className="set-note">{translateError(t.locale, s.unavailable ?? "")}</p>}
        {s?.available && <span className="set-figure">{backupLine(s)}</span>}
        {problem && <div className="callout callout-danger" role="alert"><Icon name="alert" size={16} /><div className="grow">{problem}</div></div>}
        <ul className="app-steps">
          <li><T text="<strong>Photos and files aren't in it.</strong> Visit photos, receipts, plans and documents are only covered if the files volume or bucket is backed up separately. A restore without them shows them as missing." strong={(s) => <strong>{s}</strong>} /></li>
          <li><T text="<strong>Download one now and then.</strong> The backups are kept on {place}, so if that's lost, they go with it. A backup you've downloaded and put somewhere else is your copy." strong={(s) => <strong>{s}</strong>} place={place} /></li>
        </ul>
        <p className="set-note"><strong>{t("Keep your secrets with it.")}</strong> {secretsNote(session.config.platform)}</p>
        {s?.available && (
          <form
            className={styles.backupForm}
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              show.mutate();
            }}
          >
            <Field label={t("Your Crewtavo password")} hint={t(PASSWORD_HINT)}>
              <input className="input" type="password" value={password} onChange={(e) => { setPassword(e.target.value); show.reset(); backUp.reset(); download.reset(); }} autoComplete="current-password" maxLength={200} />
            </Field>
            <FormError error={show.error ?? backUp.error ?? download.error} />
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <Button type="submit" disabled={!password} loading={show.isPending}>{list ? t("Refresh the list") : t("Show backups")}</Button>
              <Button variant="ghost" icon="download" disabled={!password || running} loading={backUp.isPending || running} slowHint={false} onClick={() => backUp.mutate()}>
                {running ? t("Making a backup…") : t("Back up now")}
              </Button>
            </div>
          </form>
        )}
        {list && <BackupList backups={list} busy={download.isPending ? download.variables?.id ?? null : null} onDownload={(b) => download.mutate(b)} />}
        <p className="set-note">{t("A backup holds everything, pay rates and clients' details included, so keep a downloaded one somewhere safe. Restoring one into a new Crewtavo is in docs/deploy.md, under Restoring a backup.")}</p>
      </div>
    </Section>
  );
}

/** The backups there are, newest first: when, how big, and whether each worked. */
export function BackupList({ backups, busy, onDownload }: { backups: BackupEntry[]; busy: string | null; onDownload: (backup: BackupEntry) => void }) {
  if (!backups.length) return <EmptyState inline title={t("No backups yet")} />;
  return (
    <ul className={`rel ${styles.backups}`} role="list">
      {backups.map((b) => (
        <RelatedRow
          key={b.id}
          lead={<span className="rel-icon" data-tone={b.status === "ok" ? "good" : b.status === "running" ? undefined : "danger"}><Icon name={b.status === "ok" ? "check" : b.status === "running" ? "clock" : "alert"} size={15} /></span>}
          title={b.kind === "manual" ? t("{date} (made by hand)", { date: formatDateTime(b.startedAt) }) : formatDateTime(b.startedAt)}
          sub={b.status === "ok" ? t("Good, {size}", { size: formatBytes(b.bytes ?? 0) }) : b.status === "running" ? t("Being made…") : t("Didn't work. {error}", { error: translateError(t.locale, b.error ?? "") })}
          actions={b.status === "ok" && <Button size="sm" icon="download" loading={busy === b.id} slowHint={false} onClick={() => onDownload(b)}>{t("Download")}</Button>}
        />
      ))}
    </ul>
  );
}
