/**
 * What a logo or picture going into a design looks like, and an SVG drawn as a see-through PNG. The
 * model that places it can't see it, so it's told what would go wrong otherwise: a white logo with
 * nothing behind it doesn't show on white. An SVG is never kept: it's a document that can hold
 * scripts, links and more shapes than any picture needs, and it often comes from a stranger's
 * website, so this runs on a thread of its own that can be stopped (services/files/pictureThread.ts).
 */
import { Resvg } from "@resvg/resvg-wasm";
import { startResvg } from "./resvg";

/** An SVG's words, or a PNG, JPEG or GIF whose size its header gives (lib/pictureSize.ts). */
export type DrawJob = { svg: string } | { bytes: Uint8Array; type: "png" | "jpeg" | "gif"; width: number; height: number; /** Draw it again at most this long on its longer side. */ smaller?: number };

export interface PictureLook {
  /** Part of it has nothing behind it. */
  see_through: boolean;
  /** Some of it does, but it stands on a tile of its own: only the tile's corners are clear. */
  tile?: true;
  /** How much of what's there would be lost on white, and how much on black, from 0 to 1. */
  light: number;
  dark: number;
  /** Its main colors, most of it first. */
  colors: string[];
  /** An SVG that gives some of its colors in a way that isn't known here, so those came out black. */
  colorless?: true;
}

export interface Drawn {
  look: PictureLook;
  /** An SVG's picture, or a big one made smaller. */
  png?: { bytes: Uint8Array; width: number; height: number };
}

/** An SVG that isn't a picture on its own: words in a font only its page has, a part kept elsewhere, or nothing that shows. */
export class NotAPicture extends Error {
  override name = "NotAPicture";
}

/** An SVG is drawn this long on its longer side: sharp on a page, and 10 inches of print. */
export const SVG_PX = 1600;
export const SVG_MOST_CHARS = 500_000;
/** More than any logo has, and each layer or copy of a shape costs memory and time to draw. */
const SVG_MOST_TAGS = 6000;
const SVG_MOST_LAYERS = 200;
/** The size a picture is looked at in. */
const LOOK_PX = 200;

/** Ways of giving a color that are newer than what draws here, which paints them black. */
const NEWER = String.raw`(?:color|color-mix|oklch|oklab|lch|lab|light-dark)\(`;
const NEWER_COLOR = new RegExp(String.raw`(?<![\w-])(fill|stroke|stop-color|flood-color)\s*:\s*${NEWER}(?:[^()]|\([^()]*\))*\)\s*(?:!important\s*)?;?`, "gi");
const PLAIN = Object.fromEntries(["fill", "stroke", "stop-color", "flood-color"].map((name) => [name, new RegExp(String.raw`(?<![\w-])${name}\s*[:=]\s*["']?\s*(?:#|rgb|hsl|url\(|(?!(?:none|transparent|currentcolor|inherit|color|oklch|oklab|lch|lab|light|var)\b)[a-z]+\b(?!\())`, "i")]));
const UNKNOWN_COLOR = new RegExp(String.raw`(?<![\w-])(?:fill|stroke|stop-color|flood-color)\s*[:=]\s*["']?\s*(?:var\(|${NEWER})`, "i");

/**
 * The SVG with its colors written so they can be drawn: a variable as what the file gives it, else what
 * it says to use otherwise, and a newer color left out where the same shape has a plain one for programs
 * that don't know it.
 */
function plainColors(svg: string): string {
  let out = svg;
  if (/var\(/i.test(out)) {
    const given = new Map([...out.matchAll(/(--[\w-]+)\s*:\s*([^;{}"'<>]{1,200})/g)].map((match) => [match[1]!, match[2]!.trim()]));
    // One may be given as another.
    for (let round = 0; round < 5 && /var\(/i.test(out); round++) {
      out = out.replace(/var\(\s*(--[\w-]+)\s*(?:,((?:[^()]|\([^()]*\))*))?\)/gi, (whole, name: string, otherwise?: string) => given.get(name) ?? otherwise?.trim() ?? whole);
      if (out.length > SVG_MOST_CHARS) throw new NotAPicture("too_big");
    }
  }
  // Only what the same element, or the same style rule, says plainly takes its place.
  return new RegExp(NEWER, "i").test(out) ? out.replace(/<[a-z][^<>]*>|\{[^{}]*\}/gi, (part) => part.replace(NEWER_COLOR, (whole, name: string) => (PLAIN[name.toLowerCase()]!.test(part) ? "" : whole))) : out;
}

/** The SVG ready to draw, or why it can't stand alone. */
function drawable(svg: string): string {
  if (svg.length > SVG_MOST_CHARS) throw new NotAPicture("too_big");
  // A file's own entities can each stand for a great many others.
  if (/<!ENTITY/i.test(svg)) throw new NotAPicture("entities");
  if ((svg.match(/<[a-z]/gi)?.length ?? 0) > SVG_MOST_TAGS) throw new NotAPicture("too_big");
  if ((svg.match(/<use\b|<mask\b|<filter\b|<pattern\b|\bopacity\s*[=:]/gi)?.length ?? 0) > SVG_MOST_LAYERS) throw new NotAPicture("too_big");
  // Drawn without the page's fonts its words would be missing, and a logo without its name is the wrong logo.
  if (/<(?:\w+:)?text\b[^>]*>\s*(?:<[^>]*>\s*)*[^<\s]/i.test(svg) || /<foreignObject\b/i.test(svg)) throw new NotAPicture("words");
  if (/<(?:\w+:)?(?:image|use)\b[^>]*\bhref\s*=\s*["'](?!#|data:)/i.test(svg)) throw new NotAPicture("elsewhere");
  const out = plainColors(svg);
  return /<svg\b[^>]*\sxmlns\s*=/i.test(out) ? out : out.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
}

const hex = (n: number) => Math.min(255, n).toString(16).padStart(2, "0");

/** How bright each amount of a color is to the eye, which isn't in step with its number. */
const BRIGHT = Array.from({ length: 256 }, (_, c) => (c <= 10 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
/** Brighter than this, it stands out from white less than 2 to 1; darker than the other, from black less than 3 to 1. */
const LOST_ON_WHITE = 0.475;
const LOST_ON_BLACK = 0.1;

/** The middle half of all four sides is solid, one pixel in: a tile, whatever its corners are. */
function isTile(rgba: Uint8Array, width: number): boolean {
  const height = rgba.length / 4 / width;
  if (width < 8 || height < 8) return false;
  const solid = (x: number, y: number) => rgba[(y * width + x) * 4 + 3]! >= 128;
  for (let x = Math.ceil(width / 4); x < (width * 3) / 4; x++) if (!solid(x, 1) || !solid(x, height - 2)) return false;
  for (let y = Math.ceil(height / 4); y < (height * 3) / 4; y++) if (!solid(1, y) || !solid(width - 2, y)) return false;
  return true;
}

/** What the pixels show: how much is see-through, how light the rest is, and its main colors. */
export function lookOf(rgba: Uint8Array, width: number): PictureLook | null {
  const total = rgba.length / 4;
  let clear = 0;
  let shown = 0;
  let light = 0;
  let dark = 0;
  const colors = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3]!;
    if (a < 250) clear++;
    if (a < 128) continue;
    // resvg's pixels have their color already multiplied by how solid they are.
    const [r, g, b] = [rgba[i]!, rgba[i + 1]!, rgba[i + 2]!].map((c) => Math.min(255, Math.round((c * 255) / a))) as [number, number, number];
    shown++;
    const bright = 0.2126 * BRIGHT[r]! + 0.7152 * BRIGHT[g]! + 0.0722 * BRIGHT[b]!;
    if (bright > LOST_ON_WHITE) light++;
    else if (bright < LOST_ON_BLACK) dark++;
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const had = colors.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    colors.set(key, { n: had.n + 1, r: had.r + r, g: had.g + g, b: had.b + b });
  }
  if (shown < Math.max(4, total * 0.0005)) return null;
  const see_through = clear / total > 0.01;
  return {
    see_through,
    ...(see_through && isTile(rgba, width) ? { tile: true as const } : {}),
    light: light / shown,
    dark: dark / shown,
    colors: [...colors.values()].filter((c) => c.n / shown > 0.06).sort((a, b) => b.n - a.n).slice(0, 4).map((c) => `#${hex(Math.round(c.r / c.n))}${hex(Math.round(c.g / c.n))}${hex(Math.round(c.b / c.n))}`),
  };
}

const NO_FONTS = { font: { loadSystemFonts: false } } as const;
/** At most `px` on the longer side of something `width` by `height`. */
const longest = (width: number, height: number, px: number) => (width >= height ? ({ mode: "width", value: px } as const) : ({ mode: "height", value: px } as const));

/** Looks at a picture, and draws it when it's an SVG. */
export async function drawPicture(job: DrawJob): Promise<Drawn> {
  await startResvg();
  if ("svg" in job) {
    const svg = drawable(job.svg);
    const read = (fitTo?: ReturnType<typeof longest>) => {
      try {
        return new Resvg(svg, { ...NO_FONTS, ...(fitTo ? { fitTo } : {}) });
      } catch {
        throw new NotAPicture("broken");
      }
    };
    const first = read();
    const { width, height } = first;
    first.free();
    // One many times longer than it's wide would be drawn a pixel high.
    if (!(width > 0) || !(height > 0) || Math.max(width / height, height / width) > 40) throw new NotAPicture("shape");
    const look = read(longest(width, height, LOOK_PX)).render();
    const seen = lookOf(look.pixels, look.width);
    look.free();
    if (!seen) throw new NotAPicture("empty");
    const drawn = read(longest(width, height, SVG_PX)).render();
    const png = { bytes: drawn.asPng(), width: drawn.width, height: drawn.height };
    drawn.free();
    return { look: { ...seen, ...(UNKNOWN_COLOR.test(svg) ? { colorless: true as const } : {}) }, png };
  }
  const { width, height } = job;
  const inside = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><image width="${width}" height="${height}" href="data:image/${job.type};base64,${Buffer.from(job.bytes.buffer, job.bytes.byteOffset, job.bytes.byteLength).toString("base64")}"/></svg>`;
  const draw = (px: number) => new Resvg(inside, { ...NO_FONTS, ...(Math.max(width, height) > px ? { fitTo: longest(width, height, px) } : {}) }).render();
  const image = draw(LOOK_PX);
  const look = lookOf(image.pixels, image.width);
  image.free();
  if (!look) throw new NotAPicture("empty");
  if (!job.smaller) return { look };
  const drawn = draw(job.smaller);
  const png = { bytes: drawn.asPng(), width: drawn.width, height: drawn.height };
  drawn.free();
  return { look, png };
}
