#!/usr/bin/env node
/**
 * Seeds a Firebase project for local development. There is almost nothing to seed: the old
 * supabase/seed.sql was two lines (no data), and a new business gets its trade presets from the
 * app itself during onboarding (packages/core presets). What this script does do:
 *
 *  1. creates the demo owner account (demo@crewtavo.test / crewtavo-demo) in Firebase Auth,
 *     if it doesn't exist yet;
 *  2. makes sure the Firestore collections the server reads on startup exist by writing (and
 *     removing) a marker the server ignores — Firestore has no empty collections, and a fresh
 *     project reads fine without them, so this step is only a connectivity check.
 *
 *   node scripts/seed-firestore.mjs [--project <project-id>]
 *
 * Credentials come from the FIREBASE_* environment variables (or .dev.vars). For the full demo
 * company (clients, quotes, jobs, visits, invoices...), use `npm run seed:demo` once it has been
 * rewritten for Firebase (see AUDIT.md); until then, sign in as the demo owner and use the app's
 * onboarding to make the business.
 */
const project = process.argv.includes("--project")
  ? process.argv[process.argv.indexOf("--project") + 1]
  : process.env.FIREBASE_PROJECT_ID;
if (!project) {
  console.error("set FIREBASE_PROJECT_ID (or pass --project <project-id>)");
  process.exit(1);
}
const email = process.env.FIREBASE_CLIENT_EMAIL;
const key = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");
if (!email || !key) {
  console.error("set FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY");
  process.exit(1);
}

const { initializeApp, cert } = await import("firebase-admin/app");
const { getAuth } = await import("firebase-admin/auth");
const { getFirestore } = await import("firebase-admin/firestore");
const app = initializeApp({ credential: cert({ projectId: project, clientEmail: email, privateKey: key }) });
const auth = getAuth(app);
const db = getFirestore(app);

const DEMO_EMAIL = "demo@crewtavo.test";
const DEMO_PASSWORD = "crewtavo-demo";
try {
  await auth.getUserByEmail(DEMO_EMAIL);
  console.log(`Demo owner already exists: ${DEMO_EMAIL}`);
} catch {
  await auth.createUser({ email: DEMO_EMAIL, password: DEMO_PASSWORD, emailVerified: true, displayName: "Demo Owner" });
  console.log(`Demo owner created: ${DEMO_EMAIL} / ${DEMO_PASSWORD}`);
}

// Connectivity check: Firestore answers, and the collections the server reads exist (as far as a
// fresh project can show — reading an empty collection is fine).
const snap = await db.collection("companies").limit(1).get();
console.log(`Firestore answers (${snap.size} ${snap.size === 1 ? "company" : "companies"} so far). Nothing else to seed: onboarding creates the business.`);
