/**
 * The frame every block of code in an answer shares: its language and Copy on a dark bar,
 * long blocks folded to their first lines with the rest one press away. The drawing itself is
 * plain text until Shiki's colors arrive (HighlightedCode).
 */
import { useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/lib/i18n";
import styles from "./assistant.module.css";

/** A block past this many lines folds to its first nine; shorter ones always show whole. */
const FOLD_AFTER = 12;

/** Copy `text`, with the button's moment of "Copied". */
export function useCopied(text: string) {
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
  return { copied, copy };
}

/** A language's name as the bar says it; none is Code. */
export function codeLanguage(language: string): string {
  return language ? language.toUpperCase() : t("Code");
}

export function CodeFrame({ language, code, html, fold = true }: { language: string; code: string; html?: string | null; fold?: boolean }) {
  const { copied, copy } = useCopied(code);
  const [open, setOpen] = useState(false);
  const lines = code ? code.split("\n").length : 1;
  const folds = fold && lines > FOLD_AFTER;
  const folded = folds && !open;
  return (
    <section className={styles.codeBlock} aria-label={t("{language} code", { language: codeLanguage(language) })}>
      <header className={styles.codeHead}>
        <span>{codeLanguage(language)}</span>
        <button type="button" className={styles.codeAction} onClick={copy} aria-label={copied ? t("Copied") : t("Copy")}>
          <Icon name={copied ? "check" : "copy"} size={15} />
          <span>{copied ? t("Copied") : t("Copy")}</span>
        </button>
      </header>
      <div className={styles.codeScroll} data-folded={folded || undefined}>
        {html ? <div className={styles.highlighted} dangerouslySetInnerHTML={{ __html: html }} /> : <pre className={styles.plainCode}><code>{code}</code></pre>}
      </div>
      {folds && (
        <button type="button" className={styles.codeFold} aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="chevronDown" size={14} />
          <span>{open ? t("Show less") : t.plural(lines, { one: "Show all {count} line", other: "Show all {count} lines" })}</span>
        </button>
      )}
    </section>
  );
}
