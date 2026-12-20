/**
 * Writing a guide's quiz (the guide editor's Quiz dialog): questions, their answers, and which answer
 * is right. Each answer has the letter people answering it see; picking an answer's letter makes it
 * the right one.
 */
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { EmptyState } from "@/components/ui/States";
import { t } from "@/lib/i18n";
import s from "./kbWrite.module.css";
import { blankQuestion, MAX_OPTIONS, MAX_QUESTIONS, type QuizDraft } from "./quiz";

const letter = (j: number) => String.fromCharCode(65 + j);

export function QuizEditor({ value, onChange }: { value: QuizDraft[]; onChange: (quiz: QuizDraft[]) => void }) {
  const setQ = (i: number, patch: Partial<QuizDraft>) => onChange(value.map((q, k) => (k === i ? { ...q, ...patch } : q)));
  const setOption = (i: number, j: number, text: string) => setQ(i, { options: value[i].options.map((o, k) => (k === j ? text : o)) });
  const removeOption = (i: number, j: number) => {
    const q = value[i];
    // The right answer stays the same answer as the list shortens.
    setQ(i, { options: q.options.filter((_, k) => k !== j), answer: q.answer === j ? null : q.answer !== null && q.answer > j ? q.answer - 1 : q.answer });
  };
  const add = () => onChange([...value, blankQuestion()]);

  if (!value.length) return <EmptyState inline icon="help" title={t("No questions yet")} action={<Button size="sm" icon="plus" onClick={add}>{t("Add a question")}</Button>} />;
  return (
    <div className={s.quiz}>
      {value.map((q, i) => (
        <fieldset key={i} className={s.q}>
          <legend className="sr-only">{t("Question {number}", { number: i + 1 })}</legend>
          <div className={s.qhead}>
            <span className={s.qnum} aria-hidden="true">{t("Question {number}", { number: i + 1 })}</span>
            <button type="button" className={s.iconBtn} title={t("Remove this question")} aria-label={t("Remove question {number}", { number: i + 1 })} onClick={() => onChange(value.filter((_, k) => k !== i))}>
              <Icon name="trash" size={15} />
            </button>
          </div>
          <input className="input" value={q.question} maxLength={300} placeholder={t("e.g. How long does sealer need to dry before cars drive on it?")} aria-label={t("Question {number}", { number: i + 1 })} onChange={(e) => setQ(i, { question: e.target.value })} />
          <div className={s.answers} role="radiogroup" aria-label={t("Answers to question {number}. Pick the right one.", { number: i + 1 })}>
            {q.options.map((o, j) => (
              <div key={j} className={s.ans} data-right={q.answer === j || undefined}>
                <label className={s.key} title={q.answer === j ? t("The right answer") : t("Make this the right answer")}>
                  <input type="radio" name={`quiz-answer-${i}`} checked={q.answer === j} onChange={() => setQ(i, { answer: j })} aria-label={t("Answer {number} is right", { number: j + 1 })} />
                  <span aria-hidden="true">{letter(j)}</span>
                </label>
                <input className="input" value={o} maxLength={200} placeholder={t("Answer {number}", { number: j + 1 })} aria-label={t("Answer {answer} to question {question}", { answer: j + 1, question: i + 1 })} onChange={(e) => setOption(i, j, e.target.value)} />
                <button type="button" className={s.iconBtn} aria-label={t("Remove answer {number}", { number: j + 1 })} disabled={q.options.length <= 2} onClick={() => removeOption(i, j)}>
                  <Icon name="x" size={15} />
                </button>
              </div>
            ))}
          </div>
          <div className={s.qfoot}>
            {q.options.length < MAX_OPTIONS && <button type="button" className={s.linkBtn} onClick={() => setQ(i, { options: [...q.options, ""] })}>{t("Add an answer")}</button>}
            <span className={q.answer === null && (q.question.trim() || q.options.some((o) => o.trim())) ? s.warn : undefined}>{q.answer === null ? t("Pick the right answer by its letter") : t("{letter} is the right answer", { letter: letter(q.answer) })}</span>
          </div>
        </fieldset>
      ))}
      {value.length < MAX_QUESTIONS ? (
        <Button size="sm" icon="plus" className={s.addQ} onClick={add}>{t("Add a question")}</Button>
      ) : (
        <p className={s.footNote} style={{ marginTop: 14 }}>{t("A quiz has up to {count} questions.", { count: MAX_QUESTIONS })}</p>
      )}
    </div>
  );
}
