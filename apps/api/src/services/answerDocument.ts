/**
 * A written-up answer of Tavo's (a research report, say) as a Word document. It's turned from the
 * words already in the chat, so it costs nothing and says exactly what the chat says: headings,
 * lists, tables, links, and the pages it used, numbered as the chips under the answer are and
 * listed at the end with their addresses, for whoever reads it on paper.
 */
import { parseAnswerCalculator, startingValues, workOut } from "@crewtavo/core/answerCalculator";
import { parseAnswerChart } from "@crewtavo/core/answerChart";
import { parseAnswerMap } from "@crewtavo/core/answerMap";
import { answerHeading, citationOrder, type ChatSource } from "@crewtavo/core/assistantChat";
import { markdownAnswerParts } from "@crewtavo/core/markdown";
import { AlignmentType, Document, ExternalHyperlink, HeadingLevel, LevelFormat, Packer, Paragraph, TextRun, type IParagraphOptions, type ParagraphChild, type Table } from "docx";
import { parseHTML } from "linkedom";
import { DOCUMENT_STYLES, wordTable } from "../lib/wordDoc";

interface Marks {
  bold?: boolean;
  italics?: boolean;
  code?: boolean;
  link?: boolean;
}

/** The little of a page's tree this reads. */
interface Node {
  nodeType: number;
  nodeName: string;
  textContent: string | null;
  childNodes: Iterable<Node>;
  getAttribute?(name: string): string | null;
}

const run = (text: string, marks: Marks) => new TextRun({ text, bold: marks.bold, italics: marks.italics, ...(marks.code ? { font: "Consolas" } : {}), ...(marks.link ? { style: "Hyperlink" } : {}) });

const tree = (html: string): Node => parseHTML(`<!doctype html><html><body>${html}</body></html>`).document.body as unknown as Node;

export async function answerDocument(input: {
  text: string;
  sources: ChatSource[];
  /** What it's called when the answer doesn't begin with a heading of its own. */
  title: string;
  /** Crewtavo's own address, which links to its screens are given. */
  origin: string;
  sourcesHeading: string;
}): Promise<{ name: string; bytes: Uint8Array }> {
  const heading = answerHeading(input.text);
  // A heading it opens with is the document's title, and isn't said twice.
  const opens = heading && input.text.trimStart().startsWith("#");
  const title = (heading ?? input.title).trim().slice(0, 120);
  const text = opens ? input.text.trimStart().replace(/^.*(?:\n|$)/, "") : input.text;
  const sources = citationOrder(text, input.sources);
  const numbers = new Map(sources.map((source, i) => [source.url, i + 1]));

  const inline = (node: Node, marks: Marks = {}): ParagraphChild[] => {
    const out: ParagraphChild[] = [];
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        if (child.textContent) out.push(run(child.textContent, marks));
        continue;
      }
      const name = child.nodeName.toLowerCase();
      if (name === "strong") out.push(...inline(child, { ...marks, bold: true }));
      else if (name === "em") out.push(...inline(child, { ...marks, italics: true }));
      else if (name === "code") out.push(...inline(child, { ...marks, code: true }));
      else if (name === "br") out.push(new TextRun({ break: 1 }));
      else if (name === "a") {
        const href = child.getAttribute?.("href") ?? "";
        out.push(new ExternalHyperlink({ link: href.startsWith("/") ? `${input.origin}${href}` : href, children: inline(child, { ...marks, link: true }) }));
        const number = numbers.get(href);
        if (number) out.push(new TextRun({ text: `[${number}]`, superScript: true }));
      } else out.push(...inline(child, marks));
    }
    return out;
  };

  const body: Array<Paragraph | Table> = [];
  let lists = 0;
  const list = (node: Node, level: number, instance: number) => {
    const numbered = node.nodeName.toLowerCase() === "ol";
    for (const item of node.childNodes) {
      if (item.nodeName.toLowerCase() !== "li") continue;
      const done = item.getAttribute?.("data-checked");
      const holder = done == null ? item : [...item.childNodes][0] ?? item;
      let first = true;
      for (const child of holder.childNodes) {
        if (/^(ul|ol)$/i.test(child.nodeName)) {
          list(child, Math.min(level + 1, 5), ++lists);
          continue;
        }
        const mark: IParagraphOptions = !first ? { indent: { left: 720 * (level + 1) } } : numbered ? { numbering: { reference: "numbers", level, instance } } : done == null ? { bullet: { level } } : { indent: { left: 360 * (level + 1) } };
        body.push(new Paragraph({ ...mark, spacing: { after: 60 }, children: [...(first && done != null ? [new TextRun(done === "true" ? "☑ " : "☐ ")] : []), ...inline(child)] }));
        first = false;
      }
    }
  };
  const block = (node: Node) => {
    const name = node.nodeName.toLowerCase();
    if (/^h[2-6]$/.test(name)) body.push(new Paragraph({ heading: name === "h2" || name === "h3" ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3, children: inline(node) }));
    else if (name === "ul" || name === "ol") {
      const [firstItem] = [...node.childNodes];
      // A numbered list carrying on after a table or a note keeps counting, as it does in the chat.
      const carries = name === "ol" && Number(firstItem?.getAttribute?.("data-n") ?? 1) > 1;
      list(node, 0, carries ? lists : ++lists);
    } else if (name === "blockquote" || name === "div") body.push(new Paragraph({ indent: { left: 400 }, spacing: { after: 120 }, children: inline(node, { italics: name === "blockquote" }) }));
    else if (name === "p") body.push(new Paragraph({ spacing: { after: 120 }, children: inline(node) }));
  };

  for (const part of markdownAnswerParts(text)) {
    if (part.type === "table") {
      body.push(wordTable(part.head?.map((cell) => cell.text) ?? null, part.rows.map((row) => row.map((cell) => ({ text: cell.text, children: inline(tree(cell.html)) })))));
      body.push(new Paragraph({ children: [] }));
    } else if (part.type === "code") {
      // A chart's figures as a table: Word gets the numbers, not a picture of them.
      const chart = part.language === "chart" ? parseAnswerChart(part.code) : null;
      if (chart) {
        if (chart.title) body.push(new Paragraph({ spacing: { before: 120, after: 60 }, children: [new TextRun({ text: chart.title, bold: true })] }));
        body.push(wordTable(["", ...chart.series.map((s) => s.label)], chart.data.map((row) => [chart.x, ...chart.series.map((s) => s.key)].map((key) => ({ text: String(row[key] ?? "") })))));
        body.push(new Paragraph({ children: [] }));
        continue;
      }
      // A calculator's boxes and what they come to as it was given, and a map's stops, since a page can't be typed in or moved about.
      const calculator = part.language === "calculator" ? parseAnswerCalculator(part.code) : null;
      const map = part.language === "map" ? parseAnswerMap(part.code) : null;
      const title = calculator?.title ?? map?.title;
      if (title) body.push(new Paragraph({ spacing: { before: 120, after: 60 }, children: [new TextRun({ text: title, bold: true })] }));
      if (calculator) {
        const results = workOut(calculator, startingValues(calculator));
        const amount = (n: number | null, unit?: string) => (n === null ? "" : [n.toLocaleString("en-US", { maximumFractionDigits: 4 }), unit].filter(Boolean).join(" "));
        body.push(
          wordTable(null, [
            ...calculator.inputs.map((input) => [{ text: input.label }, { text: input.options?.find((o) => o.value === input.value)?.label ?? amount(input.value, input.unit) }]),
            ...calculator.results.map((result, i) => {
              const n = results[i] ?? null;
              const text = amount(n === null ? null : Number(n.toFixed(result.digits)), result.format === "percent" ? "%" : result.unit);
              return [result.label, text].map((words) => ({ text: words, children: [new TextRun({ text: words, bold: true })] }));
            }),
          ]),
        );
        body.push(new Paragraph({ spacing: { after: 120 }, children: calculator.note ? [new TextRun(calculator.note)] : [] }));
      } else if (map) {
        map.stops.forEach((stop, i) => body.push(new Paragraph({ spacing: { after: 60 }, indent: { left: 440, hanging: 440 }, children: [new TextRun(`${i + 1}.  ${stop.label}`)] })));
        body.push(new Paragraph({ children: [] }));
      } else for (const line of part.code.split("\n")) body.push(new Paragraph({ children: [run(line, { code: true })] }));
    } else for (const node of tree(part.html).childNodes) block(node);
  }

  if (sources.length) {
    body.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(input.sourcesHeading)] }));
    sources.forEach((source, i) => {
      body.push(
        new Paragraph({
          spacing: { after: 60 },
          indent: { left: 440, hanging: 440 },
          children: [new TextRun(`${i + 1}.  ${source.title ?? source.host}  `), new ExternalHyperlink({ link: source.url, children: [new TextRun({ text: source.url, style: "Hyperlink" })] })],
        }),
      );
    });
  }

  const doc = new Document({
    title,
    styles: DOCUMENT_STYLES,
    numbering: { config: [{ reference: "numbers", levels: Array.from({ length: 6 }, (_, level) => ({ level, format: LevelFormat.DECIMAL, text: `%${level + 1}.`, alignment: AlignmentType.START, style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } } })) }] },
    sections: [{ children: [new Paragraph({ text: title, heading: HeadingLevel.TITLE }), ...body] }],
  });
  return { name: `${title.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim() || "Tavo"}.docx`, bytes: new Uint8Array(await Packer.toBuffer(doc)) };
}
