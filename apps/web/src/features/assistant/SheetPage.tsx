/**
 * The Sheet screen: a spreadsheet Tavo made open beside its chat. The grid, the formula bar and the
 * sheet tabs are Univer's, lazily loaded (SheetGrid.tsx); what's picked in the grid rides with the
 * next question as the composer's "F4 selected" tag, and the sheet itself goes along so Tavo reads
 * its rows as they are now. Typing in the grid is put away to the file after a pause, so Download,
 * Save to Drive and what Tavo reads are never behind it. When an answer writes the file again, the
 * grid opens it afresh and the header says Tavo changed it.
 *
 * The workbook crosses as the grid's own JSON (GET/POST /assistant/sheet): the .xlsx reading and
 * writing stay on the server, which keeps the spreadsheet writer's weight out of the app.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { IWorkbookData } from "@univerjs/core";
import { Icon } from "@/components/ui/Icon";
import { useDocumentTitle } from "@/components/ui/PageHeader";
import { refreshFiles } from "@/features/drive/data";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { closesTo } from "./boardLinks";
import { Conversation } from "./Conversation";
import { useAssistantOptions, useChats, useMessages } from "./data";
import { copyIntoDrive, downloadMade, savesToDrive, writtenOver, type MadeFile } from "./madeFile";
import { useOpening } from "./motion";
import type { GridHandle } from "./SheetGrid";
import styles from "./assistant.module.css";

const SheetGrid = lazy(() => import("./SheetGrid"));

/** How long after the last keystroke the grid is put away to its file. */
const SAVE_AFTER_MS = 2_500;

/** Said when Tavo's change opened over typing that hadn't been saved: it's gone, and they should know to type it again. */
const editsLost = () => toast.error(t("Tavo changed this spreadsheet while you were typing, so your last edits weren't kept."));

export function SheetPage() {
  const [params] = useSearchParams();
  const path = params.get("path") ?? "";
  const name = params.get("name") ?? t("spreadsheet.xlsx");
  const chatParam = params.get("chat");
  const navigate = useNavigate();
  const location = useLocation();
  const session = useSession();
  const { company } = session;
  const queryClient = useQueryClient();
  const options = useAssistantOptions();
  const [chatId, setChatId] = useState<string | null>(chatParam);
  useDocumentTitle(name);
  const opening = useOpening();

  // The workbook as the server reads the file: once per opening, and again when Tavo writes it over. It
  // isn't kept once the screen closes, so opening the file again reads what was saved, not the copy it
  // opened with; and its fingerprint travels with it, so a save is always checked against the copy shown.
  const [revision, setRevision] = useState(0);
  const book = useQuery({
    queryKey: ["assistant", company.id, "sheet", path, revision],
    staleTime: Infinity,
    gcTime: 0,
    meta: { silent: true },
    queryFn: async () => {
      const got = await api.get<{ book: IWorkbookData; fingerprint?: string }>(`/assistant/sheet?path=${encodeURIComponent(path)}`);
      return { book: got.book, fingerprint: got.fingerprint ?? null };
    },
    enabled: Boolean(path),
  });

  // An answer that names this file has written it over: open it afresh, and say Tavo changed it. What the
  // chat the screen opened with already said (the answer that made the file, say) is old news, read once.
  const { data: messages } = useMessages(chatId);
  const title = useChats().data?.find((c) => c.id === chatId)?.title ?? "";
  const [changedAt, setChangedAt] = useState<number | null>(null);
  const seenAnswers = useRef<Set<string>>(new Set());
  const primed = useRef(false);
  useEffect(() => {
    if (!messages) return;
    const before = !primed.current && chatId === chatParam;
    primed.current = true;
    if (writtenOver(messages, path, seenAnswers.current, before)) {
      if (dirty.current) editsLost();
      dirty.current = false;
      setChangedAt(Date.now());
      setRevision((r) => r + 1);
    }
  }, [messages, path, chatId, chatParam]);

  // The grid's own state: what's picked, whether there are edits waiting, how to read it out.
  const [selection, setSelection] = useState<string | null>(null);
  const [dropped, setDropped] = useState<string | null>(null);
  const grid = useRef<GridHandle | null>(null);
  const dirty = useRef(false);
  const saving = useRef<Promise<void> | null>(null);
  // The file's fingerprint as the grid opened it: a save writes over only while it still matches,
  // so edits never write over what Tavo wrote meanwhile — his version opens afresh instead (409).
  const fingerprint = useRef<string | null>(null);
  useEffect(() => {
    if (book.data) fingerprint.current = book.data.fingerprint;
  }, [book.data]);

  const putAway = useCallback(async () => {
    if (!dirty.current || !grid.current) return;
    dirty.current = false;
    const workbook = await grid.current.save();
    if (!workbook) return;
    // Writes never overlap: one in the air when another comes waits for it, so a slow save can't
    // come back after a newer one and turn its own fingerprint stale (a 409 it caused itself).
    const write = (saving.current ?? Promise.resolve()).then(async () => {
      try {
        const written = await api.post<{ fingerprint?: string }>("/assistant/sheet", { path, book: workbook, fingerprint: fingerprint.current ?? undefined });
        if (written.fingerprint) fingerprint.current = written.fingerprint;
      } catch (e) {
        if ((e as { status?: number }).status === 409) {
          // Tavo wrote the file meanwhile: his version opens afresh, and these edits are gone with the old grid.
          dirty.current = false;
          editsLost();
          setChangedAt(Date.now());
          setRevision((r) => r + 1);
          return;
        }
        dirty.current = true;
        toast.error(t("That spreadsheet couldn't be saved. Try again."));
      }
    });
    saving.current = write;
    await write;
  }, [path]);

  useEffect(() => {
    if (!book.data) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const kick = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void putAway(), SAVE_AFTER_MS);
    };
    edited.current = kick;
    return () => {
      if (timer) clearTimeout(timer);
      edited.current = null;
    };
  }, [book.data, putAway]);
  const edited = useRef<(() => void) | null>(null);
  const onEdit = useCallback(() => {
    dirty.current = true;
    edited.current?.();
  }, []);

  /** What's typed and not yet saved is, before a question goes: Tavo reads the sheet as it's shown, and changes that one. */
  const beforeAsk = async () => {
    try {
      await putAway();
      await saving.current;
    } catch {
      // The question goes all the same, and what's typed stays to be saved with the next edit.
      dirty.current = true;
    }
  };

  /** Edits waiting are written before the bytes leave for a download or Drive. */
  const flush = async () => {
    dirty.current = true;
    await putAway();
    await saving.current;
  };

  const file: MadeFile = useMemo(
    () => ({ path, name, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size: 0, kind: "spreadsheet" }),
    [path, name],
  );
  const [busy, setBusy] = useState(false);
  const download = async () => {
    try {
      setBusy(true);
      await flush();
      await downloadMade(file);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("That file couldn't be downloaded. Try again."));
    } finally {
      setBusy(false);
    }
  };
  const saveToDrive = async () => {
    try {
      setBusy(true);
      await flush();
      await copyIntoDrive(company.id, file, {});
      refreshFiles(queryClient);
      toast.success(t("Saved to Drive"), { description: t("It's in Company files.") });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("That didn't work. Try again."));
    } finally {
      setBusy(false);
    }
  };

  // The pick rides with the next question, as the chip says; dropping it keeps it off until another cell is picked.
  const sendSelection = selection && selection !== dropped ? selection : null;
  const onSelection = useCallback((a1: string | null) => {
    setSelection((was) => {
      if (a1 !== was) setDropped(null);
      return a1;
    });
  }, []);

  if (!path) {
    return (
      <div className={styles.sheetMissing}>
        <p>{t("That spreadsheet isn't there anymore.")}</p>
        <Link to="/assistant">{t("Back to the chat")}</Link>
      </div>
    );
  }

  return (
    <div className={styles.sheetScreen} data-moving={opening}>
      <aside className={styles.sheetChat}>
        <header className={styles.sheetChatHead}>
          <h2 className={styles.title}>{chatId ? title : t("New chat")}</h2>
          <Link to={chatId ? `/assistant/${chatId}` : "/assistant"} viewTransition className={styles.iconButton} aria-label={t("Open the full chat")} title={t("Open the full chat")}>
            <Icon name="maximize" size={16} />
          </Link>
        </header>
        {options.data && !options.data.off_reason && (
          <Conversation
            key={chatId ?? "new"}
            chatId={chatId}
            options={options.data}
            onChat={(id) => setChatId(id)}
            onGone={() => setChatId(null)}
            variant="panel"
            sheet={{ path, name, selection: sendSelection }}
            beforeAsk={beforeAsk}
            selectionTag={sendSelection ? { label: t("{cell} selected", { cell: sendSelection }), onDrop: () => setDropped(sendSelection) } : null}
            placeholder={t("Ask about this sheet")}
            hello={(composer) => <div className={styles.sheetHello}>{composer}</div>}
          />
        )}
      </aside>
      <section className={styles.sheetMain}>
        <header className={styles.sheetBar}>
          <span className={styles.madeFileIcon} data-kind="spreadsheet" aria-hidden="true">
            <Icon name="fileXls" size={20} />
          </span>
          <h1 className={styles.sheetName}>{name}</h1>
          {changedAt && <span className={styles.sheetChanged}>{t("Changed by Tavo just now")}</span>}
          <span className={styles.grow} />
          <button type="button" className={styles.sheetAction} onClick={download} disabled={busy}>
            <Icon name="download" size={15} /> {t("Download")}
          </button>
          {savesToDrive(session) && (
            <button type="button" className={styles.sheetAction} onClick={saveToDrive} disabled={busy}>
              <Icon name="folderMove" size={15} /> {t("Save to Drive")}
            </button>
          )}
          <button type="button" className={styles.iconButton} onClick={() => navigate(closesTo(location.state, chatId, "/assistant"), { viewTransition: true })} aria-label={t("Close")} title={t("Close")}>
            <Icon name="x" size={18} />
          </button>
        </header>
        <div className={styles.sheetGrid}>
          {book.data ? (
            <Suspense fallback={<p className={styles.sheetLoading}>{t("Opening the spreadsheet…")}</p>}>
              <SheetGrid key={`${path}.${revision}`} book={book.data.book} onSelection={onSelection} onEdit={onEdit} handle={grid} />
            </Suspense>
          ) : book.error ? (
            <p className={styles.sheetLoading}>{t("That spreadsheet couldn't be opened.")}</p>
          ) : (
            <p className={styles.sheetLoading}>{t("Opening the spreadsheet…")}</p>
          )}
        </div>
      </section>
    </div>
  );
}
