/**
 * A PDF whose pages are print-resolution pictures. No PDF library: a JPEG XObject and one page are
 * a small, fixed shape, and writing it here keeps the export exactly the size the board captured.
 */

export interface PdfPicturePage {
  jpeg: Uint8Array;
  /** The picture's pixel size. */
  width: number;
  height: number;
  /** The page's size in PDF points (72 an inch). */
  pageWidth: number;
  pageHeight: number;
}

/** The longest a PDF page may be in its own units: 200 inches at 72 to the inch. A longer one has bigger units (UserUnit), which PDF knows since 1.6. */
const LONGEST_PAGE = 14_400;
const unitOf = (page: PdfPicturePage) => Math.max(1, Math.max(page.pageWidth, page.pageHeight) / LONGEST_PAGE);

/** One or more full-bleed JPEG pages as a PDF file, 1.4 unless a page is longer than that can be. */
export function jpegPicturePdf(pages: PdfPicturePage[]): Uint8Array {
  if (!pages.length) throw new Error("A PDF needs at least one page."); // i18n-ignore: an impossible caller mistake, not a screen error
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let length = 0;
  const add = (part: string | Uint8Array) => {
    const bytes = typeof part === "string" ? enc.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const objects: Array<string | { head: string; body: Uint8Array; tail: string }> = [];
  const kids: string[] = [];
  let next = 3;
  const contentOf: string[] = [];
  for (const [index, page] of pages.entries()) {
    const pageObject = next++;
    const imageObject = next++;
    const contentObject = next++;
    kids.push(`${pageObject} 0 R`);
    const unit = unitOf(page);
    const pageWidth = page.pageWidth / unit;
    const pageHeight = page.pageHeight / unit;
    const scale = Math.min(pageWidth / page.width, pageHeight / page.height);
    const width = page.width * scale;
    const height = page.height * scale;
    const x = (pageWidth - width) / 2;
    const y = (pageHeight - height) / 2;
    objects[pageObject] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${round(pageWidth)} ${round(pageHeight)}]${unit > 1 ? ` /UserUnit ${round(unit)}` : ""} /Resources << /XObject << /Im${index} ${imageObject} 0 R >> >> /Contents ${contentObject} 0 R >>`; // i18n-ignore: PDF object syntax
    objects[imageObject] = {
      head: `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`, // i18n-ignore: PDF object syntax
      body: page.jpeg,
      tail: `\nendstream`,
    };
    const content = `q\n${round(width)} 0 0 ${round(height)} ${round(x)} ${round(y)} cm\n/Im${index} Do\nQ\n`;
    contentOf[contentObject] = content;
    objects[contentObject] = `<< /Length ${enc.encode(content).length} >>\nstream\n${content}endstream`; // i18n-ignore: PDF object syntax
  }
  objects[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objects[2] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages.length} >>`; // i18n-ignore: PDF object syntax

  add(`%PDF-${pages.some((page) => unitOf(page) > 1) ? "1.6" : "1.4"}\n%\xE2\xE3\xCF\xD3\n`);
  const offsets = [0];
  for (let i = 1; i < objects.length; i++) {
    if (!objects[i]) continue;
    offsets[i] = length;
    add(`${i} 0 obj\n`);
    const object = objects[i];
    if (typeof object === "string") add(object);
    else {
      add(object.head);
      add(object.body);
      add(object.tail);
    }
    add(`\nendobj\n`);
  }
  const xref = length;
  add(`xref\n0 ${objects.length}\n0000000000 65535 f \n`);
  for (let i = 1; i < objects.length; i++) add(`${String(offsets[i] ?? 0).padStart(10, "0")} 00000 ${objects[i] ? "n" : "f"} \n`);
  add(`trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let at = 0;
  for (const bytes of chunks) {
    out.set(bytes, at);
    at += bytes.length;
  }
  return out;
}

const round = (n: number) => n.toFixed(3).replace(/\.?0+$/, "");

/** A file download without a library. */
export function downloadBytes(name: string, type: string, bytes: string | Uint8Array | Blob) {
  // Blob parts must promise an ordinary ArrayBuffer; a copy does, however the bytes were made.
  let part: string | Uint8Array<ArrayBuffer> | Blob;
  if (typeof bytes === "string" || bytes instanceof Blob) {
    part = bytes;
  } else {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    part = copy;
  }
  const url = URL.createObjectURL(new Blob([part], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
