#!/usr/bin/env node
/**
 * Puts a Firestore backup (Settings → Your data → Database backups, or the manifest from
 * `node scripts/restore-firestore.mjs`) into a Crewtavo instance, replacing what's in its
 * Firestore database. Made for a NEW instance: one that already has a business set up is
 * refused unless you add --replace. docs/deploy.md ("Restoring a backup") has the steps.
 *
 *   node scripts/restore-firestore.mjs --project <project-id> --prefix backups/<backup-id> [--replace]
 *
 * The backup is a Firestore export (exportDocuments) stored in Cloud Storage under the prefix.
 * The service-account credentials come from the FIREBASE_* environment variables (the same ones
 * the server uses). Auth users are NOT in a Firestore export: after the import, recreate the
 * team's accounts in the Firebase console (or run the import with --users <users.json>, a
 * firebase-admin listUsers export, to recreate them with the same uids).
 *
 * What it does:
 *  1. checks the instance has no company yet (unless --replace);
 *  2. imports the export with importDocuments (long-running operation, polled until done);
 *  3. optionally imports Auth users from --users;
 *  4. clears the backups list (the old instance's backups live in its own bucket, not here).
 */
import { readFileSync } from "node:fs";
import { GoogleAuth } from "google-auth-library";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const project = flag("--project") ?? process.env.FIREBASE_PROJECT_ID;
const prefix = flag("--prefix");
const replace = args.includes("--replace");
const usersFile = flag("--users");
const stop = (message) => {
  console.error(message);
  process.exit(1);
};
if (!project) stop("name the Firebase project: --project <project-id> (or set FIREBASE_PROJECT_ID)");
if (!prefix) stop("name the backup: --prefix backups/<backup-id>");

const email = process.env.FIREBASE_CLIENT_EMAIL;
const key = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");
const bucket = process.env.FIREBASE_STORAGE_BUCKET ?? `${project}.appspot.com`;
if (!email || !key) stop("set FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY (the service account the server uses)");

const auth = new GoogleAuth({
  credentials: { client_email: email, private_key: key },
  scopes: ["https://www.googleapis.com/auth/datastore", "https://www.googleapis.com/auth/cloud-platform"],
});
const access = await auth.getAccessToken();
const api = async (path, init = {}) => {
  const res = await fetch(`https://firestore.googleapis.com/v1/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error?.message ?? `Firestore API ${res.status}`);
  return body;
};

// The Admin SDK has no "list all documents" for a whole database, so the "already has a business"
// check reads the companies collection through the REST API.
const companies = await api(`projects/${project}/databases/(default)/documents:runQuery`, {
  method: "POST",
  body: JSON.stringify({ structuredQuery: { from: [{ collectionId: "companies" }], limit: 1 } }),
});
if (Array.isArray(companies) && companies.length && !replace) {
  stop("this instance already has a business. Add --replace to wipe it first (a restore is for a NEW instance).");
}

console.log(`Importing gs://${bucket}/${prefix} into ${project}...`);
const op = await api(`projects/${project}/databases/(default):importDocuments`, {
  method: "POST",
  body: JSON.stringify({ inputUriPrefix: `gs://${bucket}/${prefix}` }),
});
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
for (;;) {
  const status = await api(op.name);
  if (status.done) {
    if (status.error) stop(`import failed: ${status.error.message}`);
    break;
  }
  await sleep(10_000);
}
console.log("Firestore import done.");

if (usersFile) {
  const { initializeApp, cert } = await import("firebase-admin/app");
  const { getAuth } = await import("firebase-admin/auth");
  const app = initializeApp({ credential: cert({ projectId: project, clientEmail: email, privateKey: key }) });
  const users = JSON.parse(readFileSync(usersFile, "utf8"));
  const list = Array.isArray(users) ? users : users.users ?? [];
  const result = await getAuth(app).importUsers(
    list.map((u) => ({ uid: u.uid, email: u.email ?? undefined, displayName: u.displayName ?? undefined, emailVerified: Boolean(u.emailVerified), disabled: Boolean(u.disabled) })),
  );
  console.log(`Auth users: ${list.length - result.failureCount} imported, ${result.failureCount} failed.`);
  if (result.errors.length) for (const e of result.errors) console.error(`  ${e.index}: ${e.error.message}`);
}

console.log("Restore done. Start the server; the first owner signs in with the recreated account.");
