/**
 * The run's docks above the message box: its to-dos folded to one line and a progress bar, and the
 * question card it is waiting on. Both are part of the run rather than the thread, so they stay in
 * reach while the answer grows behind them.
 */
import type { ChatMessage, ChatQuestion, ChatQuestionReply, ChatRun } from "@crewtavo/core/assistantChat";
import { useMemo, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/lib/i18n";
import styles from "./assistant.module.css";

export function AgentDocks({
  run,
  answer,
  busy,
  boardAction,
  onDecide,
}: {
  run: ChatRun | null;
  answer: ChatMessage | null;
  busy: boolean;
  /** The question is about what is on the board: opening it, not picking words here, carries the run on. */
  boardAction?: (question: ChatQuestion) => void;
  onDecide: (answers: Record<string, ChatQuestionReply>) => void;
}) {
  const waiting = answer?.questions?.filter((q) => q.state === "waiting") ?? [];
  const boardQuestion = waiting.length === 1 ? waiting.find((q) => q.on_board) : undefined;
  return (
    <>
      {run?.todos?.length ? <TodoDock run={run} /> : null}
      {answer && boardQuestion && boardAction ? (
        <BoardGateDock question={boardQuestion} onOpenBoard={() => boardAction(boardQuestion)} />
      ) : answer && waiting.length > 0 ? (
        <QuestionDock key={`${answer.id}:${waiting.map((q) => q.id).join()}`} questions={waiting} busy={busy} onDecide={onDecide} />
      ) : null}
    </>
  );
}

/** A question whose answer is on the canvas: the button puts the board in front, and what the person does or types there rides with the run. */
export function BoardGateDock({ question, onOpenBoard }: { question: ChatQuestion; onOpenBoard: () => void }) {
  return (
    <section className={styles.questionDock} aria-label={t("Tavo is waiting on the board")}>
      <header className={styles.questionDockHead}>
        <Icon name="help" size={17} />
        <span>{question.question}</span>
      </header>
      <footer className={styles.questionFoot}>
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
  const now = todos.find((todo) => todo.status === "in_progress");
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

function QuestionDock({ questions, busy, onDecide }: { questions: ChatQuestion[]; busy: boolean; onDecide: (answers: Record<string, ChatQuestionReply>) => void }) {
  const one = questions.length === 1;
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [skipOpen, setSkipOpen] = useState(false);
  const [reason, setReason] = useState("");
  const answered = (q: ChatQuestion) => (picked[q.id] ?? []).length > 0 || Boolean(typed[q.id]?.trim());
  const ready = questions.every(answered);
  const replyFor = (q: ChatQuestion): ChatQuestionReply => ({ picks: picked[q.id] ?? [], ...(typed[q.id]?.trim() ? { other: typed[q.id]!.trim() } : {}) });
  const submit = (replies?: Record<string, ChatQuestionReply>) => {
    if (busy) return;
    onDecide(replies ?? Object.fromEntries(questions.map((q) => [q.id, replyFor(q)])));
  };
  const pick = (q: ChatQuestion, label: string) => {
    if (one && !q.multi_select) return submit({ [q.id]: { picks: [label] } });
    setPicked((was) => {
      const now = was[q.id] ?? [];
      const next = now.includes(label) ? now.filter((x) => x !== label) : q.multi_select ? [...now, label] : [label];
      return { ...was, [q.id]: next };
    });
  };
  const skip = (withReason: boolean) => {
    const why = withReason && reason.trim() ? reason.trim() : undefined;
    submit(Object.fromEntries(questions.map((q) => [q.id, { skipped: true, ...(why ? { reason: why } : {}) }])));
  };
  const numbers = useMemo(() => new WeakMap<ChatQuestion, number>(), []);
  questions.forEach((q, i) => numbers.set(q, i + 1));

  return (
    <section className={styles.questionDock} aria-label={t("Tavo has a question")}>
      <header className={styles.questionDockHead}>
        <Icon name="help" size={17} />
        <span>{one ? questions[0]!.question : t("Tavo has {count} questions", { count: questions.length })}</span>
        <button type="button" className={styles.questionSkip} onClick={() => setSkipOpen(!skipOpen)} disabled={busy} aria-expanded={skipOpen}>{t("Skip")}</button>
      </header>
      {skipOpen && (
        <div className={styles.questionSkipBox}>
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("Why skip it? (optional)")} maxLength={500} />
          <button type="button" className="btn btn-ghost" onClick={() => skip(false)} disabled={busy}>{t("Skip")}</button>
          <button type="button" className="btn btn-primary" onClick={() => skip(true)} disabled={busy || !reason.trim()}>{t("Skip with reason")}</button>
        </div>
      )}
      {questions.map((q) => (
        <div key={q.id} className={styles.questionSet}>
          {!one && <h3>{q.question}</h3>}
          <div className={styles.questionChoices} role={q.multi_select ? "group" : "radiogroup"} aria-label={q.question}>
            {q.options.map((option, index) => {
              const chosen = (picked[q.id] ?? []).includes(option.label);
              return (
                <button key={option.label} type="button" className={styles.questionChoice} data-picked={chosen || undefined} onClick={() => pick(q, option.label)} disabled={busy}>
                  <span className={styles.questionNumber}>{index + 1}</span>
                  <span className={styles.questionLabel}>{option.label}</span>
                  {option.description && <span className={styles.questionAbout}>{option.description}</span>}
                </button>
              );
            })}
            <div className={styles.questionChoice} data-typing>
              <span className={styles.questionNumber}>{q.options.length + 1}</span>
              <input
                value={typed[q.id] ?? ""}
                onChange={(e) => setTyped((was) => ({ ...was, [q.id]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || !typed[q.id]?.trim()) return;
                  e.preventDefault();
                  if (one && !q.multi_select) submit({ [q.id]: { other: typed[q.id]!.trim() } });
                }}
                placeholder={t("Type another…")}
                maxLength={240}
                disabled={busy}
                aria-label={t("Type another answer to {question}", { question: q.question })}
              />
            </div>
          </div>
        </div>
      ))}
      {(!one || questions.some((q) => q.multi_select)) && (
        <footer className={styles.questionFoot}>
          <button type="button" className="btn btn-primary" onClick={() => submit()} disabled={busy || !ready}>{t("Answer")}</button>
        </footer>
      )}
    </section>
  );
}
