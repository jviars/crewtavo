/**
 * A calculator in an answer (core answerCalculator.ts): its boxes and choices, and what they come to
 * as they're changed. The sums are worked out here, with no AI, by the formula reader quotes use.
 */
import { parseAnswerCalculator, startingValues, workOut, type AnswerCalculatorResult, type AnswerCalculatorSpec } from "@crewtavo/core/answerCalculator";
import { useId, useMemo, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { NumberInput } from "@/components/ui/NumberInput";
import { Select } from "@/components/ui/Select";
import { formatMoneyCents, formatNumber } from "@/lib/format";
import { t } from "@/lib/i18n";
import styles from "./assistant.module.css";
import { CodeFrame, useCopied } from "./CodeFrame";

/** A result as it's read: "1.5 yd³", "$630.00", "12%", or a dash until it can be worked out. */
export function resultText(result: AnswerCalculatorResult, value: number | null): string {
  if (value === null) return "–";
  if (result.format === "money") return formatMoneyCents(value);
  const amount = formatNumber(value, result.digits, 0);
  return result.format === "percent" ? `${amount}%` : [amount, result.unit].filter(Boolean).join(" ");
}

export default function AnswerCalculator({ code }: { code: string }) {
  const spec = useMemo(() => parseAnswerCalculator(code), [code]);
  return spec ? <Calculator spec={spec} /> : <CodeFrame language="calculator" code={code} />;
}

function Calculator({ spec }: { spec: AnswerCalculatorSpec }) {
  const id = useId();
  // What's in each box as text, so one can be emptied and "2." typed on the way to 2.5.
  const [typed, setTyped] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(startingValues(spec)).map(([key, value]) => [key, value === null ? "" : String(value)])));
  const read = (text: string | undefined) => (text?.trim() && Number.isFinite(Number(text)) ? Number(text) : null);
  const values = Object.fromEntries(spec.inputs.map(({ key }) => [key, read(typed[key])]));
  const lines = workOut(spec, values).map((value, i) => ({ label: spec.results[i]!.label, text: resultText(spec.results[i]!, value) }));
  const { copied, copy } = useCopied(lines.map((line) => `${line.label}: ${line.text}`).join("\n"));
  const title = spec.title ?? t("Calculator");
  const set = (key: string, value: string) => setTyped((was) => ({ ...was, [key]: value }));
  return (
    <section className={styles.chartBlock} aria-label={title}>
      <header className={styles.visualHead}>
        <span>{title}</span>
        <span className={styles.visualActions}>
          <button type="button" className={styles.visualAction} onClick={copy}>
            <Icon name={copied ? "check" : "copy"} size={14} />
            <span>{copied ? t("Copied") : t("Copy")}</span>
          </button>
        </span>
      </header>
      <div className={styles.calcInputs}>
        {spec.inputs.map((input) => (
          <div key={input.key} className={styles.calcInput}>
            <label htmlFor={`${id}-${input.key}`}>{input.label}</label>
            {input.options ? (
              // Picked by its place in the list: two choices can come to the same number.
              <OptionPick id={`${id}-${input.key}`} options={input.options} start={input.value} onPick={(value) => set(input.key, String(value))} />
            ) : (
              <span className={styles.calcBox}>
                <NumberInput id={`${id}-${input.key}`} value={typed[input.key] ?? ""} min={input.min} max={input.max} step={input.step ?? "any"} steppers={false} onChange={(e) => set(input.key, e.target.value)} />
                {input.unit && <span className={styles.calcUnit}>{input.unit}</span>}
              </span>
            )}
          </div>
        ))}
      </div>
      <dl className={styles.calcResults} aria-live="polite">
        {lines.map((line, i) => (
          <div key={i}>
            <dt>{line.label}</dt>
            <dd>{line.text}</dd>
          </div>
        ))}
      </dl>
      {spec.note && <p className={styles.calcNote}>{spec.note}</p>}
    </section>
  );
}

function OptionPick({ id, options, start, onPick }: { id: string; options: Array<{ label: string; value: number }>; start: number | null; onPick: (value: number) => void }) {
  const [at, setAt] = useState(() => Math.max(0, options.findIndex((o) => o.value === start)));
  return (
    <Select
      id={id}
      className="select"
      value={String(at)}
      onChange={(e) => {
        const next = Number(e.target.value);
        setAt(next);
        onPick(options[next]!.value);
      }}
    >
      {options.map((option, i) => <option key={i} value={i}>{option.label}</option>)}
    </Select>
  );
}
