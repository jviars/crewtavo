/**
 * An answer's richer Markdown, while the server's Tavo beta switch is on: ordinary words exactly as
 * the chat renderer makes them, tables with Copy and CSV, code colored and copying, Mermaid drawn,
 * and chart blocks drawn from their JSON. Each heavy drawer downloads only when that kind appears.
 */
import { parseAnswerChart } from "@crewtavo/core/answerChart";
import { markdownAnswerParts, type MarkdownAnswerPart } from "@crewtavo/core/markdown";
import { lazy, Suspense, useMemo } from "react";
import { Icon } from "@/components/ui/Icon";
import { Spinner } from "@/components/ui/Button";
import { downloadCsv, rowsToCsv, sheetCell } from "@/lib/csv";
import { sanitizeHtml } from "@/lib/html";
import { t } from "@/lib/i18n";
import { useAppLinks } from "./appLinks";
import styles from "./assistant.module.css";
import { CodeFrame, useCopied } from "./CodeFrame";

const HighlightedCode = lazy(() => import("./HighlightedCode"));
const MermaidDiagram = lazy(() => import("./MermaidDiagram"));
const AnswerChart = lazy(() => import("./AnswerChart"));

type TablePart = Extract<MarkdownAnswerPart, { type: "table" }>;

const tableRows = (table: TablePart) => [...(table.head ? [table.head] : []), ...table.rows];

/** A cell as spreadsheets should receive it: one line, and never something that opens as a formula. */
const sheetText = (text: string) => sheetCell(text.replace(/[\t\r\n]+/g, " ").trim());

function CopyTable({ table }: { table: TablePart }) {
  const tsv = tableRows(table).map((row) => row.map((cell) => sheetText(cell.text)).join("\t")).join("\n");
  const { copied, copy } = useCopied(tsv);
  return (
    <button type="button" className={styles.visualAction} onClick={copy} aria-label={copied ? t("Copied") : t("Copy table")} title={copied ? t("Copied") : t("Copy table")}>
      <Icon name={copied ? "check" : "copy"} size={15} />
      <span>{copied ? t("Copied") : t("Copy")}</span>
    </button>
  );
}

function AnswerTable({ table }: { table: TablePart }) {
  const download = () => downloadCsv("table.csv", rowsToCsv(tableRows(table).map((row) => row.map((cell) => cell.text))));
  return (
    <section className={styles.tableBlock} aria-label={t("Table")}>
      <header className={styles.visualHead}>
        <span>{t("Table")}</span>
        <div className={styles.visualActions}>
          <CopyTable table={table} />
          <button type="button" className={styles.visualAction} onClick={download} aria-label={t("Download as CSV")} title={t("Download as CSV")}>
            <Icon name="download" size={15} />
            <span>{t("Download as CSV")}</span>
          </button>
        </div>
      </header>
      <div className={styles.tableScroll}>
        <table>
          {table.head && (
            <thead>
              <tr>{table.head.map((cell, i) => <th key={i} dangerouslySetInnerHTML={{ __html: sanitizeHtml(cell.html) }} />)}</tr>
            </thead>
          )}
          <tbody>
            {table.rows.map((row, r) => (
              <tr key={r}>{row.map((cell, c) => <td key={c} dangerouslySetInnerHTML={{ __html: sanitizeHtml(cell.html) }} />)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ChartLoading() {
  return (
    <section className={styles.chartBlock} aria-label={t("Chart")}>
      <header className={styles.visualHead}><span>{t("Chart")}</span></header>
      <div className={styles.visualLoading}><Spinner size={18} label={t("Drawing the chart")} /></div>
    </section>
  );
}

function CodePart({ language, code }: { language: string; code: string }) {
  if (language === "mermaid") {
    return (
      <Suspense fallback={<CodeFrame language={language} code={code} />}>
        <MermaidDiagram code={code} />
      </Suspense>
    );
  }
  if (language === "chart") {
    const spec = parseAnswerChart(code);
    if (spec) {
      return (
        <Suspense fallback={<ChartLoading />}>
          <AnswerChart spec={spec} />
        </Suspense>
      );
    }
  }
  return (
    <Suspense fallback={<CodeFrame language={language} code={code} />}>
      <HighlightedCode language={language} code={code} />
    </Suspense>
  );
}

export default function RichAnswer({ text }: { text: string }) {
  const parts = useMemo(() => markdownAnswerParts(text), [text]);
  const onLink = useAppLinks();
  return (
    <div className={`prose ${styles.prose}`} onClick={onLink}>
      {parts.map((part, i) => {
        if (part.type === "html") return <div key={i} className={styles.htmlPart} dangerouslySetInnerHTML={{ __html: sanitizeHtml(part.html) }} />;
        if (part.type === "table") return <AnswerTable key={i} table={part} />;
        return <CodePart key={i} language={part.language} code={part.code} />;
      })}
    </div>
  );
}
