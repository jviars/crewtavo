import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";
import { licensesText, packagesIn } from "../../scripts/licenses.mjs";

const INTRO = `Open-source software in Crewtavo's web app

This lists the open-source software included in Crewtavo's web app, and its licenses. Crewtavo itself
is free software under the GNU Affero General Public License, version 3, with additional terms: see
/license on this server.`;

/**
 * Writes licenses.txt at the root of the built app (the server serves it at /licenses.txt, linked
 * from the license notice in features/legal/License.tsx): every npm package whose code, styles,
 * fonts or other files are in the build, with its license text (scripts/licenses.mjs).
 */
export function licenses(): Plugin {
  let root = process.cwd();
  return {
    name: "crewtavo-licenses",
    apply: "build",
    configResolved(config) {
      root = config.root;
    },
    generateBundle(_options, bundle) {
      // The icons in components/ui/phosphor.ts are copied out of @phosphor-icons/core
      // (scripts/icons.mjs), so none of that package's own files is in the bundle.
      const files = [createRequire(join(root, "package.json")).resolve("@phosphor-icons/core")];
      for (const output of Object.values(bundle)) {
        if (output.type === "chunk") files.push(...output.moduleIds);
        // Files imported with ?url (a wasm, a worker) and fonts a stylesheet points at. Vite names
        // them from its root.
        else files.push(...(output.originalFileNames ?? []).map((name) => resolve(root, name)));
      }
      const packages = packagesIn(files);
      // zxing-wasm's .wasm (Inventory's code reader) is zxing-cpp built to WebAssembly, under the
      // Apache License 2.0, and isn't a package of its own to find.
      const zxing = packages.find((p) => p.name === "zxing-wasm");
      const apache = packages.find((p) => p.license === "Apache-2.0" && p.text?.trim());
      const terms = apache ? `, whose full text is the same as in the section for ${apache.name}@${apache.version} in this file.` : ": https://www.apache.org/licenses/LICENSE-2.0";
      if (zxing) packages.push({ name: "zxing-cpp (in zxing-wasm)", version: zxing.version, license: "Apache-2.0", url: "https://github.com/zxing-cpp/zxing-cpp", author: null, text: `zxing-wasm's zxing_reader.wasm is zxing-cpp built to WebAssembly. zxing-cpp is under the Apache License, Version 2.0${terms}` });
      this.emitFile({ type: "asset", fileName: "licenses.txt", source: licensesText(INTRO, packages) });
    },
  };
}
