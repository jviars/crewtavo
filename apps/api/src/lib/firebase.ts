/**
 * Firebase Admin SDK setup for Crewtavo (replaces the Supabase stack).
 *
 * Credentials come ONLY from environment variables — never from code or files:
 *   FIREBASE_PROJECT_ID     the Firebase project id
 *   FIREBASE_CLIENT_EMAIL   the service-account email
 *   FIREBASE_PRIVATE_KEY    the service-account private key (with \n escapes, as usual)
 *   FIREBASE_STORAGE_BUCKET the Cloud Storage bucket (defaults to <project>.appspot.com)
 *
 * Local development against the Firebase Emulator Suite works by setting
 * FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST before starting the server;
 * the Admin SDK honours those automatically (see README, "Firebase setup").
 */
import { cert, initializeApp, type App } from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import type { Env } from "../env";

let app: App | null = null;

export function firebaseApp(env: Env): App {
  if (app) return app;
  const projectId = env.FIREBASE_PROJECT_ID;
  const clientEmail = env.FIREBASE_CLIENT_EMAIL;
  const privateKey = env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!projectId || !clientEmail || !privateKey) {
    throw new Error(
      "Firebase isn't set up yet (missing FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL or FIREBASE_PRIVATE_KEY). " +
        "See README, \"Firebase setup\".",
    );
  }
  app = initializeApp({
    credential: cert({ projectId, clientEmail, privateKey }),
    storageBucket: env.FIREBASE_STORAGE_BUCKET ?? `${projectId}.appspot.com`,
  });
  return app;
}

/** Firestore database handle (Admin SDK: bypasses security rules; scoping is done in firedb.ts). */
export function firestore(env: Env): Firestore {
  return getFirestore(firebaseApp(env));
}

/** Firebase Auth handle (Admin SDK). */
export function firebaseAuth(env: Env): Auth {
  return getAuth(firebaseApp(env));
}

/** Default Cloud Storage bucket handle. */
export function firebaseBucket(env: Env) {
  return getStorage(firebaseApp(env)).bucket();
}

/** The project id, for error messages and links. */
export function firebaseProjectId(env: Env): string {
  return env.FIREBASE_PROJECT_ID ?? "";
}
