#!/usr/bin/env node
/**
 * `npm run dev:own`: this worktree's own development stack, so worktrees (and whoever works in each)
 * don't share one database or the same ports. In Docker, as the compose project
 * crewtavo-dev-<folder>: the database, Auth, REST and Storage of docker-compose.yml (an instance's
 * own) and a Mailpit inbox (docker-compose.dev.yml). On this computer: this branch's migrations
 * (scripts/migrate.mjs), the API with live reload (scripts/dev-api.mjs) as the services' gateway, the
 * way an instance's crewtavo service is (apps/api/src/lib/stack.ts), and the web app (Vite) proxying
 * to it.
 *
 *   npm run dev:own                    start it all and print the addresses. Ctrl-C stops the API and
 *                                      the web app; the containers keep running for a quick start next time
 *   npm run dev:own -- --seed          the same, then load the demo company (scripts/seed-demo.mjs)
 *   npm run dev:own -- seed            load the demo company into the running stack
 *   npm run dev:own -- migrate         apply new migrations to its database
 *   npm run dev:own -- status          its addresses, and what's running
 *   npm run dev:own -- logs            follow the containers' logs
 *   npm run dev:own -- run <command>   run a command against it: CREWTAVO_API_URL and the Supabase
 *                                      settings are set, and scripts that read .dev.vars get its settings
 *   npm run dev:own -- stop            stop it all; the data stays
 *   npm run dev:own -- down            remove its containers; the data stays in its volumes
 *   npm run dev:own -- down --volumes  remove its containers, its data and its database image
 *
 * The first start writes .env.dev-own (git-ignored): the ports, picked from the folder's name past
 * any in use or kept by another worktree, and the secrets. Optional settings for the API go there
 * too, as in .dev.vars.example. The shared Supabase (npx supabase start), `npm run instance` and every
 * other compose project are left alone.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const envFile = join(root, ".env.dev-own");
const out = join(root, "dist/dev-own");
/** Everything the API reads (dev-api.mjs CREWTAVO_DEV_VARS), written at each start. */
const varsFile = join(out, "api.vars");
/** The running API and web app (this script's process), for stop and status. */
const stateFile = join(out, "run.json");
const SERVICES = ["db", "auth", "rest", "storage", "mail"];
/** A worktree's ports: a block of ten between 21000 and 23999, in this order. */
const PORTS = ["WEB", "API", "DB", "AUTH", "REST", "STORAGE", "MAIL"];
const FIRST = 21_000;
const BLOCKS = 300;
/** Never these, whatever .env.dev-own says: the shared Supabase's, npm run dev's and dev:api's, instances'. */
const RESERVED = new Set([5173, 8787, 8080, 8260, 8261, 8262, ...Array.from({ length: 10 }, (_, i) => 56320 + i)]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

// --- Settings ---------------------------------------------------------------------------------

const parse = (text) =>
  Object.fromEntries(
    text
      .split("\n")
      .filter((line) => /^[A-Z_][A-Z0-9_]*=/.test(line))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).trim()]),
  );
const readSettings = (file = envFile) => {
  try {
    return parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
};

/** Sets lines in .env.dev-own, keeping the rest of it as it is. */
function writeSettings(values) {
  let text = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
  for (const [name, value] of Object.entries(values)) {
    const line = new RegExp(`^${name}=.*$`, "m");
    text = line.test(text) ? text.replace(line, `${name}=${value}`) : `${text}${text && !text.endsWith("\n") ? "\n" : ""}${name}=${value}\n`;
  }
  writeFileSync(envFile, text, { mode: 0o600 });
}

/** FNV-1a: the same folder name gives the same ports on every computer. */
function hash(text) {
  let h = 0x811c9dc5;
  for (const byte of Buffer.from(text)) h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  return h;
}

const slug = basename(root).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "worktree";
const samePath = (a, b) => {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
};

function composeProjects() {
  try {
    return JSON.parse(spawnSync("docker", ["compose", "ls", "--all", "--format", "json"], { encoding: "utf8" }).stdout || "[]");
  } catch {
    return [];
  }
}

/** crewtavo-dev-<folder>, unless another checkout with the same folder name already has that name. */
function projectName() {
  const name = `crewtavo-dev-${slug}`;
  const taken = composeProjects().find((p) => p.Name === name);
  if (taken && !String(taken.ConfigFiles ?? "").includes(join(root, "docker-compose.dev.yml"))) {
    return `${name}-${hash(realpathSync(root)).toString(16).slice(0, 6)}`;
  }
  return name;
}

/** Ports the repository's other worktrees have kept for their stacks, running or not. */
function portsElsewhere() {
  const taken = new Set();
  const list = spawnSync("git", ["-C", root, "worktree", "list", "--porcelain"], { encoding: "utf8" }).stdout ?? "";
  for (const line of list.split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const dir = line.slice("worktree ".length);
    if (samePath(dir, root)) continue;
    const theirs = readSettings(join(dir, ".env.dev-own"));
    for (const key of PORTS) if (theirs[`DEV_${key}_PORT`]) taken.add(Number(theirs[`DEV_${key}_PORT`]));
  }
  return taken;
}

const answers = (port, host) =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(400);
    socket.once("connect", () => done(true)).once("error", () => done(false)).once("timeout", () => done(false));
  });
const bindable = (port) =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => server.close(() => resolve(true)));
  });
/** Nothing listens on it, on any of this computer's own addresses. */
async function free(port) {
  if (!Number.isInteger(port) || RESERVED.has(port)) return false;
  const [open, v4, v6] = await Promise.all([bindable(port), answers(port, "127.0.0.1"), answers(port, "::1")]);
  return open && !v4 && !v6;
}

/** The first block of ports, from the project's name on, that's free and not another worktree's. */
async function pickPorts(project) {
  const elsewhere = portsElsewhere();
  const start = hash(project) % BLOCKS;
  for (let i = 0; i < BLOCKS; i++) {
    const base = FIRST + ((start + i) % BLOCKS) * 10;
    const ports = PORTS.map((_, k) => base + k);
    if (ports.some((port) => elsewhere.has(port))) continue;
    if ((await Promise.all(ports.map(free))).every(Boolean)) return Object.fromEntries(PORTS.map((key, k) => [`DEV_${key}_PORT`, String(ports[k])]));
  }
  fail(`No free block of ports between ${FIRST} and ${FIRST + BLOCKS * 10 - 1}.`);
}

/** Writes .env.dev-own the first time, and fills in anything missing from it since. */
async function setUp() {
  const hex = (bytes) => randomBytes(bytes).toString("hex");
  if (!existsSync(envFile)) {
    const project = projectName();
    const ports = await pickPorts(project);
    writeFileSync(
      envFile,
      [
        "# This worktree's own development stack (npm run dev:own, scripts/dev-own.mjs). Git-ignored. Keep it",
        "# while the stack is there: its database is locked with these secrets.",
        "",
        "# Its Docker compose project, and its ports (picked from the folder's name, past any in use or kept",
        "# by another worktree). Change them here, or delete the port lines to pick again.",
        `DEV_OWN_PROJECT=${project}`,
        ...Object.entries(ports).map(([name, value]) => `${name}=${value}`),
        "",
        `POSTGRES_PASSWORD=${hex(24)}`,
        `JWT_SECRET=${hex(32)}`,
        `ENCRYPTION_KEY=${randomBytes(32).toString("base64")}`,
        "# Lets scripts and tests run a background task by hand: POST /api/cron/<task>.",
        `CRON_SECRET=${hex(16)}`,
        "",
        "# Background tasks (automations, reminders, recurring visits...) don't run here. Delete this line to",
        "# run them on their production schedule, as npm run dev:api does.",
        "CREWTAVO_SCHEDULER=off",
        "CREWTAVO_USAGE_REPORTS=off",
        "# One business, as in an instance: the first visitor sets it up, or npm run dev:own -- seed loads the",
        "# demo's. 0 lets there be more than one.",
        "CREWTAVO_SINGLE_COMPANY=1",
        "",
        "# Optional settings for the API, as in .dev.vars.example (ANTHROPIC_API_KEY=, GOOGLE_MAPS_BROWSER_KEY=,",
        "# STRIPE_SECRET_KEY=, LOOKALYKE_URL=...). Emails and texts go to this stack's own Mailpit.",
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    console.log(`Wrote .env.dev-own: compose project ${project}, ports ${ports.DEV_WEB_PORT}-${ports.DEV_MAIL_PORT}.`);
    return;
  }
  const settings = readSettings();
  const missing = {};
  if (!settings.DEV_OWN_PROJECT) missing.DEV_OWN_PROJECT = projectName();
  if (!settings.POSTGRES_PASSWORD) missing.POSTGRES_PASSWORD = hex(24);
  if (!settings.JWT_SECRET) missing.JWT_SECRET = hex(32);
  if (Object.keys(missing).length) writeSettings(missing);
}

/** The API's keys, as lib/stack.ts apiKey makes them from JWT_SECRET (any HS256 key with the role would do). */
function apiKey(secret, role) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ role, iss: "supabase", iat: 1_760_000_000, exp: 2_075_000_000 })}`;
  return `${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
}

/** Everything about this worktree's stack, from .env.dev-own. */
function stack() {
  const settings = readSettings();
  const ports = Object.fromEntries(PORTS.map((key) => [key, Number(settings[`DEV_${key}_PORT`])]));
  return {
    settings,
    ports,
    project: settings.DEV_OWN_PROJECT,
    appUrl: settings.APP_URL || `http://localhost:${ports.WEB}`,
    api: `http://127.0.0.1:${ports.API}`,
    db: `postgres://postgres:${settings.POSTGRES_PASSWORD}@127.0.0.1:${ports.DB}/postgres`,
  };
}

/**
 * What the API reads: stack mode (JWT_SECRET; lib/stack.ts) with the services on this worktree's
 * ports. SUPABASE_URL and the keys are for scripts written for .dev.vars (seed-demo.mjs): this
 * stack's gateway and keys. Anything set in .env.dev-own wins.
 */
function apiVars(st) {
  const { ports, settings } = st;
  return {
    APP_URL: st.appUrl,
    SUPABASE_AUTH_URL: `http://127.0.0.1:${ports.AUTH}`,
    SUPABASE_REST_URL: `http://127.0.0.1:${ports.REST}`,
    SUPABASE_STORAGE_URL: `http://127.0.0.1:${ports.STORAGE}`,
    SUPABASE_DB_URL: st.db,
    MAILPIT_URL: `http://127.0.0.1:${ports.MAIL}`,
    SUPABASE_URL: st.api,
    SUPABASE_PUBLISHABLE_KEY: apiKey(settings.JWT_SECRET, "anon"),
    SUPABASE_SECRET_KEY: apiKey(settings.JWT_SECRET, "service_role"),
    ...settings,
  };
}

function writeVars(st) {
  mkdirSync(out, { recursive: true });
  const vars = apiVars(st);
  writeFileSync(varsFile, `${Object.entries(vars).map(([name, value]) => `${name}=${value}`).join("\n")}\n`, { mode: 0o600 });
  return vars;
}

// --- Docker -----------------------------------------------------------------------------------

// Docker's standard builder, as scripts/instance.mjs uses (a docker-container builder can't load
// what it builds into Docker).
const builder = spawnSync("docker", ["context", "show"], { encoding: "utf8" }).stdout?.trim() || "default";

/** docker compose for this worktree's project only. Its settings beat any of the same name in the shell. */
function compose(st, args, capture = false) {
  const env = { ...process.env, BUILDX_BUILDER: process.env.BUILDX_BUILDER ?? builder, ...st.settings, APP_URL: st.appUrl };
  for (const name of ["COMPOSE_PROFILES", "COMPOSE_FILE", "COMPOSE_PROJECT_NAME"]) delete env[name];
  const files = ["-f", join(root, "docker-compose.yml"), "-f", join(root, "docker-compose.dev.yml")];
  const result = spawnSync("docker", ["compose", "--project-name", st.project, "--project-directory", root, "--env-file", envFile, ...files, ...args], {
    cwd: root,
    env,
    encoding: "utf8",
    stdio: capture ? "pipe" : "inherit",
  });
  return capture ? result : (result.status ?? 1);
}

function containers(st) {
  const text = compose(st, ["ps", "--all", "--format", "json"], true).stdout?.trim();
  if (!text) return [];
  try {
    return text.startsWith("[") ? JSON.parse(text) : text.split("\n").map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

const dockerRunning = () => spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;

// --- The API and web app ----------------------------------------------------------------------

function runningState() {
  try {
    const state = JSON.parse(readFileSync(stateFile, "utf8"));
    const command = spawnSync("ps", ["-o", "command=", "-p", String(state.pid)], { encoding: "utf8" }).stdout ?? "";
    return command.includes("dev-own.mjs") ? state : null;
  } catch {
    return null;
  }
}

const ok = (url) => fetch(url, { signal: AbortSignal.timeout(3_000) }).then((r) => r.ok, () => false);
async function waitFor(url, seconds) {
  const until = Date.now() + seconds * 1000;
  while (!(await ok(url))) {
    if (Date.now() > until) return false;
    await sleep(1_000);
  }
  return true;
}

/** This branch's migrations, quietly: the files applied are counted, warnings and failures shown. */
function migrate(st) {
  const result = spawnSync(process.execPath, [join(root, "scripts/migrate.mjs")], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, SUPABASE_DB_URL: st.db, DATABASE_URL: "", CREWTAVO_MIGRATE_STATUS: "", CREWTAVO_SINGLE_COMPANY: st.settings.CREWTAVO_SINGLE_COMPANY ?? "1" },
  });
  const lines = `${result.stdout}${result.stderr}`.split("\n").filter(Boolean);
  if (result.status !== 0) console.error(lines.slice(-40).join("\n"));
  else for (const line of lines) if (!line.startsWith("migrate: applied ")) console.log(line);
  return result.status ?? 1;
}

/**
 * Runs a command with this stack's settings: in its environment, and in the file CREWTAVO_DEV_VARS
 * names, which the scripts that read .dev.vars (seed-demo.mjs, e2e-lifecycle.mjs, e2e/support/env.ts)
 * read instead. Resolves to its exit code.
 */
function withStack(st, command, args) {
  const vars = writeVars(st);
  const child = spawn(command, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...vars, CREWTAVO_API_URL: st.api, CREWTAVO_DEV_VARS: varsFile },
  });
  return new Promise((resolve) => child.on("exit", (code) => resolve(code ?? 1)).on("error", () => resolve(1)));
}

async function seed(st) {
  console.log("Loading the demo company (scripts/seed-demo.mjs)...");
  const code = await withStack(st, process.execPath, [join(root, "scripts/seed-demo.mjs")]);
  if (code === 0) console.log(`Demo loaded. Sign in at ${st.appUrl} as demo@crewtavo.test, password crewtavo-demo.`);
  return code;
}

async function summary(st) {
  const { ports } = st;
  const [apiUp, webUp] = await Promise.all([ok(`${st.api}/api/health`), ok(st.appUrl)]);
  const list = containers(st);
  const files = readdirSync(join(root, "supabase/migrations")).filter((f) => /^\d+_.+\.sql$/.test(f)).length;
  let applied = "?";
  if (list.some((c) => c.Service === "db" && c.State === "running")) {
    const { default: postgres } = await import("postgres");
    const sql = postgres(st.db, { max: 1, connect_timeout: 5, onnotice: () => {} });
    applied = await sql`select count(*)::int as n from supabase_migrations.schema_migrations`.then(([row]) => row.n, () => 0);
    await sql.end({ timeout: 2 });
  }
  const state = (service) => {
    const c = list.find((x) => x.Service === service);
    return c ? `${service} ${c.State}${c.Health ? ` (${c.Health})` : ""}` : `${service} -`;
  };
  console.log(
    [
      `${st.project}: this worktree's own stack (settings in .env.dev-own)`,
      `  Web app     ${st.appUrl.padEnd(34)} ${webUp ? "running" : "not running"}`,
      `  API         ${`http://localhost:${ports.API}`.padEnd(34)} ${apiUp ? "ready" : "not running"}; the gateway to /auth/v1, /rest/v1, /storage/v1`,
      `  Mailpit     http://localhost:${ports.MAIL}`,
      `  Database    ${st.db}`,
      `  Containers  ${SERVICES.map(state).join(", ")}`,
      `  Migrations  ${applied} applied, ${files} in supabase/migrations`,
    ].join("\n"),
  );
}

async function start(seedToo) {
  if (!dockerRunning()) fail("Docker isn't running. Start Docker Desktop and try again.");
  await setUp();
  let st = stack();
  if (runningState()) {
    console.log("Already running for this worktree (npm run dev:own -- stop to stop it).");
    await summary(st);
    process.exit(seedToo ? await seed(st) : 0);
  }

  // Ports that something else took since (another program, or a worktree's stack on the same block):
  // the whole stack moves to a free block. Its own containers' ports are fine.
  const ours = new Set(
    containers(st)
      .filter((c) => c.State === "running")
      .flatMap((c) => (c.Publishers ?? []).map((p) => p.PublishedPort))
      .filter(Boolean),
  );
  const busy = [];
  for (const key of PORTS) if (!ours.has(st.ports[key]) && !(await free(st.ports[key]))) busy.push(`${key.toLowerCase()} ${st.ports[key] || "(none)"}`);
  if (busy.length) {
    const ports = await pickPorts(st.project);
    writeSettings(ports);
    console.log(`In use or not set: ${busy.join(", ")}. This worktree's stack moves to ports ${ports.DEV_WEB_PORT}-${ports.DEV_MAIL_PORT} (.env.dev-own).`);
    st = stack();
  }
  writeVars(st);

  const began = Date.now();
  console.log(`Starting ${st.project}: database, Auth, REST, Storage and Mailpit in Docker...`);
  if (compose(st, ["up", "--detach", "--wait", "--wait-timeout", "300", "--quiet-pull", ...SERVICES]) !== 0) {
    fail("The containers didn't start (above). See their logs with: npm run dev:own -- logs");
  }
  if (migrate(st) !== 0) fail("A migration failed (above). Fix it and run npm run dev:own again.");

  mkdirSync(out, { recursive: true });
  const api = spawn(process.execPath, [join(root, "scripts/dev-api.mjs")], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, CREWTAVO_DEV_VARS: varsFile, CREWTAVO_DEV_OUT: out, CREWTAVO_DEV_API_PORT: String(st.ports.API) },
  });
  const webDir = join(root, "apps/web");
  const vite = [join(webDir, "node_modules/.bin/vite"), join(root, "node_modules/.bin/vite")].find(existsSync);
  if (!vite) fail("Vite isn't installed: run npm install.");
  const web = spawn(process.execPath, [realpathSync(vite), "--port", String(st.ports.WEB), "--strictPort"], {
    cwd: webDir,
    stdio: "inherit",
    env: { ...process.env, CREWTAVO_API_URL: st.api },
  });
  writeFileSync(stateFile, JSON.stringify({ pid: process.pid, project: st.project, web: st.ports.WEB, api: st.ports.API }));

  const children = [api, web];
  let stopping = false;
  const stop = (code) => {
    if (stopping) return;
    stopping = true;
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    const exits = children.map((child) => (child.exitCode !== null || child.signalCode !== null ? null : new Promise((resolve) => child.once("exit", resolve))));
    const done = () => {
      rmSync(stateFile, { force: true });
      process.exit(code);
    };
    void Promise.all(exits).then(done);
    setTimeout(done, 30_000).unref();
  };
  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));
  api.on("exit", (code) => !stopping && (console.error("The API stopped."), stop(code || 1)));
  web.on("exit", (code) => !stopping && (console.error("The web app stopped."), stop(code || 1)));

  const ready = (await waitFor(`${st.api}/api/health`, 240)) && (await waitFor(`${st.appUrl}/api/health`, 60));
  if (stopping) return;
  if (!ready) {
    console.error("The API or the web app didn't answer within four minutes (their output is above).");
    return stop(1);
  }
  console.log(`\nReady in ${Math.round((Date.now() - began) / 1000)} s.`);
  await summary(st);
  console.log("Ctrl-C stops the API and web app; npm run dev:own -- stop stops the containers too.\n");
  if (seedToo) await seed(st);
}

/** Stops this worktree's API and web app, wherever they were started from. */
async function stopProcesses() {
  const state = runningState();
  if (!state) return;
  process.kill(state.pid, "SIGTERM");
  const until = Date.now() + 40_000;
  while (runningState() && Date.now() < until) await sleep(500);
}

// --- Commands ---------------------------------------------------------------------------------

const [command, ...rest] = process.argv.slice(2);
const needsStack = () => {
  if (!existsSync(envFile)) fail("This worktree has no stack yet. Start one with: npm run dev:own");
  return stack();
};

if (!command || command === "start" || command.startsWith("--")) {
  await start(process.argv.includes("--seed"));
} else if (command === "status") {
  if (!existsSync(envFile)) {
    const project = projectName();
    const ports = await pickPorts(project);
    console.log(`No stack for this worktree yet; npm run dev:own makes one: ${project}, web on ${ports.DEV_WEB_PORT}, API on ${ports.DEV_API_PORT} (ports ${ports.DEV_WEB_PORT}-${ports.DEV_MAIL_PORT}).`);
  } else await summary(needsStack());
} else if (command === "seed") {
  const st = needsStack();
  // A minute for an API that's restarting with a change (live reload) to answer again.
  if (!(await waitFor(`${st.api}/api/health`, runningState() ? 60 : 0))) fail("The API isn't running. Start the stack first: npm run dev:own -- --seed");
  process.exit(await seed(st));
} else if (command === "migrate") {
  process.exit(migrate(needsStack()));
} else if (command === "logs") {
  process.exit(compose(needsStack(), ["logs", "--follow", "--tail", "100", ...rest]));
} else if (command === "run") {
  if (!rest.length) fail("Name the command: npm run dev:own -- run node scripts/e2e-lifecycle.mjs");
  process.exit(await withStack(needsStack(), rest[0], rest.slice(1)));
} else if (command === "stop") {
  const st = needsStack();
  await stopProcesses();
  process.exit(compose(st, ["stop"]));
} else if (command === "down") {
  const st = needsStack();
  await stopProcesses();
  const volumes = rest.includes("--volumes") || rest.includes("-v");
  const code = compose(st, ["down", ...(volumes ? ["--volumes", "--rmi", "local"] : [])]);
  rmSync(varsFile, { force: true });
  if (code === 0) console.log(volumes ? `Removed ${st.project}, its data and its database image.` : `Removed ${st.project}'s containers; its data stays (down --volumes removes it).`);
  process.exit(code);
} else {
  fail("Unknown command. npm run dev:own [-- --seed | seed | migrate | status | logs | run <command> | stop | down [--volumes]]");
}
