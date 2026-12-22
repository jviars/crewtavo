/**
 * One chat with Tavo, Crewtavo's AI, on its page or docked beside a record: the thread, kept scrolled to
 * the newest words while they come in, and the composer under it. Before the first question it
 * shows `hello` instead, which places the composer itself.
 */
import type { ChatContext, ChatFile, ChatMention, ChatMessage } from "@crewtavo/core/assistantChat";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { boardToOpen, InChat, useOpenScreen } from "./boardLinks";
import { confirm } from "@/components/ui/Confirm";
import { toast } from "@/lib/toast";
import { useSession } from "@/lib/session";
import { commandForSend, Composer, type ComposerMeta } from "./Composer";
import { useLive } from "./motion";
import { AgentDocks } from "./AgentDocks";
import { ask, modelFor, useAnswering, useChatActions, useChatPrefs, useChatWeb, useDurableRun, useMessages, type AssistantOptions } from "./data";
import { stepWords } from "./changeWords";
import { Asking, Thread, type ThreadActions } from "./Thread";
import styles from "./assistant.module.css";
import { t } from "@/lib/i18n";

/** The boards opened by themselves since the app was: closing one goes back to its chat, not into the board again. */
const opened = new Set<string>();

/** The board the answer being written now has begun drawing on, when it's for a /design. */
export function designStarted(messages: ChatMessage[]): string | null {
  const answer = messages.at(-1);
  if (answer?.role !== "assistant" || !/^\s*\/design(\s|$)/i.test(messages.find((m) => m.id === answer.reply_to)?.text ?? "")) return null;
  return answer.steps.find((step) => step.ok && step.file_edit?.action === "create" && step.file_edit.frame)?.file_edit?.frame?.project_id ?? null;
}

export function Conversation({
  chatId,
  onChat,
  onGone,
  options,
  context,
  onDropContext,
  sheet,
  beforeAsk,
  selectionTag,
  placeholder,
  variant = "page",
  mention,
  draftKey,
  onSendReady,
  threadTail,
  onOpenBoard,
  hello,
}: {
  chatId: string | null;
  onChat: (id: string) => void;
  /** The chat was deleted somewhere else: what a question to it finds. */
  onGone?: () => void;
  options: AssistantOptions;
  context?: ChatContext | null;
  onDropContext?: () => void;
  /** The spreadsheet open beside the chat and what's picked in it: it goes with each question (the Sheet screen). */
  sheet?: { path: string; name: string; selection: string | null } | null;
  /** Waited for before a question goes: what it's asked about has to be saved first (the Sheet screen's typing). */
  beforeAsk?: () => Promise<void>;
  /** The pick as the composer's chip ("F4 selected"), with dropping it meaning "don't send it". */
  selectionTag?: { label: string; onDrop: () => void } | null;
  placeholder?: string;
  variant?: "page" | "panel" | "board";
  /** A board the chat is about: sent with every question without the person picking it each time. */
  mention?: ChatMention | null;
  /** The key its unfinished words are kept under (each board its own). */
  draftKey?: string;
  /** Given the way to send once rendered, so the board can turn its comments into a question. */
  onSendReady?: (send: (text: string) => Promise<boolean>) => void;
  /** Shown after the thread's messages (the board's saved-design card). */
  threadTail?: ReactNode;
  /** On a board: hiding this chat leaves the board itself in view for the run's next step. */
  onOpenBoard?: () => void;
  hello: (composer: ReactNode, send: (text: string) => void) => ReactNode;
}) {
  const queryClient = useQueryClient();
  const openScreen = useOpenScreen(chatId);
  const { company, userId, config } = useSession();
  const [prefs, setPrefs] = useChatPrefs();
  const model = modelFor(prefs, options);
  const { data: messages = [], isLoading, isSuccess } = useMessages(chatId);
  const answering = useAnswering(chatId);
  // A durable run keeps going through a reload or on another device: open here means presence,
  // and this tab follows it rather than polling a half-written answer.
  const activeRun = useDurableRun(chatId, options.durable_runs === true);
  const actions = useChatActions();
  // The first question of a new chat, shown until the chat it starts exists.
  const [asking, setAsking] = useState<{ text: string; files: ChatFile[] } | null>(null);
  // A first question turned away, for the composer that comes back with the empty chat: the one it was typed in is gone.
  const [givenBack, setGivenBack] = useState<{ text: string; files: ChatFile[] }>({ text: "", files: [] });
  // Searching the web in this chat (the handoff's pill): the row's own once the chat exists, the choice made here before its first question.
  const chatWeb = useChatWeb(chatId);
  const [newWeb, setNewWeb] = useState(true);
  const webOn = chatId ? chatWeb.on : newWeb;
  const webAllowed = options.web_search === true && config?.features?.tavoBeta === true;
  const queueing = options.durable_runs === true && activeRun?.status === "running" && !activeRun.stop_requested;
  const busy = answering || asking !== null || activeRun?.status === "running" || activeRun?.status === "paused";
  // Still on screen: a chat that starts after the person left for another screen doesn't pull them back.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);

  // Read, and nothing in it: deleted somewhere else, or never this person's.
  const gone = Boolean(chatId) && isSuccess && !messages.length && !busy;
  useEffect(() => {
    if (gone) onGone?.();
  }, [gone]); // eslint-disable-line react-hooks/exhaustive-deps -- once, when it's found gone

  // The names to say under answers: the menu's models, and any this person picked from the full list.
  const named = useMemo(() => [...options.models, ...prefs.recent], [options.models, prefs.recent]);
  const settings = () => ({ model: model!.id, thinking: prefs.thinking, access: prefs.access, web: webOn });
  // Kept at the newest words while they come in, unless the person scrolled up to read.
  const stuck = useRef(true);
  /** Resolves false when it was turned away before an answer started, so the composer gives the words back. */
  const send = async (text: string, files: ChatFile[] = [], meta?: ComposerMeta) => {
    if (!model || (busy && !queueing)) return false;
    // Whoever just asked wants to see it asked and answered, even if they had scrolled up to read.
    stuck.current = true;
    if (!chatId) {
      slideFrom.current = box.current?.getBoundingClientRect().top ?? null;
      setAsking({ text, files });
    }
    const mentions = [...(mention ? [mention] : []), ...(meta?.mentions ?? [])].filter((row, index, all) => all.findIndex((other) => other.kind === row.kind && other.id === row.id) === index);
    let turnedAway = false;
    await beforeAsk?.();
    await ask(queryClient, company.id, "/assistant/ask", { chat_id: chatId ?? undefined, text, files, ...(mentions.length ? { mentions } : {}), ...(meta?.command ? { command: meta.command } : {}), context: context ?? null, ...(sheet ? { sheet: { path: sheet.path, name: sheet.name, ...(sheet.selection ? { selection: sheet.selection } : {}) } } : {}), ...settings(), ...(meta?.web ? { web: true } : {}) }, {
      chatId,
      onChat: (id) => {
        if (!here.current) return;
        setAsking(null);
        onChat(id);
      },
      onError: (message) => {
        turnedAway = true;
        if (!chatId) setGivenBack({ text, files });
        toast.error(message);
      },
      onGone,
    });
    setAsking(null);
    return !turnedAway;
  };
  // The board asks from its own buttons (Send to Tavo, /design for a blank board); the newest closure carries the chat it became.
  useEffect(() => {
    onSendReady?.((text) => send(text, [], { mentions: [], ...commandForSend(text, undefined, false) }));
  });

  const threadActions: ThreadActions = {
    retry: async (answer) => {
      if (!model) return;
      // An earlier try's changes stand. It's told so, but the person should know before it has another go.
      const made = messages.filter((m) => m.reply_to === answer.reply_to).flatMap((m) => m.steps.filter((s) => s.changed && s.ok));
      if (made.length) {
        const ok = await confirm({
          title: t("Ask again?"),
          body: t.plural(made.length, { one: "It already made a change for this answer ({what}). It stays as made. It's told not to repeat it, but check what it does.", other: "It already made {count} changes for this answer ({what}). They stay as made. It's told not to repeat them, but check what it does." }, { what: [...new Set(made.map(stepWords))].slice(0, 4).join(", ") }),
          confirmLabel: t("Ask again"),
        });
        if (!ok) return;
      }
      void ask(queryClient, company.id, `/assistant/answers/${answer.id}/retry`, settings(), { chatId, onError: (m) => toast.error(m) });
    },
    decide: (answer, approve, answers = {}) => {
      if (!model) return;
      stuck.current = true;
      void ask(queryClient, company.id, `/assistant/answers/${answer.id}/decide`, { approve, answers, ...settings() }, { chatId, onError: (m) => toast.error(m) });
    },
    show: (answer: ChatMessage) => chatId && actions.show(chatId, answer).catch((e: Error) => toast.error(e.message)),
    build: (question: ChatMessage) => void send(question.text.replace(/^\/plan\s*/i, ""), []),
  };

  const live = useLive(isSuccess && config?.features?.tavoBeta === true);
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [messages, asking]);
  // The first question: the box glides from the greeting down to its place under the thread.
  const box = useRef<HTMLDivElement>(null);
  const slideFrom = useRef<number | null>(null);
  const greeting = !chatId && asking === null;
  useLayoutEffect(() => {
    const from = slideFrom.current;
    slideFrom.current = null;
    const el = box.current;
    if (greeting || from === null || !el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const by = from - el.getBoundingClientRect().top;
    if (Math.abs(by) > 4) el.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], { duration: 380, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
    scroller.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, delay: 120, easing: "ease-out", fill: "backwards" });
  }, [greeting]);
  const onScroll = () => {
    const el = scroller.current!;
    stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  // A /design asked in a chat opens its board as soon as the first design is on it, the chat beside it
  // (Claude Code does the same). On a phone there's no room for both: its cards open it from there.
  const drawing = variant === "page" && answering ? designStarted(messages) : null;
  useEffect(() => {
    if (!drawing || opened.has(drawing) || !window.matchMedia("(min-width: 901px)").matches) return;
    // Not from under someone typing their next message.
    if (box.current?.querySelector("textarea")?.value) return;
    opened.add(drawing);
    openScreen(`/assistant/boards/${drawing}`);
  }, [drawing, openScreen]);

  const questionAnswer = messages.filter((m) => m.role === "assistant" && m.state === "waiting" && m.questions?.some((q) => q.state === "waiting")).at(-1) ?? null;

  const composer = (
    <div ref={box}>
      <Composer
        options={options}
        prefs={prefs}
        setPrefs={setPrefs}
        model={model}
        busy={busy}
        queueing={queueing}
        web={webAllowed ? { on: webOn, toggle: () => (chatId ? chatWeb.set(!webOn) : setNewWeb(!webOn)) } : undefined}
        onSend={send}
        onStop={(answering || (activeRun?.status === "running" && !activeRun.stop_requested)) && chatId ? () => void actions.stop(chatId).catch((e: Error) => toast.error(e.message)) : undefined}
        draft={givenBack.text}
        draftFiles={givenBack.files}
        context={context}
        onDropContext={onDropContext}
        tag={selectionTag}
        placeholder={placeholder ?? (chatId ? t("Reply to Tavo") : t("Ask Tavo"))}
        autoFocus={variant === "page" && window.matchMedia("(pointer: fine)").matches}
        keep={`crewtavo.assistant.draft.${company.id}.${userId}.${draftKey ?? variant}`}
      />
    </div>
  );

  if (greeting) return <>{hello(composer, send)}</>;
  return (
    <div className={styles.conversationBody} data-variant={variant}>
      <div className={styles.scroller} ref={scroller} onScroll={onScroll}>
        <div className={styles.thread} data-live={live}>
          {asking !== null ? <Asking text={asking.text} files={asking.files} /> : isLoading ? null : <InChat.Provider value={chatId}><Thread messages={messages} models={named} busy={busy} actions={threadActions} chatId={chatId} run={activeRun} planning={options.durable_runs === true}>{threadTail}</Thread></InChat.Provider>}
        </div>
      </div>
      {/* For a screen reader: that it's answering, and when the answer is there or wants an OK. The words themselves are read from the thread. */}
      <p className="sr-only" role="status">
        {busy ? t("Tavo is answering.") : messages.at(-1)?.state === "waiting" ? t("Tavo needs your OK to make a change.") : messages.at(-1)?.state === "failed" ? t("The answer stopped before it finished.") : messages.length ? t("Tavo answered.") : ""}
      </p>
      <div className={styles.dock}>
        <AgentDocks
          run={activeRun}
          answer={questionAnswer}
          busy={busy}
          boardAction={
            variant === "board" || questionAnswer?.questions?.some((q) => q.state === "waiting" && q.on_board && boardToOpen(q, questionAnswer))
              ? (question) => {
                  const board = boardToOpen(question, questionAnswer, variant === "board" ? mention?.id : null);
                  if (board) openScreen(`/assistant/boards/${board}`);
                  else onOpenBoard?.();
                }
              : undefined
          }
          boardBeside={(question) => variant === "board" && !boardToOpen(question, questionAnswer, mention?.id)}
          onDecide={(answers) => questionAnswer && threadActions.decide(questionAnswer, [], answers)}
        />
        {composer}
        {variant === "page" && <p className={styles.fine}>{t("Tavo is an AI and can make mistakes. It sees only what your role can.")}</p>}
      </div>
    </div>
  );
}
