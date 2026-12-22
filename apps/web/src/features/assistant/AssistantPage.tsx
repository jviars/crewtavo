/**
 * Assistant: chatting with Tavo, Crewtavo's AI. Earlier chats down the left (pinned first, then by when),
 * the conversation beside them. A new chat greets the person with the composer in the middle and a
 * few things to try (as Gemini does); on a phone the history is a button away.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useNavigate, useParams } from "react-router-dom";
import { BrandMark } from "@/components/shell/BrandMark";
import { navVisible, type NavItem } from "@/components/shell/nav";
import { confirm } from "@/components/ui/Confirm";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { Spinner } from "@/components/ui/Button";
import { useDocumentTitle } from "@/components/ui/PageHeader";
import { useKeyboardFit } from "@/lib/keyboardFit";
import { hasRole, useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { Conversation } from "./Conversation";
import { useAssistantOptions, useChatActions, useChats, useWorkingChats, type AssistantOptions, type ChatRow } from "./data";
import { useOpening } from "./motion";
import styles from "./assistant.module.css";
import { intlLocale, msg, t } from "@/lib/i18n";

export function AssistantPage() {
  const { chatId = null } = useParams();
  const navigate = useNavigate();
  const options = useAssistantOptions();
  const chats = useChats();
  const [historyOpen, setHistoryOpen] = useState(false);
  // Put away on a wide screen until it's shown, and kept as it was left: a phone's history is a drawer instead.
  const [shut, setShut] = useState(() => localStorage.getItem(HISTORY_SHOWN) !== "1");
  const putAway = (away: boolean) => {
    setShut(away);
    localStorage.setItem(HISTORY_SHOWN, away ? "0" : "1");
  };
  const layout = useRef<HTMLDivElement>(null);
  useKeyboardFit(layout);
  const title = chatId ? chats.data?.find((c) => c.id === chatId)?.title ?? null : null;
  useDocumentTitle(title ?? t("Assistant"));
  const opening = useOpening();

  return (
    <div ref={layout} className={styles.layout} data-history={historyOpen || undefined} data-shut={shut || undefined} data-moving={opening}>
      <History chats={chats.data ?? []} current={chatId} onPicked={() => setHistoryOpen(false)} onClose={() => putAway(true)} />
      <section className={styles.conversation}>
        <header className={styles.top}>
          <button type="button" className={`${styles.iconButton} ${styles.historyButton}`} onClick={() => setHistoryOpen(true)} aria-label={t("Earlier chats")}>
            <Icon name="history" size={18} />
          </button>
          <button type="button" className={`${styles.iconButton} ${styles.historyOpen}`} onClick={() => putAway(false)} aria-label={t("Show earlier chats")} title={t("Show earlier chats")}>
            <Icon name="sidebar" size={18} />
          </button>
          <h1 className={styles.title}>{chatId ? title ?? "" : t("New chat")}</h1>
          <span className={styles.grow} />
          {chatId && (
            <Link to="/assistant" className={styles.iconButton} aria-label={t("New chat")} title={t("New chat")}>
              <Icon name="compose" size={18} />
            </Link>
          )}
        </header>
        {options.data ? (
          options.data.off_reason ? (
            <Off options={options.data} />
          ) : (
            <Conversation
              key={chatId ?? "new"}
              chatId={chatId}
              options={options.data}
              onChat={(id) => navigate(`/assistant/${id}`, { replace: true })}
              onGone={() => {
                toast.error(t("That chat isn't there anymore."));
                navigate("/assistant", { replace: true });
              }}
              hello={(composer, send) => <Hello options={options.data!} composer={composer} send={send} />}
            />
          )
        ) : options.error ? (
          <div className={styles.off}><p>{options.error.message}</p></div>
        ) : null}
      </section>
      {historyOpen && <button type="button" className={styles.historyScrim} onClick={() => setHistoryOpen(false)} aria-label={t("Close earlier chats")} />}
    </div>
  );
}

const HISTORY_SHOWN = "crewtavo.assistant.history-shown";

/** The first four a person's role covers are offered. */
const STARTERS: Array<{ text: string; area: string; icon: IconName; } & Pick<NavItem, "roles" | "perm" | "beta">> = [
  { text: msg("Look for where we're losing time or money"), area: msg("Business"), icon: "metrics", roles: ["admin"], beta: true },
  { text: msg("Who's on tomorrow's schedule, and who still has room?"), area: msg("Schedule"), icon: "calendar" },
  { text: msg("Which invoices are more than 30 days late?"), area: msg("Invoices"), icon: "invoice", roles: ["admin", "office"], perm: "invoices" },
  { text: msg("Which quotes went out over a week ago with no answer yet?"), area: msg("Quotes"), icon: "quote", roles: ["admin", "office", "estimator"], perm: "sales" },
  { text: msg("Who clocked more than 40 hours last week?"), area: msg("Timesheets"), icon: "clock", roles: ["admin", "office"], perm: "timesheets" },
];

/**
 * The greeting over a new chat, as Claude's: for the time of day and the day of the week, one of a few
 * picked once for the visit. `{n}` is ", Dana", or nothing without a first name.
 */
const GREETINGS: Array<{ hours: [number, number]; days?: number[]; words: string[] }> = [
  { hours: [0, 4], words: [msg("Working late{n}?"), msg("Burning the midnight oil{n}?"), msg("Still at it{n}?")] },
  { hours: [5, 7], words: [msg("Getting started early{n}?"), msg("Up early{n}?"), msg("An early start{n}")] },
  { hours: [8, 11], days: [1], words: [msg("Happy Monday{n}"), msg("Good morning{n}")] },
  { hours: [8, 11], words: [msg("Good morning{n}"), msg("Morning{n}")] },
  { hours: [12, 16], days: [5], words: [msg("Happy Friday{n}"), msg("Good afternoon{n}")] },
  { hours: [12, 16], words: [msg("Good afternoon{n}"), msg("Afternoon{n}")] },
  { hours: [17, 20], words: [msg("Good evening{n}"), msg("Evening{n}"), msg("Wrapping up the day{n}?")] },
  { hours: [21, 23], words: [msg("Working late{n}?"), msg("Good evening{n}"), msg("A late one tonight{n}?")] },
];
const WEEKEND = [msg("Working the weekend{n}?"), msg("Happy {day}{n}")];

export function greetingFor(now: Date, first: string, pick: number): string {
  const hour = now.getHours();
  const day = now.getDay();
  const weekend = (day === 0 || day === 6) && hour >= 8 && hour <= 20;
  const words = weekend ? WEEKEND : GREETINGS.find((g) => hour >= g.hours[0] && hour <= g.hours[1] && (!g.days || g.days.includes(day)))!.words;
  const chosen = t(words[Math.floor(pick * words.length) % words.length]!);
  return chosen.replace("{n}", first ? `, ${first}` : "").replace("{day}", now.toLocaleDateString(intlLocale(), { weekday: "long" }));
}

function Hello({ options, composer, send }: { options: AssistantOptions; composer: ReactNode; send: (text: string) => void }) {
  const session = useSession();
  const first = (options.name ?? session.profile.full_name ?? "").trim().split(/\s+/)[0] ?? "";
  const [pick] = useState(Math.random);
  const starters = STARTERS.filter((s) => navVisible(session, { to: "", label: "", icon: s.icon, roles: s.roles, perm: s.perm, beta: s.beta })).slice(0, 4);
  return (
    <div className={styles.hello}>
      <div className={styles.glow} aria-hidden="true" />
      <div className={styles.helloHead}>
        <h2 className={styles.helloTitle}>{greetingFor(new Date(), first, pick)}</h2>
        <p className={styles.lede}>{t("What should we get done today?")}</p>
      </div>
      <div className={styles.helloComposer}>{composer}</div>
      <div className={styles.starters}>
        <div className={styles.startersLabel}>{t("Try")}</div>
        {starters.map((s) => (
          <button key={s.text} type="button" className={styles.starter} onClick={() => send(t(s.text))}>
            <Icon name={s.icon} size={16} />
            <span>{t(s.text)}</span>
            <span className={styles.starterArea}>{t(s.area)}</span>
          </button>
        ))}
      </div>
      <p className={styles.fine}>{t("Tavo is an AI and can make mistakes. It sees only what your role can.")}</p>
    </div>
  );
}

/** Turned off by the company, or no AI connected yet. */
export function Off({ options }: { options: AssistantOptions }) {
  const session = useSession();
  const admin = hasRole(session, "admin");
  return (
    <div className={styles.off}>
      <BrandMark size={28} />
      <h2>{options.on ? t("Connect an AI to start") : t("The assistant is off")}</h2>
      <p>{options.off_reason}</p>
      {admin && (
        <Link className="btn" to={options.on ? "/apps" : "/settings?tab=assistants"}>
          {options.on ? t("Open Apps") : t("Open AI settings")}
        </Link>
      )}
    </div>
  );
}

/** Pinned, then today, yesterday, the week and the month before, then older. */
function groupChats(chats: ChatRow[], now = new Date()): Array<[string, ChatRow[]]> {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const today = day(now);
  const DAY = 86_400_000;
  const groups = new Map<string, ChatRow[]>();
  const put = (label: string, chat: ChatRow) => groups.set(label, [...(groups.get(label) ?? []), chat]);
  for (const chat of chats) {
    if (chat.pinned) {
      put(msg("Pinned"), chat);
      continue;
    }
    const at = day(new Date(chat.updated_at));
    put(at >= today ? msg("Today") : at >= today - DAY ? msg("Yesterday") : at >= today - 7 * DAY ? msg("Previous 7 days") : at >= today - 30 * DAY ? msg("Previous 30 days") : msg("Older"), chat);
  }
  return [...groups];
}

/**
 * The chats whose run finished while another chat was open: a dot beside them in the list, as ChatGPT
 * shows, until they're opened. Kept for the tab, so a reload doesn't lose it.
 */
export function finishedAway(was: string[], now: string[], current: string | null): string[] {
  return was.filter((id) => !now.includes(id) && id !== current);
}

function useFinishedAway(companyId: string, working: string[], current: string | null): Set<string> {
  const key = `crewtavo.assistant.unread.${companyId}`;
  const [unread, setUnread] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(sessionStorage.getItem(key) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const was = useRef(working);
  const workingNow = working.join();
  useEffect(() => {
    const done = finishedAway(was.current, working, current);
    was.current = working;
    if (done.length) setUnread((prev) => new Set([...prev, ...done]));
    // `working` is a new array each render; its ids are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workingNow, current]);
  useEffect(() => {
    if (current) setUnread((prev) => (prev.has(current) ? new Set([...prev].filter((id) => id !== current)) : prev));
  }, [current]);
  useEffect(() => sessionStorage.setItem(key, JSON.stringify([...unread])), [key, unread]);
  return unread;
}

function History({ chats, current, onPicked, onClose }: { chats: ChatRow[]; current: string | null; onPicked: () => void; onClose: () => void }) {
  const { company, config } = useSession();
  const beta = config.features.tavoBeta === true;
  const working = useWorkingChats(beta).data ?? [];
  const unread = useFinishedAway(company.id, beta ? working : [], current);
  const [search, setSearch] = useState("");
  const words = search.trim().toLowerCase();
  const shown = words ? chats.filter((c) => c.title.toLowerCase().includes(words)) : chats;
  return (
    <nav className={styles.history} aria-label={t("Earlier chats")}>
      <div className={styles.historyTop}>
        <h2>{t("Assistant")}</h2>
        <Link to="/assistant" className={styles.iconButton} onClick={onPicked} aria-label={t("New chat")} title={t("New chat")}>
          <Icon name="compose" size={18} />
        </Link>
        <button type="button" className={`${styles.iconButton} ${styles.historyClose}`} onClick={onClose} aria-label={t("Hide earlier chats")} title={t("Hide earlier chats")}>
          <Icon name="sidebar" size={18} />
        </button>
      </div>
      {chats.length > 6 && (
        <label className={styles.historySearch}>
          <Icon name="search" size={14} />
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("Search chats")} aria-label={t("Search chats")} />
        </label>
      )}
      <div className={styles.historyList}>
        {groupChats(shown).map(([label, rows]) => (
          <div key={label}>
            <div className={styles.historyLabel}>{t(label)}</div>
            {rows.map((chat) => (
              <HistoryRow key={chat.id} chat={chat} current={chat.id === current} working={beta && working.includes(chat.id)} unread={beta && unread.has(chat.id)} onPicked={onPicked} />
            ))}
          </div>
        ))}
        {words && !shown.length && <p className={styles.historyNone}>{t("No chats match “{query}”.", { query: search.trim() })}</p>}
      </div>
      <div className={styles.historyFoot}>
        {beta && (
          <Link to="/assistant/boards" className={styles.historyRow} onClick={onPicked}>
            <Icon name="palette" size={16} />
            <span>{t("Projects")}</span>
          </Link>
        )}
        <Link to="/settings?tab=assistants" className={styles.historyRow}>
          <Icon name="settings" size={16} />
          <span>{t("AI settings")}</span>
        </Link>
      </div>
    </nav>
  );
}

function HistoryRow({ chat, current, working = false, unread = false, onPicked }: { chat: ChatRow; current: boolean; working?: boolean; unread?: boolean; onPicked: () => void }) {
  const navigate = useNavigate();
  const actions = useChatActions();
  const [renaming, setRenaming] = useState(false);
  const failed = (e: Error) => toast.error(e.message);

  if (renaming) {
    const save = (value: string) => {
      setRenaming(false);
      const title = value.trim().slice(0, 120);
      if (title && title !== chat.title) actions.rename(chat.id, title).catch(failed);
    };
    return (
      <input
        className={styles.historyRename}
        defaultValue={chat.title}
        aria-label={t("Chat name")}
        autoFocus
        maxLength={120}
        onFocus={(e) => e.target.select()}
        onBlur={(e) => save(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") save(e.currentTarget.value);
          if (e.key === "Escape") setRenaming(false);
        }}
      />
    );
  }

  const remove = async () => {
    const ok = await confirm({ title: t("Delete this chat?"), body: t("Its messages go too. Anything it changed in Crewtavo stays changed."), confirmLabel: t("Delete"), danger: true });
    if (!ok) return;
    try {
      await actions.remove(chat.id);
    } catch (error) {
      return failed(error as Error);
    }
    if (current) navigate("/assistant", { replace: true });
  };

  return (
    <div className={styles.historyItem} data-current={current || undefined}>
      <NavLink to={`/assistant/${chat.id}`} className={styles.historyRow} onClick={onPicked} aria-current={current ? "page" : undefined}>
        <span>{chat.title}</span>
        {working ? <Spinner size={12} label={t("Working")} /> : unread ? <i className={styles.historyDot} role="img" aria-label={t("New answer")} /> : null}
      </NavLink>
      <Menu
        label={t("More for {title}", { title: chat.title })}
        title={chat.title}
        triggerClassName={styles.historyMore}
        trigger={<Icon name="more" size={16} />}
        items={[
          { label: t("Rename"), icon: "edit", onSelect: () => setRenaming(true) },
          { label: chat.pinned ? t("Unpin") : t("Pin"), icon: chat.pinned ? "unpin" : "pushpin", onSelect: () => void actions.pin(chat.id, !chat.pinned).catch(failed) },
          { separator: true },
          { label: t("Delete"), icon: "trash", danger: true, onSelect: () => void remove() },
        ]}
      />
    </div>
  );
}
