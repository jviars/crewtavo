/**
 * A saved report from Metrics drawn as a PDF with Typst (report.typ), from what services/savedReports.ts
 * works out: every figure already written as it's shown. Like an estimate's PDF it's made in a process
 * of its own (worker.ts, services/documentPdf.ts reportPdf), and reads nothing but what it's given,
 * the template and the fonts.
 */
import { readFileSync } from "node:fs";
import { NodeCompiler } from "@myriaddreamin/typst-ts-node-compiler";
import { FONTS } from "./render";

/** The template: next to this file in the source, next to the bundle once built (scripts/build-server.mjs). */
const TEMPLATE = new URL("./report.typ", import.meta.url);

export interface ReportPdfView {
  company: string;
  title: string;
  /** Where it's from and its dates: "Metrics → Sales · Nov 30 – Dec 6, 2026". */
  subtitle: string;
  /** Under every page: when it was made. */
  footer: string;
  /** Letter in the US and Canada, A4 elsewhere. */
  paper: "us-letter" | "a4";
  stats: Array<{ label: string; value: string; note: string | null }>;
  tables: Array<{ title: string; count: string | null; empty: string; more: string | null; columns: Array<{ label: string; num: boolean }>; rows: string[][] }>;
}

export function renderReport(view: ReportPdfView, fontDir: string): Uint8Array {
  const compiler = NodeCompiler.create({ workspace: "/crewtavo-report", fontArgs: [{ fontBlobs: FONTS.map((f) => readFileSync(`${fontDir}${f}.ttf`)) }] });
  const doc = compiler.compile({ mainFileContent: readFileSync(TEMPLATE, "utf8"), inputs: { data: JSON.stringify(view) } });
  const result = doc.result;
  if (!result) {
    const problems = compiler.fetchDiagnostics(doc.takeDiagnostics()!) as Array<{ message?: string; range?: string }>;
    throw new Error(`The report's PDF didn't lay out: ${problems.map((p) => `${p.message} (report.typ ${p.range})`).join("; ")}`);
  }
  const pdf = compiler.pdf(result);
  // As with an estimate's: each PDF is made once, so Typst keeps nothing it worked out.
  compiler.evictCache(0);
  return new Uint8Array(pdf.buffer, pdf.byteOffset, pdf.byteLength);
}
