/**
 * Coming from Jobber: one guided flow for the work still open there. Choose Jobber's exports, see
 * what comes in (with counts and what can't), then bring it in; the summary links the recurring
 * jobs that need their schedule set. See importJobber.ts for how.
 */
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import type { JobberPlanned, JobberWorkKind } from "@crewtavo/core/jobberImport";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { MetaLine } from "@/components/ui/InboxList";
import { RelatedRow } from "@/components/ui/Section";
import { useSession } from "@/lib/session";
import { cancelTask, taskFraction, useTasks } from "@/lib/tasks";
import { FILE_LABELS, previewImport, readFile, runImport, type ChosenFile, type ImportSummary } from "./importJobber";
import styles from "./settings.module.css";
import { msg, T, t } from "@/lib/i18n";

// Jobber's own report and menu names, as its English screens write them.
const JOBBER_INSIGHTS = "Insights → Reports"; // i18n-ignore
const JOBBER_QUOTES = "Quotes"; // i18n-ignore
const JOBBER_INVOICES = "Invoices"; // i18n-ignore
const JOBBER_ONE_OFF = "One-off jobs"; // i18n-ignore
const JOBBER_RECURRING = "Recurring jobs"; // i18n-ignore
const JOBBER_EXPORT = "Export to CSV"; // i18n-ignore
const JOBBER_VISITS = "Visits"; // i18n-ignore

const KINDS: Array<{ kind: JobberWorkKind; label: string; one: string; path: string }> = [
  { kind: "quotes", label: msg("Open quotes", "noun"), one: "quote", path: "/quotes/" },
  { kind: "invoices", label: msg("Unpaid invoices"), one: "invoice", path: "/invoices/" },
  { kind: "jobs", label: msg("Active jobs"), one: "job", path: "/jobs/" },
];
// Each form written out so the catalog can read it: a template-built one would be invisible to it.
const count = (n: number, one: string): string => {
  if (one === "quote") return t.plural(n, { one: "{count} quote", other: "{count} quotes" });
  if (one === "invoice") return t.plural(n, { one: "{count} invoice", other: "{count} invoices" });
  if (one === "job") return t.plural(n, { one: "{count} job", other: "{count} jobs" });
  if (one === "client") return t.plural(n, { one: "{count} client", other: "{count} clients" });
  if (one === "new client") return t.plural(n, { one: "{count} new client", other: "{count} new clients" });
  if (one === "recurring job") return t.plural(n, { one: "{count} recurring job", other: "{count} recurring jobs" });
  return t.plural(n, { one: "{count} row", other: "{count} rows" });
};
// The reason genders the count in Spanish: converted, archived, lost, draft, void, bad debt and paid
// count quotes and invoices (feminine); closed and ended count jobs (masculine) — the why decides it.
function leftOutPart(why: string, n: number): string {
  if (why === "Converted") return t.plural(n, { one: "{count} converted", other: "{count} converted" });
  if (why === "Archived") return t.plural(n, { one: "{count} archived", other: "{count} archived" });
  if (why === "Lost") return t.plural(n, { one: "{count} lost", other: "{count} lost" });
  if (why === "Draft") return t.plural(n, { one: "{count} draft", other: "{count} draft" });
  if (why === "Void") return t.plural(n, { one: "{count} void", other: "{count} void" });
  if (why === "Bad debt") return t.plural(n, { one: "{count} bad debt", other: "{count} bad debt" });
  if (why === "Paid") return t.plural(n, { one: "{count} paid", other: "{count} paid" });
  if (why === "Closed") return t.plural(n, { one: "{count} closed", other: "{count} closed" });
  return t.plural(n, { one: "{count} ended", other: "{count} ended" });
}
const leftOut = (left: Record<string, number>) => Object.entries(left).map(([why, n]) => leftOutPart(why, n)).join(", ");

export function ImportJobberDialog({ onClose }: { onClose: () => void }) {
  const { company } = useSession();
  const [files, setFiles] = useState<ChosenFile[]>([]);
  const [over, setOver] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [taskId, setTaskId] = useState<number | null>(null);
  const task = useTasks().find((t) => t.id === taskId);

  const preview = useMutation({ meta: { inline: true }, mutationFn: () => previewImport(company.id, company.timezone, files) });
  const run = useMutation({ meta: { inline: true }, mutationFn: () => runImport(company.id, company.timezone, files, setTaskId) });

  const add = async (list: FileList | null) => {
    setFileError(null);
    preview.reset();
    try {
      const read = await Promise.all([...(list ?? [])].map(readFile));
      // One of each kind (clients and properties exports aside): a newer one takes the place of the one before.
      setFiles((before) => [...before.filter((f) => !read.some((r) => r.name === f.name || (r.kind && r.kind !== "clients" && r.kind === f.kind))), ...read]);
    } catch (error) {
      setFileError(error instanceof Error ? error.message : String(error));
    }
  };
  const remove = (file: ChosenFile) => {
    preview.reset();
    setFiles(files.filter((f) => f !== file));
  };
  const hasClients = files.some((f) => f.kind === "clients");
  const ready = files.some((f) => f.kind && f.kind !== "clients" && f.kind !== "visits");

  const chooser = (
    <label
      className="dropzone"
      data-over={over || undefined}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); void add(e.dataTransfer.files); }}
    >
      <Icon name="upload" size={24} />
      <strong>{t("Drop Jobber's exports here, or click to choose")}</strong>
      <span className="small">{t("The .csv files Jobber emailed you. Choose several at once.")}</span>
      <input type="file" multiple accept=".csv,text/csv" className="sr-only" onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
    </label>
  );

  return (
    <Dialog open onClose={onClose} title={t("Bring your open work from Jobber")} size="lg">
      <div className="dialog-body">
        {run.data ? (
          <Summary summary={run.data} />
        ) : preview.data ? (
          <>
            {preview.data.clients.length > 0 && (
              <p className="set-note">
                <T text="<strong>Clients</strong>: {count} first, from the clients file. Clients already here aren't added twice." strong={(s) => <strong>{s}</strong>} count={count(preview.data.newClients, "new client")} />
              </p>
            )}
            <ul className="rel" role="list" aria-label={t("What comes in")}>
              {KINDS.map(({ kind, label, one }) => <PlanRow key={kind} label={label} one={one} planned={preview.data.plan[kind]} />)}
            </ul>
            {!hasClients && KINDS.some(({ kind }) => preview.data.plan[kind].missing_clients) && (
              <div className="callout callout-warning">
                <Icon name="info" size={16} />
                <div className="grow">
                  <div>{t("Some clients aren't in Crewtavo yet")}</div>
                  {t("{count} are for clients who aren't here, so they'd be skipped. Add Jobber's clients export (Clients → More actions → Export clients, as CSV) and they come in first.", { count: count(KINDS.reduce((n, { kind }) => n + preview.data.plan[kind].missing_clients, 0), "row") })}
                  <label className="btn btn-sm" style={{ marginTop: 8, display: "inline-flex" }}>
                    <Icon name="upload" size={14} /> {t("Add the clients file")}
                    <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
                  </label>
                </div>
              </div>
            )}
            {preview.data.plan.jobs.ready.some((r) => r.record.needs_schedule) && (
              <p className="set-note">
                {files.some((f) => f.kind === "visits")
                  ? t("{count} don't say how they repeat in a way Crewtavo can follow: they come in without one, listed at the end for you to set.", { count: count(preview.data.plan.jobs.ready.filter((r) => r.record.needs_schedule).length, "recurring job") })
                  : t("{count} don't say how they repeat. Add Jobber's visits report and their schedule is worked out from their visits; otherwise they come in without one, listed at the end for you to set.", { count: count(preview.data.plan.jobs.ready.filter((r) => r.record.needs_schedule).length, "recurring job") })}
              </p>
            )}
            <div className="callout callout-info">
              <Icon name="info" size={16} />
              <div className="grow">
                <div>{t("Nothing is sent or charged")}</div>
                {t("No emails or texts go to clients as it comes in, and no trip charge, minimum charge or late fee is added: each invoice owes what it owed in Jobber, with what was paid there as one payment. Crewtavo gives each its own number and keeps Jobber's beside it. To carry on from Jobber's numbers afterwards, set your next quote, job and invoice numbers under Settings → Quotes and invoices. Importing the same files again adds nothing. After that they're like the rest: an invoice that falls past due later gets your usual reminder.")}
              </div>
            </div>
            {run.isPending && (
              <>
                <div className="progress"><span style={{ width: `${Math.round((task ? (taskFraction(task) ?? 0) : 0) * 100)}%` }} /></div>
                <p className="set-note">{t("It keeps going if you close this.")}</p>
              </>
            )}
          </>
        ) : (
          <>
            {chooser}
            {files.length > 0 && (
              <ul className="rel" role="list" aria-label={t("Files chosen")}>
                {files.map((f) => (
                  <RelatedRow
                    key={f.name + f.kind}
                    lead={<span className="rel-icon" data-tone={f.kind ? undefined : "danger"}><Icon name={f.kind ? "fileSpreadsheet" : "alert"} size={15} /></span>}
                    title={f.name}
                    sub={f.kind ? [t(FILE_LABELS[f.kind]), count(Math.max(f.rows.length - 1, 0), "row")] : <span className="text-danger">{t("Not one of Jobber's exports listed below")}</span>}
                    actions={<Button size="sm" variant="ghost" onClick={() => remove(f)} aria-label={t("Remove {name}", { name: f.name })}>{t("Remove")}</Button>}
                  />
                ))}
              </ul>
            )}
            <ol className="app-steps">
              <li><T text="In Jobber, go to {insights}." insights={<strong>{JOBBER_INSIGHTS}</strong>} /></li>
              <li>
                <T
                  text="Open the {quotes}, {invoices}, {oneOff} and {recurring} reports in turn, set the dates to All time, and choose {exportCsv} with all columns."
                  quotes={<strong>{JOBBER_QUOTES}</strong>}
                  invoices={<strong>{JOBBER_INVOICES}</strong>}
                  oneOff={<strong>{JOBBER_ONE_OFF}</strong>}
                  recurring={<strong>{JOBBER_RECURRING}</strong>}
                  exportCsv={<strong>{JOBBER_EXPORT}</strong>}
                />
              </li>
              <li><T text="Export the {visits} report too, for the next few months: recurring jobs keep their schedule when their visits show it, and one-off jobs come with their visits still to do." visits={<strong>{JOBBER_VISITS}</strong>} /></li>
              <li>{t("Clients not in Crewtavo yet? Add Jobber's Clients export (and its Properties export) as well, and they come in first.")}</li>
            </ol>
            <span className="set-note">{t("Only what's still open comes in: quotes not yet won or lost, invoices not paid, and jobs not closed.")}</span>
          </>
        )}
        <FormError error={fileError ?? preview.error ?? run.error} />
        <div className="form-actions">
          {run.data ? (
            <Button variant="primary" onClick={onClose}>{t("Done")}</Button>
          ) : preview.data ? (
            <>
              {run.isPending && taskId !== null ? (
                <Button onClick={() => cancelTask(taskId)} disabled={task?.stopping}>{task?.stopping ? t("Stopping…") : t("Stop import")}</Button>
              ) : (
                <Button onClick={() => preview.reset()}>{t("Back")}</Button>
              )}
              <Button variant="primary" icon="upload" loading={run.isPending} slowHint={false} disabled={!KINDS.some(({ kind }) => preview.data.plan[kind].ready.length) && !preview.data.newClients} onClick={() => run.mutate()}>
                {t("Bring it in")}
              </Button>
            </>
          ) : (
            <>
              <Button onClick={onClose}>{t("Cancel")}</Button>
              <Button variant="primary" loading={preview.isPending} disabled={!ready} onClick={() => preview.mutate()}>{t("See what comes in")}</Button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/** One kind: how many come in, are here already, are left out, and can't come in (and why). */
function PlanRow({ label, one, planned }: { label: string; one: string; planned: JobberPlanned<unknown> }) {
  const left = leftOut(planned.left_out);
  if (!planned.ready.length && !planned.already && !left && !planned.problems.length) return null;
  return (
    <li className={`rel-row ${styles.planRow}`}>
      <div className="rel-body">
        <span className="rel-head"><span className="rel-title">{t(label)}</span><span className="rel-detail"> · {t("{count} to bring in", { count: count(planned.ready.length, one) })}</span></span>
        <MetaLine className="rel-sub" parts={[planned.already && t("{count} already here", { count: count(planned.already, one) }), left && t("left out: {left}", { left })]} />
        {planned.problems.length > 0 && <Problems problems={planned.problems.map((p) => ({ number: p.number, reason: p.reason }))} one={one} />}
      </div>
    </li>
  );
}

function Problems({ problems, one }: { problems: Array<{ number: string | null; reason: string }>; one: string }) {
  return (
    <details className={styles.problems}>
      <summary>{t("{count} can't come in", { count: count(problems.length, one) })}</summary>
      <ul style={{ margin: "4px 0 0", paddingLeft: 20 }}>
        {problems.slice(0, 50).map((p, i) => <li key={i}>{p.number ? `#${p.number}: ` : ""}{p.reason}</li>)}
        {problems.length > 50 && <li>{t("and {count} more", { count: problems.length - 50 })}</li>}
      </ul>
    </details>
  );
}

function Summary({ summary }: { summary: ImportSummary }) {
  const made = KINDS.filter(({ kind }) => summary.created[kind]).map(({ kind, one }) => count(summary.created[kind], one));
  const already = KINDS.filter(({ kind }) => summary.already[kind]).map(({ kind, one }) => count(summary.already[kind], one));
  return (
    <>
      <div className={summary.stopped ? "callout callout-warning" : "callout callout-good"}>
        <Icon name={summary.stopped ? "info" : "check"} size={16} />
        <div className="grow">
          <div>{made.length || summary.clients ? t("Brought in {made}", { made: [summary.clients && count(summary.clients, "client"), ...made].filter(Boolean).join(", ") }) : t("Nothing new to bring in")}</div>
          {summary.stopped ? t("Stopped before the end. Import the files again to bring in the rest: nothing comes in twice.") : already.length ? t("Already here from before: {already}.", { already: already.join(", ") }) : null}
        </div>
      </div>
      {summary.needsSchedule.length > 0 && (
        <div className="set-stack">
          <strong className={styles.dialogHeading}>{t("Needs a schedule")}</strong>
          <span className="set-note">{t("Recurring in Jobber, but how they repeat wasn't in the files. Open each, choose Edit details, then Recurring job, and set it.")}</span>
          <ul style={{ margin: 0, paddingLeft: 20 }}>
            {summary.needsSchedule.map((j) => <li key={j.id}><Link to={`/jobs/${j.id}`}>{t("Job #{number} · {title}", { number: j.number, title: j.title })}</Link> <span className="muted small">{t("(Jobber #{number})", { number: j.jobber })}</span></li>)}
          </ul>
        </div>
      )}
      {summary.notes.length > 0 && (
        <div className="set-stack">
          <strong className={styles.dialogHeading}>{t("Worth a look")}</strong>
          <ul style={{ margin: 0, paddingLeft: 20 }} className="small">
            {summary.notes.map((n, i) => (
              <li key={i}><Link to={`${KINDS.find((k) => k.kind === n.kind)!.path}${n.id}`}>{n.title}</Link> <span className="muted">{t("(Jobber #{number})", { number: n.jobber })}</span>: {n.note}</li>
            ))}
          </ul>
        </div>
      )}
      {summary.skipped.length > 0 && <Problems problems={summary.skipped} one="row" />}
    </>
  );
}
