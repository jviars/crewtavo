/**
 * Tavo Bot (/bots, /bots/<id>): a person's bots down the left, each one lasting conversation they text
 * like a coworker. Ongoing work is set up, changed, paused and removed by saying so in it; there's no
 * page or form for any of it. What a bot finds on its own arrives in the same conversation as a
 * message from it. On a phone the list is one screen and a conversation is another.
 */
import { autoLevel, type ChatFile, type ChatMessage, type ChatQuestionReply, type ChatRun } from "@crewtavo/core/assistantChat";
import { NEW_BOT_NAME, type BotRow } from "@crewtavo/core/ongoing";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link, NavLink, useNavigate, useParams, useSearchParams, useViewTransitionState } from "react-router-dom";
import { navVisible, type NavItem } from "@/components/shell/nav";
import { confirm } from "@/components/ui/Confirm";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { useDocumentTitle } from "@/components/ui/PageHeader";
import { ErrorState } from "@/components/ui/States";
import { useMedia } from "@/features/schedule/TimeGrid";
import { errorMessage } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { useKeyboardFit } from "@/lib/keyboardFit";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { msg, t } from "@/lib/i18n";
import { AgentDocks } from "./AgentDocks";
import { Off } from "./AssistantPage";
import { BOT_COLORS, BotFace } from "./BotFace";
import { botItems, bubblesOf, checkShows, answerOf, saysWhen, useBotActions, useBotChecks, useBots, useBotsUnread, whenSaid, whenShort, type BotCheck } from "./botsData";
import { allCampaignSends, CampaignApproval } from "./CampaignApproval";
import { Composer, type ComposerMeta } from "./Composer";
import { ask, modelFor, useAnswering, useAssistantOptions, useChatActions, useChatPrefs, useDurableRun, useFailure, useMessages, useWriting, type AssistantOptions } from "./data";
import { MadeFiles } from "./MadeFiles";
import { useGlide, useLive, useOpening } from "./motion";
import { DesignCards, ProjectAnswerFooter, ProjectEdits } from "./ProjectEdits";
import RichAnswer from "./RichAnswer";
import { TavoBetaOnly } from "./TavoBetaOnly";
import { Approval, Asked, exchangesOf, isStale, Question, Settled, Sources, useDoingNow, type Exchange } from "./Thread";
import chat from "./assistant.module.css";
import styles from "./bots.module.css";

const PHONE = "(max-width: 900px)";

export function BotsPage() {
  return (
    <TavoBetaOnly>
      <Bots />
    </TavoBetaOnly>
  );
}

function Bots() {
  const { botId = null } = useParams();
  const navigate = useNavigate();
  const phone = useMedia(PHONE);
  const options = useAssistantOptions();
  const on = Boolean(options.data && !options.data.off_reason);
  const bots = useBots(on);
  const { make } = useBotActions();
  const [making, setMaking] = useState(false);
  const layout = useRef<HTMLDivElement>(null);
  useKeyboardFit(layout);
  const opening = useOpening();
  const fromList = useViewTransitionState("/bots");
  const list = useRef<HTMLElement>(null);
  const bot = bots.data?.find((b) => b.id === botId) ?? null;
  useDocumentTitle(bot ? botName(bot) : t("Tavo Bot"));
  useGlide(list, (bots.data ?? []).map((b) => b.id).join());

  // The one everyone starts with is there the first time the page is opened.
  const none = bots.data?.length === 0;
  useEffect(() => {
    if (none) make(true).catch((e: unknown) => toast.error(errorMessage(e)));
  }, [none, make]);
  // Beside the list there's room for a conversation: the newest one is open. A phone starts at the list.
  const newest = bots.data?.[0]?.id;
  useEffect(() => {
    if (!botId && !phone && newest) navigate(`/bots/${newest}`, { replace: true });
  }, [botId, phone, newest, navigate]);
  // Deleted: here (`deleted` says so before the list does), somewhere else, or never this person's.
  const deleted = useRef<string | null>(null);
  const gone = Boolean(botId && bots.data?.length && !bots.isFetching && !bot);
  useEffect(() => {
    if (!gone) return;
    if (deleted.current !== botId) toast.error(t("That bot isn't there anymore."));
    navigate("/bots", { replace: true });
  }, [gone, botId, navigate]);

  const add = async () => {
    setMaking(true);
    try {
      navigate(`/bots/${await make()}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setMaking(false);
    }
  };

  if (options.error && !options.data) return <ErrorState error={options.error} onRetry={() => void options.refetch()} />;
  if (options.data?.off_reason) return <div className={styles.off}><Off options={options.data} /></div>;
  return (
    <div ref={layout} className={styles.layout} data-view={botId ? "channel" : "list"} data-moving={opening} data-from-list={fromList || undefined}>
      <aside className={styles.side} aria-label={t("Your bots")}>
        <header className={styles.sideTop}>
          <h1 className={styles.sideTitle}>{t("Tavo Bot")}</h1>
          <button type="button" className={styles.add} onClick={() => void add()} disabled={making || !bots.data?.length} aria-label={t("New bot")} title={t("New bot")}>
            <Icon name="plus" size={20} />
          </button>
        </header>
        <nav className={styles.list} ref={list}>
          {bots.error && !bots.data ? <p className={styles.listNote}>{errorMessage(bots.error)}</p> : bots.data?.map((row) => <Row key={row.id} bot={row} />)}
        </nav>
      </aside>
      {bot && options.data ? <Conversation key={bot.id} bot={bot} options={options.data} onDelete={() => (deleted.current = bot.id)} /> : <section className={styles.conversation} />}
    </div>
  );
}

/** What a bot is called. One nobody has told what it's for yet has Crewtavo's name for it, in the screen's language. */
const botName = (bot: Pick<BotRow, "name">) => (bot.name === NEW_BOT_NAME ? t("New bot") : bot.name);

function Row({ bot }: { bot: BotRow }) {
  const { company } = useSession();
  return (
    <NavLink to={`/bots/${bot.id}`} viewTransition data-row={bot.id} className={styles.row} data-unread={bot.unread || bot.waiting || undefined}>
      <BotFace look={bot.look} size={36} working={bot.working} />
      <span className={styles.rowName}>{botName(bot)}</span>
      {bot.last && <time className={styles.rowTime} dateTime={bot.last_at} title={formatDateTime(bot.last_at, company.timezone)}>{whenShort(bot.last_at, company.timezone)}</time>}
      <span className={styles.rowLast}>{bot.working ? t("Working…") : bot.last || t("Say hello")}</span>
      {(bot.waiting || bot.unread) && <span className={styles.rowDot} data-waiting={bot.waiting || undefined} role="img" aria-label={bot.waiting ? t("Needs you") : t("New messages")} />}
    </NavLink>
  );
}

/** The last messages read at once; earlier ones a button away. */
const NEWEST = 100;

function Conversation({ bot, options, onDelete }: { bot: BotRow; options: AssistantOptions; onDelete: () => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { company, userId } = useSession();
  const [params] = useSearchParams();
  const [prefs, setPrefs] = useChatPrefs();
  // A bot answers on the company's own model whatever its person last picked for a chat (the server settles it).
  const model = modelFor({ ...prefs, model: null }, options);
  const [most, setMost] = useState(NEWEST);
  const { data: messages = [], isLoading, isFetching, refetch } = useMessages(bot.id, most);
  const checks = useBotChecks(bot.id);
  const answering = useAnswering(bot.id);
  const run = useDurableRun(bot.id, options.durable_runs === true);
  const actions = useChatActions();
  const { auto } = useBotActions();
  const queueing = options.durable_runs === true && run?.status === "running" && !run.stop_requested;
  const busy = answering || run?.status === "running" || run?.status === "paused";
  useSeen(bot);

  // Not for a role the business has the AI ask before every change.
  const canAuto = autoLevel(options.limit) !== null;

  const settings = { thinking: prefs.thinking, access: prefs.access, web: options.web_search === true };
  const stuck = useRef(true);
  const send = async (text: string, files: ChatFile[] = [], meta?: ComposerMeta) => {
    if (!model || (busy && !queueing)) return false;
    stuck.current = true;
    let turnedAway = false;
    await ask(queryClient, company.id, "/assistant/ask", { chat_id: bot.id, text, files, ...(meta?.mentions.length ? { mentions: meta.mentions } : {}), ...(meta?.command ? { command: meta.command } : {}), context: null, model: model.id, ...settings }, {
      chatId: bot.id,
      onError: (message) => {
        turnedAway = true;
        toast.error(message);
      },
    });
    return !turnedAway;
  };
  const decide = (chatId: string) => (answer: ChatMessage, approve: string[], answers: Record<string, ChatQuestionReply> = {}) => {
    if (!model) return Promise.resolve();
    return ask(queryClient, company.id, `/assistant/answers/${answer.id}/decide`, { approve, answers, model: model.id, ...settings }, { chatId, onError: (m) => toast.error(m) });
  };

  const exchanges = useMemo(() => exchangesOf(messages, true), [messages]);
  const items = useMemo(() => {
    // Checks from before the messages on screen wait for those to be read too.
    const from = messages.length >= most ? messages[0]?.created_at ?? "" : "";
    return botItems(exchanges, (checks.data ?? []).filter((check) => checkShows(check.answer) && check.created_at >= from));
  }, [exchanges, checks.data, messages, most]);
  const ready = !isLoading && checks.data !== undefined;
  // Not while earlier messages are put back above.
  const live = useLive(ready, isFetching && messages.length < most && most > NEWEST);

  // Kept at the newest words as they come in, and as a card or picture takes its room, unless the person scrolled up to read.
  const scroller = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const down = useCallback(() => {
    const el = scroller.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, []);
  useLayoutEffect(down, [down, items, ready]);
  useEffect(() => {
    const sizes = new ResizeObserver(down);
    if (thread.current) sizes.observe(thread.current);
    if (scroller.current) sizes.observe(scroller.current);
    return () => sizes.disconnect();
  }, [down]);
  const onScroll = () => {
    const el = scroller.current!;
    stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  // Opened from a notification: at the check it was about.
  const at = params.get("check");
  useEffect(() => {
    if (!ready || !at) return;
    const el = thread.current?.querySelector(`[data-check="${CSS.escape(at)}"]`);
    if (!el) return;
    stuck.current = false;
    el.scrollIntoView({ block: "center" });
  }, [ready, at]);

  // The question card over the box: the conversation's own, else the newest check's that asks something.
  const asks = (answer: ChatMessage | null | undefined) => answer?.state === "waiting" && answer.questions?.some((q) => q.state === "waiting");
  const own = messages.filter((m) => m.role === "assistant" && asks(m)).at(-1) ?? null;
  const theirs = own ? null : (checks.data ?? []).filter((check) => asks(check.answer)).at(-1) ?? null;
  const theirsBusy = useAnswering(theirs?.id ?? null);

  const remove = async () => {
    const ok = await confirm({
      title: t("Delete {name}?", { name: botName(bot) }),
      body: t("Its conversation and the work it keeps up go with it. This can't be undone."),
      confirmLabel: t("Delete"),
      danger: true,
    });
    if (!ok) return;
    onDelete();
    try {
      await actions.remove(bot.id);
      navigate("/bots", { replace: true });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <section className={styles.conversation} style={{ "--bot": BOT_COLORS[bot.look] } as CSSProperties} aria-label={botName(bot)}>
      <header className={styles.top}>
        <Link to="/bots" viewTransition className={styles.back} aria-label={t("Your bots")}>
          <Icon name="chevronLeft" size={20} />
        </Link>
        <Menu
          label={botName(bot)}
          title={botName(bot)}
          align="start"
          triggerClassName={styles.pill}
          trigger={<><BotFace look={bot.look} size={26} working={bot.working} /><span>{botName(bot)}</span>{bot.auto && canAuto && <small>{t("Auto", { context: "tavo" })}</small>}</>}
          items={[
            { label: t("What do you look after?"), icon: "help", onSelect: () => void send(t("What do you look after?")) },
            {
              label: t("Auto", { context: "tavo" }),
              description: t("Does what you plainly ask without an Approve. Campaigns, public posts, people's access, rules and settings still ask."),
              checked: bot.auto,
              checkbox: true,
              hidden: !canAuto,
              onSelect: () => void auto(bot.id, !bot.auto).catch((e: unknown) => toast.error(errorMessage(e))),
            },
            { separator: true },
            { label: t("Delete bot"), icon: "trash", danger: true, onSelect: () => void remove() },
          ]}
        />
      </header>
      <div className={styles.scroller} ref={scroller} onScroll={onScroll}>
        <div className={styles.thread} ref={thread} data-reading={!ready || undefined} data-live={live}>
          {ready && messages.length >= most && (
            <button type="button" className={styles.earlier} disabled={isFetching} onClick={() => { stuck.current = false; setMost(most + NEWEST); requestAnimationFrame(() => void refetch()); }}>{t("Show earlier messages")}</button>
          )}
          {ready && !items.length && <Hello bot={bot} send={(text) => void send(text)} />}
          {ready && items.map((item, i) => (
            <div key={item.key} data-check={item.check?.id}>
              {saysWhen(item, items[i - 1], company.timezone) && (
                <p className={styles.when}>
                  {whenSaid(item.at, company.timezone)}
                  {item.check && ` · ${item.check.title}`}
                </p>
              )}
              {item.exchange ? (
                <Said exchange={item.exchange} messages={messages} busy={busy} run={item.exchange === exchanges.at(-1) ? run : null} last={item.exchange === exchanges.at(-1)} chatId={bot.id} onDecide={decide(bot.id)} />
              ) : (
                <Check check={item.check} onDecide={decide(item.check.id)} />
              )}
            </div>
          ))}
          {options.durable_runs === true && checks.data?.filter((check) => check.open).map((check) => <Follow key={check.id} chatId={check.id} />)}
        </div>
      </div>
      <p className="sr-only" role="status">{busy ? t("{name} is writing.", { name: botName(bot) }) : ""}</p>
      <div className={styles.dock}>
        <AgentDocks
          run={run}
          answer={own ?? theirs?.answer ?? null}
          busy={own ? busy : theirsBusy}
          onDecide={(answers) => (own ? decide(bot.id)(own, [], answers) : theirs?.answer && decide(theirs.id)(theirs.answer, [], answers))}
        />
        <Composer
          texting
          options={options}
          prefs={prefs}
          setPrefs={setPrefs}
          model={model}
          busy={busy}
          queueing={queueing}
          web={options.web_search === true ? { on: true, toggle: () => undefined } : undefined}
          onSend={send}
          onStop={answering || (run?.status === "running" && !run.stop_requested) ? () => void actions.stop(bot.id).catch((e: Error) => toast.error(e.message)) : undefined}
          placeholder={t("Message {name}", { name: botName(bot) })}
          autoFocus={window.matchMedia("(pointer: fine)").matches}
          keep={`crewtavo.assistant.draft.${company.id}.${userId}.bot.${bot.id}`}
        />
      </div>
    </section>
  );
}

/** While its conversation is open and looked at, what a bot says is seen: its dot, the sidebar's and the bell's go. */
function useSeen(bot: BotRow) {
  const { seen } = useBotActions();
  const bell = useBotsUnread();
  const [looking, setLooking] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const changed = () => setLooking(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  // The bell may hold one for another bot: told once for each time this conversation is opened, not over and over.
  const told = useRef(false);
  useEffect(() => {
    if (!looking || (!bot.unread && (!bell || told.current))) return;
    told.current = true;
    void seen(bot.id).catch(() => undefined);
  }, [looking, bot.unread, bot.last_at, bot.id, bell, seen]);
}

/** Keeps a check that's going on (or was waiting for Crewtavo to be open) moving, and its words coming in, while its bot's conversation is open. */
function Follow({ chatId }: { chatId: string }) {
  useDurableRun(chatId, true);
  return null;
}

type Decide = (answer: ChatMessage, approve: string[]) => Promise<void>;

/** Something the person wrote, and what the bot said and did for it. `last` is the exchange the conversation is at. */
function Said({ exchange, messages, busy, run, last, chatId, onDecide }: { exchange: Exchange; messages: ChatMessage[]; busy: boolean; run: ChatRun | null; last: boolean; chatId: string; onDecide: Decide }) {
  const { question, turns, shown } = exchange;
  return (
    <>
      <Question message={question} />
      {shown && turns.map((turn, n) => (
        <div key={n}>
          {turn.sent.map((id) => {
            const message = messages.find((m) => m.id === id);
            return message && <Question key={id} message={message} />;
          })}
          <Reply answer={turn.answer} whole={shown} ends={n === turns.length - 1} said={bubblesOf(turn.answer)} busy={busy} run={run} chatId={chatId} onDecide={onDecide} wentOn={!last} />
        </div>
      ))}
    </>
  );
}

/** What a check told them: how it ended, not what it said to itself on the way. What it was asked isn't shown; the work's name over it says which it is. */
function Check({ check, onDecide }: { check: BotCheck; onDecide: Decide }) {
  const { data } = useMessages(check.id);
  const answer = (data && answerOf(data)) ?? check.answer;
  const busy = useAnswering(check.id) || check.open;
  return answer && <Reply answer={answer} whole={answer} ends said={bubblesOf(answer).slice(-1)} busy={busy} run={null} chatId={check.id} onDecide={onDecide} />;
}

/** Words with a table, a chart, a drawing or code in them take the whole width; others only what they need. */
const WIDE = /^\s*(```|\|)/m;

/**
 * One answer from the bot, or one stretch of it: what it `said`, a bubble each, and under them what it
 * made and what it wants an OK for. A card the conversation `wentOn` past can be answered at any
 * time, whatever the bot is writing now.
 */
function Reply({ answer, whole, ends, said, busy, run, wentOn = false, chatId, onDecide }: { answer: ChatMessage; whole: ChatMessage; ends: boolean; said: string[]; busy: boolean; run: ChatRun | null; wentOn?: boolean; chatId: string; onDecide: Decide }) {
  const [deciding, setDeciding] = useState(false);
  const answerCard = (ids: string[]) => {
    setDeciding(true);
    void onDecide(whole, ids).finally(() => setDeciding(false));
  };
  const held = deciding || (busy && !wentOn);
  const failure = useFailure(answer.id);
  const stale = isStale(answer, busy);
  const working = answer.state === "working" && !stale;
  const waiting = answer.changes.filter((c) => c.state === "waiting");
  const settled = answer.changes.filter((c) => c.state !== "waiting");
  const paused = run?.answer_id === answer.id && run.status === "paused";
  return (
    <div className={styles.reply} aria-busy={working || undefined}>
      <Asked questions={answer.questions ?? []} />
      {said.map((words, i) => (
        <div key={i} className={styles.says} data-wide={WIDE.test(words) || undefined}>
          <RichAnswer text={words} sources={answer.sources ?? []} streaming={working && i === said.length - 1} />
        </div>
      ))}
      <ProjectEdits answer={answer} />
      <DesignCards answer={answer} />
      <MadeFiles answer={answer} chatId={chatId} />
      {ends && <ProjectAnswerFooter answer={whole} chatId={chatId} busy={busy} run={null} />}
      <Sources answer={answer} words={said.at(-1) ?? ""} />
      {settled.length > 0 && <ul className={chat.settled}>{settled.map((change) => <Settled key={change.id} change={change} rich />)}</ul>}
      {working && <Typing answer={answer} paused={paused} />}
      {answer.state === "waiting" && waiting.length > 0 && (
        allCampaignSends(waiting) ? (
          <CampaignApproval key={waiting.map((c) => c.id).join()} changes={waiting} busy={held} onDecide={answerCard} />
        ) : (
          <Approval key={waiting.map((c) => c.id).join()} changes={waiting} busy={held} onDecide={answerCard} />
        )
      )}
      {(answer.state === "failed" || stale) && (
        <p className={chat.failed}>
          <Icon name="alertCircle" size={16} />
          <span>{failure ?? t("It stopped before it finished.")}</span>
        </p>
      )}
    </div>
  );
}

/** Three dots, as while anyone types, with what it's doing beside them once that's more than thinking. None while its words are coming. */
function Typing({ answer, paused }: { answer: ChatMessage; paused: boolean }) {
  const label = useDoingNow(answer);
  const writing = useWriting(answer.id);
  if (writing && !paused) return null;
  return (
    <div className={styles.typing} role="status">
      <span className={styles.dots} aria-hidden="true"><i /><i /><i /></span>
      <span className={label === t("Thinking") && !paused ? "sr-only" : undefined}>{paused ? t("Open Crewtavo to carry on.") : label}</span>
    </div>
  );
}

/** The first four a person's role covers are offered. */
const STARTERS: Array<{ text: string; icon: IconName } & Pick<NavItem, "roles" | "perm">> = [
  { text: msg("Look for where we're losing time or money, and tell me what to fix first"), icon: "metrics", roles: ["admin"] },
  { text: msg("Every Friday, look over next week's routes and show me how to drive less"), icon: "truck", roles: ["admin", "office"], perm: "schedule" },
  { text: msg("Every Monday morning, tell me which invoices are late and get a reminder ready for each"), icon: "invoice", roles: ["admin", "office"], perm: "invoices" },
  { text: msg("Watch for quotes nobody has answered after a week"), icon: "quote", roles: ["admin", "office", "estimator"], perm: "sales" },
  { text: msg("Every workday at 7, send me the day's schedule and anything that looks off"), icon: "calendar" },
  { text: msg("On Fridays, tell me who went over 40 hours"), icon: "clock", roles: ["admin", "office"], perm: "timesheets" },
];

/** A conversation nobody has started: the bot says hello, with a few things to hand it. Nothing here is from an AI. */
function Hello({ bot, send }: { bot: BotRow; send: (text: string) => void }): ReactNode {
  const session = useSession();
  const starters = STARTERS.filter((s) => navVisible(session, { to: "", label: "", icon: s.icon, roles: s.roles, perm: s.perm })).slice(0, 4);
  return (
    <div className={styles.hello}>
      <BotFace look={bot.look} size={84} />
      <div className={styles.says}>
        <p>{bot.look === "tavo" ? `${t("Hi, I'm Tavo. Tell me what to keep an eye on and I'll check on it myself, then message you here when there's something to know.")} ${bot.auto ? t("I do what you plainly ask, and check with you about the rest.") : t("I ask before I send anything or change your records.")}` : t("Hi! What should I look after? Tell me in your own words and I'll name myself after it.")}</p>
      </div>
      <div className={styles.starters}>
        {starters.map((s) => (
          <button key={s.text} type="button" className={styles.starter} onClick={() => send(t(s.text))}>{t(s.text)}</button>
        ))}
      </div>
    </div>
  );
}
