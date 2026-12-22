/**
 * One Tavo project: the Assistant on the left, and on the right the canvas of a design board (or a
 * campaign's), or a website: its live preview, its pages side by side and its code. Frames are locked
 * HTML, comments and sticky notes pin to real places, and small edits go through the API as new
 * versions. A website is a project apart from the board it was designed on, and each links to the
 * other; one built before that keeps both, and its designs open as a board at ?view=design.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { TransformComponent, TransformWrapper, type ReactZoomPanPinchRef } from "react-zoom-pan-pinch";
import { postcardSizeForFrame } from "@crewtavo/core/assistantCampaign";
import { POSTCARD_SIZE_INFO } from "@crewtavo/core/postcards";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { useDocumentTitle } from "@/components/ui/PageHeader";
import { ErrorState } from "@/components/ui/States";
import { api, supabase, unwrapOne } from "@/lib/api";
import { base64Of, packagePicture, refuseIncompleteSvg, seeThroughPicture } from "@/lib/files";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { BoardFrameArt, type BoardMode, type FramePoint } from "./BoardFrame";
import { closesTo, openedFromChat } from "./boardLinks";
import type { BoardWords } from "./boardWords";
import { CommentsPanel, ExportDialog, PinDialog, PlayOverlay, WordEditDialog, type ExportFormat } from "./BoardOverlays";
import { CodeFrame } from "./CodeFrame";
import { Conversation } from "./Conversation";
import { useLive, useOpening } from "./motion";
import { PublishWebsiteDialog } from "./PublishWebsiteDialog";
import { WebsitePreviewPane } from "./WebsitePreview";
import { useWebsiteState } from "./websiteData";
import { useAssistantOptions } from "./data";
import { TavoBetaOnly } from "./TavoBetaOnly";
import { useRailwayReturn } from "../settings/WebAddressSettings";
import { boardFrameFacts, boardFrameIsWebPage, designMemoryFrom, hasDesignMemory, type DesignMemory } from "@crewtavo/core/assistantBoard";
import { boardPages, framesOnPage, hydrateBoardHtml, useBoard, useBoardPictureUrls, type BoardComment, type BoardFrame } from "./boardData";
import { exportFrameHtml, exportFramePng, exportFramesPdf } from "./boardExportRunner";
import { useCampaignRenditions } from "./campaignRenditions";
import styles from "./board.module.css";
import { intlLocaleOf } from "@crewtavo/core/i18n";
import { msg, t } from "@/lib/i18n";

function codeLanguageFor(path: string) {
  const end = path.split(".").pop()?.toLowerCase() ?? "";
  return { html: "html", htm: "html", css: "css", js: "javascript", json: "json", xml: "xml", svg: "xml", txt: "plaintext" }[end] ?? "plaintext";
}

interface PinDraft {
  kind: "comment" | "sticky";
  frame: BoardFrame | null;
  selector: string | null;
  x: number | null;
  y: number | null;
  where: string;
}

interface Bounds {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

const LOCAL_CHAT = (projectId: string, userId: string) => `crewtavo.board.chat.${userId}.${projectId}`;
const HighlightedCode = lazy(() => import("./HighlightedCode"));

export function BoardPage() {
  const { projectId } = useParams();
  const [params] = useSearchParams();
  return (
    <TavoBetaOnly>
      {/* A board and its website are the same screen for the router: each starts afresh. */}
      <Board key={`${projectId}.${params.get("view") ?? ""}`} />
    </TavoBetaOnly>
  );
}

function Board() {
  const { projectId = null } = useParams();
  const session = useSession();
  const queryClient = useQueryClient();
  const options = useAssistantOptions();
  const board = useBoard(projectId);
  const data = board.data ?? null;
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  // A website that holds its own designs, from before a website was a project of its own.
  const holdsDesigns = data?.project.kind === "website" && !data.project.design_project_id && data.frames.some((frame) => frame.kind !== "website");
  const websiteProject = data?.project.kind === "website" && !(holdsDesigns && params.get("view") === "design");
  const campaignProject = data?.project.kind === "campaign";
  const frames = useMemo(() => {
    const all = data?.frames ?? [];
    return holdsDesigns ? all.filter((frame) => (frame.kind === "website") === websiteProject) : all;
  }, [data?.frames, holdsDesigns, websiteProject]);
  const comments = useMemo(() => {
    const all = data?.comments ?? [];
    return holdsDesigns ? all.filter((comment) => !comment.frame_id || frames.some((frame) => frame.id === comment.frame_id)) : all;
  }, [data?.comments, holdsDesigns, frames]);
  const pictureUrls = useBoardPictureUrls(data?.files ?? []);
  useDocumentTitle(data?.project.title ?? t("Board"));
  const opening = useOpening();
  const live = useLive(board.isSuccess);
  useRailwayReturn();

  const [chatId, setChatId] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [page, setPage] = useState<string | null>(null);
  const [view, setView] = useState<"board" | "preview" | "code">("board");
  const [mode, setMode] = useState<BoardMode>("select");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedPoint, setSelectedPoint] = useState<FramePoint | null>(null);
  const [zoom, setZoom] = useState(0.4);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [pinDraft, setPinDraft] = useState<PinDraft | null>(null);
  const [wordEdit, setWordEdit] = useState<{ frame: BoardFrame; selector: string; text: string; words: BoardWords | null } | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [codePath, setCodePath] = useState<string | null>(null);
  const [playId, setPlayId] = useState<string | null>(null);
  const transform = useRef<ReactZoomPanPinchRef | null>(null);
  const sendToAssistant = useRef<((text: string) => Promise<boolean>) | null>(null);

  // Opened from a chat, that chat stays beside it: Tavo may be waiting there for what's picked here.
  // Otherwise the board's chat follows the project where its maker knows it. Tavo chats are personal,
  // so on a shared board a teammate's own conversation is this device's, never the maker's chat.
  const [gone, setGone] = useState<string | null>(null);
  const opener = openedFromChat(location.state);
  // Not one that turned out to be deleted, which would push aside the chat started here since.
  const cameFrom = opener === gone ? null : opener;
  useEffect(() => {
    if (!projectId) return;
    if (cameFrom) {
      setChatId(cameFrom);
      return;
    }
    if (data?.project.chat_id && data.project.user_id === session.userId) {
      setChatId(data.project.chat_id);
      return;
    }
    try {
      setChatId(localStorage.getItem(LOCAL_CHAT(projectId, session.userId)));
    } catch {
      setChatId(null);
    }
  }, [projectId, cameFrom, data?.project.chat_id, data?.project.user_id, session.userId]);

  const pages = useMemo(() => boardPages(frames), [frames]);
  useEffect(() => {
    if (!page || !pages.includes(page)) setPage(pages[0] ?? "Main");
  }, [pages, page]);
  const visibleFrames = useMemo(() => framesOnPage(frames, page), [frames, page]);
  const selected = visibleFrames.find((frame) => frame.id === selectedId) ?? null;
  const fileFor = useMemo(() => {
    const byPath = new Map((data?.files ?? []).map((file) => [file.path, file]));
    return (frame: BoardFrame) => byPath.get(frame.path);
  }, [data?.files]);
  const codeFiles = useMemo(() => {
    const elsewhere = new Set((data?.frames ?? []).filter((frame) => !frames.includes(frame)).map((frame) => frame.path));
    return (data?.files ?? []).filter((file) => typeof file.content === "string" && !elsewhere.has(file.path));
  }, [data?.files, data?.frames, frames]);
  const codeFile = codeFiles.find((file) => file.path === codePath) ?? null;
  useEffect(() => {
    if (!codeFiles.length || codeFile) return;
    const framePath = (selected ?? visibleFrames[0])?.path;
    setCodePath(codeFiles.some((file) => file.path === framePath) ? framePath! : codeFiles[0]!.path);
  }, [codeFiles, codeFile, selected, visibleFrames]);

  const rows = useMemo(() => boardRows(visibleFrames), [visibleFrames]);
  const bounds = useMemo(() => boundsFor(visibleFrames, comments), [visibleFrames, comments]);
  const firstFrameId = visibleFrames[0]?.id ?? null;
  const websiteFilesStamp = useMemo(() => (data?.files ?? []).map((file) => [file.id, file.path, file.kind, file.version, file.size_bytes, file.storage_path ?? "", file.deleted ? 1 : 0].join(":")).join("|"), [data?.files]);
  const websiteState = useWebsiteState(projectId ?? undefined, websiteProject, websiteFilesStamp);
  const websitePageNames = useMemo(
    () => [...new Set((data?.frames ?? []).filter((frame) => frame.kind === "website").sort((a, b) => a.x - b.x || a.y - b.y).map((frame) => frame.title.trim()).filter(Boolean))],
    [data?.frames],
  );
  /** There's a website to look at, and so one to publish. */
  const built = websiteProject && websitePageNames.length > 0;
  /** The canvas starts a little above and left of the work, so something added can move where it starts. What's being looked at stays where it is on the screen. */
  const start = useRef<{ page: string; x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const was = start.current;
    const now = { page: `${projectId}:${page}`, x: bounds.minX, y: bounds.minY };
    start.current = now;
    const board = transform.current;
    if (!board || was?.page !== now.page || (was.x === now.x && was.y === now.y)) return;
    const { positionX, positionY, scale } = board.state;
    void board.setTransform(positionX + (now.x - was.x) * scale, positionY + (now.y - was.y) * scale, scale, 0).catch(() => undefined);
  }, [projectId, page, bounds.minX, bounds.minY]);
  const viewTouched = useRef(false);
  const previewStarted = useRef(false);
  /** What the board was last fitted to: a page and its designs. */
  const fitted = useRef<{ page: string; frames: string[] } | null>(null);
  /** The person has moved around the board or is working on it: it stays where they put it. */
  const moved = useRef(false);
  /** The board is in its place, so it can be shown: until then it would be seen jumping there. */
  const [placed, setPlaced] = useState(false);
  useEffect(() => {
    if (view !== "board") {
      fitted.current = null;
      setPlaced(false);
    }
    if (!data || view !== "board") return;
    const now = { page: `${projectId}:${page}`, frames: visibleFrames.map((frame) => frame.id) };
    const was = fitted.current?.page === now.page ? fitted.current : null;
    const first = !was || (!was.frames.length && now.frames.length > 0);
    // Designs that Tavo or a teammate adds come into view, unless the person is looking at something.
    const added = !first && now.frames.some((id) => !was.frames.includes(id));
    if (!was) moved.current = false;
    if (!first && (!added || moved.current || window.innerWidth <= 700)) {
      fitted.current = now;
      return;
    }
    const timer = setTimeout(() => {
      const board = transform.current;
      if (!board) return;
      fitted.current = now;
      setPlaced(true);
      if (!first) return void board.fitToView({ minScale: 0.08, maxScale: 0.9, animationTime: 420, animationType: "easeOutCubic" }).catch(() => undefined);
      if (firstFrameId && window.innerWidth <= 700) {
        const first = visibleFrames[0]!;
        const scale = Math.min(0.6, (window.innerWidth - 28) / first.width, (window.innerHeight - 210) / first.height);
        void board.zoomToElement(`board-frame-${firstFrameId}`, scale, 0).catch(() => undefined);
      } else void board.fitToView({ minScale: 0.08, maxScale: 0.9, animationTime: 0 }).catch(() => undefined);
    }, 60);
    return () => clearTimeout(timer);
  }, [data, view, projectId, page, firstFrameId, visibleFrames]);

  // A design's card in the chat opens the board at that design: its page, picked out and filling the view.
  const wanted = params.get("frame");
  const [openedPage, setOpenedPage] = useState<{ path: string } | null>(null);
  useEffect(() => {
    if (!wanted || !data) return;
    const frame = data.frames.find((row) => row.id === wanted);
    if (!frame) return;
    if (holdsDesigns && (frame.kind === "website") !== websiteProject) {
      setParams((now) => (websiteProject ? now.set("view", "design") : now.delete("view"), now), { replace: true, state: location.state });
      return;
    }
    viewTouched.current = true;
    // A website page is best seen as its visitors will: in the live preview.
    setView(frame.kind === "website" ? "preview" : "board");
    if (frame.kind === "website") setOpenedPage({ path: frame.path });
    setPage(frame.page);
    setSelectedId(frame.id);
    setSelectedPoint(null);
    setChatOpen(false);
    moved.current = true;
    // After the page's own first fit, which would undo it.
    const timer = setTimeout(() => {
      const board = transform.current;
      const area = board?.instance.wrapperComponent;
      if (board && area) void board.zoomToElement(`board-frame-${frame.id}`, Math.min(1, (area.clientWidth - 48) / frame.width, (area.clientHeight - 250) / frame.height), 200).catch(() => undefined);
      setParams((now) => (now.delete("frame"), now), { replace: true, state: location.state });
    }, 160);
    return () => clearTimeout(timer);
  }, [wanted, data, setParams, holdsDesigns, websiteProject, location.state]);

  // A website project's working view is its live preview once Tavo has made a real page. Until then
  // the board is still where directions and the first page land, so nobody is dropped into an error.
  useEffect(() => {
    if (!websiteProject || previewStarted.current || viewTouched.current) return;
    if (built) {
      previewStarted.current = true;
      setView("preview");
    }
  }, [websiteProject, built]);

  /** The other half of the work: a board's website, or the board a website was designed on. */
  const open = useCallback((to: string) => navigate(to, { state: location.state, viewTransition: true }), [navigate, location.state]);
  const websiteAt = websiteProject ? null : holdsDesigns ? `/assistant/boards/${projectId}` : data?.website ? `/assistant/boards/${data.website.id}` : null;
  const designAt = !websiteProject ? null : holdsDesigns ? `/assistant/boards/${projectId}?view=design` : data?.project.design_project_id ? `/assistant/boards/${data.project.design_project_id}` : null;

  // When the chat beside this board starts its website, the screen follows it there, the same chat
  // still beside it. Only for the person whose chat it is: a teammate looking at the board stays.
  const websiteHere = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!data || !board.isFetchedAfterMount) return;
    const site = data.website;
    const before = websiteHere.current;
    websiteHere.current = site?.id ?? null;
    if (before === undefined || !site || site.id === before) return;
    if (site.user_id === session.userId && site.chat_id && site.chat_id === chatId) open(`/assistant/boards/${site.id}`);
  }, [data, board.isFetchedAfterMount, chatId, session.userId, open]);

  const rememberChat = (id: string) => {
    if (!projectId) return;
    setChatId(id);
    try {
      localStorage.setItem(LOCAL_CHAT(projectId, session.userId), id);
    } catch {
      // Private mode can't remember it here; the maker's project row is still asked below.
    }
    if (data?.project.chat_id || data?.project.user_id !== session.userId) return;
    void (async () => {
      await supabase().from("assistant_projects").update({ chat_id: id }).eq("id", projectId).is("chat_id", null);
    })();
  };

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["assistant-board", projectId] });

  const ask = async (text: string) => {
    setChatOpen(true);
    await sendToAssistant.current?.(text);
  };

  const pinMutation = useMutation({
    mutationFn: async ({ draft, body }: { draft: PinDraft; body: string }) => {
      if (!projectId || !data) throw new Error(t("The board isn't loaded yet."));
      unwrapOne(
        await supabase()
          .from("assistant_board_comments")
          .insert({
            project_id: projectId,
            company_id: session.company.id,
            frame_id: draft.frame?.id ?? null,
            file_path: draft.frame?.path ?? null,
            selector: draft.selector,
            x: draft.x,
            y: draft.y,
            kind: draft.kind,
            body,
            author_user_id: session.userId,
          })
          .select("id")
          .single(),
      );
    },
    onSuccess: async () => {
      setPinDraft(null);
      setCommentsOpen(true);
      await invalidate();
    },
    onError: (error) => toast.error(error.message),
  });

  const wordMutation = useMutation({
    mutationFn: async ({ frame, selector, text, words }: { frame: BoardFrame; selector: string; text: string; words: BoardWords | null }) => {
      const file = fileFor(frame);
      if (!file) throw new Error(t("This frame's HTML isn't here yet."));
      return api.post(`/assistant/boards/${projectId}/word-edit`, { path: frame.path, selector, text, ...(words ? { words } : {}), expected_version: file.version });
    },
    onSuccess: async () => {
      setWordEdit(null);
      toast.success(t("Words saved"));
      await invalidate();
    },
    onError: (error) => toast.error(error.message),
  });

  const photoMutation = useMutation({
    mutationFn: async ({ frame, point, photo }: { frame: BoardFrame; point: FramePoint; photo: File }) => {
      if (!point.selector) throw new Error(t("Drop the photo on a named picture slot."));
      if (!point.hasImage) throw new Error(t("That spot isn't a picture slot."));
      const file = fileFor(frame);
      if (!file) throw new Error(t("This frame's HTML isn't here yet."));
      await refuseIncompleteSvg(photo);
      // A logo keeps nothing behind it; anything else goes as a photo.
      const clear = await seeThroughPicture(photo);
      const body = clear ?? (await packagePicture(photo));
      if (!body) throw new Error(t("Crewtavo can't read that photo. Try a JPEG or PNG."));
      const element = point.selector.slice(1).replace(/[^A-Za-z0-9_-]/g, "-");
      const stem = frame.path.replace(/\.html?$/i, "").replace(/[^A-Za-z0-9/_-]+/g, "-");
      const picturePath = `pictures/${stem}-${element}-${crypto.randomUUID()}`.slice(0, 276) + (clear ? ".png" : ".jpg");
      // One request: the photo is stored only if it can go into the slot, and counts toward the company's storage.
      await api.post(`/assistant/boards/${projectId}/picture`, {
        path: picturePath,
        data: await base64Of(body),
        type: clear ? "image/png" : "image/jpeg",
        place: { path: frame.path, selector: point.selector, expected_version: file.version },
      });
    },
    onSuccess: async () => {
      toast.success(t("Photo placed"));
      await invalidate();
    },
    onError: (error) => toast.error(error.message),
  });

  const doneMutation = useMutation({
    mutationFn: async ({ comment, done }: { comment: BoardComment; done: boolean }) => {
      unwrapOne(await supabase().from("assistant_board_comments").update({ state: done ? "done" : "open" }).eq("id", comment.id).select("id").single());
    },
    onSuccess: invalidate,
    onError: (error) => toast.error(error.message),
  });

  const [exporting, setExporting] = useState(false);
  const [sendingComments, setSendingComments] = useState(false);

  const pinAtFrame = (frame: BoardFrame, point: FramePoint) => {
    // A sticky note lies on the canvas even when it names the frame it belongs to. The frame row
    // reaching this callback is already placed in the plane, so its own place plus the point in it
    // is the plane point; the database keeps the board's unshifted coordinates.
    const sticky = mode === "sticky" && point.x != null && point.y != null;
    const x = sticky ? Math.round(frame.x + point.x! + bounds.minX) : (point.x ?? null);
    const y = sticky ? Math.round(frame.y + point.y! + bounds.minY) : (point.y ?? null);
    setPinDraft({
      kind: sticky ? "sticky" : "comment",
      frame,
      selector: sticky ? null : point.selector,
      x,
      y,
      where: point.selector && !sticky ? t("On “{title}”, at {selector}.", { title: frame.title, selector: point.selector }) : t("On “{title}”.", { title: frame.title }),
    });
  };

  const canvasPin = (event: MouseEvent<HTMLDivElement>) => {
    if (mode === "select" || !transform.current) return;
    if ((event.target as Element).closest(`.${styles.frameShell}, .${styles.sticky}, .${styles.toolbar}`)) return;
    const point = transform.current.clientToContent(event.clientX, event.clientY);
    const x = Math.round(point.x + bounds.minX);
    const y = Math.round(point.y + bounds.minY);
    setPinDraft({ kind: mode, frame: null, selector: null, x, y, where: mode === "sticky" ? t("A note on the board.") : t("A spot on the board.") });
  };

  const sendComments = async (comments: BoardComment[]) => {
    if (!comments.length) return;
    setSendingComments(true);
    try {
      const lines = comments.map((comment, index) => {
        const frame = data?.frames.find((row) => row.id === comment.frame_id);
        const place = [frame ? t("frame “{title}” ({path})", { title: frame.title, path: frame.path }) : t("the board"), comment.selector].filter(Boolean).join(", ");
        return t("{index}. On {place}: {body}", { index: index + 1, place, body: comment.body });
      });
      const sent = await sendToAssistant.current?.(t("Please work through these open board comments. Make each requested change, then mark that comment done:\n{lines}", { lines: lines.join("\n") }));
      setChatOpen(true);
      if (sent !== false) {
        await Promise.all(
          comments.map(async (comment) => {
            const { error } = await supabase().from("assistant_board_comments").update({ sent_to_tavo: true }).eq("id", comment.id);
            if (error) throw error;
          }),
        );
        await invalidate();
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("Those comments couldn't be sent. Try again."));
    } finally {
      setSendingComments(false);
    }
  };

  const useDesign = (frame: BoardFrame) => {
    void ask(t("I like “{title}”. Use it as this board's design.", { title: frame.title }));
  };

  const askAboutFrame = (frame: BoardFrame) => {
    const point = selectedId === frame.id ? selectedPoint : null;
    if (point?.selector) {
      void ask(
        point.text
          ? t("What works in “{title}” at {selector} on this board, and what would you change next? Its words are “{text}”.", { title: frame.title, selector: point.selector, text: point.text })
          : t("What works in “{title}” at {selector} on this board, and what would you change next?", { title: frame.title, selector: point.selector }),
      );
      return;
    }
    void ask(t("What works in “{title}” on this board, and what would you change next?", { title: frame.title }));
  };

  const hydratedFor = (frame: BoardFrame) => {
    const file = fileFor(frame);
    return file?.content ? hydrateBoardHtml(file.content, data?.files ?? [], pictureUrls.data ?? {}, frame.path) : "";
  };
  // While a campaign board is open its post and postcard pieces' pictures are drawn and kept
  // current: a send reads only a picture stamped with the piece's own version.
  useCampaignRenditions(projectId ?? null, campaignProject, data?.frames ?? [], data?.files ?? [], hydratedFor);

  const doExport = async (format: ExportFormat, { all, clear }: { all: boolean; clear: boolean }) => {
    const targetFrames = all ? visibleFrames : [selected ?? visibleFrames[0]].filter((frame): frame is BoardFrame => Boolean(frame));
    if (!targetFrames.length) return;
    setExporting(true);
    try {
      const designs = targetFrames.map((frame) => ({ frame, html: hydratedFor(frame) }));
      if (format === "html") await exportFrameHtml(designs[0]!, Object.values(pictureUrls.data ?? {}));
      else if (format === "png") await exportFramePng(designs[0]!, clear);
      else await exportFramesPdf(all ? `${data?.project.title ?? t("Board")} ${page ?? ""}` : targetFrames[0]!.title, designs);
      setExportOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("That export couldn't be written. Try again."));
    } finally {
      setExporting(false);
    }
  };

  if (!projectId) return null;
  // A refresh that fails says so in a toast, and the board stays as it was last read.
  if (board.error && !board.data) {
    return <div className="page-narrow"><div className="card"><ErrorState error={board.error} onRetry={() => void board.refetch()} /></div></div>;
  }

  const project = data?.project;
  const designMemory = hasDesignMemory(project?.design_memory) ? designMemoryFrom(project?.design_memory) : null;
  const openComments = comments.filter((comment) => comment.state === "open").length;
  const pickedFrame = data?.frames.find((frame) => frame.picked) ?? null;
  const playFrame = visibleFrames.find((frame) => frame.id === playId) ?? null;

  return (
    <div className={styles.page} data-chat-open={chatOpen || undefined} data-moving={opening}>
      <header className={styles.top}>
        <button type="button" className={`${styles.iconButton} ${styles.chatToggle}`} onClick={() => setChatOpen((open) => !open)} aria-label={chatOpen ? t("Hide Tavo") : t("Show Tavo")} title={chatOpen ? t("Hide Tavo") : t("Show Tavo")}>
          <Icon name="sparkle" size={18} />
        </button>
        <nav className={styles.crumbs} aria-label={t("Board path")}>
          <Link to="/assistant">{t("Tavo")}</Link>
          <span>›</span>
          <Link to="/assistant/boards">{t("Projects")}</Link>
          <span>›</span>
          <strong>{project?.title ?? "…"}</strong>
          {designMemory?.source?.title && (designAt
            ? <button type="button" className={styles.designCrumb} onClick={() => open(designAt)} title={t("Open the design")}><i />{t("Design: {title}", { title: designMemory.source.title })}</button>
            : <span className={styles.designCrumb}><i />{t("Design: {title}", { title: designMemory.source.title })}</span>)}
        </nav>
        <div className={styles.topActions}>
          {built && (
            <button type="button" className={`${styles.topButton} ${styles.publishButton}`} aria-label={t("Publish…")} onClick={() => setPublishOpen(true)}>
              <Icon name="globe" size={15} />
              <span>{t("Publish…")}</span>
            </button>
          )}
          {websiteAt && (
            <button type="button" className={styles.topButton} aria-label={t("Open the website")} onClick={() => open(websiteAt)}>
              <Icon name="globe" size={15} />
              <span>{t("Website")}</span>
            </button>
          )}
          {!websiteProject && (
            <button type="button" className={styles.topButton} aria-label={t("Play")} onClick={() => visibleFrames[0] && setPlayId((selected ?? visibleFrames[0]).id)} disabled={!visibleFrames.length}>
              <Icon name="play" size={15} />
              <span>{t("Play")}</span>
            </button>
          )}
          <button type="button" className={styles.topButton} data-primary aria-label={t("Export")} onClick={() => setExportOpen(true)} disabled={!visibleFrames.length}>
            <Icon name="download" size={15} />
            <span>{t("Export")}</span>
          </button>
          <button type="button" className={styles.iconButton} onClick={() => navigate(closesTo(location.state, chatId), { viewTransition: true })} aria-label={websiteProject ? t("Close the website") : t("Close the board")} title={t("Close")}>
            <Icon name="x" size={18} />
          </button>
        </div>
      </header>

      <div className={styles.body}>
        <aside className={styles.chat} aria-label={websiteProject ? t("Tavo beside the website") : t("Tavo beside the board")}>
          {options.data ? (
            <Conversation
              key={chatId ?? `new-${projectId}`}
              chatId={chatId}
              options={options.data}
              onChat={rememberChat}
              onGone={() => {
                setGone(chatId);
                setChatId(null);
                try {
                  // The one remembered here may be another, still there: this one may only have been where the board was opened from.
                  const key = LOCAL_CHAT(projectId, session.userId);
                  if (localStorage.getItem(key) === chatId) localStorage.removeItem(key);
                } catch {
                  // Nothing to forget.
                }
              }}
              mention={project ? { kind: "board", id: project.id, label: project.title, detail: websiteProject ? t("The website beside this chat") : t("The board beside this chat") } : null}
              draftKey={`board-${projectId}`}
              onSendReady={(send) => {
                sendToAssistant.current = send;
              }}
              threadTail={designMemory ? (
                <DesignMemoryCard
                  memory={designMemory}
                  about={websiteProject ? "website" : campaignProject ? "campaign" : "board"}
                  webPage={Boolean(pickedFrame && boardFrameIsWebPage(pickedFrame))}
                  onEdit={() => void ask(t("I want to change the design memory saved for this board. Ask me what should change, then update it."))}
                  built={built}
                  onWebsite={websiteAt ? () => open(websiteAt) : null}
                  onDesign={designAt ? () => open(designAt) : null}
                  onBuild={() => void ask(campaignProject
                    ? t("Build the campaign on this board from its picked design: the post picture and its caption, the postcard front and the words for its back, the email, and the flyer — then show me what would go out.")
                    : t("Build the website from this board's picked design."))}
                  onPost={() => void ask(t("Make a matching social post from this board's picked design."))}
                  onMore={() => void ask(t("What else could we make in this board's picked design? Offer me a few pieces to choose from."))}
                />
              ) : null}
              onOpenBoard={() => setChatOpen(false)}
              variant="board"
              placeholder={websiteProject ? t("Ask for a change to the website") : t("Ask about the board, or select something first")}
              hello={(composer) => (
                <div className={styles.boardHello}>
                  <div className={styles.boardHelloWords}>
                    <h2>{websiteProject ? t("Build it with Tavo") : t("Design it with Tavo")}</h2>
                    <p>{websiteProject ? t("Ask for a page, new words or a different photo. The preview shows each change.") : t("Something to wear, print, post or put on a truck: say what it is, and Tavo draws it on the board. Ask for changes, or pick the one you like.")}</p>
                  </div>
                  {composer}
                </div>
              )}
            />
          ) : null}
        </aside>

        <main className={styles.workspace}>
          <div className={styles.tabs}>
            <div className={styles.viewTabs} role="tablist" aria-label={websiteProject ? t("Website views") : t("Board views")}>
              {built && <button type="button" className={styles.tab} data-current={view === "preview" || undefined} onClick={() => { viewTouched.current = true; setView("preview"); }}>{t("Preview")}</button>}
              <button type="button" className={styles.tab} data-current={view === "board" || undefined} onClick={() => { viewTouched.current = true; setView("board"); }}>{websiteProject ? t("Pages") : t("Board")}</button>
              <button type="button" className={styles.tab} data-current={view === "code" || undefined} onClick={() => { viewTouched.current = true; setCodePath((selected ?? visibleFrames[0])?.path ?? null); setView("code"); }}>{t("Code")}</button>
            </div>
            {campaignProject && <span className={styles.pieceCount}>{pieceCountLabel(frames)}</span>}
            {pages.length > 1 && view === "board" && (
              <div className={styles.pageTabs} aria-label={t("Board pages")}>
                {pages.map((name) => (
                  <button key={name} type="button" className={styles.tab} data-current={name === page || undefined} onClick={() => setPage(name)}>{name}</button>
                ))}
              </div>
            )}
            {campaignProject && <AddSize onPick={(label) => void ask(t("Add a {size} version of the campaign's pieces to this board, in the same design.", { size: label }))} />}
            <button type="button" className={styles.commentCount} onClick={() => {
                // The list opens over the canvas, where the comments are pinned.
                setCommentsOpen(view !== "board" || !commentsOpen);
                if (view !== "board") {
                  viewTouched.current = true;
                  setView("board");
                }
              }}>
              {t.plural(openComments, { one: "{count} comment", other: "{count} comments" }, { count: openComments })}
            </button>
          </div>

          {view === "board" ? (
            <div className={styles.canvasArea} data-live={live} data-placed={placed || undefined} onPointerDownCapture={() => void (moved.current = true)} onWheelCapture={() => void (moved.current = true)}>
              <TransformWrapper
                ref={transform}
                minScale={0.05}
                maxScale={2.5}
                initialScale={0.4}
                centerOnInit
                limitToBounds={false}
                doubleClick={{ disabled: true }}
                panning={{ velocityDisabled: true, excluded: ["toolbar", "frameActions", "sticky"] }}
                onTransform={(_ref, state) => setZoom(state.scale)}
              >
                <TransformComponent wrapperClass={styles.zoomWrapper} contentClass={styles.zoomContent}>
                  <div className={styles.plane} style={{ width: bounds.width, height: bounds.height }} onClick={canvasPin}>
                    {rows.map((row) => (
                      <h2 key={row.name} className={styles.rowTitle} style={{ left: row.x - bounds.minX, top: row.y - bounds.minY - 32 / zoom - 24, transform: `scale(${1 / zoom})` }}>{row.name}</h2>
                    ))}
                    {visibleFrames.map((frame) => {
                      const placed = { ...frame, x: frame.x - bounds.minX, y: frame.y - bounds.minY };
                      return (
                        <Fragment key={frame.id}>
                          {campaignProject && pieceTag(placed, zoom)}
                        <BoardFrameArt
                          key={frame.id}
                          frame={placed}
                          file={fileFor(frame)}
                          files={data?.files ?? []}
                          pictureUrls={pictureUrls.data ?? {}}
                          comments={comments}
                          selected={selectedId === frame.id}
                          selectedPoint={selectedId === frame.id ? selectedPoint : null}
                          zoom={zoom}
                          mode={mode}
                          onSelect={(row, point) => {
                            setSelectedId(row.id);
                            setSelectedPoint(point);
                          }}
                          onPinPoint={pinAtFrame}
                          onEditWords={(row, point) => point.selector && setWordEdit({ frame: row, selector: point.selector, text: point.words?.text ?? point.text, words: point.words ?? null })}
                          onDropPhoto={(row, point, photo) => photoMutation.mutate({ frame: row, point, photo })}
                          onUseDesign={useDesign}
                          onAsk={askAboutFrame}
                        />
                        </Fragment>
                      );
                    })}
                    {comments
                      .filter((comment) => comment.kind === "comment" && !comment.frame_id && comment.x !== null && comment.y !== null)
                      .map((comment, index) => (
                        <button
                          key={comment.id}
                          type="button"
                          className={styles.pin}
                          data-done={comment.state === "done" || undefined}
                          style={{ left: comment.x! - bounds.minX, top: comment.y! - bounds.minY }}
                          title={comment.body}
                          onClick={(event) => {
                            event.stopPropagation();
                            setCommentsOpen(true);
                          }}
                        >
                          {index + 1}
                        </button>
                      ))}
                    {comments
                      .filter((comment) => comment.kind === "sticky" && comment.x !== null && comment.y !== null)
                      .map((comment) => (
                        <button
                          key={comment.id}
                          type="button"
                          className={`${styles.sticky} sticky`}
                          data-done={comment.state === "done" || undefined}
                          style={{ left: comment.x! - bounds.minX, top: comment.y! - bounds.minY }}
                          onClick={(event) => {
                            event.stopPropagation();
                            setCommentsOpen(true);
                          }}
                        >
                          <strong>{comment.author_user_id && data?.authors[comment.author_user_id] ? t("From {name}", { name: data.authors[comment.author_user_id]! }) : t("Note")}</strong>
                          {comment.body}
                        </button>
                      ))}
                  </div>
                </TransformComponent>
              </TransformWrapper>

              {data && !visibleFrames.length && (
                <div className={styles.emptyCanvas}>
                  {websiteProject ? (
                    <div>
                      <h2>{t("No pages yet")}</h2>
                      <p>{t("Tavo builds them from the picked design, and each one shows here as soon as it's written.")}</p>
                      <p style={{ marginTop: 12, pointerEvents: "auto" }}>
                        <Button variant="primary" onClick={() => void ask(t("Build this website's pages from its design."))}>{t("Build the pages")}</Button>
                      </p>
                    </div>
                  ) : <div>
                    <h2>{t("What do you want to design?")}</h2>
                    <p>{t("Tell Tavo in the chat, or start with one of these. It draws a few ideas here, side by side.")}</p>
                    <div className={styles.starts}>
                      {STARTS.map((start) => (
                        <button key={start} type="button" onClick={() => void ask(`/design ${t(start)}`)}>{t(start)}</button>
                      ))}
                    </div>
                  </div>}
                </div>
              )}

              <div className={`${styles.toolbar} toolbar`}>
                <button type="button" className={styles.tool} data-current={mode === "select" || undefined} onClick={() => setMode("select")} aria-label={t("Select")} title={t("Select")}><Icon name="pointer" size={16} /></button>
                <button type="button" className={styles.tool} data-current={mode === "comment" || undefined} onClick={() => setMode("comment")} aria-label={t("Comment")} title={t("Comment")}><Icon name="chat" size={16} /></button>
                <button type="button" className={styles.tool} data-current={mode === "sticky" || undefined} onClick={() => setMode("sticky")} aria-label={t("Sticky note")} title={t("Sticky note")}><Icon name="note" size={16} /></button>
                <span className={styles.toolSep} />
                <button type="button" className={styles.tool} onClick={() => void transform.current?.zoomOut()} aria-label={t("Zoom out")} title={t("Zoom out")}><Icon name="zoomOut" size={16} /></button>
                <button type="button" className={styles.zoomReadout} onClick={() => { moved.current = false; void transform.current?.fitToView({ minScale: 0.08, maxScale: 0.9, animationTime: 160 }); }} aria-label={t("Fit the board")} title={t("Fit the board")}>{Math.round(zoom * 100)}%</button>
                <button type="button" className={styles.tool} onClick={() => void transform.current?.zoomIn()} aria-label={t("Zoom in")} title={t("Zoom in")}><Icon name="zoomIn" size={16} /></button>
                <span className={styles.toolSep} />
                <button type="button" className={styles.tool} onClick={() => (selected ?? visibleFrames[0]) && setPlayId((selected ?? visibleFrames[0]!).id)} disabled={!visibleFrames.length} aria-label={t("Play")} title={t("Play")}><Icon name="play" size={16} /></button>
              </div>

              {commentsOpen && (
                <CommentsPanel
                  comments={comments}
                  frames={frames}
                  authors={data?.authors ?? {}}
                  onClose={() => setCommentsOpen(false)}
                  onDone={(comment, done) => doneMutation.mutate({ comment, done })}
                  onSend={(comments) => void sendComments(comments)}
                  sending={sendingComments}
                />
              )}
            </div>
          ) : view === "preview" && projectId ? (
            <WebsitePreviewPane projectId={projectId} state={websiteState.data} designName={designMemory?.source?.title ?? null} filesStamp={websiteFilesStamp} opened={openedPage} />
          ) : (
            <div className={styles.codePane}>
              <aside className={styles.codeFiles} aria-label={t("Project files")}>
                <strong>{t("Files")}</strong>
                {codeFiles.map((file) => (
                  <button key={file.id} type="button" data-current={file.path === codeFile?.path || undefined} onClick={() => setCodePath(file.path)}>
                    <span>{file.path}</span>
                    <em>{t("v{version}", { version: file.version })}</em>
                  </button>
                ))}
              </aside>
              <div className={styles.codeView}>
                {codeFile?.content ? (
                  <Suspense fallback={<CodeFrame language={codeLanguageFor(codeFile.path)} code={codeFile.content} fold={false} />}>
                    <HighlightedCode language={codeLanguageFor(codeFile.path)} code={codeFile.content} fold={false} />
                  </Suspense>
                ) : (
                  <div className={styles.codeEmpty}>{t("Choose a file to read its code.")}</div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      <PinDialog
        kind={pinDraft?.kind ?? "comment"}
        where={pinDraft?.where ?? ""}
        open={Boolean(pinDraft)}
        onClose={() => setPinDraft(null)}
        saving={pinMutation.isPending}
        onSave={(body) => pinDraft && pinMutation.mutate({ draft: pinDraft, body })}
      />
      <WordEditDialog
        edit={wordEdit ? { selector: wordEdit.selector, text: wordEdit.text } : null}
        onClose={() => setWordEdit(null)}
        saving={wordMutation.isPending}
        onSave={(text) => wordEdit && wordMutation.mutate({ frame: wordEdit.frame, selector: wordEdit.selector, text, words: wordEdit.words })}
      />
      <ExportDialog
        open={exportOpen}
        frame={selected ?? visibleFrames[0] ?? null}
        canPdfAll={visibleFrames.length > 1}
        onClose={() => setExportOpen(false)}
        onExport={(format, how) => void doExport(format, how)}
        busy={exporting}
      />
      {websiteProject && projectId && (
        <PublishWebsiteDialog
          projectId={projectId}
          state={websiteState.data}
          pageNames={websitePageNames}
          open={publishOpen}
          onClose={() => setPublishOpen(false)}
        />
      )}
      {playFrame && (
        <PlayOverlay
          frame={playFrame}
          frames={visibleFrames}
          html={hydratedFor(playFrame)}
          files={data?.files ?? []}
          pictureUrls={pictureUrls.data ?? {}}
          onFrame={(frame) => setPlayId(frame.id)}
          onClose={() => setPlayId(null)}
        />
      )}
    </div>
  );
}

/** A few of the things a blank board can start with. Anything else is typed in the chat. */
const STARTS = [msg("Crew shirt"), msg("Business card"), msg("Truck lettering"), msg("Yard sign"), msg("Logo"), msg("Flyer"), msg("Social post"), msg("Web page")];

/** The named rows of a board's page, and where each one's name goes: over the start of its designs. */
function boardRows(frames: BoardFrame[]): Array<{ name: string; x: number; y: number }> {
  const rows = new Map<string, { name: string; x: number; y: number }>();
  for (const frame of frames) {
    const name = boardFrameFacts(frame).row;
    if (!name) continue;
    const row = rows.get(name);
    rows.set(name, { name, x: Math.min(frame.x, row?.x ?? frame.x), y: Math.min(frame.y, row?.y ?? frame.y) });
  }
  return [...rows.values()];
}

/** The picked direction as typed memory in the chat, with the work it is meant to start. */
function DesignMemoryCard({ memory, about, webPage, built, onEdit, onBuild, onPost, onMore, onWebsite, onDesign }: {
  memory: DesignMemory;
  about: "board" | "campaign" | "website";
  /** The design is a page of a website, so building it can be offered. */
  webPage: boolean;
  /** This website has its pages, so there is nothing to start. */
  built: boolean;
  onEdit: () => void;
  onBuild: () => void;
  onPost: () => void;
  onMore: () => void;
  /** Opens the website built from this board, when there is one. */
  onWebsite: (() => void) | null;
  /** Opens the board this website was designed on. */
  onDesign: (() => void) | null;
}) {
  const type = new Intl.ListFormat(intlLocaleOf(t.locale), { type: "conjunction" }).format(new Set([memory.typography.heading?.family, memory.typography.body?.family].filter((family): family is string => Boolean(family))));
  const shape = [memory.shape.radius, memory.shape.spacing, memory.shape.shadow, memory.shape.layout].filter(Boolean).join(", ");
  const voice = memory.tone.voice?.toLowerCase() ?? "";
  const tone = [memory.tone.voice, ...memory.tone.keywords.filter((keyword) => !voice.includes(keyword.toLowerCase()))].filter(Boolean).join(", ");
  return (
    <section className={styles.designCard} aria-label={t("Saved design")}>
      <header className={styles.designHead}>
        <Icon name="palette" size={16} />
        <strong>{t("Design: {title}", { title: memory.source?.title ?? t("Picked") })}</strong>
        <button type="button" onClick={onEdit}>{t("Edit")}</button>
      </header>
      {memory.colors.length > 0 && (
        <div className={styles.designRow}>
          <span>{t("Colors")}</span>
          <div className={styles.swatches} aria-label={memory.colors.map((color) => `${color.role} ${color.hex}`).join(", ")}>
            {memory.colors.slice(0, 7).map((color) => <i key={`${color.role}:${color.hex}`} style={{ background: color.hex }} title={`${color.role} ${color.hex}`} />)}
          </div>
        </div>
      )}
      {type && <div className={styles.designRow}><span>{t("Type")}</span><strong>{type}</strong></div>}
      {shape && <div className={styles.designRow}><span>{t("Shapes")}</span><p>{shape}</p></div>}
      {tone && <div className={styles.designRow}><span>{t("Tone")}</span><p>{tone}</p></div>}
      <div className={styles.designActions}>
        {about === "website" ? (
          <>
            {!built && <Button variant="dark" size="sm" onClick={onBuild}>{t("Build the website")}</Button>}
            {onDesign && <Button size="sm" onClick={onDesign}>{t("Open the design")}</Button>}
          </>
        ) : (
          <>
            {about === "campaign" ? <Button variant="dark" size="sm" onClick={onBuild}>{t("Build the campaign")}</Button>
              : onWebsite ? <Button size="sm" icon="globe" onClick={onWebsite}>{t("Open the website")}</Button>
              : webPage ? <Button variant="dark" size="sm" onClick={onBuild}>{t("Build the website")}</Button> : null}
            {about === "campaign" ? <Button size="sm" onClick={onPost}>{t("Make a matching post")}</Button> : <Button size="sm" onClick={onMore}>{t("Make matching pieces")}</Button>}
          </>
        )}
      </div>
    </section>
  );
}

/** A canvas plane exactly around the work, with room for labels, actions and notes. */
function boundsFor(frames: BoardFrame[], comments: BoardComment[]): Bounds {
  if (!frames.length) return { minX: -500, minY: -350, width: 1000, height: 700 };
  const xs = frames.map((frame) => frame.x);
  const ys = frames.map((frame) => frame.y);
  const rights = frames.map((frame) => frame.x + frame.width);
  const bottoms = frames.map((frame) => frame.y + frame.height);
  for (const comment of comments) {
    // Frame comments' points are inside their frame, which is already measured. Board comments and
    // sticky notes use the canvas's own coordinates.
    if ((comment.kind === "sticky" || !comment.frame_id) && comment.x !== null && comment.y !== null) {
      xs.push(comment.x);
      ys.push(comment.y);
      rights.push(comment.x + 190);
      bottoms.push(comment.y + 110);
    }
  }
  const minX = Math.min(...xs) - 90;
  const maxX = Math.max(...rights) + 220;
  const maxY = Math.max(...bottoms) + 190;
  // Names stay readable at any zoom, so with the whole board in view they need more of it.
  const minY = Math.min(...ys) - Math.max(80, 0.09 * (maxY - Math.min(...ys)));
  return { minX, minY, width: maxX - minX, height: maxY - minY };
}

/** The campaign workspace's piece count, as the tabs row says it: "4 pieces, one design". */
function pieceCountLabel(frames: BoardFrame[]): string {
  const pieces = frames.filter((frame) => ["post", "postcard", "email", "flyer", "piece"].includes(frame.kind)).length;
  return pieces ? t.plural(pieces, { one: "{count} piece, one design", other: "{count} pieces, one design" }) : t("One design");
}

const PIECE_TAG_ICON: Record<string, Parameters<typeof Icon>[0]["name"]> = { post: "share", postcard: "mailbox", email: "mail", flyer: "filePdf", piece: "chat" };

/** The small tag over a campaign piece: what it is and its exact size, zooming with the board. */
function pieceTag(frame: BoardFrame, zoom: number) {
  if (!["post", "postcard", "email", "flyer", "piece"].includes(frame.kind)) return null;
  const words: Record<string, string> = {
    get post() { return t("Post"); },
    get postcard() { return t("Postcard front"); },
    get email() { return t("Email"); },
    get flyer() { return t("Flyer"); },
    get piece() { return frame.title; },
  };
  const size = frame.kind === "post" ? `${frame.width} × ${frame.height}`
    : frame.kind === "postcard" ? postcardInches(frame)
    : frame.kind === "email" ? t("{width} wide", { width: frame.width })
    : frame.kind === "flyer" ? t("letter, print PDF")
    : null;
  return (
    <span className={styles.pieceTag} style={{ left: frame.x - 0, top: frame.y - 30 / zoom, transform: `scale(${1 / zoom})`, transformOrigin: "bottom left" }} data-kind={frame.kind}>
      <Icon name={PIECE_TAG_ICON[frame.kind] ?? "chat"} size={11} />
      {words[frame.kind]}{size ? ` · ${size}` : ""}
    </span>
  );
}

/** A postcard frame's size as Lob names it ("6 × 9 in"), or its inches when it matches none. */
function postcardInches(frame: BoardFrame): string {
  const size = postcardSizeForFrame(frame);
  if (size) return t(POSTCARD_SIZE_INFO[size].label);
  return `${Math.round(frame.width / 100)} × ${Math.round(frame.height / 100)} in`;
}

/** "+ Add a size": the standard marketing sizes, asked of Tavo as a new piece beside the rest. */
function AddSize({ onPick }: { onPick: (label: string) => void }) {
  const [open, setOpen] = useState(false);
  const sizes: Array<[string, string]> = [
    ["square_post", t("Square post")],
    ["portrait_post", t("Portrait post")],
    ["story", t("Story")],
    ["postcard_4x6", t("4×6 postcard")],
    ["postcard_6x9", t("6×9 postcard")],
    ["letter_flyer", t("Letter flyer")],
    ["door_hanger", t("Door hanger")],
    ["yard_sign", t("Yard sign")],
  ];
  return (
    <span style={{ position: "relative" }}>
      <button type="button" className={styles.addSize} onClick={() => setOpen((was) => !was)} aria-expanded={open}>
        <Icon name="plus" size={13} />
        {t("Add a size")}
      </button>
      {open && (
        <div className={styles.addSizeMenu} role="menu">
          {sizes.map(([key, label]) => (
            <button key={key} type="button" role="menuitem" onClick={() => { setOpen(false); onPick(label); }}>{label}</button>
          ))}
        </div>
      )}
    </span>
  );
}
