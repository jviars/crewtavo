/**
 * The web app's production build, with room for what it now holds: the spreadsheet grid doubles the
 * modules vite keeps while it renders chunks, and the default heap ran out at four gigabytes. Vite is
 * started as a child with the memory for it, resolved wherever npm put it (hoisted or the web app's own).
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "../apps/web");
// Its package doesn't export the bin path, so the package itself is resolved and the bin found inside it.
const require_ = createRequire(join(web, "package.json"));
const vite = join(dirname(require_.resolve("vite/package.json")), "bin/vite.js");
const ran = spawnSync(process.execPath, ["--max-old-space-size=8192", vite, "build"], { cwd: web, stdio: "inherit" });
process.exit(ran.status ?? 1);
