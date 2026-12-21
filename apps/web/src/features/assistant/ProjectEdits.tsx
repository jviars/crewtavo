/**
 * The project files an answer wrote: each path with its +/− counts and its diff one press away.
 * A whole answer is the restore point — never one file's version — because one turn can write
 * several files; "Undo to here" returns the project to how that answer left it. Versions are
 * immutable, so a diff is read once and kept.
 */
import { diffLines } from "diff";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ChatFileEdit, ChatMessage, ChatRun } from "@crewtavo/core/assistantChat";
import { confirm } from "@/components/ui/Confirm";
import { Icon, type IconName } from "@/components/ui/Icon";
import { api, supabase, unwrap } from "@/lib/api";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import styles from "./assistant.module.css";

interface VersionRow {
  id: string;
  file_id: string;
  version: number;
  path: string;
  content: string | null;
  change: string;
}

const afterState = (row: VersionRow | undefined) => (!row || row.change === "delete" ? "" : (row.content ?? ""));
const actionIcon = (action: ChatFileEdit["action"]): IconName => (action === "create" ? "file" : action === "delete" ? "trash" : action === "move" ? "folderMove" : "edit");
const actionWords = (action: ChatFileEdit["action"]) =>
  action === "create" ? t("New") : action === "write" ? t("Wrote") : action === "edit" ? t("Edited") : action === "move" ? t("Moved") : action === "delete" ? t("Deleted") : t("Restored");

/** The edits one answer made, oldest first. A file written twice in it is two rows of its story. */
export function projectEdits(answer: ChatMessage): ChatFileEdit[] {
  const seen = new Set<string>();
  return answer.steps.flatMap((step) => {
    const edit = step.file_edit;
    if (!edit) return [];
    const key = `${edit.file_id}:${edit.version}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [edit];
  });
}

export function ProjectEdits({ answer }: { answer: ChatMessage }) {
  const edits = projectEdits(answer);
  if (!edits.length) return null;
  return (
    <section className={styles.fileEdits} aria-label={t("Files changed")}>
      {edits.map((edit) => (
        <FileEdit key={`${edit.file_id}:${edit.version}`} edit={edit} />
      ))}
    </section>
  );
}

function FileEdit({ edit }: { edit: ChatFileEdit }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.fileEdit}>
      <button type="button" className={styles.fileEditRow} onClick={() => setOpen(!open)} aria-expanded={open} aria-label={t("Show the diff of {path}", { path: edit.path })}>
        <span className={styles.fileEditIcon}><Icon name={actionIcon(edit.action)} size={15} /></span>
        <strong>{edit.path}</strong>
        <span className={styles.fileEditKind}>{actionWords(edit.action)}</span>
        <span className={styles.fileEditCounts} aria-label={t("{added} lines added, {removed} removed", { added: edit.added, removed: edit.removed })}>
          {edit.added > 0 && <em className={styles.added}>+{edit.added}</em>}
          {edit.removed > 0 && <em className={styles.removed}>−{edit.removed}</em>}
        </span>
        <Icon name="chevronRight" size={14} className={styles.fileEditChevron} />
      </button>
      {open && <Diff edit={edit} />}
    </div>
  );
}

/** What a run cost, as the mockup's quiet line under the answer: cents under a dollar. */
export function runCost(cost: number): string {
  if (cost > 0 && cost < 1) return `${Math.max(1, Math.round(cost * 100))}¢`;
  return `$${cost.toFixed(2)}`;
}

/** The run that wrote an older answer, read once; the live one is passed down while it's followed. */
function useAnswerRun(answer: ChatMessage, live: ChatRun | null | undefined, enabled: boolean) {
  const query = useQuery({
    queryKey: ["assistant-project", "answer-run", answer.id],
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const row = unwrap(
        await supabase()
          .from("assistant_runs")
          .select("id, chat_id, answer_id, kind, status, pause_reason, stop_requested, rounds, cost_usd, created_at, updated_at, ended_at")
          .eq("answer_id", answer.id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
      ) as (ChatRun & { cost_usd: number | string }) | null;
      return row ? { ...row, cost_usd: Number(row.cost_usd) || 0 } : null;
    },
  });
  return live?.answer_id === answer.id ? live : (query.data ?? null);
}

/** The bottom line of project work: cost on the left, the answer's restore point on the right. */
export function ProjectAnswerFooter({ answer, chatId, busy, run }: { answer: ChatMessage; chatId?: string | null; busy: boolean; run?: ChatRun | null }) {
  const edits = projectEdits(answer);
  const matches = run?.answer_id === answer.id;
  const shownRun = useAnswerRun(answer, run, edits.length > 0 && !matches);
  // Once this answer's own run has ended, its cost is on the line above the answer ("Worked for 12s · 1¢").
  const live = shownRun ? ["running", "paused"].includes(shownRun.status) : false;
  const cost = shownRun && (live || !matches) ? Number(shownRun.cost_usd) || 0 : 0;
  if (!edits.length && (!matches || !cost)) return null;
  return (
    <div className={styles.fileUndoLine}>
      <span>
        {cost > 0 ? (live ? t("{cost} so far", { cost: runCost(cost) }) : runCost(cost)) : ""}
      </span>
      {edits.length > 0 && <UndoToHere answer={answer} chatId={chatId} disabled={busy || answer.state === "working"} />}
    </div>
  );
}

function UndoToHere({ answer, chatId, disabled }: { answer: ChatMessage; chatId?: string | null; disabled: boolean }) {
  const [undoing, setUndoing] = useState(false);
  const undo = async () => {
    if (!chatId) return;
    const ok = await confirm({
      title: t("Undo project files to here?"),
      body: t("The files this answer changed go back to how it left them; everything else in the project stays as it is. If someone else has changed one of them since, nothing is undone. The restore is written as new versions, so nothing in the history is lost."),
      confirmLabel: t("Undo to here"),
    });
    if (!ok) return;
    setUndoing(true);
    try {
      const result = await api.post<{ changed: number }>(`/assistant/chats/${chatId}/project/undo`, { answer_id: answer.id });
      toast.success(result.changed ? t("Project files restored") : t("Project files were already there"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("Couldn't restore the project files. Try again."));
    } finally {
      setUndoing(false);
    }
  };
  return (
    <button type="button" className={styles.undoButton} onClick={undo} disabled={disabled || undoing || !chatId}>
      <Icon name="undo" size={14} />
      {undoing ? t("Undoing…") : t("Undo to here")}
    </button>
  );
}

function useDiffRows(edit: ChatFileEdit, open: boolean) {
  return useQuery({
    queryKey: ["assistant-project", "version-diff", edit.file_id, edit.version],
    enabled: open,
    staleTime: Infinity,
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("assistant_project_file_versions")
          .select("id, file_id, version, path, content, change")
          .eq("file_id", edit.file_id)
          .lte("version", edit.version)
          .order("version", { ascending: false })
          .limit(2),
      ) as VersionRow[],
  });
}

function Diff({ edit }: { edit: ChatFileEdit }) {
  const versions = useDiffRows(edit, true);
  if (versions.isPending) return <div className={styles.diffLoading}>{t("Reading the diff…")}</div>;
  if (versions.isError || !versions.data?.length) return <div className={styles.diffLoading}>{t("Couldn't read this version.")}</div>;
  const current = versions.data.find((row) => row.version === edit.version) ?? versions.data[0];
  const previous = versions.data.find((row) => row.version < edit.version);
  const before = afterState(previous);
  const after = afterState(current);
  return <DiffLines before={before} after={after} path={edit.path} />;
}

interface DiffRow {
  key: string;
  kind: "same" | "added" | "removed" | "fold";
  text: string;
}

/** A compact line diff: unchanged runs longer than a few lines fold to a quiet count. */
function diffRows(before: string, after: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let unchanged: string[] = [];
  let n = 0;
  const flush = () => {
    if (!unchanged.length) return;
    if (unchanged.length <= 6) {
      for (const text of unchanged) rows.push({ key: `u${n++}`, kind: "same", text });
    } else {
      for (const text of unchanged.slice(0, 3)) rows.push({ key: `u${n++}`, kind: "same", text });
      rows.push({ key: `fold${n++}`, kind: "fold", text: t("{count} unchanged lines", { count: unchanged.length - 6 }) });
      for (const text of unchanged.slice(-3)) rows.push({ key: `u${n++}`, kind: "same", text });
    }
    unchanged = [];
  };
  for (const part of diffLines(before, after)) {
    const lines = part.value.split("\n");
    if (part.value.endsWith("\n")) lines.pop();
    if (!part.added && !part.removed) {
      unchanged.push(...lines);
      continue;
    }
    flush();
    for (const text of lines) rows.push({ key: `${part.added ? "a" : "r"}${n++}`, kind: part.added ? "added" : "removed", text });
  }
  flush();
  return rows.slice(0, 500);
}

function DiffLines({ before, after, path }: { before: string; after: string; path: string }) {
  const rows = diffRows(before, after);
  if (!rows.length) return <div className={styles.diffLoading}>{t("No text changed in {path}.", { path })}</div>;
  return (
    <pre className={styles.diff} aria-label={t("Diff of {path}", { path })}>
      {rows.map((row) => (
        <div key={row.key} data-kind={row.kind}>
          <span>{row.kind === "added" ? "+" : row.kind === "removed" ? "−" : row.kind === "fold" ? "…" : " "}</span>
          <code>{row.text || " "}</code>
        </div>
      ))}
    </pre>
  );
}
