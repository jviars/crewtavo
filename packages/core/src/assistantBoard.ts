/**
 * Tavo boards: frame sizes, the typed design memory a picked direction leaves behind, and small
 * checks the API, the model tools and the board screen share. The HTML of a frame stays a project
 * file; these types never make it trusted — it is drawn only in the board's locked frames.
 */

export type BoardFrameKind = "design" | "piece" | "website" | "email" | "post" | "postcard" | "flyer" | "phone" | "other";
export const BOARD_FRAME_KINDS: readonly BoardFrameKind[] = ["design", "piece", "website", "email", "post", "postcard", "flyer", "phone", "other"];

export interface BoardFrame {
  id: string;
  project_id: string;
  company_id: string;
  path: string;
  title: string;
  kind: BoardFrameKind;
  x: number;
  y: number;
  width: number;
  height: number;
  page: string;
  picked: boolean;
  meta: Record<string, unknown>;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export type BoardCommentKind = "comment" | "sticky";
export interface BoardComment {
  id: string;
  project_id: string;
  company_id: string;
  frame_id: string | null;
  file_path: string | null;
  selector: string | null;
  x: number | null;
  y: number | null;
  kind: BoardCommentKind;
  body: string;
  state: "open" | "done";
  sent_to_tavo: boolean;
  author_user_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface BoardProject {
  id: string;
  company_id: string;
  user_id: string;
  chat_id: string | null;
  kind: "scratch" | "board" | "website" | "campaign" | "file";
  personal: boolean;
  title: string;
  notes: string;
  design_memory: unknown;
  /** The board a website was designed on, when the website is a project of its own. */
  design_project_id?: string | null;
  created_at: string;
  updated_at: string;
}

/** One of the sizes a design is made at. */
interface BoardSize {
  width: number;
  height: number;
  label: string;
  /** Its real size, for what gets printed: a print file's page is exactly this. */
  inches?: readonly [width: number, height: number];
  /** A page someone scrolls, which a website can be built from. */
  web?: true;
  /** Artwork that goes onto something else (a shirt, a sticker): its background stays clear when it's saved. */
  clear?: true;
}
const printed = (width: number, height: number, label: string, more: Pick<BoardSize, "clear"> = {}): BoardSize => ({ ...boardFrameForInches(width, height), label, inches: [width, height], ...more });

/** On a board, 100 px is an inch of what gets printed. */
export const BOARD_INCH = 100;
/** Past this many inches a printed piece is drawn smaller than 100 px an inch, or a banner would be a wall beside a business card. */
const LONGEST_AT_FULL_SCALE = 30;
const LONGEST_REDUCED = 2400;
/** The pixels a frame may be on a side. */
const NARROWEST = 40;
export const BOARD_WIDEST = 5000;

/** The frame a printed piece of this many inches is drawn at. */
export function boardFrameForInches(width: number, height: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  // A long thin stripe is drawn larger again, so its short side can be seen: both sides always keep the piece's shape.
  const inch = longest > LONGEST_AT_FULL_SCALE ? Math.max(LONGEST_REDUCED / longest, NARROWEST / Math.min(width, height)) : BOARD_INCH;
  return { width: Math.max(NARROWEST, Math.round(width * inch)), height: Math.max(NARROWEST, Math.round(height * inch)) };
}

const SIZES = {
  business_card: printed(3.5, 2, "Business card"),
  gift_card: printed(3.38, 2.13, "Gift card"),
  card_5x7: printed(5, 7, "5×7 card or invitation"),
  postcard_4x6: printed(6.25, 4.25, "4×6 postcard"),
  postcard_6x9: printed(9.25, 6.25, "6×9 postcard"),
  door_hanger: printed(4.25, 11, "Door hanger"),
  letter_flyer: printed(8.5, 11, "Letter flyer"),
  poster_18x24: printed(18, 24, "Poster"),
  yard_sign: printed(24, 18, "Yard sign"),
  truck_magnet: printed(24, 12, "Truck magnet"),
  banner_6x3: printed(72, 36, "6×3 ft banner"),
  shirt_mockup: { width: 1200, height: 1400, label: "Shirt, as worn" },
  shirt_print: printed(12, 16, "Shirt print", { clear: true }),
  shirt_chest: printed(4, 4, "Left-chest print", { clear: true }),
  sticker: printed(3, 3, "Sticker", { clear: true }),
  logo: { width: 1200, height: 800, label: "Logo", clear: true },
  square_post: { width: 1080, height: 1080, label: "Square post" },
  portrait_post: { width: 1080, height: 1350, label: "Portrait post" },
  story: { width: 1080, height: 1920, label: "Story" },
  cover_photo: { width: 1640, height: 624, label: "Facebook cover" },
  slide: { width: 1920, height: 1080, label: "Slide" },
  email: { width: 640, height: 900, label: "Email" },
  desktop_page: { width: 1440, height: 1000, label: "Desktop page", web: true },
  phone_page: { width: 390, height: 844, label: "Phone page", web: true },
} satisfies Record<string, BoardSize>;
export type BoardSizeKey = keyof typeof SIZES;
/** The sizes there's a name for. Anything else is made at its own inches or pixels. */
export const BOARD_SIZES: Record<BoardSizeKey, BoardSize> = SIZES;

/** What a frame's row says about it beyond its size (assistant_board_frames.meta). Frames from before this was kept have none of it. */
export interface BoardFrameFacts {
  /** The line of the board it stands on, by name: the shirt's designs on one, the card's on the next. */
  row: string | null;
  /** A page of a website: undefined where nothing recorded it. */
  web: boolean | undefined;
  inches: [width: number, height: number] | null;
  clear: boolean;
}
export function boardFrameFacts(frame: Pick<BoardFrame, "meta">): BoardFrameFacts {
  const meta = record(frame.meta);
  const inches = Array.isArray(meta.inches) && meta.inches.length === 2 && meta.inches.every((n) => typeof n === "number" && n > 0) ? (meta.inches as [number, number]) : null;
  return { row: text(meta.row, 80) ?? null, web: typeof meta.web === "boolean" ? meta.web : undefined, inches, clear: meta.clear === true };
}

/** Whether a design is a page for a website, so building one can be offered. Nothing else is: not a shirt, a sign, a card or a post. */
export function boardFrameIsWebPage(frame: Pick<BoardFrame, "kind" | "width" | "height" | "meta">): boolean {
  const facts = boardFrameFacts(frame);
  if (facts.web !== undefined) return facts.web;
  if (facts.inches || !["design", "phone", "website", "other"].includes(frame.kind)) return false;
  // Drawn before a frame recorded what it's for: a computer's usual widths, or a phone's shape. A shirt was 1200 wide too.
  return [1280, 1366, 1440, 1536].includes(frame.width) ? frame.height >= 700 : frame.width >= 320 && frame.width <= 480 && frame.height >= 600 && frame.height < frame.width * 2.5;
}

/** The inches a frame is printed at: its own, or 100 px an inch for the print pieces made before inches were kept. */
export function boardFrameInches(frame: Pick<BoardFrame, "kind" | "width" | "height" | "meta">): [width: number, height: number] | null {
  return boardFrameFacts(frame).inches ?? (frame.kind === "postcard" || frame.kind === "flyer" ? [frame.width / BOARD_INCH, frame.height / BOARD_INCH] : null);
}

/** What a printer asks for: 300 dots an inch, three for each of a board's hundred. */
const PRINT_DPI = 300;
export const PRINT_SCALE = PRINT_DPI / BOARD_INCH;
/** The most a browser is asked to draw at once: about a yard sign at 300 dpi. A banner comes out coarser, as big prints do. */
const MOST_PRINT_PIXELS = 40_000_000;

/** How many times its size on the board a frame is drawn at for print: 300 dpi at its inches, as far as a browser can draw it. */
export function boardPrintScale(frame: Pick<BoardFrame, "width" | "height">, inches: readonly [number, number] | null, most = MOST_PRINT_PIXELS): number {
  const wanted = inches ? (inches[0] * PRINT_DPI) / frame.width : PRINT_SCALE;
  return Math.min(wanted, Math.sqrt(most / (frame.width * frame.height)));
}

export interface DesignColor {
  role: string;
  hex: string;
  name?: string;
}
export interface DesignTypeface {
  family: string;
  weight?: string;
  size?: string;
  line_height?: string;
  letter_spacing?: string;
}
export interface DesignMemory {
  version: 1;
  source?: {
    frame_id?: string;
    path?: string;
    title?: string;
    picked_at?: string;
  };
  colors: DesignColor[];
  typography: {
    heading?: DesignTypeface;
    body?: DesignTypeface;
    scale?: string;
  };
  shape: {
    radius?: string;
    spacing?: string;
    shadow?: string;
    borders?: string;
    layout?: string;
  };
  tone: {
    voice?: string;
    keywords: string[];
    avoid: string[];
  };
  assets: {
    logo?: string;
    photos: string[];
    fonts: string[];
  };
  pages: Array<{ name: string; purpose?: string }>;
  decisions: string[];
}

const text = (value: unknown, max = 240) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);
const list = (value: unknown, maxItems: number, maxChars = 240): string[] => (Array.isArray(value) ? value.map((v) => text(v, maxChars)).filter((v): v is string => Boolean(v)).slice(0, maxItems) : []);
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
/** A color as #rgb or #rrggbb; anything else is dropped rather than carried into generated work. */
export function hexColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hex = value.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(hex)) return `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
  return /^#[0-9a-f]{6}$/.test(hex) ? hex : null;
}

function typeface(value: unknown): DesignTypeface | undefined {
  const v = record(value);
  const family = text(v.family, 120);
  if (!family) return undefined;
  return {
    family,
    ...(text(v.weight, 40) ? { weight: text(v.weight, 40) } : {}),
    ...(text(v.size, 40) ? { size: text(v.size, 40) } : {}),
    ...(text(v.line_height, 40) ? { line_height: text(v.line_height, 40) } : {}),
    ...(text(v.letter_spacing, 40) ? { letter_spacing: text(v.letter_spacing, 40) } : {}),
  };
}

/** Design memory as stored: typed, small, and complete enough for a rebuild without the frame's HTML. */
export function designMemoryFrom(value: unknown): DesignMemory | null {
  const v = record(value);
  if (!Object.keys(v).length) return null;
  const colors = (Array.isArray(v.colors) ? v.colors : [])
    .map((c) => {
      const item = record(c);
      const hex = hexColor(item.hex);
      const role = text(item.role, 60) ?? "accent";
      return hex ? { role, hex, ...(text(item.name, 80) ? { name: text(item.name, 80) } : {}) } : null;
    })
    .filter((c): c is DesignColor => Boolean(c))
    .slice(0, 12);
  const typography = record(v.typography);
  const shape = record(v.shape);
  const tone = record(v.tone);
  const assets = record(v.assets);
  const source = record(v.source);
  return {
    version: 1,
    ...(Object.keys(source).length
      ? {
          source: {
            ...(text(source.frame_id, 80) ? { frame_id: text(source.frame_id, 80) } : {}),
            ...(text(source.path, 300) ? { path: text(source.path, 300) } : {}),
            ...(text(source.title, 160) ? { title: text(source.title, 160) } : {}),
            ...(text(source.picked_at, 80) ? { picked_at: text(source.picked_at, 80) } : {}),
          },
        }
      : {}),
    colors,
    typography: {
      ...(typeface(typography.heading) ? { heading: typeface(typography.heading) } : {}),
      ...(typeface(typography.body) ? { body: typeface(typography.body) } : {}),
      ...(text(typography.scale, 120) ? { scale: text(typography.scale, 120) } : {}),
    },
    shape: {
      ...(text(shape.radius, 100) ? { radius: text(shape.radius, 100) } : {}),
      ...(text(shape.spacing, 140) ? { spacing: text(shape.spacing, 140) } : {}),
      ...(text(shape.shadow, 140) ? { shadow: text(shape.shadow, 140) } : {}),
      ...(text(shape.borders, 140) ? { borders: text(shape.borders, 140) } : {}),
      ...(text(shape.layout, 240) ? { layout: text(shape.layout, 240) } : {}),
    },
    tone: {
      ...(text(tone.voice, 240) ? { voice: text(tone.voice, 240) } : {}),
      keywords: list(tone.keywords, 12, 80),
      avoid: list(tone.avoid, 12, 80),
    },
    assets: {
      ...(text(assets.logo, 300) ? { logo: text(assets.logo, 300) } : {}),
      photos: list(assets.photos, 20, 300),
      fonts: list(assets.fonts, 12, 200),
    },
    pages: (Array.isArray(v.pages) ? v.pages : [])
      .map((p) => {
        const page = record(p);
        const name = text(page.name, 100);
        return name ? { name, ...(text(page.purpose, 240) ? { purpose: text(page.purpose, 240) } : {}) } : null;
      })
      .filter((p): p is DesignMemory["pages"][number] => Boolean(p))
      .slice(0, 20),
    decisions: list(v.decisions, 30, 500),
  };
}

/** Whether a project has a picked design worth building from. */
export function hasDesignMemory(value: unknown): boolean {
  const memory = designMemoryFrom(value);
  return Boolean(memory && (memory.colors.length || memory.typography.heading || memory.typography.body || memory.tone.voice || memory.decisions.length));
}

/** A compact line for the model and for people, never the whole JSON. */
export function designMemoryWords(memory: DesignMemory): string {
  const colors = memory.colors.slice(0, 5).map((c) => `${c.role} ${c.hex}`).join(", ");
  const type = [memory.typography.heading?.family && `headings ${memory.typography.heading.family}`, memory.typography.body?.family && `body ${memory.typography.body.family}`].filter(Boolean).join("; ");
  const tone = memory.tone.keywords.slice(0, 5).join(", ") || memory.tone.voice || "";
  return [colors && `colors: ${colors}`, type, tone && `tone: ${tone}`].filter(Boolean).join("; ");
}

// ---------------------------------------------------------------------------------------------
// What a frame may fetch. A frame is drawn in a locked iframe whose policy blocks the network, but
// its HTML is also exported, published and sent, where no such policy is written, so the HTML
// itself never names an outside address. The server's pass (parse5, as it is stored) and the
// board's pass (DOMPurify, as it is drawn) both clean CSS here, so the two can't drift apart.
// ---------------------------------------------------------------------------------------------

/** A project picture's fixed reference, written in place of any address. */
export const BOARD_PICTURE_REF = /^crewtavo:file\/[0-9a-f-]{36}$/;

/** An address as a browser reads it: no spaces or control characters, backslashes as slashes. */
export function boardAddress(value: string): string {
  return value.replace(/[\u0000-\u0020\u007f]+/g, "").replace(/\\/g, "/").toLowerCase();
}

/** The addresses CSS in a stored frame may name: fragments, project pictures and inline images. */
export function boardCssAddressAllowed(value: string): boolean {
  const address = boardAddress(value);
  return address.startsWith("#") || BOARD_PICTURE_REF.test(address) || address.startsWith("data:image/");
}

/** CSS functions that load whatever address they're given; each is checked against the allowed ones. */
const ADDRESS_FUNCTIONS = new Set(["url", "src"]);
/** CSS functions that can load from a bare string, or that no design needs: never kept. */
const LOADING_FUNCTIONS = new Set(["image", "image-set", "-webkit-image-set", "cross-fade", "-webkit-cross-fade", "element", "-moz-element", "paint", "-webkit-canvas"]);

/** The address in url(…) or src(…) starting at `start` (just past the parenthesis), or null when it isn't one plain address. */
function functionAddress(text: string, start: number): string | null {
  let at = start;
  while (/\s/.test(text[at] ?? "")) at++;
  const quote = text[at];
  if (quote === '"' || quote === "'") {
    const end = text.indexOf(quote, at + 1);
    if (end < 0) return null;
    let after = end + 1;
    while (/\s/.test(text[after] ?? "")) after++;
    return text[after] === ")" ? text.slice(at + 1, end) : null;
  }
  const end = text.indexOf(")", at);
  if (end < 0) return null;
  const value = text.slice(at, end).trim();
  return /["'(\s]/.test(value) ? null : value;
}

/**
 * Whether CSS text could load anything from outside. Backslash escapes are refused outright, so the
 * only way left to write url(, image-set( or @import is in plain letters, which this reads.
 */
function cssLoads(text: string, allowed: (address: string) => boolean): boolean {
  if (text.includes("\\") || /@import/i.test(text)) return true;
  for (const match of text.matchAll(/([A-Za-z0-9_-]*)\s*\(/g)) {
    const name = match[1]!.toLowerCase();
    if (LOADING_FUNCTIONS.has(name)) return true;
    if (!ADDRESS_FUNCTIONS.has(name)) continue;
    const address = functionAddress(text, match.index! + match[0].length);
    if (address === null || !allowed(address)) return true;
  }
  return false;
}

/** CSS split at its top-level semicolons and braces, so one declaration or selector can go without the rest. */
function cssPieces(css: string): Array<[piece: string, delimiter: string]> {
  const pieces: Array<[string, string]> = [];
  let start = 0;
  let depth = 0;
  let quote: string | null = null;
  for (let at = 0; at < css.length; at++) {
    const c = css[at]!;
    if (c === "\\") {
      at++;
      continue;
    }
    if (quote) {
      if (c === quote || c === "\n") quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && (c === ";" || c === "{" || c === "}")) {
      pieces.push([css.slice(start, at), c]);
      start = at + 1;
    }
  }
  pieces.push([css.slice(start), ""]);
  return pieces;
}

/**
 * CSS with nothing in it that loads from outside: comments go, and any declaration (or selector)
 * with a backslash escape, @import, image-set() or a url() to an address that isn't allowed is
 * dropped whole. Whatever is left is read once more, and if anything could still load, none of it
 * is kept: a design loses a style rather than reaching the network.
 */
export function cleanBoardCss(css: string, allowed: (address: string) => boolean = boardCssAddressAllowed): string {
  const text = css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "");
  const kept = cssPieces(text)
    .map(([piece, delimiter]) => (cssLoads(piece, allowed) ? "" : piece) + delimiter)
    .join("");
  return cssLoads(kept, allowed) ? "" : kept;
}

/** Whether an attribute value written like CSS (SVG's fill="url(#shine)", say) could load from outside. */
export function boardCssValueLoads(value: string, allowed: (address: string) => boolean = boardCssAddressAllowed): boolean {
  return cssLoads(value.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ""), allowed);
}
