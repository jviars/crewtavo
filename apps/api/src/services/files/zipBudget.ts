/**
 * How much an Office file (a zip inside) unpacks to, checked before anything opens it. A file packed
 * tight, a "zip bomb", would otherwise fill the server's memory as it unpacks, and no heap limit
 * stops that: unpacked bytes live outside the heap. Each part is unpacked here once with its output
 * capped, so a part whose header understates its size is caught too, not only one that admits it.
 */
import { inflateRawSync } from "node:zlib";

/** The most an Office file may unpack to, all its parts together. */
export const OFFICE_UNPACKED_MOST = 100 * 1024 * 1024;
/** The most parts an Office file may have. */
const PARTS_MOST = 5_000;

/** The file unpacks to more than Crewtavo reads, or has more parts than it reads. */
export class ZipTooBig extends Error {
  constructor() {
    super("That file is too big once unpacked.");
  }
}

const NOT_A_ZIP = "That file isn't a spreadsheet or document Crewtavo can open.";

/**
 * Unpacks every part of the zip once, within `most` bytes in all, handing each to `visit` (its name
 * and its bytes) when given. Throws ZipTooBig past the limit, and an Error for anything that isn't a
 * plain zip (an Office file never needs zip64, and is only ever stored or deflated).
 */
export function checkZipBudget(bytes: Uint8Array, visit?: (name: string, data: Uint8Array) => void, most = OFFICE_UNPACKED_MOST): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  // The end-of-central-directory record sits in the last 22 bytes, or up to a 64 KB comment before them.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (u32(at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error(NOT_A_ZIP);
  const count = u16(end + 10);
  const directory = u32(end + 16);
  if (count === 0xffff || directory === 0xffffffff) throw new Error(NOT_A_ZIP);
  if (count > PARTS_MOST) throw new ZipTooBig();
  let left = most;
  let at = directory;
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || u32(at) !== 0x02014b50) throw new Error(NOT_A_ZIP);
    const method = u16(at + 10);
    const packed = u32(at + 20);
    const size = u32(at + 24);
    const nameLength = u16(at + 28);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const local = u32(at + 42);
    at += 46 + nameLength + u16(at + 30) + u16(at + 32);
    if (size > left) throw new ZipTooBig();
    if (local + 30 > bytes.length || u32(local) !== 0x04034b50) throw new Error(NOT_A_ZIP);
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    if (start + packed > bytes.length) throw new Error(NOT_A_ZIP);
    const data = bytes.subarray(start, start + packed);
    let out: Uint8Array;
    if (method === 0) out = data;
    else if (method === 8) {
      try {
        out = inflateRawSync(data, { maxOutputLength: Math.max(1, left) });
      } catch (error) {
        if (error instanceof RangeError) throw new ZipTooBig();
        throw new Error(NOT_A_ZIP);
      }
    } else throw new Error(NOT_A_ZIP);
    left -= out.length;
    if (left < 0) throw new ZipTooBig();
    visit?.(name, out);
  }
}
