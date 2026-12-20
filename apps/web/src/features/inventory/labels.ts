/**
 * Part and shelf labels as a PDF, made on the phone or computer that prints them: sheets of
 * address-label stickers, each with a QR code and the part's or place's name. The QR code is a
 * link (scan.ts), so Crewtavo's scanner finds the part or opens the place, and so does the phone's
 * own camera. Letter sheets are laid out as Avery 5160 (30 a sheet, 1 × 2⅝ in) and A4 as Avery
 * L7160 (21 a sheet, 38.1 × 63.5 mm), and the same sizes from other brands.
 *
 * The PDF is written here by hand: squares for the codes and Helvetica for the words, a font every
 * PDF reader has, so no font file or PDF library comes with it. Words are in Windows Latin 1, as
 * Helvetica draws them: a letter outside it prints as "?".
 */
import { encode } from "uqr";

export interface Label {
  /** What the QR code says: a link (scan.ts). */
  qr: string;
  title: string;
  /** Smaller lines under the title: the part's code and unit, or the truck's crew. */
  lines: string[];
}

export type Paper = "letter" | "a4";

interface Sheet {
  width: number;
  height: number;
  cols: number;
  rows: number;
  /** The first label's top-left corner, from the sheet's top-left. */
  left: number;
  top: number;
  labelWidth: number;
  labelHeight: number;
  /** From one label's corner to the next one's. */
  across: number;
  down: number;
}

const MM = 72 / 25.4;
const SHEETS: Record<Paper, Sheet> = {
  // Avery 5160: 2⅝ × 1 in, 3 across and 10 down, ⅛ in between columns.
  letter: { width: 612, height: 792, cols: 3, rows: 10, left: 13.5, top: 36, labelWidth: 189, labelHeight: 72, across: 198, down: 72 },
  // Avery L7160: 63.5 × 38.1 mm, 3 across and 7 down.
  a4: { width: 595.28, height: 841.89, cols: 3, rows: 7, left: 7.25 * MM, top: 15.15 * MM, labelWidth: 63.5 * MM, labelHeight: 38.1 * MM, across: 66.04 * MM, down: 38.1 * MM },
};

/** Labels on one sheet. */
export const perSheet = (paper: Paper) => SHEETS[paper].cols * SHEETS[paper].rows;

/** Where Letter paper is what's sold; A4 everywhere else. */
const LETTER = new Set(["US", "CA", "MX", "PH", "CL", "CO", "VE", "GT", "CR", "PA", "DO", "SV", "NI", "HN", "PR"]);
export const paperFor = (country: string | null | undefined): Paper => (LETTER.has((country ?? "US").toUpperCase()) ? "letter" : "a4");

// Helvetica's widths (its AFM), in thousandths of the size, for the characters from space to ~.
const REGULAR = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];

/** Windows Latin 1's characters past Latin 1 itself, and stand-ins for a few that look alike. */
const WIN_ANSI: Record<string, number> = { "€": 0x80, "‚": 0x82, "„": 0x84, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "™": 0x99, "″": 0x22, "′": 0x27 };

/** A character as Helvetica's byte for it, or "?" for one it doesn't draw. */
function byte(ch: string): number {
  const code = ch.codePointAt(0) ?? 63;
  if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) return code;
  return WIN_ANSI[ch] ?? 63;
}

/** How wide `text` is in points: an accented letter as wide as its letter, other symbols as a digit. */
function widthOf(text: string, size: number, bold: boolean) {
  const table = bold ? BOLD : REGULAR;
  let units = 0;
  for (const ch of text) {
    const plain = ch.normalize("NFD")[0] ?? ch;
    const code = plain.charCodeAt(0);
    units += code >= 32 && code <= 126 ? table[code - 32]! : 556;
  }
  return (units * size) / 1000;
}

/** `text` cut to `max` points wide, with "…" where it's cut. */
function fit(text: string, max: number, size: number, bold: boolean) {
  if (widthOf(text, size, bold) <= max) return text;
  let cut = text;
  while (cut && widthOf(`${cut}…`, size, bold) > max) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/** Words into at most `lines` lines `max` points wide, the last one cut short if it has to be. */
function wrap(text: string, max: number, size: number, bold: boolean, lines: number) {
  const out: string[] = [];
  let rest = text.trim().split(/\s+/).filter(Boolean);
  while (rest.length && out.length < lines - 1) {
    let n = 1;
    while (n < rest.length && widthOf(rest.slice(0, n + 1).join(" "), size, bold) <= max) n++;
    // One word too long for a line on its own goes to the last line, cut there.
    if (widthOf(rest[0]!, size, bold) > max) break;
    out.push(rest.slice(0, n).join(" "));
    rest = rest.slice(n);
  }
  if (rest.length) out.push(fit(rest.join(" "), max, size, bold));
  return out;
}

/** Text in a PDF string: Helvetica's bytes, with ( ) and \ escaped. */
const pdfString = (text: string) => `(${Array.from(text.normalize("NFC"), (ch) => {
  const b = byte(ch);
  return b === 0x28 || b === 0x29 || b === 0x5c ? `\\${String.fromCharCode(b)}` : String.fromCharCode(b);
}).join("")})`;

const n = (value: number) => (Math.round(value * 100) / 100).toString();

/** One label's drawing, with its bottom-left corner at x, y. */
function drawLabel(label: Label, x: number, y: number, sheet: Sheet) {
  const pad = 6;
  const side = Math.min(sheet.labelHeight - 2 * pad, sheet.labelWidth * 0.42);
  const qr = encode(label.qr, { ecc: "M", border: 0 });
  const module = side / qr.size;
  const qx = x + pad;
  const qy = y + (sheet.labelHeight - side) / 2;
  let out = "0 g\n";
  // Each row's dark squares, a run of them as one rectangle.
  qr.data.forEach((row, r) => {
    let start = -1;
    for (let c = 0; c <= row.length; c++) {
      if (row[c] && start < 0) start = c;
      else if (!row[c] && start >= 0) {
        out += `${n(qx + start * module)} ${n(qy + side - (r + 1) * module)} ${n((c - start) * module)} ${n(module)} re\n`;
        start = -1;
      }
    }
  });
  out += "f\n";
  const tx = qx + side + 8;
  const room = x + sheet.labelWidth - pad - tx;
  let ty = y + sheet.labelHeight - pad - 9;
  const text = (font: "F1" | "F2", size: number, words: string) => {
    // i18n-ignore: PDF drawing operators, not words anyone reads
    out += `BT /${font} ${size} Tf ${n(tx)} ${n(ty)} Td ${pdfString(words)} Tj ET\n`;
  };
  for (const line of wrap(label.title, room, 9.5, true, 2)) {
    text("F2", 9.5, line);
    ty -= 11.5;
  }
  ty -= 1.5;
  for (const line of label.lines.slice(0, sheet.labelHeight > 90 ? 4 : 2)) {
    if (ty < y + pad) break;
    text("F1", 7.5, fit(line, room, 7.5, false));
    ty -= 9.5;
  }
  return out;
}

/**
 * The labels as a PDF, filling each sheet left to right and top to bottom. `skip`: labels already
 * used on the first sheet, left blank.
 */
export function labelsPdf(labels: readonly Label[], paper: Paper, skip = 0): Uint8Array<ArrayBuffer> {
  const sheet = SHEETS[paper];
  const each = sheet.cols * sheet.rows;
  const spots: Array<Label | null> = [...Array<null>(Math.max(0, Math.min(Math.floor(skip), each - 1))).fill(null), ...labels];
  const pages: string[] = [];
  for (let i = 0; i < Math.max(spots.length, 1); i += each) {
    pages.push(
      spots
        .slice(i, i + each)
        .map((label, k) => {
          if (!label) return "";
          const col = k % sheet.cols;
          const row = Math.floor(k / sheet.cols);
          return drawLabel(label, sheet.left + col * sheet.across, sheet.height - sheet.top - row * sheet.down - sheet.labelHeight, sheet);
        })
        .join(""),
    );
  }
  // i18n-ignore: PDF object syntax, not words anyone reads
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    // i18n-ignore: PDF object syntax, not words anyone reads
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${6 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    "<< /Producer (Crewtavo) >>",
  ];
  pages.forEach((content, i) => {
    // i18n-ignore: PDF object syntax, not words anyone reads
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(sheet.width)} ${n(sheet.height)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${7 + i * 2} 0 R >>`);
    // i18n-ignore: PDF object syntax, not words anyone reads
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}endstream`);
  });
  // Every character is one byte (Windows Latin 1), so a string's length is its size in bytes.
  let pdf = "%PDF-1.4\n%âãÏÓ\n";
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(pdf, (ch) => ch.charCodeAt(0));
}
