/** How every Word document Crewtavo's AI makes looks (assistant-tools/files.ts, services/answerDocument.ts). */
import { AlignmentType, BorderStyle, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType, type IStylesOptions, type ParagraphChild } from "docx";

/** Calibri, headings in the green its spreadsheets' headers have, and room between the parts. */
export const DOCUMENT_STYLES: IStylesOptions = {
  default: {
    document: { run: { font: "Calibri", size: 22 }, paragraph: { spacing: { line: 276 } } },
    title: { run: { font: "Calibri", size: 44, bold: true, color: "1D4A34" }, paragraph: { spacing: { after: 200 } } },
    heading2: { run: { font: "Calibri", size: 28, bold: true, color: "1D4A34" }, paragraph: { spacing: { before: 320, after: 100 }, keepNext: true } },
    heading3: { run: { font: "Calibri", size: 24, bold: true, color: "1D4A34" }, paragraph: { spacing: { before: 240, after: 80 }, keepNext: true } },
    hyperlink: { run: { color: "1F5FA8", underline: { type: "single" } } },
  },
};
const CELL_MARGINS = { top: 70, bottom: 70, left: 110, right: 110 };
const TABLE_LINE = { style: BorderStyle.SINGLE, size: 4, color: "D5DBD7" };
const NO_LINE = { style: BorderStyle.NONE, size: 0, color: "auto" };

/** A cell's plain words, which say which way its column sits, and how they're drawn when they aren't plain. */
export interface WordCell {
  text: string;
  children?: ParagraphChild[];
}

/** A column of nothing but numbers, money and percents, which sits to the right. */
const numbersOnly = (rows: WordCell[][], c: number) => rows.some((row) => row[c]?.text.trim()) && rows.every((row) => !row[c]?.text.trim() || /^[^\w\s]?\s*-?[\d.,]+\s*%?$/.test(row[c]!.text.trim()));

export function wordTable(columns: string[] | null, rows: WordCell[][]): Table {
  const width = Math.max(columns?.length ?? 0, ...rows.map((row) => row.length));
  const across = Array.from({ length: width }, (_, i) => i);
  const right = across.map((i) => numbersOnly(rows, i));
  const align = (i: number) => (right[i] ? { alignment: AlignmentType.RIGHT } : {});
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: { top: TABLE_LINE, bottom: TABLE_LINE, left: NO_LINE, right: NO_LINE, insideHorizontal: TABLE_LINE, insideVertical: NO_LINE },
    margins: CELL_MARGINS,
    rows: [
      ...(columns
        ? [
            new TableRow({
              tableHeader: true,
              children: across.map((i) => new TableCell({ shading: { type: ShadingType.CLEAR, color: "auto", fill: "1D4A34" }, children: [new Paragraph({ ...align(i), children: [new TextRun({ text: columns[i] ?? "", bold: true, color: "FFFFFF" })] })] })),
            }),
          ]
        : []),
      ...rows.map((row) => new TableRow({ children: across.map((i) => new TableCell({ children: [new Paragraph({ ...align(i), children: row[i]?.children ?? [new TextRun(row[i]?.text ?? "")] })] })) })),
    ],
  });
}
