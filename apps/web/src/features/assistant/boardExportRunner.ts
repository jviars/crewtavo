/** Browser-side board export. snapdom loads only when someone exports; the frame is rendered off-screen in the same locked iframe shape the board draws. */
import { BOARD_INCH, boardFrameFacts, boardFrameInches, boardPrintScale, type BoardFrame } from "@crewtavo/core/assistantBoard";
import { designFontsIn } from "@crewtavo/core/designFonts";
import { downloadBytes, jpegPicturePdf, type PdfPicturePage } from "./boardExport";
import { designFontAt, frameDocument } from "./boardData";
import { t } from "@/lib/i18n";

interface RenderedFrame {
  document: Document;
  close: () => void;
}

/** How long one picture may take to load and decode before the export goes on without it. */
const PICTURE_WAIT = 8000;

/** Waits for `promise`, or `ms`, whichever comes first. */
const within = (promise: Promise<unknown>, ms: number) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms))]);

/**
 * Gives a frame's pictures their chance to load before it's captured, never longer than `wait`
 * each. Drawn off-screen, a lazy picture would wait for a scroll that never comes, so each is
 * loaded at once; one that never loads leaves snapdom's own placeholder rather than an export that
 * never finishes.
 */
export async function settlePictures(images: Iterable<HTMLImageElement>, wait = PICTURE_WAIT): Promise<void> {
  await within(
    Promise.allSettled(
      [...images].map(async (image) => {
        image.loading = "eager";
        if (!image.complete) {
          await within(
            new Promise((resolve) => {
              image.addEventListener("load", resolve, { once: true });
              image.addEventListener("error", resolve, { once: true });
            }),
            wait,
          );
        }
        await within(
          image.decode().catch(() => undefined),
          wait,
        );
      }),
    ),
    wait * 2,
  );
}

async function renderOffscreen(html: string, width: number, height: number, kind?: string): Promise<RenderedFrame> {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-same-origin");
  iframe.width = String(width);
  iframe.height = String(height);
  iframe.style.cssText = `position:fixed;left:-20000px;top:0;width:${width}px;height:${height}px;border:0;opacity:0;pointer-events:none;`;
  iframe.srcdoc = frameDocument(html, kind);
  document.body.appendChild(iframe);
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(t("The frame took too long to draw."))), 10_000);
      iframe.onload = () => {
        clearTimeout(timer);
        resolve();
      };
      iframe.onerror = () => {
        clearTimeout(timer);
        reject(new Error(t("The frame couldn't draw.")));
      };
    });
  } catch (error) {
    iframe.remove();
    throw error;
  }
  const doc = iframe.contentDocument;
  if (!doc) {
    iframe.remove();
    throw new Error(t("The frame couldn't draw."));
  }
  // The artboard is exactly its frame: browser defaults never become a white margin in the export.
  doc.documentElement.style.margin = "0";
  doc.documentElement.style.width = `${width}px`;
  doc.documentElement.style.height = `${height}px`;
  doc.documentElement.style.overflow = "hidden";
  doc.body.style.margin = "0";
  doc.body.style.width = `${width}px`;
  doc.body.style.height = `${height}px`;
  doc.body.style.overflow = "hidden";
  await Promise.race([doc.fonts?.ready ?? Promise.resolve(), new Promise((r) => setTimeout(r, 4000))]);
  await settlePictures(doc.images);
  return { document: doc, close: () => iframe.remove() };
}

/** A frame drawn as a picture, `scale` times its size: with `clear` nothing behind it, and an email (`kind`) in the typefaces a mail app has, as the board shows it. */
export async function captureCanvas(html: string, width: number, height: number, scale: number, { clear = false, kind }: { clear?: boolean; kind?: string } = {}): Promise<HTMLCanvasElement> {
  const rendered = await renderOffscreen(html, width, height, kind);
  try {
    const { snapdom } = await import("@zumer/snapdom");
    const result = await snapdom(rendered.document.body, {
      embedFonts: true,
      dpr: 1,
      width: Math.round(width * scale),
      height: Math.round(height * scale),
      ...(clear ? {} : { backgroundColor: "#ffffff" }),
      cache: "disabled",
      compress: scale === 1,
    });
    return await result.toCanvas();
  } finally {
    rendered.close();
  }
}

export function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(t("The picture couldn't be written.")))), type, quality));
}

const slug = (words: string) => words.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "board";

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Signed picture addresses in exported HTML replaced with the pictures themselves, so the file still opens after the addresses run out. */
export async function inlineExportPictures(html: string, addresses: string[]): Promise<string> {
  let out = html;
  for (const address of [...new Set(addresses)].filter((row) => /^https?:\/\//.test(row))) {
    try {
      const response = await fetch(address);
      if (!response.ok) continue;
      const data = await dataUrl(await response.blob());
      out = out.split(address).join(data).split(address.replaceAll("&", "&amp;")).join(data);
    } catch {
      // Offline or a storage service without CORS: the signed address stays, which still opens while fresh.
    }
  }
  return out;
}

/** One design to export: its frame, and its HTML with its pictures in place. */
export interface ExportFrame {
  frame: BoardFrame;
  html: string;
}

/** How many times its size on the board a frame's PNG is: print size for something printed, larger for a logo, which goes anywhere, and as it is for a post or a page. */
export const pngScale = (frame: BoardFrame) => {
  const inches = boardFrameInches(frame);
  return inches || boardFrameFacts(frame).clear ? boardPrintScale(frame, inches) : 1;
};

/** A PNG, with nothing behind the art when `clear`: what a shirt printer or a sticker shop asks for. */
export async function exportFramePng({ frame, html }: ExportFrame, clear: boolean) {
  const canvas = await captureCanvas(html, frame.width, frame.height, pngScale(frame), { clear, kind: frame.kind });
  downloadBytes(`${slug(frame.title)}.png`, "image/png", await canvasBlob(canvas, "image/png"));
}

/**
 * A print PDF at 300 dpi, as far as a browser can draw it: each page is the design's real size in
 * inches, or a hundred board pixels to the inch for one that has none.
 */
export async function exportFramesPdf(title: string, frames: ExportFrame[]) {
  const pages: PdfPicturePage[] = [];
  for (const { frame, html } of frames) {
    const inches = boardFrameInches(frame) ?? [frame.width / BOARD_INCH, frame.height / BOARD_INCH];
    const canvas = await captureCanvas(html, frame.width, frame.height, boardPrintScale(frame, inches), { kind: frame.kind });
    const blob = await canvasBlob(canvas, "image/jpeg", 0.9);
    pages.push({
      jpeg: new Uint8Array(await blob.arrayBuffer()),
      width: canvas.width,
      height: canvas.height,
      pageWidth: inches[0] * 72,
      pageHeight: inches[1] * 72,
    });
    canvas.width = canvas.height = 0;
  }
  downloadBytes(`${slug(title)}.pdf`, "application/pdf", jpegPicturePdf(pages));
}

/** The frame as a standalone HTML file, with its typefaces and the project pictures it can fetch embedded in it. */
export async function exportFrameHtml({ frame, html }: ExportFrame, addresses: string[] = []) {
  const typefaces = (frame.kind === "email" ? [] : designFontsIn(html)).flatMap((font) => font.files.map(({ file }) => designFontAt(file)));
  downloadBytes(`${slug(frame.title)}.html`, "text/html", await inlineExportPictures(frameDocument(await inlineExportPictures(html, addresses), frame.kind), typefaces));
}
