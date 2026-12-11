#!/usr/bin/env node
/**
 * Stops a test, type check, build or dev server early when the installed packages aren't the ones
 * package-lock.json names: a checkout that pulled a new lockfile (or a git worktree made before one)
 * otherwise fails with "Cannot find package" or tests that pass in CI and fail here.
 *
 * npm keeps what it installed in node_modules/.package-lock.json. Every package the lockfile needs on
 * this machine must be there at the same version, and nothing else. Packages only for other systems
 * (optional ones, such as esbuild's builds for Linux on a Mac) may be missing.
 *
 *   node scripts/check-install.mjs     run before npm test, typecheck, dev, dev:api and the builds
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const installedFile = join(root, "node_modules/.package-lock.json");

const fail = (why) => {
  console.error(`\n${why}\nRun \`npm ci\` in ${root} first.\n`);
  process.exit(1);
};

if (!existsSync(installedFile)) fail("The packages aren't installed.");
const wanted = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")).packages ?? {};
const installed = JSON.parse(readFileSync(installedFile, "utf8")).packages ?? {};

const problems = [];
for (const [path, entry] of Object.entries(wanted)) {
  if (!path.includes("node_modules/") || entry.link) continue;
  const have = installed[path];
  if (!have) {
    if (!entry.optional && !entry.devOptional) problems.push(`missing ${path}@${entry.version}`);
  } else if (have.version !== entry.version) {
    problems.push(`${path} is ${have.version}, the lockfile wants ${entry.version}`);
  }
}
for (const path of Object.keys(installed)) {
  if (!wanted[path]) problems.push(`${path} is installed but no longer in the lockfile`);
}

if (problems.length) {
  const shown = problems.slice(0, 5).map((line) => `  ${line}`).join("\n");
  const more = problems.length > 5 ? `\n  …and ${problems.length - 5} more` : "";
  fail(`The installed packages don't match package-lock.json:\n${shown}${more}`);
}
