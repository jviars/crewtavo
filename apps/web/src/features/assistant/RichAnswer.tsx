/**
 * An answer's richer Markdown, while the server's Tavo beta switch is on: ordinary words exactly as
 * the chat renderer makes them, tables with Copy and CSV, code colored and copying, Mermaid drawn,
 * and chart blocks drawn from their JSON. Each heavy drawer downloads only when that kind appears.
 */
import { parseAnswerChart } from "@crewtavo/core/answerChart";
import { citationOrder, type ChatSource } from "@crewtavo/core/assistantChat";
import { markdownAnswerParts, type MarkdownAnswerPart } from "@crewtavo/core/markdown";
import { lazy, Suspense, useLayoutEffect, useMemo, useRef } from "react";
import { Icon } from "@/components/ui/Icon";
import { Spinner } from "@/components/ui/Button";
import { downloadCsv, rowsToCsv, sheetCell } from "@/lib/csv";
import { escapeHtml, sanitizeHtml } from "@/lib/html";
import { t } from "@/lib/i18n";
import { useAppLinks } from "./appLinks";
import styles from "./assistant.module.css";
import { CodeFrame, useCopied } from "./CodeFrame";

const HighlightedCode = lazy(() => import("./HighlightedCode"));
const MermaidDiagram = lazy(() => import("./MermaidDiagram"));
const AnswerCalculator = lazy(() => import("./AnswerCalculator"));
const AnswerChart = lazy(() => import("./AnswerChart"));
const AnswerMap = lazy(() => import("./AnswerMap"));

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

/** A phone number, a price, a date: kept on one line. A table too wide for the chat scrolls sideways. */
const isShort = (words: string) => words.length <= 20 || undefined;

function AnswerTable({ table, cited }: { table: TablePart; cited: ChatSource[] }) {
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
              <tr>{table.head.map((cell, i) => <th key={i} data-short={isShort(cell.text)} dangerouslySetInnerHTML={{ __html: citeHtml(sanitizeHtml(cell.html), cited) }} />)}</tr>
            </thead>
          )}
          <tbody>
            {table.rows.map((row, r) => (
              <tr key={r}>{row.map((cell, c) => <td key={c} data-short={isShort(cell.text)} dangerouslySetInnerHTML={{ __html: citeHtml(sanitizeHtml(cell.html), cited) }} />)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The blocks that are drawn from data, with what each is called and what's happening while it comes. */
const DRAWN: Record<string, () => { name: string; doing: string }> = {
  chart: () => ({ name: t("Chart"), doing: t("Drawing the chart") }),
  calculator: () => ({ name: t("Calculator"), doing: t("Making the calculator") }),
  map: () => ({ name: t("Map"), doing: t("Drawing the map") }),
};

function DrawnLoading({ language }: { language: string }) {
  const { name, doing } = DRAWN[language]!();
  return (
    <section className={styles.chartBlock} aria-label={name}>
      <header className={styles.visualHead}><span>{name}</span></header>
      <div className={styles.visualLoading}><Spinner size={18} label={doing} /></div>
    </section>
  );
}

function CodePart({ language, code, coming }: { language: string; code: string; coming: boolean }) {
  // Still being written: its frame, rather than the data it's drawn from going by.
  if (coming && Object.hasOwn(DRAWN, language)) return <DrawnLoading language={language} />;
  if (language === "calculator" || language === "map") {
    const Drawer = language === "map" ? AnswerMap : AnswerCalculator;
    return (
      <Suspense fallback={<DrawnLoading language={language} />}>
        <Drawer code={code} />
      </Suspense>
    );
  }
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
        <Suspense fallback={<DrawnLoading language="chart" />}>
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

/**
 * The numbered citations in an answer's rendered HTML: after each link to a source, its number in a
 * small sup, itself a link to the page. They go in after the HTML is sanitized, which drops a sup and
 * its class (lib/html.ts allows neither), so each is built here from an escaped web address and a number.
 */
export function citeHtml(html: string, sources: ChatSource[]): string {
  let out = html;
  sources.forEach((source, i) => {
    if (!/^https?:\/\//i.test(source.url)) return;
    const url = escapeHtml(source.url);
    const href = `<a href="${url}"`;
    const mark = `<sup class="cite"><a href="${url}" target="_blank" rel="noreferrer noopener" aria-label="${escapeHtml(t("Source {number}", { number: i + 1 }))}">${i + 1}</a></sup>`;
    let at = 0;
    while (true) {
      const start = out.indexOf(href, at);
      if (start < 0) break;
      const end = out.indexOf("</a>", start);
      if (end < 0) break;
      // Once is enough for one link: the same citation twice in a row reads as noise.
      if (!out.startsWith("</a><sup", end)) out = `${out.slice(0, end + 4)}${mark}${out.slice(end + 4)}`;
      at = end + 4 + mark.length;
    }
  });
  return out;
}

/**
 * Wraps the words after the first `from` characters of `root` so they fade in: what an answer adds
 * while it's being written comes in softly, as ChatGPT's does, rather than appearing in jumps. Blank
 * text between blocks is left alone, so no span lands between a list and its items.
 */
export function fadeAfter(root: HTMLElement, from: number, className: string) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  let at = 0;
  for (const node of nodes) {
    const length = node.data.length;
    const end = at + length;
    if (end > from && node.data.trim()) {
      const tail = from > at ? node.splitText(from - at) : node;
      const wrap = document.createElement("span");
      wrap.className = className;
      tail.replaceWith(wrap);
      wrap.append(tail);
    }
    at = end;
  }
}

/** One stretch of ordinary words; while the answer is still coming, what's new in it fades in. */
function HtmlPart({ html, fade }: { html: string; fade: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const length = el.textContent?.length ?? 0;
    // A finished answer's words don't fade; while one is coming, each new stretch of it does.
    const from = shown.current ?? (fade ? 0 : length);
    shown.current = length;
    if (fade && length > from) fadeAfter(el, from, styles.fadeIn!);
  }, [html, fade]);
  return <div ref={ref} className={styles.htmlPart} dangerouslySetInnerHTML={{ __html: html }} />;
}

export default function RichAnswer({ text, sources = [], streaming = false }: { text: string; sources?: ChatSource[]; streaming?: boolean }) {
  const parts = useMemo(() => markdownAnswerParts(text), [text]);
  const cited = useMemo(() => citationOrder(text, sources), [text, sources]);
  const onLink = useAppLinks();
  return (
    <div className={`prose ${styles.prose}`} onClick={onLink}>
      {parts.map((part, i) => {
        if (part.type === "html") return <HtmlPart key={i} html={citeHtml(sanitizeHtml(part.html), cited)} fade={streaming} />;
        if (part.type === "table") return <AnswerTable key={i} table={part} cited={cited} />;
        return <CodePart key={i} language={part.language} code={part.code} coming={streaming && part.open === true} />;
      })}
    </div>
  );
}
