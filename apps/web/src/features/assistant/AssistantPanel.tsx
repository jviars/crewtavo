/**
 * The assistant docked beside whatever's open (as Gemini sits beside a doc): opened from the top
 * bar's sparkle, it asks about the job, client, quote, invoice or request on screen, and its chat
 * carries on as the person moves around. On a phone it covers the screen.
 */
import type { ChatContext } from "@crewtavo/core/assistantChat";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { BrandMark } from "@/components/shell/BrandMark";
import { Icon } from "@/components/ui/Icon";
import { useKeyboardFit } from "@/lib/keyboardFit";
import { Off } from "./AssistantPage";
import { Conversation } from "./Conversation";
import { CONTEXT_ICONS } from "./Composer";
import { useSession } from "@/lib/session";
import { contextWords, panelChatKey, useAssistantOptions, useRecordContext } from "./data";
import styles from "./assistant.module.css";
import { msg, t } from "@/lib/i18n";

const ASKS: Record<ChatContext["kind"], string[]> = {
  job: [msg("What's left before I can invoice this?"), msg("Sum up this job"), msg("What's on its next visit?")],
  client: [msg("Sum up this client"), msg("What do they owe?"), msg("What work have we done for them?")],
  quote: [msg("Sum up this quote"), msg("How could this quote win?"), msg("Has the client looked at it?")],
  invoice: [msg("Sum up this invoice"), msg("Is this paid?"), msg("Draft a friendly payment reminder")],
  request: [msg("Sum up this request"), msg("What should we quote for this?"), msg("Who could go assess it?")],
};

export function AssistantPanel({ onClose }: { onClose: () => void }) {
  const { pathname } = useLocation();
  const options = useAssistantOptions();
  const record = useRecordContext(pathname);
  const session = useSession();
  const CHAT_KEY = panelChatKey(session.company.id, session.userId);
  const [chatId, setChatId] = useState<string | null>(() => sessionStorage.getItem(CHAT_KEY));
  // Taken off a question with the chip's ×, until another record opens.
  const [dropped, setDropped] = useState<string | null>(null);
  const context = record && dropped !== record.id ? record : null;
  const panel = useRef<HTMLElement>(null);
  useKeyboardFit(panel);

  useEffect(() => {
    if (chatId) sessionStorage.setItem(CHAT_KEY, chatId);
    else sessionStorage.removeItem(CHAT_KEY);
  }, [chatId, CHAT_KEY]);

  // Opened, it takes the keyboard: the box on a desktop, the panel itself on a phone (so its keyboard doesn't jump up unasked).
  // Closed, the keyboard goes back to where it was, the sparkle in the top bar as a rule.
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null;
    const el = panel.current;
    ((window.matchMedia("(pointer: fine)").matches && el?.querySelector("textarea")) || el)?.focus();
    return () => {
      if (from?.isConnected && (!document.activeElement || document.activeElement === document.body)) from.focus();
    };
  }, []);

  useEffect(() => {
    // Not while a dialog or a menu is open over it (a toast or banner, popover="manual", doesn't count): Escape is theirs.
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && !document.querySelector('dialog[open], [popover="auto"]:popover-open') && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <aside ref={panel} className={styles.panel} aria-label="Tavo" tabIndex={-1}>
      <header className={styles.panelHead}>
        <BrandMark size={18} />
        <h2>Tavo</h2>
        {chatId && (
          <button type="button" className={styles.iconButton} onClick={() => setChatId(null)} aria-label={t("New chat")} title={t("New chat")}>
            <Icon name="compose" size={18} />
          </button>
        )}
        <Link to={chatId ? `/assistant/${chatId}` : "/assistant"} className={styles.iconButton} onClick={onClose} aria-label={t("Open the full page")} title={t("Open the full page")}>
          <Icon name="maximize" size={16} />
        </Link>
        <button type="button" className={styles.iconButton} onClick={onClose} aria-label={t("Close Tavo")} title={t("Close")}>
          <Icon name="x" size={18} />
        </button>
      </header>
      {options.data ? (
        options.data.off_reason ? (
          <Off options={options.data} />
        ) : (
          <Conversation
            key={chatId ?? "new"}
            variant="panel"
            chatId={chatId}
            options={options.data}
            onChat={setChatId}
            onGone={() => setChatId(null)}
            context={context}
            onDropContext={record ? () => setDropped(record.id) : undefined}
            hello={(composer, send) => <PanelHello context={context} composer={composer} send={send} />}
          />
        )
      ) : null}
    </aside>
  );
}

function PanelHello({ context, composer, send }: { context: ChatContext | null; composer: ReactNode; send: (text: string) => void }) {
  return (
    <div className={styles.panelHello}>
      <div className={styles.panelHelloBody}>
        {context ? (
          <p className={styles.seen}>
            <Icon name={CONTEXT_ICONS[context.kind]} size={14} />
            <span>{t("Asks about {label}", { label: contextWords(context) })}</span>
          </p>
        ) : (
          <p className={styles.seen}>{t("Ask about anything in Crewtavo. Open a job, client or quote to ask about it.")}</p>
        )}
        {context && (
          <div className={styles.chips}>
            {ASKS[context.kind].map((text) => (
              <button key={text} type="button" className={styles.chip} onClick={() => send(t(text))}>
                {t(text)}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className={styles.dock}>{composer}</div>
    </div>
  );
}
