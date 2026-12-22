/**
 * What an answer made in its project. A design on a board is a card with its name that opens it;
 * any other project file is a row: its path with its +/− counts and its diff one press away.
 * A whole answer is the restore point — never one file's version — because one turn can write
 * several files; "Undo to here" returns the project to how that answer left it. Versions are
 * immutable, so a diff is read once and kept.
 */
import { diffLines } from "diff";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useOpenScreen } from "./boardLinks";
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

/** The edits one answer made, oldest first. */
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

/** A file's edits in one answer: the last of them, with `from` the first version of the run they make. */
type WholeEdit = ChatFileEdit & { from: number };

/** One row a file, however many times the answer wrote it: what became of it, and all its lines together. */
export function wholeEdits(edits: ChatFileEdit[]): WholeEdit[] {
  const files = new Map<string, WholeEdit>();
  for (const edit of edits) {
    const was = files.get(edit.file_id);
    files.set(
      edit.file_id,
      was ? { ...edit, from: was.from, action: was.action === "create" && edit.action !== "delete" ? "create" : edit.action, added: was.added + edit.added, removed: was.removed + edit.removed } : { ...edit, from: edit.version },
    );
  }
  // A file the answer made is all new: its lines are what it ended with, though it wrote some of them twice.
  return [...files.values()].map((edit) => (edit.action === "create" ? { ...edit, added: Math.max(0, edit.added - edit.removed), removed: 0 } : edit));
}

/** What a design is, in the words of someone who'd use it. */
function frameKind(kind: string): string {
  if (kind === "website") return t("Website page");
  if (kind === "email") return t("Email");
  if (kind === "post") return t("Post");
  if (kind === "postcard") return t("Postcard");
  if (kind === "flyer") return t("Flyer");
  return t("Design");
}

/** The designs an answer drew or changed, as cards under its words like the files it makes: each once, as it left it. */
export function DesignCards({ answer }: { answer: ChatMessage }) {
  const openScreen = useOpenScreen();
  const byFile = new Map<string, { edit: ChatFileEdit; made: boolean }>();
  for (const edit of projectEdits(answer)) byFile.set(edit.file_id, { edit, made: edit.action === "create" || Boolean(byFile.get(edit.file_id)?.made) });
  const designs = [...byFile.values()].filter(({ edit }) => edit.frame && edit.action !== "delete");
  if (!designs.length || answer.state === "working") return null;
  return (
    <ul className={styles.madeFiles}>
      {designs.map(({ edit, made }) => {
        const frame = edit.frame!;
        const open = () => openScreen(`/assistant/boards/${frame.project_id}?frame=${frame.id}`);
        return (
          <li key={edit.file_id} className={styles.madeFile} data-kind="design">
            <button type="button" className={styles.madeFileMain} onClick={open} aria-label={t("Open {name}", { name: frame.title })}>
              <span className={styles.madeFileIcon} aria-hidden="true">
                <Icon name="palette" size={20} />
              </span>
              <span className={styles.madeFileText}>
                <span className={styles.madeFileName}>{frame.title}</span>
                <span className={styles.madeFileMeta}>{made ? frameKind(frame.kind) : `${frameKind(frame.kind)} · ${t("Updated")}`}</span>
              </span>
            </button>
            <span className={styles.madeFileActs}>
              <button type="button" className={styles.madeFileOpen} data-opens onClick={open}>
                {t("Open")}
              </button>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function ProjectEdits({ answer }: { answer: ChatMessage }) {
  // A design is a card of its own under the answer (DesignCards).
  const edits = wholeEdits(projectEdits(answer).filter((edit) => !edit.frame));
  if (!edits.length) return null;
  return (
    <section className={styles.fileEdits} aria-label={t("Files changed")}>
      {edits.map((edit) => (
        <FileEdit key={edit.file_id} edit={edit} />
      ))}
    </section>
  );
}

function FileEdit({ edit }: { edit: WholeEdit }) {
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

/** The bottom line of project work: cost on the left, the answer's restore point on the right. */
export function ProjectAnswerFooter({ answer, chatId, busy, run }: { answer: ChatMessage; chatId?: string | null; busy: boolean; run?: ChatRun | null }) {
  const edits = projectEdits(answer);
  // What it cost once it's done is on the line above the answer ("Worked for 12s · 1¢"); here only while it adds up.
  const live = run?.answer_id === answer.id && ["running", "paused"].includes(run.status);
  const cost = live ? Number(run.cost_usd) || 0 : 0;
  if (!edits.length && !cost) return null;
  return (
    <div className={styles.fileUndoLine}>
      <span>
        {cost > 0 ? t("{cost} so far", { cost: runCost(cost) }) : ""}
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

/** The file as the answer left it, and as it was before the answer's first edit of it. */
function useDiffRows(edit: WholeEdit, open: boolean) {
  return useQuery({
    queryKey: ["assistant-project", "version-diff", edit.file_id, edit.from, edit.version],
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
          .limit(edit.version - edit.from + 2),
      ) as VersionRow[],
  });
}

function Diff({ edit }: { edit: WholeEdit }) {
  const versions = useDiffRows(edit, true);
  if (versions.isPending) return <div className={styles.diffLoading}>{t("Reading the diff…")}</div>;
  if (versions.isError || !versions.data?.length) return <div className={styles.diffLoading}>{t("Couldn't read this version.")}</div>;
  const current = versions.data.find((row) => row.version === edit.version) ?? versions.data[0];
  const previous = versions.data.find((row) => row.version < edit.from);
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
