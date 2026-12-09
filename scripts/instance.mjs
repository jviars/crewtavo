#!/usr/bin/env node
/**
 * `npm run instance`: run a whole Crewtavo instance on this computer with Docker (a single app
 * service; the database, sign-in and files live in the Firebase project the settings below point
 * at — see README, "Firebase setup"). The first run writes .env.instance with a fresh
 * ENCRYPTION_KEY and placeholders for the Firebase service account; fill those in from your
 * Firebase project before the first start (or set them in the environment).
 *
 *   npm run instance            start (or update) it, then print the address
 *   npm run instance -- stop    stop it; the data stays in Firebase
 *   npm run instance -- logs    follow the logs
 *   npm run instance -- restore backups/<backup-id>   put a Firestore backup into it (docs/deploy.md, Restoring a backup)
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const envFile = join(root, ".env.instance");
// Docker's standard builder, which is named after the current context ("desktop-linux" on Docker
// Desktop): a docker-container builder (a buildx multi-arch setup) can't use local images or load
// what it builds into Docker, so compose would hang.
const context = spawnSync("docker", ["context", "show"], { encoding: "utf8" }).stdout?.trim() || "default";
const env = { ...process.env, BUILDX_BUILDER: process.env.BUILDX_BUILDER ?? context };
const compose = (...args) => spawnSync("docker", ["compose", "--env-file", envFile, ...args], { cwd: root, stdio: "inherit", env }).status ?? 1;

if (spawnSync("docker", ["info"], { stdio: "ignore" }).status !== 0) {
  console.error("Docker isn't running. Install Docker Desktop (https://www.docker.com/products/docker-desktop/), start it, and try again.");
  process.exit(1);
}

if (!existsSync(envFile)) {
  writeFileSync(
    envFile,
    [
      "# Settings for the Crewtavo instance on this computer (npm run instance). Keep this file:",
      "# it holds the keys to the Firebase project this instance uses.",
      "#",
      "# Fill in the Firebase service account from your project (Firebase console → Project",
      "# settings → Service accounts → Generate new private key), then start again.",
      "FIREBASE_PROJECT_ID=",
      "FIREBASE_CLIENT_EMAIL=",
      'FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\\n...\\n-----END PRIVATE KEY-----\\n"',
      "# FIREBASE_STORAGE_BUCKET=",
      "# FIREBASE_API_KEY=",
      "",
      "# Encrypts app tokens and signs client links (generated).",
      `ENCRYPTION_KEY=${randomBytes(32).toString("base64")}`,
      "",
      "# The address you open Crewtavo at, and the port on this computer.",
      "APP_URL=http://localhost:8080",
      "CREWTAVO_PORT=8080",
      "",
      "# Optional features (see docs/deploy.md), e.g. RESEND_API_KEY=, TWILIO_ACCOUNT_SID=, STRIPE_SECRET_KEY=",
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  console.log("Wrote .env.instance. Fill in FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY from your Firebase project, then run `npm run instance` again.");
  process.exit(0);
}

const vars = Object.fromEntries(
  readFileSync(envFile, "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#") && l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);
if (!vars.FIREBASE_PROJECT_ID || !vars.FIREBASE_CLIENT_EMAIL || !vars.FIREBASE_PRIVATE_KEY) {
  console.error(".env.instance is missing FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL or FIREBASE_PRIVATE_KEY. Fill them in from your Firebase project's service account (see README, \"Firebase setup\").");
  process.exit(1);
}

const command = process.argv[2];
if (command === "stop") process.exit(compose("stop"));
if (command === "logs") process.exit(compose("logs", "-f", "--tail", "100"));

const url = vars.APP_URL || "http://localhost:8080";
const port = vars.CREWTAVO_PORT ?? "8080";

/** Starts (or updates) the service and waits until Crewtavo answers. */
async function start(waiting) {
  // --remove-orphans: services an older version had (db, auth, rest, storage) are stopped and removed.
  if (compose("up", "--build", "--detach", "--remove-orphans") !== 0) process.exit(1);
  process.stdout.write(waiting);
  const deadline = Date.now() + 10 * 60_000;
  for (;;) {
    const ok = await fetch(`http://localhost:${port}/api/health`).then((r) => r.ok, () => false);
    if (ok) break;
    if (Date.now() > deadline) {
      console.log("\nStill not answering after 10 minutes. See what's happening with: npm run instance -- logs");
      process.exit(1);
    }
    process.stdout.write(".");
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  console.log("");
}

if (command === "restore") {
  const prefix = process.argv[3];
  if (!prefix || !prefix.startsWith("backups/")) {
    console.error("Name the backup: npm run instance -- restore backups/<backup-id> [--replace]");
    process.exit(1);
  }
  // The instance is brought up first (a new one sets itself up), then everything stops while the
  // backup goes in, so nothing reads a database that's being replaced.
  await start("Starting Crewtavo before restoring");
  if (compose("stop", "crewtavo") !== 0) process.exit(1);
  const restored = compose(
    "run", "--rm", "--no-deps", "crewtavo", "node", "scripts/restore-firestore.mjs",
    "--prefix", prefix, ...process.argv.slice(4),
  );
  // Started again either way: a restore that failed changed nothing.
  await start("Starting Crewtavo again");
  if (restored !== 0) process.exit(restored);
  console.log(`The backup is restored. Crewtavo is running at ${url}`);
  process.exit(0);
}

await start("Waiting for Crewtavo to start (the first time takes a couple of minutes)");
console.log(`Crewtavo is running at ${url}`);
