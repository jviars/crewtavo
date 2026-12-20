/**
 * The web app's Spanish, a part at a time, so someone using Spanish downloads the lines of the
 * screens they open rather than the whole catalog at once (apps/web/src/lib/spanish.ts).
 *
 * A line is found where the code says it (t(), msg(), <T text>, as scripts/i18n.mjs reads them):
 *
 *   first   every line the app's first file can show (main.tsx and all it imports: the frame,
 *           signing in, the shared helpers), and the lines shared by SHARED_BY areas or more.
 *           Loaded before the first screen, with the pattern tables errors, notices, the database's
 *           messages, activity and document lines are read by (packages/core/src/i18n/es/web.ts).
 *   areas   a part for each area (the folder of a screen's code under features/: Settings, Roofing,
 *           the client's pages…) with the rest of the lines its screens show: those loaded with
 *           spanishLoad("key", () => import("…")), and everything they import, dialogs loaded later
 *           too, up to the next screen. A screen downloads its area's part as it downloads.
 *
 * The production build makes these into files (vite.config.ts, named "es-…"); the development
 * server and the tests load the whole catalog at once. The API isn't involved: it installs it all.
 *
 *   node scripts/spanishParts.mjs   how much someone downloads, first and by area, compressed
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import ts from "typescript";
import { CATALOG_DIR, keysIn, parse, readCatalog, ROOT } from "./i18n.mjs";

const WEB = "apps/web/src";
/** The app's first file: what it reaches without a screen of its own is core. */
const MAIN = `${WEB}/main.tsx`;
/** Read by shape rather than by key, wherever an error, a notice or a line shows: always loaded first (es/web.ts). */
export const PATTERN_FILES = ["activity", "apiPatterns", "database", "errors", "lines", "notices"];
/** The most the first Spanish download may be, compressed: its lines and the pattern tables (apps/web/test/spanishParts.test.ts). */
export const FIRST_BUDGET = 200 * 1024;
/** A line this many areas show is downloaded first, rather than again in each of their parts. */
export const SHARED_BY = 6;
const CODE = /\.(tsx?|mjs|js)$/;

const coreExports = JSON.parse(fs.readFileSync(path.join(ROOT, "packages/core/package.json"), "utf8")).exports;
const isFile = (file) => fs.existsSync(path.join(ROOT, file)) && fs.statSync(path.join(ROOT, file)).isFile();

/** The file an import names, from the repository's root, or null outside it (npm packages, styles, virtual modules). */
function resolve(from, spec) {
  let base;
  if (spec.startsWith("@/")) base = path.posix.join(WEB, spec.slice(2));
  else if (spec === "@crewtavo/core" || spec.startsWith("@crewtavo/core/")) {
    const target = coreExports[`.${spec.slice("@crewtavo/core".length)}`];
    if (!target) return null;
    base = path.posix.join("packages/core", target);
  } else if (spec.startsWith(".")) base = path.posix.join(path.posix.dirname(from), spec);
  else return null;
  for (const file of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) if (CODE.test(file) && isFile(file)) return file;
  return null;
}

const spanishLoadCall = (node, sf) => ts.isCallExpression(node) && node.expression.getText(sf) === "spanishLoad" && node.arguments.length === 2;

/**
 * What a file imports, type-only imports left out, and the screens it loads (spanishLoad). A
 * screen's own import isn't followed: that screen loads its lines itself.
 */
function importsOf(file, cache) {
  if (cache.has(file)) return cache.get(file);
  const sf = parse(file);
  const found = { files: new Set(), screens: new Map() };
  const screenImports = new Set();
  const add = (spec) => {
    const target = resolve(file, spec);
    if (target) found.files.add(target);
  };
  const visit = (node) => {
    if (spanishLoadCall(node, sf)) {
      const [key, load] = node.arguments;
      const call = load && ts.isArrowFunction(load) ? load.body : null;
      const where = `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
      if (!ts.isStringLiteral(key) || !call || !ts.isCallExpression(call) || call.expression.kind !== ts.SyntaxKind.ImportKeyword || !call.arguments[0] || !ts.isStringLiteral(call.arguments[0])) {
        throw new Error(`${where}: write spanishLoad("key", () => import("…")), both as plain text`);
      }
      const target = resolve(file, call.arguments[0].text);
      if (!target) throw new Error(`${where}: can't find ${call.arguments[0].text}`);
      found.screens.set(key.text, target);
      screenImports.add(call);
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : null;
      const typesOnly = clause && (clause.isTypeOnly || (!clause.name && named && named.length > 0 && named.every((e) => e.isTypeOnly)));
      if (!typesOnly) add(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!node.isTypeOnly) add(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && !screenImports.has(node)) {
      add(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  cache.set(file, found);
  return found;
}

/** A screen's area: the folder of its code under features/, else its file's name. */
export const areaOf = (file) => file.match(/^apps\/web\/src\/features\/([^/]+)\//)?.[1] ?? path.posix.basename(file).replace(/\.\w+$/, "");

/**
 * Which lines the web app shows where: { first: keys downloaded before the first screen, areas:
 * Map(area → its keys beyond first), areaOfScreen, core: keys the app's first file shows, screens:
 * Map(screen → Map(file → keys beyond core)), screenFiles, lines: the catalog, reached: every file
 * followed, keysOf(file) }. Screens are found by following spanishLoad from main.tsx.
 */
export function analyse() {
  const { lines } = readCatalog();
  const imports = new Map();
  const keys = new Map();
  const keysOf = (file) => {
    if (file.startsWith("packages/core/src/i18n/")) return [];
    if (!keys.has(file)) keys.set(file, [...new Set(keysIn(file).keys.map((k) => k.key))].filter((key) => lines.has(key)));
    return keys.get(file);
  };
  const screenFiles = new Map();
  const reached = new Set();
  /** Every file reached from `start`, statically or by a later import(), short of `known` and of other screens. */
  const reach = (start, known = new Set()) => {
    const seen = new Set();
    const queue = [start];
    while (queue.length) {
      const file = queue.pop();
      if (seen.has(file) || known.has(file)) continue;
      seen.add(file);
      reached.add(file);
      const { files, screens } = importsOf(file, imports);
      for (const [screen, target] of screens) {
        if (screenFiles.has(screen) && screenFiles.get(screen) !== target) throw new Error(`spanishLoad("${screen}") names both ${screenFiles.get(screen)} and ${target}`);
        screenFiles.set(screen, target);
      }
      queue.push(...files);
    }
    return seen;
  };
  const start = reach(MAIN);
  const core = new Set([...start].flatMap(keysOf));
  const screens = new Map();
  // A screen can lead to another (one opened from inside it): each is followed once.
  for (let more = true; more; ) {
    more = false;
    for (const [screen, file] of [...screenFiles]) {
      if (screens.has(screen)) continue;
      more = true;
      const own = new Map();
      for (const found of [...reach(file, start)].sort()) {
        const beyond = keysOf(found).filter((key) => !core.has(key));
        if (beyond.length) own.set(found, beyond);
      }
      screens.set(screen, own);
    }
  }
  const areaOfScreen = new Map([...screenFiles].map(([screen, file]) => [screen, areaOf(file)]));
  const areaKeys = new Map();
  for (const [screen, files] of screens) {
    const area = areaOfScreen.get(screen);
    if (!areaKeys.has(area)) areaKeys.set(area, new Set());
    for (const list of files.values()) for (const key of list) areaKeys.get(area).add(key);
  }
  const shownBy = new Map();
  for (const list of areaKeys.values()) for (const key of list) shownBy.set(key, (shownBy.get(key) ?? 0) + 1);
  const first = new Set([...core, ...[...shownBy].filter(([, n]) => n >= SHARED_BY).map(([key]) => key)]);
  const areas = new Map([...areaKeys].sort(([a], [b]) => a.localeCompare(b)).map(([area, list]) => [area, [...list].filter((key) => !first.has(key)).sort()]));
  return { first, areas, areaOfScreen, core, screens: new Map([...screens].sort(([a], [b]) => a.localeCompare(b))), screenFiles, lines, reached, keysOf };
}

/** The catalog's lines for these keys, as an object to put in a file. */
export const linesFor = (lines, keys) => Object.fromEntries([...keys].sort().map((key) => [key, lines.get(key).value]));

/** The compressed size of the first Spanish download, as near as source can say (the built file is smaller): its lines, and the pattern tables. */
export function firstSize({ first, lines }) {
  const gz = (text) => zlib.gzipSync(text, { level: 9 }).length;
  const patterns = PATTERN_FILES.reduce((n, name) => n + gz(fs.readFileSync(path.join(ROOT, CATALOG_DIR, `${name}.ts`))), 0);
  return { lines: gz(JSON.stringify(linesFor(lines, first))), patterns };
}

const VIRTUAL = "virtual:spanish-";
/** A built file of nothing but Spanish lines: named "es-…", so it's told from the code's at a glance. */
export const isSpanishChunk = (moduleIds) => moduleIds.length > 0 && moduleIds.every((id) => id.startsWith(`\0${VIRTUAL}`));

/**
 * The build's Spanish files (vite.config.ts): virtual:spanish-parts says what there is to load and
 * for which screen, virtual:spanish-first is the first download's lines and virtual:spanish-area:<name>
 * an area's. Served and tested, the whole catalog is the first download.
 */
export function spanishParts() {
  let split = false;
  let found;
  const ensure = () => (found ??= analyse());
  return {
    name: "crewtavo:spanish-parts",
    configResolved(config) {
      split = config.command === "build";
    },
    resolveId(id) {
      return id.startsWith(VIRTUAL) ? `\0${id}` : null;
    },
    load(id) {
      if (!id.startsWith(`\0${VIRTUAL}`)) return null;
      const name = id.slice(1 + VIRTUAL.length);
      if (name === "parts") {
        if (!split) return `export const first = () => import("@crewtavo/core/i18n/es").then(({ parts }) => ({ default: Object.assign({}, ...Object.values(parts)) }));\nexport const screens = {};\n`;
        const screens = [...ensure().areaOfScreen].sort(([a], [b]) => a.localeCompare(b)).map(([screen, area]) => `  ${JSON.stringify(screen)}: () => import(${JSON.stringify(`${VIRTUAL}area:${area}`)}),`);
        return `export const first = () => import("${VIRTUAL}first");\nexport const screens = {\n${screens.join("\n")}\n};\n`;
      }
      const { first, areas, lines } = ensure();
      if (name === "first") return `export default ${JSON.stringify(linesFor(lines, first))};\n`;
      if (name.startsWith("area:")) return `export default ${JSON.stringify(linesFor(lines, areas.get(name.slice("area:".length)) ?? []))};\n`;
      return null;
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const found = analyse();
  const kb = (n) => `${Math.round(n / 1024)} KB`;
  const gz = (keys) => zlib.gzipSync(JSON.stringify(linesFor(found.lines, keys)), { level: 9 }).length;
  const first = firstSize(found);
  console.log(`first: ${kb(first.lines + first.patterns)} (${found.first.size} lines ${kb(first.lines)}, patterns ${kb(first.patterns)}), budget ${kb(FIRST_BUDGET)}`);
  const rows = [...found.areas].map(([area, keys]) => [area, gz(keys), [...found.areaOfScreen].filter(([, a]) => a === area).length]);
  for (const [area, size, screens] of rows.sort((a, b) => b[1] - a[1])) console.log(`  ${area} (${screens} screen${screens === 1 ? "" : "s"}): ${kb(size)}`);
  console.log(`every part once: ${kb(first.lines + first.patterns + rows.reduce((n, [, size]) => n + size, 0))}`);
}
