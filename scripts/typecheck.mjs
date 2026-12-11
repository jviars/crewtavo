#!/usr/bin/env node
/**
 * Type checks every package at once with TypeScript 7, the compiler written in Go: about ten times
 * faster than TypeScript 5 here (the web app in seconds rather than a minute).
 *
 *   npm run typecheck              all of them
 *   npm run typecheck -- web api   some of them (core, api, web, web-tests, e2e)
 *
 * TypeScript 7 is installed under the name typescript-native. The package named typescript stays on
 * version 5 because TypeScript 7 no longer has the JavaScript API that scripts/i18n.mjs and some tests
 * use to read the code.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tsc = join(dirname(createRequire(import.meta.url).resolve("typescript-native/package.json")), "bin/tsc");

const PROJECTS = {
  core: "packages/core/tsconfig.json",
  api: "apps/api/tsconfig.json",
  web: "apps/web/tsconfig.json",
  "web-tests": "apps/web/tsconfig.test.json",
  e2e: "e2e/tsconfig.json",
};

const asked = process.argv.slice(2);
const unknown = asked.filter((name) => !(name in PROJECTS));
if (unknown.length) {
  console.error(`No project named ${unknown.join(", ")}. Choose from: ${Object.keys(PROJECTS).join(", ")}.`);
  process.exit(2);
}
const names = asked.length ? asked : Object.keys(PROJECTS);

const check = (name) =>
  new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [tsc, "-p", PROJECTS[name], "--noEmit", "--pretty", process.stdout.isTTY ? "true" : "false"], { cwd: root });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => resolve({ name, code: code ?? 1, output, seconds: ((Date.now() - started) / 1000).toFixed(1) }));
  });

let failed = false;
for (const result of await Promise.all(names.map(check))) {
  if (result.code === 0) {
    console.log(`✓ ${result.name} (${result.seconds}s)`);
  } else {
    failed = true;
    console.log(`✗ ${result.name} (${result.seconds}s)\n${result.output.trimEnd()}\n`);
  }
}
process.exit(failed ? 1 : 0);
