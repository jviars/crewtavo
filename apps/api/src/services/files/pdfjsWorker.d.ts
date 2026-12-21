/** PDF.js's worker has no types of its own: it's only handed back to PDF.js to run on the same thread (pdfReader.ts). */
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs" {
  export const WorkerMessageHandler: unknown;
}
