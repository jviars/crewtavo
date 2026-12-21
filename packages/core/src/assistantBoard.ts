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
  created_at: string;
  updated_at: string;
}

/** The sizes directions and pieces are made at. Print pieces are logical px at 100 dpi; export scales them to 300 dpi. */
export const BOARD_SIZES = {
  square_post: { width: 1080, height: 1080, label: "Square post" },
  portrait_post: { width: 1080, height: 1350, label: "Portrait post" },
  story: { width: 1080, height: 1920, label: "Story" },
  letter_flyer: { width: 850, height: 1100, label: "Letter flyer" },
  door_hanger: { width: 425, height: 1100, label: "Door hanger" },
  postcard_4x6: { width: 625, height: 425, label: "4×6 postcard" },
  postcard_6x9: { width: 925, height: 625, label: "6×9 postcard" },
  email: { width: 640, height: 900, label: "Email" },
  desktop_page: { width: 1440, height: 1000, label: "Desktop page" },
  phone_page: { width: 390, height: 844, label: "Phone page" },
  yard_sign: { width: 1800, height: 1200, label: "Yard sign" },
  truck_magnet: { width: 1200, height: 600, label: "Truck magnet" },
  business_card: { width: 350, height: 200, label: "Business card" },
} as const;
export type BoardSizeKey = keyof typeof BOARD_SIZES;

/** Print pieces export at three times their logical size: 300 dpi at their inches. */
export const PRINT_SCALE = 3;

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
