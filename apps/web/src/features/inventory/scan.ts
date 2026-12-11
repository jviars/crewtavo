/**
 * Scanning in Inventory with the phone's camera: what a scanned code is (a shelf's or a part's label
 * Crewtavo printed, or the code on a part's box), which part has it, and the reader that reads it.
 *
 * The reader is the browser's own BarcodeDetector where it has one (Chrome on Android and on a Mac),
 * else barcode-detector (MIT License), which reads with zxing-cpp (Apache License 2.0) built to
 * WebAssembly by zxing-wasm (MIT License). Its .wasm comes from this server like the rest of the
 * app, never from a CDN, and loads only on a phone or browser without its own (an iPhone, Firefox).
 */
import type { Part } from "./inventoryData";

export type Scanned = { kind: "place"; id: string } | { kind: "part"; id: string } | { kind: "code"; code: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A shelf label's link: the place's page, so the phone's own camera opens it too. */
export const placeLink = (origin: string, id: string) => `${origin}/inventory/locations/${id}`;
/** A part label's link: Inventory, finding the part. */
export const partLink = (origin: string, id: string) => `${origin}/inventory?part=${id}`;

/**
 * What a scan read: a label's link (from any server, so labels still work after the business moves
 * to another address), or a code as it's printed on the part.
 */
export function readScan(raw: string): Scanned | null {
  const text = raw.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      const place = /\/inventory\/locations\/([^/]+)\/?$/.exec(url.pathname)?.[1];
      if (place && UUID.test(place)) return { kind: "place", id: place.toLowerCase() };
      const part = url.searchParams.get("part");
      if (/\/inventory\/?$/.test(url.pathname) && part && UUID.test(part)) return { kind: "part", id: part.toLowerCase() };
    } catch {
      // Not a link after all: a code.
    }
  }
  return { kind: "code", code: text };
}

/**
 * A code as it's compared: a product code read as a UPC-A (12 digits) by one phone and as the
 * EAN-13 it also is (a 0 in front) by another is the same code, as GTINs are compared padded to 14.
 */
export const codeKey = (code: string) => {
  const c = code.trim();
  return /^(\d{8}|\d{12,14})$/.test(c) ? c.padStart(14, "0") : c;
};

/** The part a scan is: by its label's link, or by its code. */
export function partFor(parts: readonly Part[], scanned: Scanned): Part | null {
  if (scanned.kind === "part") return parts.find((p) => p.id === scanned.id) ?? null;
  if (scanned.kind !== "code") return null;
  const key = codeKey(scanned.code);
  return parts.find((p) => p.barcode != null && codeKey(p.barcode) === key) ?? null;
}

/** What reads codes from the camera or a photo: the BarcodeDetector API. */
export interface CodeReader {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue: string }>>;
}

/** The codes parts and shelves carry: QR codes and the barcodes on boxes and bins. */
export const FORMATS = ["qr_code", "data_matrix", "ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "code_93", "codabar", "itf"] as const;

type NativeDetector = {
  new (options: { formats: string[] }): CodeReader;
  getSupportedFormats(): Promise<string[]>;
};

let loading: Promise<CodeReader> | null = null;

/** The reader, loaded once: the browser's own when it reads these codes, else the fallback. */
export function codeReader(): Promise<CodeReader> {
  loading ??= (async () => {
    const Native = (globalThis as { BarcodeDetector?: NativeDetector }).BarcodeDetector;
    if (Native) {
      try {
        const formats = (await Native.getSupportedFormats()).filter((f) => (FORMATS as readonly string[]).includes(f));
        if (formats.includes("qr_code")) return new Native({ formats });
      } catch {
        // Its own can't say what it reads: the fallback does.
      }
    }
    const [{ BarcodeDetector, prepareZXingModule }, wasm] = await Promise.all([import("barcode-detector/ponyfill"), import("zxing-wasm/reader/zxing_reader.wasm?url")]);
    prepareZXingModule({ overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasm.default : prefix + path) } });
    return new BarcodeDetector({ formats: [...FORMATS] }) as CodeReader;
  })().catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}
