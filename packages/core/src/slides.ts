/**
 * A slide deck Tavo makes: what's on each slide, and where. The one layout is used twice, by the
 * PowerPoint file (apps/api services/slideDeck.ts) and by its preview in the chat (the web's
 * SlideView), so what's shown is what opens in PowerPoint. Everything is in inches on a 13.33 by 7.5
 * slide, and type is in points.
 */
import type { AnswerChartSpec } from "./answerChart";

export const SLIDE_WIDTH = 13.333;
export const SLIDE_HEIGHT = 7.5;
/** A font every computer with PowerPoint, Keynote or Google Slides has, so the lines break where they were measured. */
export const SLIDE_FONT = "Arial";

export interface SlidePicture {
  /** Where it's stored, in the person's own chat folder. */
  path: string;
  name: string;
  width: number;
  height: number;
  /** Made with AI: the slide says so under it, so it isn't taken for a photo of real work. */
  ai?: boolean;
}

export interface DeckSlide {
  title: string;
  text?: string;
  bullets?: string[];
  stats?: Array<{ value: string; label: string }>;
  /** One of these at most: what the slide shows beside or under its words. */
  table?: { columns: string[]; rows: string[][] };
  chart?: AnswerChartSpec;
  picture?: SlidePicture;
  /** What to say, for whoever presents it. */
  notes?: string;
}

export interface Deck {
  title: string;
  subtitle?: string;
  /** The first slide's last line and every other slide's foot: the business's name, and the day it was made. */
  business: string;
  date: string;
  /** The business's brand color, #rrggbb. */
  color: string;
  /** What money is written with ("$"). */
  currency: string;
  /** What the slides are written in, English if it isn't said. PowerPoint checks their spelling by it. */
  language?: "en" | "es";
  slides: DeckSlide[];
}

/** A line of a slide's words, or a point of its list. */
interface SlideLine {
  text: string;
  bullet?: boolean;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export type SlideBox =
  | (Box & { kind: "words"; size: number; color: string; bold?: boolean; align?: "left" | "center" | "right"; valign: "top" | "middle" | "bottom"; lines: SlideLine[] })
  | (Box & { kind: "table"; size: number; columns: string[]; rows: string[][]; widths: number[]; heights: number[]; color: string; ink: string })
  | (Box & { kind: "chart"; chart: AnswerChartSpec; colors: string[]; currency: string })
  | (Box & { kind: "picture"; picture: SlidePicture });

export interface SlideLayout {
  background: string;
  boxes: SlideBox[];
  notes?: string;
}

/** What a slide can't hold, for whoever is making it to split. */
export class SlideTooFull extends Error {
  override name = "SlideTooFull";
}

const INK = "#1B2733";
const QUIET = "#5B6875";
const EDGE = 0.75;
const WIDE = SLIDE_WIDTH - EDGE * 2;
const BODY_TOP = 1.75;
const BODY_END = 6.6;
const GAP = 0.45;

function light(hex: string): number {
  const channel = (at: number) => {
    const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}
const contrast = (a: string, b: string) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
const isColor = (value: string) => /^#[0-9a-f]{6}$/i.test(value);

/** Lines `text` takes at `size` points in `width` inches. A letter of Arial is about half as wide as it is tall. */
const linesOf = (text: string, size: number, width: number) => Math.max(1, Math.ceil((text.length * size * 0.52) / 72 / width));
const lineHeight = (size: number) => (size * 1.25) / 72;

/** The largest of `sizes` at which the lines fit the box; null when none does. */
function sizeFor(lines: SlideLine[], sizes: number[], width: number, height: number): number | null {
  return sizes.find((size) => lines.reduce((sum, line) => sum + linesOf(line.text, size, width - (line.bullet ? 0.35 : 0)) * lineHeight(size) + size / 120, 0) <= height) ?? null;
}

const TABLE_SIZES = [16, 14, 12, 11, 10];
/** A table's column widths and row heights at the largest type that fits; null when none does. */
function tableFor(table: { columns: string[]; rows: string[][] }, width: number, height: number): { size: number; widths: number[]; heights: number[] } | null {
  const longest = table.columns.map((column, c) => Math.min(40, Math.max(6, column.length, ...table.rows.map((row) => (row[c] ?? "").length))));
  const total = longest.reduce((sum, n) => sum + n, 0);
  const widths = longest.map((n) => (n / total) * width);
  for (const size of TABLE_SIZES) {
    const heights = [table.columns, ...table.rows].map((row) => Math.max(...widths.map((w, c) => linesOf(row[c] ?? "", size, w - 0.2))) * lineHeight(size) + 0.16);
    if (heights.reduce((sum, h) => sum + h, 0) <= height) return { size, widths, heights };
  }
  return null;
}

/** `picture` as large as it goes in the box, whole and in its own shape. */
function placed(picture: SlidePicture, box: Box): Box {
  const scale = Math.min(box.w / picture.width, box.h / picture.height);
  const [w, h] = [picture.width * scale, picture.height * scale];
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

function cover(deck: Deck, color: string): SlideLayout {
  const ink = contrast(color, "#FFFFFF") >= contrast(color, INK) ? "#FFFFFF" : INK;
  const size = sizeFor([{ text: deck.title }], [54, 44, 36, 30], WIDE, 2.4) ?? 28;
  return {
    background: color,
    boxes: [
      { kind: "words", x: EDGE, y: 1.6, w: WIDE, h: 2.5, size, bold: true, color: ink, valign: "bottom", lines: [{ text: deck.title }] },
      ...(deck.subtitle ? [{ kind: "words" as const, x: EDGE, y: 4.25, w: WIDE, h: 1.1, size: sizeFor([{ text: deck.subtitle }], [24, 20, 18], WIDE, 1) ?? 16, color: ink, valign: "top" as const, lines: [{ text: deck.subtitle }] }] : []),
      { kind: "words", x: EDGE, y: 6.45, w: WIDE, h: 0.45, size: 14, color: ink, valign: "middle", lines: [{ text: [deck.business, deck.date].filter(Boolean).join("  ·  ") }] },
    ],
  };
}

function content(deck: Deck, slide: DeckSlide, number: number, color: string): SlideLayout {
  const full = (what: string): never => {
    throw new SlideTooFull(`Slide ${number}, "${slide.title}", has more ${what} than fits. Cut it down, or split it over two slides.`);
  };
  // The brand color where it can be read on white, and plain ink where it can't.
  const strong = contrast(color, "#FFFFFF") >= 4.5 ? color : INK;
  const titleSize = sizeFor([{ text: slide.title }], [32, 28, 24], WIDE, 1.05) ?? 22;
  const boxes: SlideBox[] = [{ kind: "words", x: EDGE, y: 0.5, w: WIDE, h: 1.05, size: titleSize, bold: true, color: INK, valign: "middle", lines: [{ text: slide.title }] }];
  let top = BODY_TOP;

  const lines: SlideLine[] = [...(slide.text ? [{ text: slide.text }] : []), ...(slide.bullets ?? []).map((text) => ({ text, bullet: true }))];
  const visual = slide.picture ?? slide.chart ?? slide.table;

  if (slide.stats?.length) {
    const alone = !lines.length && !visual;
    const each = (WIDE - GAP * (slide.stats.length - 1)) / slide.stats.length;
    const [size, y] = alone ? [54, 2.6] : [36, top];
    const valueSize = Math.min(...slide.stats.map((stat) => sizeFor([{ text: stat.value }], [size, 44, 36, 30, 24, 20].filter((s) => s <= size), each, lineHeight(size) + size / 120) ?? 18));
    slide.stats.forEach((stat, i) => {
      const x = EDGE + i * (each + GAP);
      const high = lineHeight(valueSize) + 0.1;
      boxes.push({ kind: "words", x, y, w: each, h: high, size: valueSize, bold: true, color: strong, valign: "bottom", lines: [{ text: stat.value }] });
      boxes.push({ kind: "words", x, y: y + high + 0.05, w: each, h: alone ? 1 : 0.55, size: alone ? 18 : 14, color: QUIET, valign: "top", lines: [{ text: stat.label }] });
    });
    top += 1.75;
  }

  // A picture or a chart stands beside the words; a table, which needs the width, goes under them.
  const beside = Boolean(lines.length && (slide.picture || slide.chart));
  const wordsWide = beside ? 5.2 : WIDE;
  if (lines.length) {
    const most = slide.table ? Math.min(2, (BODY_END - top) * 0.4) : BODY_END - top;
    const size = sizeFor(lines, visual || slide.stats ? [24, 20, 18, 16, 14] : [28, 24, 20, 18, 16, 14], wordsWide, most) ?? full("words");
    const high = slide.table ? Math.min(most, lines.reduce((sum, line) => sum + linesOf(line.text, size, wordsWide - (line.bullet ? 0.35 : 0)) * lineHeight(size) + size / 120, 0) + 0.1) : most;
    boxes.push({ kind: "words", x: EDGE, y: top, w: wordsWide, h: high, size, color: INK, valign: "top", lines });
    if (slide.table) top += high + 0.2;
  }
  const room = beside ? { x: EDGE + wordsWide + GAP, y: top, w: WIDE - wordsWide - GAP, h: BODY_END - top } : { x: EDGE, y: top, w: WIDE, h: BODY_END - top };
  if (slide.picture) {
    const at = placed(slide.picture, slide.picture.ai ? { ...room, h: room.h - 0.35 } : room);
    boxes.push({ kind: "picture", ...at, picture: slide.picture });
    if (slide.picture.ai) boxes.push({ kind: "words", x: room.x, y: at.y + at.h + 0.05, w: room.w, h: 0.3, size: 12, color: QUIET, align: "center", valign: "top", lines: [{ text: deck.language === "es" ? "Hecha con IA" : "Made with AI" }] });
  } else if (slide.chart) boxes.push({ kind: "chart", ...room, chart: slide.chart, colors: [strong, "#3B7DD8", "#E0922F", "#7A5AC2", "#2F9E8F", "#C4512D"], currency: deck.currency });
  else if (slide.table) {
    const fit = tableFor(slide.table, room.w, room.h) ?? full("rows");
    boxes.push({ kind: "table", ...room, h: fit.heights.reduce((sum, h) => sum + h, 0), ...fit, columns: slide.table.columns, rows: slide.table.rows, color, ink: contrast(color, "#FFFFFF") >= contrast(color, INK) ? "#FFFFFF" : INK });
  }

  const foot = { y: 6.9, h: 0.35, size: 11, color: QUIET, valign: "middle" as const };
  boxes.push({ kind: "words", x: EDGE, w: 9, ...foot, lines: [{ text: deck.business }] });
  boxes.push({ kind: "words", x: SLIDE_WIDTH - EDGE - 1, w: 1, ...foot, align: "right", lines: [{ text: String(number) }] });
  return { background: "#FFFFFF", boxes, ...(slide.notes ? { notes: slide.notes } : {}) };
}

/** Words as a slide shows them: on one line, without the ** an AI writes for bold, or a control character, which a PowerPoint file can't hold. */
export const plain = (text: string) => text.replaceAll("**", "").replace(/[\s\p{Cc}]+/gu, " ").trim();
const plainSlide = (slide: DeckSlide): DeckSlide => ({
  ...slide,
  title: plain(slide.title),
  ...(slide.text ? { text: plain(slide.text) } : {}),
  ...(slide.bullets ? { bullets: slide.bullets.map(plain) } : {}),
  ...(slide.stats ? { stats: slide.stats.map((stat) => ({ value: plain(stat.value), label: plain(stat.label) })) } : {}),
  ...(slide.table ? { table: { columns: slide.table.columns.map(plain), rows: slide.table.rows.map((row) => row.map(plain)) } } : {}),
  ...(slide.notes ? { notes: slide.notes.split("\n").map(plain).join("\n") } : {}),
});

/** Every slide laid out, the first one made of the deck's own title. Throws SlideTooFull for one that can't hold what it's given. */
export function layoutDeck(deck: Deck): SlideLayout[] {
  const color = isColor(deck.color) ? deck.color : "#0F2A35";
  return [cover({ ...deck, title: plain(deck.title), ...(deck.subtitle ? { subtitle: plain(deck.subtitle) } : {}) }, color), ...deck.slides.map((slide, i) => content(deck, plainSlide(slide), i + 2, color))];
}
