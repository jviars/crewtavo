/** The typefaces kept with Crewtavo (core designFonts), read for a website that's being published. */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DESIGN_FONT_PATH } from "@crewtavo/core/designFonts";

const here = dirname(fileURLToPath(import.meta.url));

/** The built app beside the server, or the app's own folder when it runs from its source; failing both, from this Crewtavo's address. Null when it can't be had. */
export async function designFontBytes(file: string, appUrl: string): Promise<Uint8Array | null> {
  for (const folder of [process.env.CREWTAVO_STATIC_DIR, join(here, "public"), join(here, "../../../web/public")]) {
    if (!folder) continue;
    const bytes = await readFile(join(folder, DESIGN_FONT_PATH, file)).catch(() => null);
    if (bytes) return new Uint8Array(bytes);
  }
  try {
    const answer = await fetch(new URL(`${DESIGN_FONT_PATH}${file}`, appUrl), { signal: AbortSignal.timeout(5000) });
    return answer.ok && answer.headers.get("content-type")?.includes("font") ? new Uint8Array(await answer.arrayBuffer()) : null;
  } catch {
    return null;
  }
}
