/**
 * A reply of Tavo's in Team chat (the API's routes/chatTavo.ts), under its words: what it's doing
 * while it works, the changes it asks about, and why it couldn't answer. It answers as the person
 * who asked, so only they see its changes in full (from their own answer, which only they read),
 * OK or skip them, and stop it; everyone else sees what it asked for and how that ended. Its words
 * are read as each person (chat_tavo_words): the asker, and those who see all they can, read them.
 */
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { ChatTavo, ChatTavoFile } from "@crewtavo/core/chat";
import type { ChatChange } from "@crewtavo/core/assistantChat";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { Icon, type IconName } from "@/components/ui/Icon";
import { useTavoSettings } from "@/features/assistant/data";
import { changeWords, detailLine, hasOwnSummary, stepWords, summaryWords } from "@/features/assistant/changeWords";
import { madeFileMeta } from "@/features/assistant/madeFile";
import { api, supabase, unwrap } from "@/lib/api";
import { toast } from "@/lib/toast";
import { errorMessage } from "@/lib/errors";
import { getLocale, t } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import type { ChatMessage } from "./data";
import a from "@/features/assistant/assistant.module.css";
import s from "./chat.module.css";

/** As Tavo's own chat marks a change (features/assistant/Thread.tsx). */
const changeIcon = (tool: string): IconName =>
  /^(delete|remove|archive|cancel)_/.test(tool) ? "trash" : /^(send|text|email)_/.test(tool) ? "send" : /schedule|visit/.test(tool) ? "calendar" : /^(create|add)_/.test(tool) ? "plus" : "edit";

/** Tavo's words in a reply, and the files its answer made (chat_tavo_words). */
export interface TavoWords {
  body: string;
  files: ChatTavoFile[];
}

/**
 * Tavo's words in a reply, read as this person: null when they may not read them. Read again each
 * time the reply says its words changed (rev), keeping the last while the new ones come.
 */
export function useTavoWords(message: ChatMessage) {
  const tavo = message.tavo;
  return useQuery({
    queryKey: ["chat", "tavo-words", message.id, tavo?.rev ?? 0],
    queryFn: async () => {
      const row = unwrap(await supabase().from("chat_tavo_words").select("body, files").eq("message_id", message.id).maybeSingle()) as unknown as { body: string; files: ChatTavoFile[] | null } | null;
      return row ? ({ body: row.body, files: row.files ?? [] } satisfies TavoWords) : null;
    },
    enabled: Boolean(tavo) && !message.deleted_at,
    placeholderData: keepPreviousData,
  });
}

const KIND_ICON: Record<ChatTavoFile["kind"], IconName> = { spreadsheet: "fileXls", document: "fileDoc", pdf: "filePdf", picture: "image", slides: "filePpt" };

/**
 * The files Tavo made in its reply, for whoever may read its words: what each is, and Download. The
 * link comes from the server, which checks again that this person may read the reply.
 */
export function TavoFiles({ message, files }: { message: ChatMessage; files: ChatTavoFile[] }) {
  const [busy, setBusy] = useState<number | null>(null);
  if (!files.length) return null;
  const download = async (n: number) => {
    setBusy(n);
    try {
      const { url } = await api.get<{ url: string }>(`/chat/tavo/${message.id}/files/${n}`);
      const link = document.createElement("a");
      link.href = url;
      link.download = files[n]!.name;
      link.rel = "noopener";
      link.click();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("That file couldn't be downloaded. Try again."));
    } finally {
      setBusy(null);
    }
  };
  return (
    <ul className={a.madeFiles}>
      {files.map((file, n) => (
        <li key={n} className={a.madeFile} data-kind={file.kind}>
          <span className={a.madeFileMain}>
            <span className={a.madeFileIcon} aria-hidden="true">
              <Icon name={KIND_ICON[file.kind] ?? "file"} size={20} />
            </span>
            <span className={a.madeFileText}>
              <span className={a.madeFileName}>{file.name}</span>
              <span className={a.madeFileMeta}>{madeFileMeta(file)}</span>
            </span>
          </span>
          <span className={a.madeFileActs}>
            <button type="button" className={a.madeFileOpen} onClick={() => void download(n)} disabled={busy !== null} aria-label={t("Download {name}", { name: file.name })}>
              {t("Download")}
            </button>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** For someone who may not read Tavo's words: that it answered, and who may. */
export function TavoPrivate({ asker }: { asker: string }) {
  return <p className={s.tavoNote}>{t("Tavo answered {name}. Only people who can see everything {name} can see its answer.", { name: asker })}</p>;
}

/** Still working this long after it began: the server stopped partway (a restart), so it shows as stopped. */
const STALE_MS = 15 * 60_000;

/**
 * Whether a reply still marked as working was left partway. It began as the reply was posted, or,
 * carrying on after its changes were OK'd, when that OK came (tavo.since): someone may take an hour
 * to answer, and the work that follows isn't late for it. One waiting for an OK is never stopped.
 */
export function tavoStopped(tavo: Pick<ChatTavo, "state" | "since">, postedAt: string, now = Date.now()): boolean {
  if (tavo.state !== "working") return false;
  const began = Date.parse(tavo.since ?? "");
  return now - (Number.isNaN(began) ? Date.parse(postedAt) : began) > STALE_MS;
}

export function TavoStatus({ message, tavo, asker, said }: { message: ChatMessage; tavo: ChatTavo; asker: string; said: boolean }) {
  const { userId } = useSession();
  const mine = tavo.for === userId;
  const stale = tavoStopped(tavo, message.created_at);
  const stop = useMutation({ mutationFn: () => api.post(`/chat/tavo/${message.id}/stop`, {}) });

  if (stale) return <p className={s.tavoNote}>{t("Tavo stopped before it finished.")}</p>;
  if (tavo.state === "working") {
    const last = tavo.steps.at(-1);
    const step = last ? stepWords(last) : undefined;
    return (
      <div className={s.tavoWorking}>
        <p className={a.working} role="status">
          {step ?? (said ? t("Writing") : t("Thinking"))}
          <span aria-hidden="true">…</span>
        </p>
        {mine && (
          <button type="button" className={s.tavoStop} onClick={() => stop.mutate()} disabled={stop.isPending}>
            <Icon name="x" size={14} />
            {t("Stop")}
          </button>
        )}
      </div>
    );
  }
  if (tavo.state === "waiting") return mine && tavo.answer ? <TavoApproval message={message} tavo={tavo} /> : <Waiting tavo={tavo} asker={asker} />;
  return (
    <>
      <Ended tavo={tavo} />
      {tavo.state === "failed" && <p className={s.tavoNote}>{mine && tavo.note ? translateError(getLocale(), tavo.note) : t("Tavo couldn't answer.")}</p>}
    </>
  );
}

/** For everyone but the person who asked: what it's waiting for their OK on. */
function Waiting({ tavo, asker }: { tavo: ChatTavo; asker: string }) {
  const waiting = tavo.changes.filter((c) => c.state === "waiting");
  return (
    <div className={s.tavoNote}>
      <p>{t("Waiting for {name} to OK:", { name: asker })}</p>
      <ul className={s.tavoChanges}>
        {waiting.map((c, i) => (
          <li key={i}>
            <Icon name="alertCircle" size={14} />
            {changeWords(c)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** How the changes it asked about ended. */
function Ended({ tavo }: { tavo: ChatTavo }) {
  if (!tavo.changes.length) return null;
  return (
    <ul className={s.tavoChanges}>
      {tavo.changes.map((c, i) => (
        <li key={i} data-state={c.state}>
          <Icon name={c.state === "done" ? "check" : c.state === "skipped" ? "x" : "alertCircle"} size={14} />
          {c.state === "skipped" ? t("Skipped: {change}", { change: changeWords(c) }) : c.state === "failed" ? t("Didn't work: {change}", { change: changeWords(c) }) : changeWords(c)}
        </li>
      ))}
    </ul>
  );
}

/** The changes waiting for the OK of the person who asked, in full, from their own answer. */
function TavoApproval({ message, tavo }: { message: ChatMessage; tavo: ChatTavo }) {
  const settings = useTavoSettings();
  const answer = useQuery({
    queryKey: ["chat", "tavo", tavo.answer, tavo.changes.map((c) => c.state).join()],
    queryFn: async () => unwrap(await supabase().from("assistant_messages").select("id, changes, state").eq("id", tavo.answer!).maybeSingle()) as unknown as { id: string; changes: ChatChange[]; state: string } | null,
  });
  const changes = (answer.data?.changes ?? []).filter((c) => c.state === "waiting");
  const [picked, setPicked] = useState<Set<string> | null>(null);
  useEffect(() => setPicked(null), [answer.data]);
  const chosen = picked ?? new Set(changes.map((c) => c.id));
  const decide = useMutation({
    meta: { inline: true },
    mutationFn: (approve: string[]) => api.post(`/chat/tavo/${message.id}/decide`, { approve, settings }),
  });
  if (answer.isPending) return <p className={a.working}>{t("Loading")}<span aria-hidden="true">…</span></p>;
  if (!changes.length) return null;
  const several = changes.length > 1;
  const flip = (id: string) => {
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
  };
  // Sent: the reply says it's working again as soon as the server has it.
  const busy = decide.isPending || decide.isSuccess;
  return (
    <section className={`${a.ask} ${s.tavoAsk}`} aria-label={t("Needs your OK")}>
      <header className={a.askHead}>
        <Icon name="alertCircle" size={16} />
        <span>{t("Needs your OK")}</span>
        <span className={a.askCount}>{t.plural(changes.length, { one: "{count} change", other: "{count} changes" })}</span>
      </header>
      {changes.map((change) => (
        <div key={change.id} className={a.change}>
          {several ? (
            <input type="checkbox" className={a.changeCheck} checked={chosen.has(change.id)} onChange={() => flip(change.id)} aria-label={t("Make this change: {change}", { change: changeWords(change) })} />
          ) : (
            <span className={a.changeIcon}><Icon name={changeIcon(change.tool)} size={16} /></span>
          )}
          <div className={a.changeBody}>
            <div className={a.changeTitle}>{changeWords(change)}</div>
            {/* Its own words for the change; what will happen is the title and the lines under it, which Crewtavo wrote. */}
            {hasOwnSummary(change) && <div className={a.changeSummary}>“{summaryWords(change)}”</div>}
            {change.details.length > 0 && (
              <dl className={a.lines}>
                {change.details.map(([key, value]) => {
                  const [name, words] = detailLine(key, value);
                  return (
                    <div key={key} className={a.line} data-long={value.length > 80 || undefined}>
                      <dt>{name}</dt>
                      <dd>{words}</dd>
                    </div>
                  );
                })}
              </dl>
            )}
          </div>
        </div>
      ))}
      <p className={s.tavoPrivate}>{t("Only you see this. The chat sees what Tavo asked for and what you chose.")}</p>
      {decide.error && <p className="field-error">{errorMessage(decide.error)}</p>}
      <footer className={a.askFoot}>
        <button type="button" className="btn btn-ghost" onClick={() => decide.mutate([])} disabled={busy}>{t("Skip")}</button>
        <button type="button" className="btn btn-primary" onClick={() => decide.mutate([...chosen])} disabled={busy || !chosen.size}>
          {several ? t("Approve {count} of {total}", { count: chosen.size, total: changes.length }) : t("Approve")}
        </button>
      </footer>
    </section>
  );
}
