/**
 * A chat's messages: the person's in a soft bubble on the right, Crewtavo's answers with its mark
 * on the left and no bubble. An answer shows what it looked at (folded), its words, the changes it
 * wants an OK for, and, under the last one, asking again and the tries it has had (2 / 2).
 */
import { markdownToGuide } from "@crewtavo/core/markdown";
import { answerHeading, answerPieces, answerTurns, chatFileKind, citationOrder, modelNameOf, runEnded, type ChatChange, type ChatFile, type ChatMessage, type ChatModel, type ChatQuestion, type ChatQuestionReply, type ChatRun } from "@crewtavo/core/assistantChat";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { BrandMark } from "@/components/shell/BrandMark";
import { Icon, type IconName } from "@/components/ui/Icon";
import { FileCard, viewerFile } from "@/features/chat/ChatFiles";
import { MadeFiles } from "./MadeFiles";
import { DesignCards, ProjectAnswerFooter, ProjectEdits, runCost } from "./ProjectEdits";
import { FileViewer } from "@/features/files/FileViewer";
import { api } from "@/lib/api";
import { downloadBlob } from "@/lib/csv";
import { sanitizeHtml } from "@/lib/html";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { useAppLinks } from "./appLinks";
import RichAnswer from "./RichAnswer";
import { useDoing, useFailure, useFileLinks, useWorked, useWriting, type Worked } from "./data";
import { changeWords, detailLine, detailName, detailValue, doneWords, hasOwnSummary, stepWords, summaryWords } from "./changeWords";
import { allCampaignSends, CampaignApproval } from "./CampaignApproval";
import styles from "./assistant.module.css";
import { t } from "@/lib/i18n";


export interface ThreadActions {
  retry: (answer: ChatMessage) => void;
  decide: (answer: ChatMessage, approve: string[], answers?: Record<string, ChatQuestionReply>) => void;
  show: (answer: ChatMessage) => void;
  /** /plan's go: send the same ask without the command, so the plan can be built. */
  build: (question: ChatMessage) => void;
}

/** An answer still marked as being written this long after it began, and not being written here, was cut off (the server restarted, say): it shows as stopped, with Ask again. */
const STALE_MS = 10 * 60_000;

/** One question, the tries its answer has had, and the one that shows, in the stretches it was written in. */
export interface Exchange {
  question: ChatMessage;
  tries: ChatMessage[];
  turns: ReturnType<typeof answerTurns>;
  shown: ChatMessage | undefined;
}

export function exchangesOf(messages: ChatMessage[], rich: boolean): Exchange[] {
  const asked = messages.filter((m) => m.role === "user").map((question) => {
    const tries = messages.filter((m) => m.reply_to === question.id);
    const shown = tries.find((a) => a.current) ?? tries.at(-1);
    return { question, tries, turns: shown ? (rich ? answerTurns(shown) : [{ sent: [], answer: shown }]) : [], shown };
  });
  // Sent while Tavo worked and taken into that answer: shown in it, where it came in, not after it.
  const taken = new Set(asked.flatMap((e) => e.turns.flatMap((turn) => turn.sent)));
  return asked.filter((e) => !taken.has(e.question.id));
}

/** An answer still marked as being written that nothing is writing any more. */
export const isStale = (answer: ChatMessage, busy: boolean) => answer.state === "working" && !busy && Date.now() - Date.parse(answer.created_at) > STALE_MS;

export function Thread({ messages, models, busy, actions, chatId, run, planning = false, children }: { messages: ChatMessage[]; models: ChatModel[]; busy: boolean; actions: ThreadActions; chatId?: string | null; run?: ChatRun | null; planning?: boolean; children?: ReactNode }) {
  const rich = useSession().config?.features?.tavoBeta === true;
  const worked = useWorked(chatId ?? null, planning);
  const exchanges = useMemo(() => exchangesOf(messages, rich), [messages, rich]);
  return (
    <>
      {exchanges.map(({ question, tries, turns, shown }, i) => {
        const last = i === exchanges.length - 1;
        return (
          <div key={question.id}>
            <Question message={question} />
            {shown && turns.map((turn, n) => {
              const ends = n === turns.length - 1;
              return (
                <Fragment key={n}>
                  {turn.sent.map((id) => {
                    const message = messages.find((m) => m.id === id);
                    return message && <Question key={id} message={message} />;
                  })}
                  <Answer answer={turn.answer} whole={shown} ends={ends} question={question} tries={last ? tries : [shown]} last={last && ends} busy={busy} models={models} actions={actions} chatId={chatId} run={ends ? run : null} worked={ends ? worked[shown.id] : undefined} planning={planning} />
                </Fragment>
              );
            })}
          </div>
        );
      })}
      {children}
    </>
  );
}

export function Question({ message }: { message: ChatMessage }) {
  // An OK on a bot's card further up starts an exchange of its own, with nothing written.
  if (!message.text && !message.files?.length) return null;
  return (
    <div className={styles.question}>
      <SentFiles files={message.files ?? []} />
      {message.text && <Said text={message.text} />}
    </div>
  );
}

/** Past this many characters or lines, a message is folded to its start. */
const LONG_CHARS = 700;
const LONG_LINES = 10;

/** What the person typed. With the Tavo beta a long one (a pasted list, say) shows its start, so the answer to it isn't a screen away. */
function Said({ text }: { text: string }) {
  const rich = useSession().config?.features?.tavoBeta === true;
  const [all, setAll] = useState(false);
  const long = rich && (text.length > LONG_CHARS || text.split("\n").length > LONG_LINES);
  if (!long) return <div className={styles.bubble}>{text}</div>;
  return (
    <div className={styles.bubble}>
      <div className={all ? undefined : styles.folded}>{text}</div>
      <button type="button" className={styles.unfold} aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? t("Show less") : t("Show more")}
        <Icon name="chevronDown" size={14} />
      </button>
    </div>
  );
}

/** What went with a question: photos as thumbnails, files as cards. Each opens in the app's own file viewer. */
function SentFiles({ files }: { files: ChatFile[] }) {
  const { company } = useSession();
  const links = useFileLinks(files);
  const [open, setOpen] = useState<ChatFile | null>(null);
  if (!files.length) return null;
  const photos = files.filter((f) => chatFileKind(f) === "photo");
  return (
    <div className={styles.sent}>
      {photos.length > 0 && (
        <div className={styles.sentPhotos} data-many={photos.length > 1 || undefined}>
          {photos.map((f) => (
            <button key={f.path} type="button" onClick={() => setOpen(f)} aria-label={t("Open {name}", { name: f.name })}>
              {links[f.path] && <img src={links[f.path]} alt={f.name} loading="lazy" />}
            </button>
          ))}
        </div>
      )}
      {files.filter((f) => !photos.includes(f)).map((f) => <FileCard key={f.path} file={f} />)}
      {open && <FileViewer file={viewerFile(open, company.id)} canEdit={false} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** The question asked before the chat exists, while its answer starts. */
export function Asking({ text, files = [] }: { text: string; files?: ChatFile[] }) {
  return (
    <>
      <div className={styles.question}>
        <SentFiles files={files} />
        {text && <Said text={text} />}
      </div>
      <div className={styles.answer}>
        <span className={styles.who}><BrandMark size={19} /></span>
        <div className={styles.say}>
          <Working />
        </div>
      </div>
    </>
  );
}

function Working({ label = t("Thinking") }: { label?: string }) {
  // With the Tavo beta the words shimmer, as ChatGPT's do; without it they pulse as they always have.
  const rich = useSession().config?.features?.tavoBeta === true;
  if (rich) return <p className={`${styles.live} ${styles.shimmer}`} role="status">{label}</p>;
  return (
    <p className={styles.working} role="status">
      {label}
      <span aria-hidden="true">…</span>
    </p>
  );
}

/** "3m 12s": how long an answer took, a second at the least. */
export function workedFor(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return t("{seconds}s", { seconds });
  const minutes = Math.floor(seconds / 60);
  return seconds % 60 ? t("{minutes}m {seconds}s", { minutes, seconds: seconds % 60 }) : t("{minutes}m", { minutes });
}


/**
 * An answer, or one stretch of it when it took a message on the way (answerTurns): `whole` is all of
 * it, and only the stretch that `ends` it has what goes under a finished answer.
 */
function Answer({ answer, whole, ends, question, tries, last, busy, models, actions, chatId, run, worked, planning }: { answer: ChatMessage; whole: ChatMessage; ends: boolean; question: ChatMessage; tries: ChatMessage[]; last: boolean; busy: boolean; models: ChatModel[]; actions: ThreadActions; chatId?: string | null; run?: ChatRun | null; worked?: Worked; planning?: boolean }) {
  const failure = useFailure(answer.id);
  const stale = isStale(answer, busy);
  const working = answer.state === "working" && !stale;
  const waiting = answer.changes.filter((c) => c.state === "waiting");
  const settled = answer.changes.filter((c) => c.state !== "waiting");
  const rich = useSession().config?.features?.tavoBeta === true;
  const html = useMemo(() => (!rich && answer.text ? sanitizeHtml(markdownToGuide(answer.text, { chat: true }).html) : ""), [answer.text, rich]);
  // While it works everything it writes shows; once it's done, what it said on the way folds in with its steps.
  const pieces = useMemo(() => (rich && !working ? answerPieces(answer) : { notes: [], words: answer.text }), [answer, rich, working]);
  const words = pieces.words;
  const at = tries.indexOf(whole);
  // An answer records the real model; the menu may offer it under the company's name for it.
  const model = models.find((m) => m.id === answer.model || m.target?.id === answer.model)?.name ?? (answer.model && modelNameOf(answer.model));
  const onLink = useAppLinks();

  return (
    <div className={styles.answer} aria-busy={working || undefined}>
      <span className={styles.who}><BrandMark size={19} /></span>
      <div className={styles.say}>
        {rich ? (
          <Activity answer={answer} working={working} notes={pieces.notes} run={run?.answer_id === answer.id ? run : null} worked={worked} />
        ) : (
          <>
            <Thought answer={answer} working={working} />
            <Steps answer={answer} working={working} />
          </>
        )}
        {rich && <Asked questions={answer.questions ?? []} />}
        {rich && <ProjectEdits answer={answer} />}
        {words && (rich ? <RichAnswer text={words} sources={answer.sources ?? []} streaming={working} /> : html ? <div className={`prose ${styles.prose}`} onClick={onLink} dangerouslySetInnerHTML={{ __html: html }} /> : null)}
        {rich && working && answer.text && <StillWorking answer={answer} />}
        {rich && <DesignCards answer={answer} />}
        {rich && <MadeFiles answer={answer} chatId={chatId} />}
        {rich && ends && <ProjectAnswerFooter answer={whole} chatId={chatId} busy={busy} run={run} />}
        {rich && <Sources answer={answer} words={words} />}
        {run?.answer_id === answer.id && (run.status === "paused" || (run.status === "running" && run.stop_requested)) && (
          <div className={styles.runLine} role="status">
            {run.status === "paused" && <span>{t("Open Crewtavo to carry on.")}</span>}
            {run.status === "running" && run.stop_requested && <span>{t("Stopping…")}</span>}
          </div>
        )}
        {!rich && working && !answer.text && !(answer.thought?.text && !answer.steps.length) && <Working label={answer.steps.length ? t("Working") : t("Thinking")} />}
        {settled.length > 0 && (
          <ul className={styles.settled}>
            {settled.map((change) => (
              <Settled key={change.id} change={change} rich={rich} />
            ))}
          </ul>
        )}
        {answer.state === "waiting" && waiting.length > 0 && (
          allCampaignSends(waiting) ? (
            <CampaignApproval key={waiting.map((c) => c.id).join()} changes={waiting} busy={busy} onDecide={(ids) => actions.decide(whole, ids)} />
          ) : (
            <Approval key={waiting.map((c) => c.id).join()} changes={waiting} busy={busy} onDecide={(ids) => actions.decide(whole, ids)} />
          )
        )}
        {(answer.state === "failed" || stale) && (
          <p className={styles.failed}>
            <Icon name="alertCircle" size={16} />
            <span>{failure ?? (answer.text ? t("It stopped before it finished.") : t("This answer stopped before it finished. Try again."))}</span>
          </p>
        )}
        {planning && last && answer.current && answer.state === "done" && question.plan === true && (
          <div className={styles.planCard}>
            <div>
              <strong>{t("Plan ready")}</strong>
              <span>{t("Nothing changes until you build it.")}</span>
            </div>
            <button type="button" className="btn btn-primary" onClick={() => actions.build(question)} disabled={busy}>{t("Build this")}</button>
          </div>
        )}
        {ends && !working && answer.state !== "waiting" && (
          <div className={styles.acts}>
            {words && <CopyButton text={words} />}
            {rich && answer.state === "done" && answerHeading(words) && <WordButton answerId={whole.id} name={answerHeading(words)!} />}
            {last && (
              <button type="button" className={styles.iconButton} onClick={() => actions.retry(whole)} disabled={busy} aria-label={t("Ask again")} title={t("Ask again")}>
                <Icon name="refresh" size={16} />
              </button>
            )}
            {last && tries.length > 1 && (
              <span className={styles.versions}>
                <button type="button" className={styles.iconButton} onClick={() => actions.show(tries[at - 1]!)} disabled={busy || at === 0} aria-label={t("Earlier try")}>
                  <Icon name="chevronLeft" size={14} />
                </button>
                <span>{at + 1} / {tries.length}</span>
                <button type="button" className={styles.iconButton} onClick={() => actions.show(tries[at + 1]!)} disabled={busy || at === tries.length - 1} aria-label={t("Later try")}>
                  <Icon name="chevronRight" size={14} />
                </button>
              </span>
            )}
            {model && <span className={styles.by}>{model}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

/** The questions it asked on the way, each with what the person picked or typed. While they wait, they're in the card over the message box. */
export function Asked({ questions }: { questions: ChatQuestion[] }) {
  const settled = questions.filter((q) => q.state !== "waiting");
  if (!settled.length) return null;
  return (
    <dl className={styles.asked}>
      {settled.map((q) => (
        <div key={q.id}>
          <dt>{q.question}</dt>
          <dd data-skipped={q.state === "skipped" || undefined}>{q.state === "answered" ? (q.answer ?? []).join(", ") : q.reason ? t("Skipped: {detail}", { detail: q.reason }) : t("Skipped")}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The pages an answer used, as numbered chips under it: the number the citations in the text point
 * to, the site's name, opening the page in a new tab. Only while it was being written does it not
 * show: the links may still be coming.
 */
export function Sources({ answer, words }: { answer: ChatMessage; words: string }) {
  const sources = answer.sources ?? [];
  if (!sources.length || answer.state === "working") return null;
  const ordered = citationOrder(words, sources);
  return (
    <ul className={styles.sources} aria-label={t("Sources")}>
      {ordered.map((source, i) => (
        <li key={source.url}>
          <a href={source.url} target="_blank" rel="noreferrer noopener" className={styles.sourceChip} title={source.title ?? source.url}>
            <span className={styles.sourceNumber}>{i + 1}</span>
            <span className={styles.sourceHost}>{source.host}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** "Thought for 12s": 0.4s is "a moment", a minute and more "1m 5s". */
export function thoughtFor(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 1) return t("Thought for a moment");
  if (s < 60) return t("Thought for {seconds}s", { seconds: s });
  const minutes = Math.floor(s / 60);
  return s % 60 ? t("Thought for {minutes}m {seconds}s", { minutes, seconds: s % 60 }) : t("Thought for {minutes}m", { minutes });
}

/** What it thought before answering (the service's summary of it), folded to one line as ChatGPT does. */
function Thought({ answer, working }: { answer: ChatMessage; working: boolean }) {
  const [open, setOpen] = useState(false);
  const onLink = useAppLinks();
  const thought = answer.thought;
  const html = useMemo(() => (open && thought?.text ? sanitizeHtml(markdownToGuide(thought.text, { chat: true }).html) : ""), [open, thought?.text]);
  if (!thought?.text && !thought?.ms) return null;
  const thinking = working && !answer.text && !answer.steps.length;
  return (
    <>
      <button type="button" className={styles.did} aria-expanded={open} onClick={() => setOpen(!open)} disabled={!thought.text} data-working={thinking || undefined}>
        <span>{thinking ? t("Thinking…") : thoughtFor(thought.ms)}</span>
        {thought.text && <Icon name="chevronRight" size={14} className={styles.chevron} />}
      </button>
      {open && <div className={`prose ${styles.prose} ${styles.thought}`} onClick={onLink} dangerouslySetInnerHTML={{ __html: html }} />}
    </>
  );
}

/** What it looked at and did on the way, folded to one line. */
function Steps({ answer, working }: { answer: ChatMessage; working: boolean }) {
  const [open, setOpen] = useState(false);
  const steps = answer.steps;
  if (!steps.length) return null;
  const summary = working ? stepWords(steps.at(-1)!) : steps.length === 1 ? stepWords(steps[0]!) : t("{label} and {count} more", { label: stepWords(steps[0]!), count: steps.length - 1 });
  // A memory saved or forgotten leads to where they're all kept, to read, change or delete.
  const memory = steps.some((step) => (step.tool === "remember" || step.tool === "forget") && step.ok);
  return (
    <>
      <button type="button" className={styles.did} aria-expanded={open} onClick={() => setOpen(!open)} data-working={working || undefined}>
        <span>{summary}</span>
      </button>
      {memory && <Link className={styles.memoryLink} to="/settings?tab=assistants#memory">{t("Manage memory")}</Link>}
      {open && <StepList steps={steps} />}
    </>
  );
}

type StepNotes = Array<{ before: number; text: string }>;

/** Whether a try that didn't work was tried again right after, with nothing said between: the tries are one line, on the last of them. */
const triedAgain = (steps: ChatMessage["steps"], notes: StepNotes, i: number): boolean => {
  const step = steps[i]!;
  const next = steps[i + 1];
  return Boolean(next) && !step.ok && !step.uncertain && !next!.ok && !next!.uncertain && next!.tool === step.tool && !notes.some((note) => note.before === i + 1);
};

/** "Made a spreadsheet: didn't work (3 tries)". A step's name says what it did, which one that didn't work never did. */
function refusedWords(step: ChatMessage["steps"][number], steps: ChatMessage["steps"], notes: StepNotes, i: number): string {
  let first = i;
  while (first > 0 && triedAgain(steps, notes, first - 1)) first--;
  const label = stepWords(step);
  return first === i ? t("{label}: didn't work", { label }) : t("{label}: didn't work ({count} tries)", { label, count: i - first + 1 });
}

/** Every step a run took, with what its helpers did and what it said on the way: under an opened Steps or Activity line. */
function StepList({ steps, notes = [] }: { steps: ChatMessage["steps"]; notes?: StepNotes }) {
  const rich = useSession().config?.features?.tavoBeta === true;
  return (
    <ul className={styles.steps}>
      {steps.flatMap((step, i) => [
        ...notes.filter((note) => note.before === i).map((note) => <StepNote key={`note-${i}`} text={note.text} />),
        !(rich && triedAgain(steps, notes, i)) && <li key={i} data-failed={(rich && (!step.ok || step.uncertain)) || undefined}>
          <Icon name={step.tool === "ask_helper" ? "user" : step.ok && !step.uncertain ? "check" : "alert"} size={14} />
          <div>
            {step.uncertain ? t("{label} — may or may not have happened", { label: stepWords(step) }) : rich && !step.ok ? refusedWords(step, steps, notes, i) : stepWords(step)}
            {step.helper_steps?.length ? (
              <ul className={styles.helperSteps}>
                {step.helper_steps.map((helperStep, j) => (
                  <li key={j}>
                    <Icon name={helperStep.ok ? "check" : "alert"} size={12} />
                    <span>{stepWords(helperStep)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {step.helper_answer && <p className={styles.helperAnswer}>{step.helper_answer}</p>}
          </div>
        </li>,
      ])}
    </ul>
  );
}

/** What it wrote before a step, where it wrote it. */
function StepNote({ text }: { text: string }) {
  const onLink = useAppLinks();
  const html = useMemo(() => sanitizeHtml(markdownToGuide(text, { chat: true }).html), [text]);
  return (
    <li>
      <div className={`prose ${styles.prose} ${styles.stepNote}`} onClick={onLink} dangerouslySetInnerHTML={{ __html: html }} />
    </li>
  );
}

/** What an answer is doing now: something that takes a while, else the step it just finished, else thinking. */
export function useDoingNow(answer: ChatMessage): string {
  // A sheet's rows or a page's markup take a while to write, and a helper to come back: that's said, not "Thinking".
  const doing = useDoing(answer.id);
  const last = answer.steps.at(-1);
  if (doing) return t(doing);
  // A change they just OK'd has its own line under the answer: said here too, it read twice.
  if (!last || answer.changes.some((change) => change.id === last.call_id)) return t("Thinking");
  return last.ok ? stepWords(last) : t("Trying another way");
}

/** Under the words of an answer that has more to do: what that is, until its words come again. */
function StillWorking({ answer }: { answer: ChatMessage }) {
  const label = useDoingNow(answer);
  if (useWriting(answer.id)) return null;
  return <Working label={label} />;
}

/**
 * With the Tavo beta, everything an answer did before its words is one line, as in ChatGPT: while it
 * works, what it's doing now, shimmering ("Thinking", then each step); once its words come, how long it
 * thought; once its run ends, how long it worked and what that cost. Opening the line shows the
 * thinking and every step together.
 */
function Activity({ answer, working, notes, run, worked }: { answer: ChatMessage; working: boolean; notes: Array<{ before: number; text: string }>; run: ChatRun | null; worked?: Worked }) {
  const [open, setOpen] = useState(false);
  const onLink = useAppLinks();
  const thought = answer.thought;
  const steps = answer.steps;
  const html = useMemo(() => (open && thought?.text ? sanitizeHtml(markdownToGuide(thought.text, { chat: true }).html) : ""), [open, thought?.text]);
  const live = working && !answer.text;
  const now = useDoingNow(answer);
  // Every run that wrote it, together; its last one alone until that has been read. None while one is still going.
  const going = run && !runEnded(run);
  const took = working || going ? null : (worked ?? (run?.ended_at ? { ms: Date.parse(run.ended_at) - Date.parse(run.created_at), cost: Number(run.cost_usd) || 0 } : null));
  const label = live
    ? now
    : took
      ? [t("Worked for {time}", { time: workedFor(took.ms) }), took.cost > 0 ? runCost(took.cost) : ""].filter(Boolean).join(" · ")
      : thought?.text || thought?.ms
        ? thoughtFor(thought.ms)
        : steps.length === 1 ? stepWords(steps[0]!) : steps.length ? t("{label} and {count} more", { label: stepWords(steps[0]!), count: steps.length - 1 }) : "";
  if (!label) return null;
  const opens = Boolean(thought?.text || steps.length);
  // A memory saved or forgotten leads to where they're all kept, to read, change or delete.
  const memory = !live && steps.some((step) => (step.tool === "remember" || step.tool === "forget") && step.ok);
  return (
    <>
      <button type="button" className={styles.did} aria-expanded={opens ? open : undefined} onClick={() => setOpen(!open)} disabled={!opens} data-live={live || undefined}>
        <span className={live ? styles.shimmer : undefined} role={live ? "status" : undefined}>{label}</span>
        {opens && <Icon name="chevronRight" size={14} className={styles.chevron} />}
      </button>
      {memory && <Link className={styles.memoryLink} to="/settings?tab=assistants#memory">{t("Manage memory")}</Link>}
      {open && (
        <div className={styles.activity}>
          {html && <div className={`prose ${styles.prose} ${styles.thought}`} onClick={onLink} dangerouslySetInnerHTML={{ __html: html }} />}
          {steps.length > 0 && <StepList steps={steps} notes={notes} />}
        </div>
      )}
    </>
  );
}

const changeIcon = (tool: string): IconName =>
  /^(delete|remove|archive|cancel)_/.test(tool) || tool === "forget" ? "trash" : /^(send|text|email)_/.test(tool) ? "send" : /route/.test(tool) ? "truck" : tool === "watch_for" ? "bell" : /schedule|visit|rain_day/.test(tool) ? "calendar" : /^(create|add)_/.test(tool) ? "plus" : "edit";

/** Changes waiting for the person's OK: the one boxed thing in a conversation. */
export function Approval({ changes, busy, onDecide }: { changes: ChatChange[]; busy: boolean; onDecide: (approve: string[]) => void }) {
  const beta = useSession().config?.features?.tavoBeta === true;
  const [picked, setPicked] = useState(() => new Set(changes.map((c) => c.id)));
  const several = changes.length > 1;
  const flip = (id: string) => setPicked((was) => {
    const next = new Set(was);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return (
    <section className={styles.ask} aria-label={t("Needs your OK")}>
      <header className={styles.askHead}>
        <Icon name="alertCircle" size={16} />
        <span>{t("Needs your OK")}</span>
        <span className={styles.askCount}>{t.plural(changes.length, { one: "{count} change", other: "{count} changes" })}</span>
      </header>
      {changes.map((change) => (
        <div key={change.id} className={styles.change}>
          {several ? (
            <input type="checkbox" className={styles.changeCheck} checked={picked.has(change.id)} onChange={() => flip(change.id)} aria-label={t("Make this change: {label}", { label: changeWords(change) })} />
          ) : (
            <span className={styles.changeIcon}><Icon name={changeIcon(change.tool)} size={16} /></span>
          )}
          <div className={styles.changeBody}>
            <div className={styles.changeTitle}>{changeWords(change)}</div>
            {/* Its own words for the change, shown as its words: what will happen is the title and the lines under it, which Crewtavo wrote. */}
            {hasOwnSummary(change) && <div className={styles.changeSummary}>“{summaryWords(change)}”</div>}
            {change.details.length > 0 && <Lines details={change.details} beta={beta} />}
          </div>
        </div>
      ))}
      <footer className={styles.askFoot}>
        <button type="button" className="btn btn-ghost" onClick={() => onDecide([])} disabled={busy}>{t("Skip")}</button>
        <button type="button" className="btn btn-primary" onClick={() => onDecide([...picked])} disabled={busy || !picked.size}>
          {several ? t("Approve {count} of {total}", { count: picked.size, total: changes.length }) : t("Approve")}
        </button>
      </footer>
    </section>
  );
}

/** Exactly what a change is made with, a line for each thing. */
function Lines({ details, beta }: { details: ChatChange["details"]; beta: boolean }) {
  return (
    <dl className={styles.lines}>
      {details.map(([key, value]) => {
        const [name, words] = beta ? detailLine(key, value) : [detailName(key), detailValue(key, value)];
        return (
          <div key={key} className={styles.line} data-long={value.length > 80 || value.includes("\n") || undefined}>
            <dt>{name}</dt>
            <dd><Long text={words} /></dd>
          </div>
        );
      })}
    </dl>
  );
}

/** A long value (a message's whole text, say) cut to its start, with the rest one press away: all of it is what the OK covers. */
function Long({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  if (all || text.length <= 320) return <>{text}</>;
  return (
    <>
      {text.slice(0, 280)}…{" "}
      <button type="button" className={styles.more} onClick={() => setAll(true)}>{t("Show all")}</button>
    </>
  );
}

export function Settled({ change, rich }: { change: ChatChange; rich: boolean }) {
  // What it was (Crewtavo's name for it), then its own words for it. With the Tavo beta one that was made
  // says so ("Saved to memory"), where its card's name for it read as something still to do.
  const name = rich && change.state === "done" ? doneWords(change) : changeWords(change);
  const what = hasOwnSummary(change) ? `${name}: “${summaryWords(change)}”` : name;
  // One a bot on Auto made had no card to read first: what it was made with is a press away.
  if (change.state === "done" && change.auto && change.details.length)
    return (
      <li data-state="done">
        <Icon name="check" size={16} />
        <details className={styles.made}>
          <summary>
            {what}
            <Icon name="chevronRight" size={14} className={styles.chevron} />
          </summary>
          <Lines details={change.details} beta={rich} />
        </details>
      </li>
    );
  if (change.state === "done")
    return (
      <li data-state="done">
        <Icon name="check" size={16} />
        <span>{what}</span>
      </li>
    );
  if (change.state === "skipped")
    return (
      <li data-state="skipped">
        <Icon name="x" size={16} />
        <span>{change.why === "replaced" ? t("Replaced by a newer one: {what}", { what }) : change.why === "expired" ? t("Closed after a week without an answer: {what}", { what }) : t("Skipped: {what}", { what })}</span>
      </li>
    );
  return (
    <li data-state="failed">
      <Icon name="alertCircle" size={16} />
      <span>{change.note ? `${what} ${change.note}` : t("{what} didn't work.", { what })}</span>
    </li>
  );
}

/** A written-up answer as a Word document, to send or print: the words already here, so no AI is asked. */
function WordButton({ answerId, name }: { answerId: string; name: string }) {
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      downloadBlob(`${name.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "Tavo"}.docx`, await api.download(`/assistant/answers/${answerId}/document`, {}));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("That file couldn't be downloaded. Try again."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className={styles.iconButton} onClick={() => void save()} disabled={busy} aria-label={t("Download as Word")} title={t("Download as Word")}>
      <Icon name="fileText" size={16} />
    </button>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // No clipboard (an old browser or an insecure page): nothing to say.
    }
  };
  return (
    <button type="button" className={styles.iconButton} onClick={copy} aria-label={copied ? t("Copied") : t("Copy")} title={copied ? t("Copied") : t("Copy")}>
      <Icon name={copied ? "check" : "copy"} size={16} />
    </button>
  );
}
