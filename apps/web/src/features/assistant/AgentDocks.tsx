/**
 * The run's docks above the message box: its to-dos folded to one line and a progress bar, and the
 * question card it is waiting on. Both are part of the run rather than the thread, so they stay in
 * reach while the answer grows behind them.
 */
import type { ChatMessage, ChatQuestion, ChatQuestionReply, ChatRun } from "@crewtavo/core/assistantChat";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/lib/i18n";
import styles from "./assistant.module.css";

export function AgentDocks({
  run,
  answer,
  busy,
  boardAction,
  boardBeside,
  onDecide,
}: {
  run: ChatRun | null;
  answer: ChatMessage | null;
  busy: boolean;
  /** The question is about what is on the board: opening it, not picking words here, carries the run on. */
  boardAction?: (question: ChatQuestion) => void;
  /** The board it's about is the one the chat is beside. */
  boardBeside?: (question: ChatQuestion) => boolean;
  onDecide: (answers: Record<string, ChatQuestionReply>) => void;
}) {
  const waiting = answer?.questions?.filter((q) => q.state === "waiting") ?? [];
  const boardQuestion = waiting.length === 1 ? waiting.find((q) => q.on_board) : undefined;
  // Once the run is over and everything on its list is done, there's nothing left to follow.
  const todos = run?.todos?.length && (["running", "paused"].includes(run.status) || run.todos.some((todo) => todo.status !== "done")) ? run : null;
  if (!todos && !waiting.length) return null;
  return (
    <div className={styles.agentDocks}>
      {todos && <TodoDock run={todos} />}
      {answer && boardQuestion && boardAction ? (
        <BoardGateDock question={boardQuestion} beside={boardBeside?.(boardQuestion)} onOpenBoard={() => boardAction(boardQuestion)} />
      ) : answer && waiting.length > 0 ? (
        <QuestionDock key={`${answer.id}:${waiting.map((q) => q.id).join()}`} questions={waiting} busy={busy} onDecide={onDecide} />
      ) : null}
    </div>
  );
}

/**
 * A question whose answer is on the canvas: the button puts the board in front, and what the person does
 * or types there rides with the run. `beside` its board, only a phone, where the chat covers it, has the button.
 */
export function BoardGateDock({ question, beside, onOpenBoard }: { question: ChatQuestion; beside?: boolean; onOpenBoard: () => void }) {
  return (
    <section className={styles.questionDock} aria-label={t("Tavo is waiting on the board")}>
      <header className={styles.questionDockHead}>
        <Icon name="help" size={17} />
        <span>{question.question}</span>
      </header>
      <footer className={styles.questionFoot} data-beside={beside || undefined}>
        <button type="button" className="btn btn-primary" onClick={onOpenBoard}>{t("Open the board to carry on")}</button>
      </footer>
    </section>
  );
}

/** "To-dos 4 of 6 · Now: pick the header phone number", opening to the whole list. */
function TodoDock({ run }: { run: ChatRun }) {
  const [open, setOpen] = useState(false);
  const todos = run.todos ?? [];
  const done = todos.filter((todo) => todo.status === "done").length;
  // Once it has stopped, what it left half done isn't being done now.
  const now = ["running", "paused"].includes(run.status) ? todos.find((todo) => todo.status === "in_progress") : undefined;
  return (
    <section className={styles.todoDock} aria-label={t("To-dos")}>
      <button type="button" className={styles.todoHead} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="checklist" size={18} />
        <strong>{t("To-dos")}</strong>
        <span>{t("{done} of {total}", { done, total: todos.length })}</span>
        {now && <span className={styles.todoNow}>{t("Now: {doing}", { doing: now.active_form ?? now.content })}</span>}
        <Icon name="chevronUp" size={14} className={styles.chevron} />
      </button>
      <div className={styles.todoMeter} aria-hidden="true"><span style={{ width: `${todos.length ? (done / todos.length) * 100 : 0}%` }} /></div>
      {open && (
        <ul className={styles.todoList}>
          {todos.map((todo, i) => (
            <li key={`${i}:${todo.content}`} data-state={todo.status}>
              <Icon name={todo.status === "done" ? "check" : todo.status === "in_progress" ? "play" : "minus"} size={13} />
              <span>{todo.content}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * What it needs to know before it carries on: one question at a time, as wide as the message box and
 * never so tall that it pushes the box off the screen. A pick goes on to the next question; the last
 * one sends them all. Any left open are sent as skipped.
 */
function QuestionDock({ questions, busy, onDecide }: { questions: ChatQuestion[]; busy: boolean; onDecide: (answers: Record<string, ChatQuestionReply>) => void }) {
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [skipOpen, setSkipOpen] = useState(false);
  const [reason, setReason] = useState("");
  const body = useRef<HTMLDivElement>(null);
  const q = questions[Math.min(at, questions.length - 1)]!;
  const last = at >= questions.length - 1;
  const answered = (one: ChatQuestion) => (picked[one.id] ?? []).length > 0 || Boolean(typed[one.id]?.trim());

  const send = (picks = picked) => {
    if (busy) return;
    onDecide(Object.fromEntries(questions.map((one) => {
      const own = typed[one.id]?.trim();
      const chosen = picks[one.id] ?? [];
      return [one.id, chosen.length || own ? { picks: chosen, ...(own ? { other: own } : {}) } : { skipped: true }];
    })));
  };
  // The choices just clicked are gone: a keyboard or a screen reader carries on at the question moved to.
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) body.current?.focus({ preventScroll: true });
  }, [at]);
  const go = (to: number) => {
    moved.current = true;
    setAt(to);
  };
  const pick = (label: string) => {
    const was = picked[q.id] ?? [];
    const next = { ...picked, [q.id]: q.multi_select ? (was.includes(label) ? was.filter((x) => x !== label) : [...was, label]) : [label] };
    setPicked(next);
    if (q.multi_select) return;
    // One answer to a question: a pick takes the place of what they had typed.
    setTyped((all) => ({ ...all, [q.id]: "" }));
    if (questions.length === 1) send(next);
    else if (!last) go(at + 1);
  };
  const type = (words: string) => {
    setTyped((all) => ({ ...all, [q.id]: words }));
    if (!q.multi_select && words.trim()) setPicked((all) => ({ ...all, [q.id]: [] }));
  };
  const skip = () => {
    const why = reason.trim();
    onDecide(Object.fromEntries(questions.map((one) => [one.id, { skipped: true, ...(why ? { reason: why } : {}) }])));
  };

  return (
    <section className={styles.questionDock} aria-label={t("Tavo has a question")}>
      <header className={styles.questionDockHead}>
        <Icon name="help" size={17} />
        <h3 aria-live="polite">{q.question}</h3>
        {questions.length > 1 && (
          <span className={styles.questionPager}>
            <button type="button" className={styles.iconButton} onClick={() => go(at - 1)} disabled={at === 0} aria-label={t("Previous question")}><Icon name="chevronLeft" size={14} /></button>
            <span>{t("{number} of {total}", { number: at + 1, total: questions.length })}</span>
            <button type="button" className={styles.iconButton} onClick={() => go(at + 1)} disabled={last} aria-label={t("Next question")}><Icon name="chevronRight" size={14} /></button>
          </span>
        )}
        <button type="button" className={styles.questionSkip} onClick={() => setSkipOpen(!skipOpen)} disabled={busy} aria-expanded={skipOpen}>{questions.length > 1 ? t("Skip all") : t("Skip")}</button>
      </header>
      {skipOpen && (
        <form className={styles.questionSkipBox} onSubmit={(e) => { e.preventDefault(); skip(); }}>
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("Why skip it? (optional)")} aria-label={t("Why skip it? (optional)")} maxLength={500} autoFocus />
          <button type="submit" className="btn btn-primary" disabled={busy}>{reason.trim() ? t("Skip with reason") : t("Skip")}</button>
        </form>
      )}
      <div key={q.id} ref={body} tabIndex={-1} className={styles.questionChoices} role={q.multi_select ? "group" : "radiogroup"} aria-label={q.question}>
        {q.options.map((option, index) => {
          const chosen = (picked[q.id] ?? []).includes(option.label);
          return (
            <button key={option.label} type="button" role={q.multi_select ? "checkbox" : "radio"} aria-checked={chosen} className={styles.questionChoice} data-picked={chosen || undefined} onClick={() => pick(option.label)} disabled={busy}>
              <span className={styles.questionNumber}>{chosen ? <Icon name="check" size={13} /> : index + 1}</span>
              <span className={styles.questionLabel}>
                {option.label}
                {option.description && <span className={styles.questionAbout}>{option.description}</span>}
              </span>
            </button>
          );
        })}
        <div className={styles.questionChoice} data-typing data-picked={Boolean(typed[q.id]?.trim()) || undefined}>
          <span className={styles.questionNumber}><Icon name="edit" size={13} /></span>
          <input
            value={typed[q.id] ?? ""}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing || !typed[q.id]?.trim()) return;
              e.preventDefault();
              if (last) send();
              else go(at + 1);
            }}
            placeholder={t("Type another…")}
            maxLength={240}
            disabled={busy}
            aria-label={t("Type another answer to {question}", { question: q.question })}
          />
        </div>
      </div>
      {(questions.length > 1 || q.multi_select || Boolean(typed[q.id]?.trim())) && (
        <footer className={styles.questionFoot}>
          {q.multi_select && <span>{t("Pick any that apply")}</span>}
          {last ? (
            <button type="button" className="btn btn-primary" onClick={() => send()} disabled={busy || !questions.some(answered)}>{t("Answer")}</button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => go(at + 1)} disabled={!answered(q)}>{t("Next")}</button>
          )}
        </footer>
      )}
    </section>
  );
}
