/** The board's dialogs and overlays: pinned notes, word edits, comments, export and Play. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { boardFrameFacts, boardFrameInches, boardFrameIsWebPage } from "@crewtavo/core/assistantBoard";
import { Icon } from "@/components/ui/Icon";
import { formatNumber, timeAgo } from "@/lib/format";
import { frameSizeWords } from "./BoardFrame";
import { pngScale } from "./boardExportRunner";
import type { BoardComment, BoardFrame } from "./boardData";
import { frameDocument, hydrateBoardHtml } from "./boardData";
import type { BoardFile } from "./boardData";
import styles from "./board.module.css";
import { t } from "@/lib/i18n";

/** A new comment or sticky note, with the place it's going named above the field. */
export function PinDialog({
  kind,
  where,
  open,
  onClose,
  onSave,
  saving,
}: {
  kind: "comment" | "sticky";
  where: string;
  open: boolean;
  onClose: () => void;
  onSave: (body: string) => void;
  saving: boolean;
}) {
  const [body, setBody] = useState("");
  useEffect(() => {
    if (open) setBody("");
  }, [open]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (body.trim()) onSave(body.trim());
  };
  return (
    <Dialog open={open} onClose={onClose} title={kind === "sticky" ? t("Add a sticky note") : t("Add a comment")} description={where}>
      <form className="dialog-body" onSubmit={submit}>
        <Field label={kind === "sticky" ? t("Note") : t("Comment")}>
          <textarea className="textarea" value={body} onChange={(event) => setBody(event.target.value)} rows={4} maxLength={2000} required autoFocus placeholder={kind === "sticky" ? t("What should whoever works here remember?") : t("What should change here?")} />
        </Field>
        <div className="form-actions">
          <Button type="button" onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={saving}>{kind === "sticky" ? t("Put it on the board") : t("Pin the comment")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A double-clicked element's words, saved server-side as a new file version. */
export function WordEditDialog({
  edit,
  onClose,
  onSave,
  saving,
}: {
  edit: { selector: string; text: string } | null;
  onClose: () => void;
  onSave: (text: string) => void;
  saving: boolean;
}) {
  const [text, setText] = useState("");
  useEffect(() => {
    if (edit) setText(edit.text);
  }, [edit]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim()) onSave(text.trim());
  };
  return (
    <Dialog open={Boolean(edit)} onClose={onClose} title={t("Change the words")} description={edit ? t("On {selector}. Saved as a new version, so Undo can bring the old words back.", { selector: edit.selector }) : undefined}>
      <form className="dialog-body" onSubmit={submit}>
        <Field label={t("Words")}>
          <textarea className="textarea" value={text} onChange={(event) => setText(event.target.value)} rows={4} maxLength={2000} required autoFocus />
        </Field>
        <div className="form-actions">
          <Button type="button" onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={saving}>{t("Save the words")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The comments pinned to the board, open ones first. */
export function CommentsPanel({
  comments,
  frames,
  authors = {},
  onClose,
  onDone,
  onSend,
  sending,
}: {
  comments: BoardComment[];
  frames: BoardFrame[];
  authors?: Record<string, string>;
  onClose: () => void;
  onDone: (comment: BoardComment, done: boolean) => void;
  onSend: (comments: BoardComment[]) => void;
  sending: boolean;
}) {
  const ordered = [...comments].sort((a, b) => (a.state === b.state ? Date.parse(b.created_at) - Date.parse(a.created_at) : a.state === "open" ? -1 : 1));
  const open = comments.filter((comment) => comment.state === "open" && !comment.sent_to_tavo);
  return (
    <aside className={styles.commentsPanel} aria-label={t("Board comments")}>
      <div className={styles.commentsHead}>
        <h2>{t("Comments")}</h2>
        <button type="button" className={styles.iconButton} onClick={onClose} aria-label={t("Close comments")}>
          <Icon name="x" size={18} />
        </button>
      </div>
      <div className={styles.commentsList}>
        {!ordered.length && <p className={styles.commentsEmpty}>{t("Nothing pinned yet. Use the speech bubble in the board toolbar, then click a spot.")}</p>}
        {ordered.map((comment) => {
          const frame = frames.find((row) => row.id === comment.frame_id);
          return (
            <article key={comment.id} className={styles.commentCard} data-done={comment.state === "done" || undefined}>
              <div className={styles.commentMeta}>
                <Icon name={comment.kind === "sticky" ? "note" : "chat"} size={13} />
                {comment.author_user_id && authors[comment.author_user_id] ? <span>{authors[comment.author_user_id]}</span> : null}
                <span>{frame?.title ?? t("The board")}</span>
                {comment.selector && <span>{comment.selector}</span>}
                <span>{timeAgo(comment.created_at)}</span>
              </div>
              <p className={styles.commentBody}>{comment.body}</p>
              <div className={styles.commentActions}>
                {comment.kind === "comment" && !comment.sent_to_tavo && comment.state === "open" && (
                  <button type="button" className={styles.commentAction} onClick={() => onSend([comment])}>{t("Send to Tavo")}</button>
                )}
                {comment.sent_to_tavo && <span className={styles.commentAction}>{t("Sent to Tavo")}</span>}
                <button type="button" className={styles.commentAction} onClick={() => onDone(comment, comment.state !== "done")}>
                  {comment.state === "done" ? t("Open again") : t("Mark done")}
                </button>
              </div>
            </article>
          );
        })}
      </div>
      {open.length > 0 && (
        <div className={styles.commentsFoot}>
          <Button variant="primary" block icon="send" loading={sending} onClick={() => onSend(open)}>
            {t("Send {count} to Tavo", { count: open.length })}
          </Button>
        </div>
      )}
    </aside>
  );
}

/** Export the selected frame, or every frame on the visible page as one print PDF. */
export type ExportFormat = "png" | "pdf" | "html";

export function ExportDialog({
  open,
  frame,
  canPdfAll,
  onClose,
  onExport,
  busy,
}: {
  open: boolean;
  /** The design to export: the one selected, or the page's first. */
  frame: BoardFrame | null;
  canPdfAll: boolean;
  onClose: () => void;
  onExport: (format: ExportFormat, how: { all: boolean; clear: boolean }) => void;
  busy: boolean;
}) {
  const [format, setFormat] = useState<ExportFormat>("png");
  const [all, setAll] = useState(false);
  const [clear, setClear] = useState(false);
  const artwork = frame ? boardFrameFacts(frame).clear : false;
  useEffect(() => {
    if (open) {
      setFormat("png");
      setAll(false);
      setClear(artwork);
    }
  }, [open, artwork]);
  const scale = frame ? pngScale(frame) : 1;
  const printed = frame ? boardFrameInches(frame) !== null : false;
  return (
    <Dialog open={open} onClose={onClose} title={t("Export")} description={frame ? t("From “{title}”.", { title: frame.title }) : t("Pick a frame first.")}>
      <div className="dialog-body">
        <div className={styles.exportChoices} role="radiogroup" aria-label={t("Export as")}>
          <label className={styles.exportChoice} data-current={format === "png" || undefined}>
            <input type="radio" className="sr-only" name="board-export-format" checked={format === "png"} onChange={() => setFormat("png")} />
            <Icon name="image" size={20} />
            <span><strong>{t("PNG picture")}</strong><span>{frame && scale !== 1 ? t("{width} × {height} pixels, sharp enough to print.", { width: formatNumber(Math.round(frame.width * scale)), height: formatNumber(Math.round(frame.height * scale)) }) : t("For social posts and sharing, at the frame's own size.")}</span></span>
          </label>
          <label className={styles.exportChoice} data-current={format === "pdf" || undefined}>
            <input type="radio" className="sr-only" name="board-export-format" checked={format === "pdf"} onChange={() => setFormat("pdf")} />
            <Icon name="filePdf" size={20} />
            <span><strong>{t("Print PDF")}</strong><span>{frame && printed && artwork ? t("At its real size, {size}, on white. For a shirt or a sticker, use the PNG.", { size: frameSizeWords(frame) }) : frame && printed ? t("At its real size, {size}, ready for a printer.", { size: frameSizeWords(frame) }) : t("Pictures of each frame at 300 dpi, ready for a printer.")}</span></span>
          </label>
          <label className={styles.exportChoice} data-current={format === "html" || undefined}>
            <input type="radio" className="sr-only" name="board-export-format" checked={format === "html"} onChange={() => setFormat("html")} />
            <Icon name="code" size={20} />
            <span><strong>{t("HTML file")}</strong><span>{t("The frame's locked HTML, for keeping or handing to a developer.")}</span></span>
          </label>
        </div>
        {format === "png" && frame && !boardFrameIsWebPage(frame) && (
          <label className="check-row" style={{ marginTop: 12 }}>
            <input type="checkbox" checked={clear} onChange={(event) => setClear(event.target.checked)} />
            <span>{t("Nothing behind the art, for a shirt, a sticker or a logo")}</span>
          </label>
        )}
        {format === "pdf" && canPdfAll && (
          <label className="check-row" style={{ marginTop: 12 }}>
            <input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />
            <span>{t("Every frame on this page, each as a page of the PDF")}</span>
          </label>
        )}
        <div className="form-actions">
          <Button type="button" onClick={onClose}>{t("Cancel")}</Button>
          <Button type="button" variant="primary" icon="download" loading={busy} disabled={!frame && !(format === "pdf" && all)} onClick={() => onExport(format, { all: format === "pdf" && all, clear: format === "png" && clear })}>
            {t("Export")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Full-screen play: links inside one locked artboard move to the artboard they name. */
export function PlayOverlay({
  frame,
  frames,
  html,
  files,
  pictureUrls,
  onFrame,
  onClose,
}: {
  frame: BoardFrame;
  frames: BoardFrame[];
  html: string;
  files: BoardFile[];
  pictureUrls: Record<string, string>;
  onFrame: (frame: BoardFrame) => void;
  onClose: () => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const index = frames.findIndex((row) => row.id === frame.id);

  useEffect(() => {
    const measure = () => {
      const box = stage.current?.getBoundingClientRect();
      if (!box) return;
      setScale(Math.min((box.width - 28) / frame.width, (box.height - 28) / frame.height, 1));
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (stage.current) observer.observe(stage.current);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [frame.width, frame.height]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowRight" && frames[index + 1]) onFrame(frames[index + 1]!);
      if (event.key === "ArrowLeft" && frames[index - 1]) onFrame(frames[index - 1]!);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [frames, index, onClose, onFrame]);

  const followLinks = (iframe: HTMLIFrameElement) => {
    const doc = iframe.contentDocument;
    const FrameElement = doc?.defaultView?.Element;
    if (!doc || !FrameElement) return;
    doc.addEventListener(
      "click",
      (event) => {
        event.preventDefault();
        const anchor = event.target instanceof FrameElement ? event.target.closest("a[href]") : null;
        if (!anchor) return;
        const href = (anchor.getAttribute("href") ?? "").split("#")[0].replace(/^\.\//, "").replace(/^\//, "");
        const target = frames.find((row) => row.path === href || row.path.endsWith(`/${href}`) || row.path.split("/").at(-1) === href);
        if (target) onFrame(target);
      },
      true,
    );
  };

  return (
    <div className={styles.playOverlay} role="dialog" aria-modal="true" aria-label={t("Play {title}", { title: frame.title })}>
      <div className={styles.playTop}>
        <button type="button" className={styles.playButton} onClick={onClose} aria-label={t("Close play")}><Icon name="x" size={20} /></button>
        <strong>{frame.title}</strong>
        <button type="button" className={styles.playButton} disabled={!frames[index - 1]} onClick={() => frames[index - 1] && onFrame(frames[index - 1]!)} aria-label={t("Previous artboard")}><Icon name="arrowLeft" size={20} /></button>
        <button type="button" className={styles.playButton} disabled={!frames[index + 1]} onClick={() => frames[index + 1] && onFrame(frames[index + 1]!)} aria-label={t("Next artboard")}><Icon name="arrowRight" size={20} /></button>
      </div>
      <div ref={stage} className={styles.playStage}>
        <div className={styles.playScale} style={{ width: frame.width, height: frame.height, transform: `translate(-50%, -50%) scale(${scale})` }}>
          <iframe
            key={frame.id}
            title={frame.title}
            width={frame.width}
            height={frame.height}
            className={styles.playFrame}
            data-clear={boardFrameFacts(frame).clear || undefined}
            sandbox="allow-same-origin"
            srcDoc={frameDocument(hydrateBoardHtml(html, files, pictureUrls), frame.kind)}
            onLoad={(event) => followLinks(event.currentTarget)}
          />
        </div>
      </div>
      <p className={styles.playHint}>{t("Links between artboards work here. Esc closes.")}</p>
    </div>
  );
}
