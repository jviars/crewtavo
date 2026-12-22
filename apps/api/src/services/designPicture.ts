/**
 * A logo or picture made ready to go in a design, wherever it came from: checked to be a picture by
 * its own bytes, an SVG drawn as a see-through PNG, a see-through background never lost, what a phone
 * wrote into a photo (where it was taken) left out, and looked at, since the model placing it can't.
 */
import { aiMade } from "../lib/aiMade";
import { NotAPicture, SVG_PX, type PictureLook } from "../lib/pictureDraw";
import { pictureHeader, pictureKind, withoutNotes } from "../lib/pictureSize";
import { sharePhoto } from "../lib/photos";
import { exifOrientation } from "../lib/shareImage";
import { drawSafely } from "./files/pictureThread";

export interface DesignPicture {
  bytes: Uint8Array;
  extension: "png" | "jpg" | "gif" | "webp";
  width: number;
  height: number;
  see_through: boolean;
  /** What it looks like; none for a WebP, which can't be looked at here. */
  look: PictureLook | null;
}

/** Bigger than this in a file or on a side, a picture is made smaller: every design that shows it loads it whole. */
const HEAVY_BYTES = 1_500_000;
const HEAVY_SIDE = 2400;
const PHOTO_PX = 2000;

/** Whether some bytes are an SVG's words, whatever they're called. Each comment ends at its first end, so a page of nothing but comments is read once and not every way it could be split. */
export const saysSvg = (bytes: Uint8Array): boolean => /^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*|<!DOCTYPE\s+svg[^>]*>\s*)*<(?:svg:)?svg[\s>]/i.test(new TextDecoder().decode(bytes.subarray(0, 4000)));

/** The picture ready to store. Throws NotAPicture for what isn't one. */
export async function designPicture(from: Uint8Array | { svg: string }, name = ""): Promise<DesignPicture> {
  if (!(from instanceof Uint8Array) || saysSvg(from)) {
    const { look, png } = await drawSafely({ svg: from instanceof Uint8Array ? new TextDecoder().decode(from) : from.svg });
    return { ...png!, extension: "png", see_through: look.see_through, look };
  }
  const header = pictureHeader(from);
  if (!header) throw new NotAPicture(pictureKind(from) ? "too_big" : "not_one");
  const { type, width, height } = header;
  if (type === "webp") return { bytes: withoutNotes(from, type), extension: "webp", width, height, see_through: header.clear ?? false, look: null };
  if (type === "jpeg") {
    // The mark that a picture was made with AI is in the file itself, so that one stays as it is.
    const made = aiMade(from, name) ? null : sharePhoto(from, { orientation: exifOrientation(from), max: PHOTO_PX, color: [255, 255, 255], ratio: { min: 0.01, max: 100 }, quality: 85, maxPixels: 24_000_000 });
    if (made && "problem" in made) throw new NotAPicture("broken");
    const bytes = made?.body ?? from;
    const size = made ?? { width, height };
    const { look } = await drawSafely({ bytes, type, width: size.width, height: size.height });
    return { bytes, extension: "jpg", width: size.width, height: size.height, see_through: false, look };
  }
  const heavy = type === "png" && (from.byteLength > HEAVY_BYTES || Math.max(width, height) > HEAVY_SIDE);
  const { look, png } = await drawSafely({ bytes: from, type, width, height, ...(heavy ? { smaller: SVG_PX } : {}) });
  if (png) return { ...png, extension: "png", see_through: look.see_through, look };
  return { bytes: withoutNotes(from, type), extension: type, width, height, see_through: look.see_through, look };
}
