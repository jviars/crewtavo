/** resvg's WebAssembly, which draws SVG as pixels: for the review card (reviewCard.ts) and for a logo put into a design (pictureDraw.ts). It can be started only once on a thread. */
import { readFile } from "node:fs/promises";
import { initWasm } from "@resvg/resvg-wasm";
import { assetDir } from "./reviewCard";

let ready: Promise<void> | null = null;

export function startResvg(): Promise<void> {
  ready ??= (async () => initWasm(await readFile(assetDir().wasm)))();
  ready.catch(() => {
    ready = null;
  });
  return ready;
}
