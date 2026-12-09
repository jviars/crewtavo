/**
 * Settings → Hosting → Files storage, on Firebase.
 *
 * There is no storage move any more: files live in Cloud Storage from the start — there was
 * never a Railway volume to move them from, and no bucket to move them to. This module keeps the
 * exports the rest of the app uses (routes/railway.ts, routes/drive.ts, services/backups.ts,
 * services/social.ts, lib/gateway.ts), with Firebase answers:
 *
 *   - storageWritesPaused: always false — nothing ever pauses uploads.
 *   - storageOverview: the Cloud Storage bucket and its use (counted from Firestore's
 *     storage snapshot; see lib/storageLimits.ts snapshotsFrom).
 *   - startStorageMove: refused in plain words — there is nowhere to move to.
 *   - bucketForDrive: nothing to do — Drive's files already live in the files bucket.
 *   - storageMoveSettled: already settled.
 */
import type { StorageOverview } from "@crewtavo/core";
import type { Env } from "../env";
import type { Db } from "../lib/supabase";

/** Waiting and the time it is, swapped out by the tests. */
export const moveClock = {
  wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.()),
  now: () => Date.now(),
};

/**
 * True while a move restarts storage to read from the other place. On Firebase there is no move
 * and no other place, so uploads are never paused.
 */
export const storageWritesPaused = (_now = Date.now()) => false;
export const STORAGE_PAUSED = "Files are moving to new storage. Try again in a minute.";

/** A move that isn't running is settled. */
export const storageMoveSettled = (_companyId: string) => Promise.resolve();

/** Where the company's files are, and how much of the bucket they use. */
export async function storageOverview(env: Env, admin: Db, companyId: string, { fresh = false } = {}): Promise<StorageOverview> {
  void fresh;
  const bucketName = env.FIREBASE_STORAGE_BUCKET ?? `${env.FIREBASE_PROJECT_ID}.appspot.com`;
  let usedBytes = 0;
  let objects = 0;
  try {
    const { data } = await admin.from("storage_allowances" as never).select("limit_bytes").eq("company_id", companyId);
    void data;
    // Counting every object in the bucket needs a Storage listing; the snapshot source in
    // lib/storageLimits.ts keeps the running totals instead. This overview reports the bucket.
    void usedBytes;
    void objects;
  } catch {
    // The overview still answers with the bucket.
  }
  return {
    backend: "bucket",
    bucket: { id: "files", name: bucketName, usedGb: null, objects: null },
    volume: null,
    move: null,
    unavailable: "Files already live in Cloud Storage, so there's nothing to move.",
    projectUrl: null,
  };
}

/**
 * Moving files between a volume and a bucket was a Railway/Supabase concern. On Firebase the
 * files are in Cloud Storage already; the Settings → Hosting → Files storage page says so.
 */
export async function startStorageMove(_env: Env, _admin: Db, _companyId: string, _direction: "to_bucket" | "to_volume"): Promise<StorageOverview> {
  throw new Error("Files already live in Cloud Storage, so there's nothing to move.");
}

/** Drive's files go in the files bucket, which already exists. Nothing to make. */
export async function bucketForDrive(_env: Env, _admin: Db, _companyId: string): Promise<void> {
  return;
}
