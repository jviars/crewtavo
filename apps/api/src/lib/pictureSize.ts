/**
 * What kind of picture some bytes are and how big it says it is, from its own header and never its
 * name or what the server that sent it calls it. A few kilobytes can claim to be a picture of a
 * billion pixels, which would take the browser of everyone who opens it gigabytes to draw.
 */
import { pngSize, isPng } from "../services/logo";
import { jpegScans, MOST_JPEG_SCANS } from "./pictureChecks";
import { jpegSize } from "./linkPreview";

export type PictureType = "png" | "jpeg" | "gif" | "webp";
export interface PictureHeader {
  type: PictureType;
  width: number;
  height: number;
  /** A WebP that says part of it is see-through: it can't be looked at (pictureDraw.ts), so its own word is all there is. */
  clear?: boolean;
}

/** The most a picture in a design measures: more than a phone's photo once it's been shrunk. */
export const MOST_SIDE = 6000;
export const MOST_PIXELS = 24_000_000;

const says = (bytes: Uint8Array, at: number, word: string) => [...word].every((c, i) => bytes[at + i] === c.charCodeAt(0));

function webpSize(b: Uint8Array): [number, number] | null {
  if (b.length < 30) return null;
  if (says(b, 12, "VP8X")) return [1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)), 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16))];
  if (says(b, 12, "VP8L")) return b[20] === 0x2f ? [1 + (b[21]! | ((b[22]! & 0x3f) << 8)), 1 + ((b[22]! >> 6) | (b[23]! << 2) | ((b[24]! & 0x0f) << 10))] : null;
  if (says(b, 12, "VP8 ")) return [(b[26]! | (b[27]! << 8)) & 0x3fff, (b[28]! | (b[29]! << 8)) & 0x3fff];
  return null;
}

/** What kind of picture the bytes start as, or null when it isn't one a design takes. */
export const pictureKind = (bytes: Uint8Array): PictureType | null =>
  isPng(bytes) ? "png"
  : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? "jpeg"
  : says(bytes, 0, "GIF8") && bytes.length > 10 ? "gif"
  : says(bytes, 0, "RIFF") && says(bytes, 8, "WEBP") ? "webp"
  : null;

const SIZES: Record<PictureType, (bytes: Uint8Array) => [number, number] | null | undefined> = {
  png: pngSize,
  jpeg: (bytes) => (jpegScans(bytes) > MOST_JPEG_SCANS ? null : jpegSize(bytes)),
  gif: (bytes) => [bytes[6]! | (bytes[7]! << 8), bytes[8]! | (bytes[9]! << 8)],
  webp: webpSize,
};

/** The picture's kind and size, or null for anything that isn't a picture a design can hold. */
export function pictureHeader(bytes: Uint8Array): PictureHeader | null {
  const type = pictureKind(bytes);
  const size = type && SIZES[type](bytes);
  if (!type || !size) return null;
  const [width, height] = size;
  if (!(width > 0 && height > 0 && width <= MOST_SIDE && height <= MOST_SIDE && width * height <= MOST_PIXELS)) return null;
  return { type, width, height, ...(type === "webp" ? { clear: says(bytes, 12, "VP8X") ? Boolean(bytes[20]! & 0x10) : says(bytes, 12, "VP8L") && Boolean(bytes[24]! & 0x10) } : {}) };
}

const PNG_NOTES = new Set(["eXIf", "tEXt", "iTXt", "zTXt", "tIME"]);

/** A PNG or WebP without the notes some apps leave in one: where a photo was taken, when, and on whose phone. Anything it can't follow stays as it is. */
export function withoutNotes(bytes: Uint8Array, type: PictureType): Uint8Array {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kept: Buffer[] = [];
  let dropped = false;
  let at = type === "png" ? 8 : 12;
  if (type !== "png" && type !== "webp") return bytes;
  kept.push(b.subarray(0, at));
  while (at < b.length) {
    if (at + 8 > b.length) return bytes;
    const name = b.toString("latin1", type === "png" ? at + 4 : at, type === "png" ? at + 8 : at + 4);
    const length = type === "png" ? b.readUInt32BE(at) + 12 : 8 + b.readUInt32LE(at + 4) + (b.readUInt32LE(at + 4) & 1);
    if (at + length > b.length) return bytes;
    const chunk = b.subarray(at, at + length);
    if (type === "png" ? PNG_NOTES.has(name) : name === "EXIF" || name === "XMP ") dropped = true;
    else kept.push(name === "VP8X" ? Buffer.concat([chunk.subarray(0, 8), Buffer.from([chunk[8]! & ~0x0c]), chunk.subarray(9)]) : chunk);
    at += length;
  }
  if (!dropped) return bytes;
  const out = Buffer.concat(kept);
  if (type === "webp") out.writeUInt32LE(out.length - 8, 4);
  return new Uint8Array(out);
}
