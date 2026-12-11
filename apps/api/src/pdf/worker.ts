/**
 * The process an estimate's, invoice's or saved report's PDF is made in (services/documentPdf.ts,
 * pdf/threads.ts), bundled next to the server as pdf-worker.mjs (scripts/build-server.mjs). It makes
 * one PDF, from the one job it's sent, and answers with its bytes or what went wrong; the server then
 * stops it, or stops it sooner when it takes too long.
 */
import { renderDocument, type RenderJob } from "./render";
import { renderReport, type ReportPdfView } from "./report";

process.once("message", async ({ data, message: job }: { data: { fonts: string }; message: RenderJob | { report: ReportPdfView } }) => {
  let reply: { pdf: Uint8Array } | { error: string };
  try {
    reply = { pdf: "report" in job ? renderReport(job.report, data.fonts) : await renderDocument(job, data.fonts) };
  } catch (error) {
    reply = { error: error instanceof Error ? error.message : String(error) };
  }
  process.send!(reply);
});
