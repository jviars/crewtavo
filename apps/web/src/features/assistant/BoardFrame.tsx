/** One locked artboard on the board canvas, with its label, selection actions and comment pins. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { boardFrameFacts, boardFrameInches } from "@crewtavo/core/assistantBoard";
import { Icon } from "@/components/ui/Icon";
import { formatNumber } from "@/lib/format";
import type { BoardComment, BoardFile, BoardFrame } from "./boardData";
import { frameDocument, hydrateBoardHtml } from "./boardData";
import { textAt, wordsIn, type BoardWords } from "./boardWords";
import styles from "./board.module.css";
import { t } from "@/lib/i18n";

export interface FramePoint {
  selector: string | null;
  text: string;
  /** The run of words double-clicked, which a word edit changes on its own. */
  words?: BoardWords | null;
  hasImage: boolean;
  x?: number;
  y?: number;
}

export type BoardMode = "select" | "comment" | "sticky";

/** A design's size as people say it: inches for what gets printed, pixels for what's on a screen. */
export function frameSizeWords(frame: BoardFrame): string {
  const inches = boardFrameInches(frame);
  if (!inches) return `${formatNumber(frame.width)} × ${formatNumber(frame.height)}`;
  return t("{width} × {height} in", { width: formatNumber(inches[0], 2, 0), height: formatNumber(inches[1], 2, 0) });
}

export function BoardFrameArt({
  frame,
  file,
  files,
  pictureUrls,
  comments,
  selected,
  selectedPoint = null,
  zoom,
  mode,
  interactive = true,
  onSelect,
  onPinPoint,
  onEditWords,
  onDropPhoto,
  onUseDesign,
  onAsk,
  onPlayLink,
}: {
  frame: BoardFrame;
  file: BoardFile | undefined;
  files: BoardFile[];
  pictureUrls: Record<string, string>;
  comments: BoardComment[];
  selected: boolean;
  /** The exact element last picked inside this frame, when one is. */
  selectedPoint?: FramePoint | null;
  zoom: number;
  mode: BoardMode;
  interactive?: boolean;
  onSelect?: (frame: BoardFrame, point: FramePoint) => void;
  /** Comment or sticky-note placement, from the mode that's on. */
  onPinPoint?: (frame: BoardFrame, point: FramePoint) => void;
  onEditWords?: (frame: BoardFrame, point: FramePoint) => void;
  onDropPhoto?: (frame: BoardFrame, point: FramePoint, photo: File) => void;
  onUseDesign?: (frame: BoardFrame) => void;
  onAsk?: (frame: BoardFrame) => void;
  onPlayLink?: (href: string) => void;
}) {
  const [pins, setPins] = useState<Record<string, { x: number; y: number }>>({});
  const [selectionBox, setSelectionBox] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const docRef = useRef<Document | null>(null);
  const latest = useRef({ mode, onSelect, onPinPoint, onEditWords, onDropPhoto, onPlayLink });
  latest.current = { mode, onSelect, onPinPoint, onEditWords, onDropPhoto, onPlayLink };
  const html = file?.content ? frameDocument(hydrateBoardHtml(file.content, files, pictureUrls, frame.path), frame.kind) : "";
  const { clear } = boardFrameFacts(frame);
  const openComments = useMemo(() => comments.filter((comment) => comment.kind === "comment" && comment.frame_id === frame.id), [comments, frame.id]);

  const measure = useCallback(() => {
    const doc = docRef.current;
    if (!doc) return;
    const next: Record<string, { x: number; y: number }> = {};
    for (const comment of openComments) {
      if (!comment.selector) {
        if (comment.x != null && comment.y != null) next[comment.id] = { x: comment.x, y: comment.y };
        continue;
      }
      const element = doc.getElementById(comment.selector.slice(1));
      if (!element) {
        if (comment.x != null && comment.y != null) next[comment.id] = { x: comment.x, y: comment.y };
        continue;
      }
      const rect = element.getBoundingClientRect();
      next[comment.id] = { x: Math.min(frame.width - 10, Math.max(10, rect.left + Math.min(rect.width / 2, 80))), y: Math.min(frame.height - 10, Math.max(10, rect.top + 8)) };
    }
    setPins((was) => {
      const before = Object.keys(was);
      const after = Object.keys(next);
      return before.length === after.length && after.every((id) => was[id]?.x === next[id]!.x && was[id]?.y === next[id]!.y) ? was : next;
    });
    const selectedElement = selectedPoint?.selector ? doc.getElementById(selectedPoint.selector.slice(1)) : null;
    const rect = selectedElement?.getBoundingClientRect() ?? null;
    const box = rect ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height } : null;
    setSelectionBox((was) => (was?.x === box?.x && was?.y === box?.y && was?.width === box?.width && was?.height === box?.height ? was : box));
  }, [openComments, frame.width, frame.height, selectedPoint?.selector]);

  useEffect(() => {
    const frameRequest = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(frameRequest);
  }, [measure, html]);

  /** A client point in frame coordinates, translating through the zoomed canvas. */
  const coordsAt = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const iframe = iframeRef.current;
    if (!iframe) return null;
    const box = iframe.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    return {
      x: Math.round((clientX - box.left) * (frame.width / box.width)),
      y: Math.round((clientY - box.top) * (frame.height / box.height)),
    };
  };

  /** The elements under a client point. */
  const elementsAt = (clientX: number, clientY: number): Element[] => {
    const doc = docRef.current;
    const at = coordsAt(clientX, clientY);
    if (!doc || !at) return [];
    return [...doc.elementsFromPoint(at.x, at.y)] as Element[];
  };

  const elementAt = (clientX: number, clientY: number): Element | null => elementsAt(clientX, clientY)[0] ?? null;

  const pointFor = (target: Element | null, x?: number, y?: number, run?: Text | null): FramePoint => {
    const doc = docRef.current;
    const FrameElement = doc?.defaultView?.Element ?? Element;
    const FrameHTMLElement = doc?.defaultView?.HTMLElement ?? HTMLElement;
    const FrameImage = doc?.defaultView?.HTMLImageElement ?? HTMLImageElement;
    const from = run?.parentElement ?? target;
    const element = from instanceof FrameElement ? from.closest("[id]") : null;
    const id = element?.getAttribute("id") ?? "";
    const selector = /^[A-Za-z][A-Za-z0-9_-]{0,80}$/.test(id) ? `#${id}` : null;
    const htmlElement = element instanceof FrameHTMLElement ? element : null;
    return {
      selector,
      text: htmlElement?.innerText?.trim().slice(0, 2000) ?? "",
      ...(run && element ? { words: wordsIn(element, run) } : {}),
      hasImage: Boolean(element && (element instanceof FrameImage || element.querySelector("img"))),
      ...(x != null ? { x } : {}),
      ...(y != null ? { y } : {}),
    };
  };

  const click = (event: React.MouseEvent) => {
    if (!interactive) return;
    event.preventDefault();
    event.stopPropagation();
    const target = elementAt(event.clientX, event.clientY);
    const doc = docRef.current;
    const FrameElement = doc?.defaultView?.Element ?? Element;
    const anchor = target instanceof FrameElement ? target.closest("a[href]") : null;
    if (anchor && latest.current.onPlayLink) {
      latest.current.onPlayLink(anchor.getAttribute("href") ?? "");
      return;
    }
    const at = coordsAt(event.clientX, event.clientY);
    const point = pointFor(target, at?.x, at?.y);
    if (latest.current.mode === "select") latest.current.onSelect?.(frame, point);
    else latest.current.onPinPoint?.(frame, point);
  };

  const doubleClick = (event: React.MouseEvent) => {
    if (!interactive || latest.current.mode !== "select") return;
    event.preventDefault();
    event.stopPropagation();
    const at = coordsAt(event.clientX, event.clientY);
    const target = elementAt(event.clientX, event.clientY);
    const doc = docRef.current;
    // The words under the pointer, not the whole section they're in.
    const run = doc && at ? textAt(doc, at.x, at.y, target) : null;
    const point = pointFor(target, at?.x, at?.y, run);
    if (point.selector && (point.words || point.text)) latest.current.onEditWords?.(frame, point);
  };

  const drop = (event: React.DragEvent) => {
    if (!interactive) return;
    event.preventDefault();
    event.stopPropagation();
    const photo = [...event.dataTransfer.files].find((file) => file.type.startsWith("image/"));
    if (!photo) return;
    const at = coordsAt(event.clientX, event.clientY);
    const under = elementsAt(event.clientX, event.clientY);
    const point = under.map((element) => pointFor(element, at?.x, at?.y)).find((point) => point.selector && point.hasImage) ?? pointFor(under[0] ?? null, at?.x, at?.y);
    latest.current.onDropPhoto?.(frame, point, photo);
  };

  return (
    <div id={`board-frame-${frame.id}`} className={styles.frameShell} data-selected={selected || undefined} data-picked={frame.picked || undefined} style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }}>
      <button
        type="button"
        className={styles.frameLabel}
        style={{ bottom: `calc(100% + ${6 / zoom}px)`, transform: `scale(${1 / zoom})`, maxWidth: Math.max(frame.width * zoom, 44) }}
        onClick={(event) => {
          event.stopPropagation();
          onSelect?.(frame, { selector: null, text: "", hasImage: false });
        }}
      >
        {frame.picked && <Icon name="check" size={13} bold />}
        <span className={styles.frameTitle}>{frame.title}</span>
        {selected && frame.width * zoom > 140 ? <small>{frameSizeWords(frame)}</small> : frame.picked && !selected ? <small>{t("Picked")}</small> : null}
      </button>
      <div className={styles.frameBox} data-clear={clear || undefined}>
        {html ? (
          <iframe
            ref={iframeRef}
            onLoad={(event) => {
              docRef.current = event.currentTarget.contentDocument;
              measure();
            }}
            title={frame.title}
            className={styles.frameFrame}
            sandbox="allow-same-origin"
            srcDoc={html}
          />
        ) : (
          <div className={styles.emptyCanvas}><div><p>{t("This frame's HTML isn't here yet.")}</p></div></div>
        )}
        {html && interactive && (
          <div
            className={styles.frameShield}
            data-mode={mode}
            aria-hidden="true"
            onClick={click}
            onDoubleClick={doubleClick}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes("Files")) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
              }
            }}
            onDrop={drop}
          />
        )}
        {selectionBox && selectedPoint?.selector && (
          <div
            className={styles.elementSelection}
            aria-hidden="true"
            style={{ left: selectionBox.x, top: selectionBox.y, width: selectionBox.width, height: selectionBox.height }}
          />
        )}
        {openComments.map((comment, index) =>
          pins[comment.id] ? (
            <button
              key={comment.id}
              type="button"
              className={styles.pin}
              data-done={comment.state === "done" || undefined}
              style={{ left: pins[comment.id]!.x, top: pins[comment.id]!.y }}
              title={comment.body}
              onClick={(event) => {
                event.stopPropagation();
                onSelect?.(frame, { selector: comment.selector, text: "", hasImage: false });
              }}
            >
              {index + 1}
            </button>
          ) : null,
        )}
      </div>
      {selected && interactive && (
        <div className={`${styles.frameActions} frameActions`} style={{ transform: `scale(${1 / Math.max(zoom, 0.15)})` }}>
          {/* A website page is made from the picked design: it isn't one to pick. */}
          {!frame.picked && frame.kind !== "website" && (
            <button type="button" className={styles.frameAction} data-primary onClick={() => onUseDesign?.(frame)}>
              <Icon name="check" size={14} bold />
              {t("Use this design")}
            </button>
          )}
          <button type="button" className={styles.frameAction} onClick={() => onAsk?.(frame)}>
            {t("Ask Tavo", { context: "board frame" })}
          </button>
          <span className={styles.toolSep} />
          <button type="button" className={styles.frameAction} onClick={() => onPinPoint?.(frame, { selector: null, text: "", hasImage: false })} aria-label={t("Comment on {title}", { title: frame.title })}>
            <Icon name="chat" size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
