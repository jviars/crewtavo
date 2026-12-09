/**
 * Built-in backups (Settings → Your data; packages/core/src/backups.ts). Every instance keeps
 * its own: each night the "backups" task
 *  1. claims the night's run (claim_backup in lib/rpc.ts: one at a time across every server, and once a night);
 *  2. starts a Firestore export (Firestore Admin API `exportDocuments`) of every collection into
 *     Cloud Storage under `backups/<run-id>/`, and waits for the long-running operation to finish;
 *  3. checks every exported file is stored, and only then marks the run "ok". A run that fails
 *     or dies partway stays "failed", its files are taken out, and it's never offered as a backup;
 *  4. keeps the last of each of the 7 newest days and of the 4 newest weeks, and deletes the rest;
 *  5. tells the owners (the bell, plus email and push by the "hosting" topic) when the night's
 *     backup failed every try, or when there's been no good one for two days.
 *
 * A Firestore export covers the database (every collection, including the private ones the
 * server keeps). Photos and files are in the same Cloud Storage bucket, under their own paths,
 * and are NOT in an export — restoring one restores the database, and files that were deleted
 * since show as missing, exactly as the old pg_dump backup behaved. Auth users are not in a
 * Firestore export either; a full restore also imports them (scripts/restore-firestore.mjs).
 *
 * Downloading a backup gives a restore manifest (JSON): the export's Cloud Storage prefix and
 * the command that restores it. There is no single .dump file to download any more — Firestore
 * exports are a set of files, restored server-side with `importDocuments`.
 */
import { backupNight, backupsToKeep, backupWarning, BACKUP_STALE_HOURS, BACKUP_WARN_AGAIN_HOURS, type BackupEntry, type BackupStatus } from "@crewtavo/core";
import { dateTag } from "@crewtavo/core/regional";
import { GoogleAuth } from "google-auth-library";
import type { Env } from "../env";
import { firebaseBucket } from "../lib/firebase";
import { HttpError } from "../lib/http";
import type { Db } from "../lib/supabase";

/** Cloud Storage prefix for the exports: private, Admin SDK only. */
export const BACKUPS_BUCKET = "backups";
/** A run is given up on after this long. */
const RUN_LIMIT_MS = 3 * 60 * 60_000;
/** The night's backup is tried this many times, an hour apart. */
const TRIES = 3;
/** Failed runs stay on the list this long. */
const FAILED_KEPT_MS = 14 * 24 * 60 * 60_000;
/** How often the export operation is asked whether it's done. */
const POLL_MS = 30_000;

const HOUR_MS = 60 * 60_000;

/** A reason in the owner's words. */
export class BackupFailed extends Error {}

/** Firestore Admin API, swapped out by the tests. */
export const backupTools = {
  wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.()),
  startExport,
  exportStatus,
};

/** An access token for the Firestore Admin API, from the service account. */
async function accessToken(env: Env): Promise<string> {
  const auth = new GoogleAuth({
    credentials: {
      client_email: env.FIREBASE_CLIENT_EMAIL,
      private_key: (env.FIREBASE_PRIVATE_KEY ?? "").replace(/\\n/g, "\n"),
    },
    scopes: ["https://www.googleapis.com/auth/datastore"],
  });
  const client = await auth.getClient();
  const token = await client.getAccessToken();
  if (!token.token) throw new BackupFailed("Couldn't get an access token for the backup.");
  return token.token;
}

const adminApi = (env: Env) => `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)`;

/** Starts a Firestore export into gs://<bucket>/backups/<id>/; returns the operation's name. */
async function startExport(env: Env, id: string): Promise<{ operation: string }> {
  const bucket = env.FIREBASE_STORAGE_BUCKET ?? `${env.FIREBASE_PROJECT_ID}.appspot.com`;
  const res = await fetch(`${adminApi(env)}:exportDocuments`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await accessToken(env)}`, "Content-Type": "application/json" },
    body: JSON.stringify({ outputUriPrefix: `gs://${bucket}/backups/${id}` }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const said = await res.text().catch(() => "");
    throw new BackupFailed(`Firestore wouldn't start the backup (${res.status}${said ? `: ${said.slice(0, 200)}` : ""}).`);
  }
  const body = (await res.json()) as { name?: string };
  if (!body.name) throw new BackupFailed("Firestore started the backup but didn't say where to watch it.");
  return { operation: body.name };
}

/** Whether an export operation is done, and what it wrote. */
async function exportStatus(env: Env, operation: string): Promise<{ done: boolean; error?: string }> {
  const res = await fetch(`https://firestore.googleapis.com/v1/${operation}`, {
    headers: { Authorization: `Bearer ${await accessToken(env)}` },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const said = await res.text().catch(() => "");
    throw new BackupFailed(`Firestore wouldn't say how the backup is going (${res.status}${said ? `: ${said.slice(0, 200)}` : ""}).`);
  }
  const body = (await res.json()) as { done?: boolean; error?: { message?: string }; response?: unknown };
  if (!body.done) return { done: false };
  if (body.error) return { done: true, error: body.error.message ?? "The export failed." };
  return { done: true };
}

// ---------------------------------------------------------------------------------------------
// This instance
// ---------------------------------------------------------------------------------------------

/** What a backup needs from this instance, or why it can't make one. */
function instanceOf(env: Env): Env | string {
  // One business per instance: a Firebase project holds one company's data, so an export never
  // hands one owner another's data. Only the service-account settings are needed.
  if (!env.FIREBASE_PROJECT_ID || !env.FIREBASE_CLIENT_EMAIL || !env.FIREBASE_PRIVATE_KEY) {
    return "Crewtavo makes backups where it runs its own Firebase project (a single company). This one isn't set up that way, so back it up in the Firebase console.";
  }
  return env;
}

class BackupStore {
  constructor(private readonly env: Env) {}

  private prefix(id: string) {
    return `backups/${id}/`;
  }

  /**
   * What's under a backup's id: files with their sizes. With an empty id, the backup ids
   * themselves (the folders under backups/), so tidy-up can find runs that died.
   */
  async list(id: string): Promise<Array<{ name: string; size: number | null }>> {
    if (!id) {
      const [files] = await firebaseBucket(this.env).getFiles({ prefix: "backups/" });
      const ids: string[] = [...new Set(files.map((f: any) => f.name.slice("backups/".length).split("/")[0]!).filter(Boolean))];
      return ids.map((name: string) => ({ name, size: null }));
    }
    const [files] = await firebaseBucket(this.env).getFiles({ prefix: this.prefix(id) });
    return files.map((f: any) => ({ name: f.name.slice(this.prefix(id).length), size: Number(f.metadata.size ?? Number.NaN) }));
  }

  /** Takes out every file under a backup's id. */
  async removeAll(id: string): Promise<void> {
    const [files] = await firebaseBucket(this.env).getFiles({ prefix: this.prefix(id) });
    await Promise.all(files.map((f: any) => f.delete({ ignoreNotFound: true })));
  }
}

// ---------------------------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------------------------

/**
 * Exports Firestore into Cloud Storage under the run's id and marks the run "ok", or marks it
 * "failed" with why and takes its files out. Resolves either way: true when the backup is good.
 */
async function runBackup(admin: Db, env: Env, id: string): Promise<boolean> {
  const store = new BackupStore(env);
  const started = Date.now();
  let operation: string | null = null;
  let stopped: string | null = null;
  const stop = (why: string) => {
    stopped ??= why;
  };
  const beat = setInterval(() => {
    void admin.from("backups").update({ heartbeat_at: new Date().toISOString() }).match({ id, status: "running" }).select("id").then(({ data, error }) => {
      if (!error && !data?.length) stop("Another Crewtavo server closed this backup while it was still being made.");
    });
  }, 30_000);
  const limit = setTimeout(() => stop("The backup took more than three hours, so Crewtavo stopped it."), RUN_LIMIT_MS);
  try {
    operation = (await backupTools.startExport(env, id)).operation;
    for (;;) {
      if (stopped) throw new BackupFailed(stopped);
      if (Date.now() - started > RUN_LIMIT_MS) throw new BackupFailed("The backup took more than three hours, so Crewtavo stopped it.");
      const status = await backupTools.exportStatus(env, operation);
      if (status.done) {
        if (status.error) throw new BackupFailed(`Firestore couldn't export the database (${status.error}).`);
        break;
      }
      await backupTools.wait(POLL_MS);
    }
    if (stopped) throw new BackupFailed(stopped);
    // Every file is where it should be before the run counts.
    const files = await store.list(id);
    const bytes = files.reduce((sum, f) => sum + (f.size ?? Number.NaN), 0);
    if (!files.length || !Number.isFinite(bytes)) throw new BackupFailed("Firestore said the backup finished, but there's nothing stored for it.");
    const { data, error } = await admin.from("backups").update({ status: "ok", finished_at: new Date().toISOString(), bytes, parts: files.length }).match({ id, status: "running" }).select("id");
    if (error) throw new BackupFailed(`The backup was made but couldn't be recorded (${error.message}).`);
    if (!data?.length) throw new BackupFailed("Another Crewtavo server closed this backup while it was still being made.");
    return true;
  } catch (error) {
    const why = error instanceof BackupFailed ? error.message : `Something went wrong while making the backup (${error instanceof Error ? error.message : String(error)}).`;
    if (!(error instanceof BackupFailed)) console.error("Backup failed", error);
    // Only a run still open is closed here; one another server closed keeps that server's reason.
    await admin.from("backups").update({ status: "failed", finished_at: new Date().toISOString(), error: why.slice(0, 500) }).match({ id, status: "running" });
    // Its files go now; if Storage can't be reached, the next tidy-up takes them (no "ok" row names them).
    await store.removeAll(id).catch(() => undefined);
    return false;
  } finally {
    clearInterval(beat);
    clearTimeout(limit);
  }
}

// ---------------------------------------------------------------------------------------------
// Keeping 7 daily and 4 weekly
// ---------------------------------------------------------------------------------------------

/**
 * Deletes the backups that aren't kept any more (backupsToKeep) and the failed runs' rows after two
 * weeks, then takes out any files in Storage that no good or running backup owns (a run that died,
 * or a delete that didn't finish). A row goes before its files, so a backup on the list always has
 * all of them. Safe to run twice.
 */
export async function tidyBackups(admin: Db, store: Pick<BackupStore, "list" | "removeAll">, timeZone: string, now = new Date()): Promise<number> {
  const { data: good, error } = await admin.from("backups").select("id, started_at").eq("status", "ok").order("started_at", { ascending: false }).limit(1000);
  if (error) throw new Error(error.message);
  const keep = backupsToKeep((good ?? []).map((b) => ({ id: b.id, startedAt: b.started_at })), timeZone);
  const expired = (good ?? []).filter((b) => !keep.has(b.id)).map((b) => b.id);
  let removed = 0;
  if (expired.length) {
    const { data: dropped, error: dropError } = await admin.from("backups").delete().in("id", expired).eq("status", "ok");
    if (dropError) throw new Error(dropError.message);
    removed += dropped?.length ?? expired.length;
  }
  const { data: failed, error: oldError } = await admin.from("backups").delete().eq("status", "failed").lt("started_at", new Date(now.getTime() - FAILED_KEPT_MS).toISOString());
  if (oldError) throw new Error(oldError.message);
  removed += failed?.length ?? 0;
  const folders = (await store.list("")).map((f) => f.name);
  const { data: live, error: liveError } = await admin.from("backups").select("id").in("status", ["ok", "running"]).limit(1000);
  if (liveError) throw new Error(liveError.message);
  const owned = new Set((live ?? []).map((b) => b.id));
  for (const folder of folders) {
    if (!owned.has(folder)) {
      await store.removeAll(folder);
      removed++;
    }
  }
  return removed;
}

// ---------------------------------------------------------------------------------------------
// The "backups" task
// ---------------------------------------------------------------------------------------------

/**
 * The instance's business: its time zone decides when the night is, and its owners hear what goes
 * wrong, with dates as its country writes them.
 */
async function theCompany(admin: Db): Promise<{ id: string; timezone: string; country?: string | null } | null> {
  const { data, error } = await admin.from("companies").select("id, timezone, country").order("created_at").limit(1);
  if (error) throw new Error(error.message);
  const company = data?.[0];
  return company ? { id: company.id, timezone: company.timezone || "UTC", country: company.country } : null;
}

/**
 * The "backups" task, every hour: makes the night's backup once it's past 2 in the morning where
 * the business is (and tries twice more, an hour apart, if it fails), tidies old ones away, and
 * tells the owners when backups have stopped. Does nothing where backups can't be made.
 */
export async function runBackups(env: Env, admin: Db, now = new Date()): Promise<Record<string, unknown>> {
  const instance = instanceOf(env);
  if (typeof instance === "string") return { skipped: "not an instance" };
  const company = await theCompany(admin);
  // Nothing to keep until the owner has set the business up.
  if (!company) return { skipped: "no business yet" };
  const { data: id, error } = await admin.rpc<string>("claim_backup", { p_kind: "nightly", p_since: backupNight(now, company.timezone).toISOString(), p_tries: TRIES });
  if (error) throw new Error(error.message);
  let made = 0;
  let failed = 0;
  let removed = 0;
  if (id) {
    if (await runBackup(admin, instance, id)) made++;
    else failed++;
    // Old ones go only after a new one is in, and by the server that made it.
    if (made) removed = await tidyBackups(admin, new BackupStore(instance), company.timezone, now);
  }
  const warned = await warnOwners(admin, company, now);
  return { made, failed, removed, warned };
}

/**
 * "Back up now": starts a run and returns its id; `finished` resolves when it's done. Refused while
 * another is running.
 */
export async function startBackup(env: Env, admin: Db): Promise<{ id: string; finished: Promise<unknown> }> {
  const instance = instanceOf(env);
  if (typeof instance === "string") throw new HttpError(409, instance);
  const { data: id, error } = await admin.rpc<string>("claim_backup", { p_kind: "manual" });
  if (error) throw new Error(error.message);
  if (!id) throw new HttpError(409, "A backup is being made right now. It shows here when it's done.");
  const finished = (async () => {
    if (!(await runBackup(admin, instance, id))) return;
    const company = await theCompany(admin);
    await tidyBackups(admin, new BackupStore(instance), company?.timezone ?? "UTC");
  })();
  return { id, finished };
}

// ---------------------------------------------------------------------------------------------
// What the owner sees, and hears
// ---------------------------------------------------------------------------------------------

type Row = { id: string; kind: string; status: string; started_at: string; finished_at: string | null; bytes: number | null; parts: number | null; error: string | null; warned_at: string | null };
const FIELDS = "id, kind, status, started_at, finished_at, bytes, error, warned_at";

async function rows(admin: Db, limit: number): Promise<Row[]> {
  const { data, error } = await admin.from("backups").select(FIELDS).order("started_at", { ascending: false }).limit(limit);
  if (error) throw new Error(error.message);
  return (data ?? []) as Row[];
}

const entry = (r: Row): BackupEntry => ({
  id: r.id,
  kind: r.kind === "manual" ? "manual" : "nightly",
  status: r.status === "ok" ? "ok" : r.status === "running" ? "running" : "failed",
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  bytes: r.status === "ok" && r.bytes !== null ? Number(r.bytes) : null,
  error: r.status === "failed" ? r.error ?? "It didn't finish." : null,
});

/** The backups there are, newest first: the good ones kept, the one being made, and the last two weeks' failures. */
export async function listBackups(admin: Db): Promise<BackupEntry[]> {
  return (await rows(admin, 100)).map(entry);
}

function summarize(list: Row[], now: Date): Omit<BackupStatus, "available" | "unavailable"> & { since: string | null } {
  const finished = list.filter((r) => r.status !== "running");
  const good = finished.find((r) => r.status === "ok");
  const last = finished[0];
  const lastRun = last ? { at: last.finished_at ?? last.started_at, ok: last.status === "ok", error: last.status === "ok" ? null : last.error ?? "It didn't finish." } : null;
  const since = list.length ? list[list.length - 1]!.started_at : null;
  const lastGoodAt = good?.started_at ?? null;
  return { running: list.some((r) => r.status === "running"), lastGoodAt, lastRun, since, warning: backupWarning({ lastGoodAt, lastRun, since }, now) };
}

/** GET /api/backups: whether backups are made here, when the last good one was, and how the last run went. */
export async function backupStatus(env: Env, admin: Db, now = new Date()): Promise<BackupStatus> {
  const instance = instanceOf(env);
  if (typeof instance === "string") return { available: false, unavailable: instance, running: false, lastGoodAt: null, lastRun: null, warning: null };
  const { since: _since, ...status } = summarize(await rows(admin, 100), now);
  return { available: true, unavailable: null, ...status };
}

/** "October 6" where the business is, the way its country writes it ("6 October" in the UK). */
const dayOf = (iso: string, company: { timezone: string; country?: string | null }) =>
  new Date(iso).toLocaleDateString(dateTag(company.country), { month: "long", day: "numeric", timeZone: company.timezone });

/**
 * Tells the owners, once, when the night's backup has failed every try, and when there's been no
 * good backup for BACKUP_STALE_HOURS (again after a week, while it lasts). What was told is marked
 * on the run it was about (warned_at), claimed in one update so two servers don't both tell.
 */
async function warnOwners(admin: Db, company: { id: string; timezone: string; country?: string | null }, now: Date): Promise<number> {
  const list = await rows(admin, 100);
  const { lastGoodAt, lastRun, since } = summarize(list, now);
  const latest = list.find((r) => r.status !== "running");
  if (!latest || !lastRun || (lastRun.ok && backupWarning({ lastGoodAt, lastRun, since }, now) === null)) return 0;
  const night = backupNight(now, company.timezone).getTime();
  const tonight = list.filter((r) => r.kind === "nightly" && r.status === "failed" && Date.parse(r.started_at) >= night);
  const stale = Boolean(lastGoodAt ?? since) && now.getTime() - Date.parse((lastGoodAt ?? since)!) > BACKUP_STALE_HOURS * HOUR_MS;
  let warning: { title: string; body: string } | null = null;
  if (tonight.length >= TRIES && !tonight.some((r) => r.warned_at)) {
    warning = {
      title: "Last night's database backup didn't work",
      body: `${latest.error ?? "It didn't finish."} Crewtavo tries again tomorrow night. ${lastGoodAt ? `Your last good backup is from ${dayOf(lastGoodAt, company)}.` : "There's no good backup yet."} Settings → Your data has Back up now.`,
    };
  } else if (stale && !list.some((r) => r.warned_at && now.getTime() - Date.parse(r.warned_at) < BACKUP_WARN_AGAIN_HOURS * HOUR_MS)) {
    warning = {
      title: "Crewtavo hasn't backed up its database for over two days",
      body: `${lastGoodAt ? `The last good backup is from ${dayOf(lastGoodAt, company)}.` : "No backup has worked yet."} Open Settings → Your data to see why, and press Back up now.`,
    };
  }
  if (!warning) return 0;
  const { data: mine, error } = await admin.from("backups").update({ warned_at: now.toISOString() }).eq("id", latest.id).is("warned_at", null).select("id");
  if (error) throw new Error(error.message);
  if (!mine?.length) return 0;
  // Owners only: Settings → Your data is theirs alone.
  const { data: owners, error: ownersError } = await admin.from("memberships").select("user_id").eq("company_id", company.id).eq("active", true).eq("role", "owner");
  if (ownersError) throw new Error(ownersError.message);
  if (!owners?.length) return 0;
  const { error: sendError } = await admin.from("notifications").insert(owners.map((o) => ({ company_id: company.id, user_id: o.user_id, kind: "hosting", title: warning.title, body: warning.body, link: "/settings?tab=data" })));
  if (sendError) throw new Error(sendError.message);
  return 1;
}

// ---------------------------------------------------------------------------------------------
// Download
// ---------------------------------------------------------------------------------------------

/**
 * A good backup as a restore manifest (JSON): the export's Cloud Storage prefix and the command
 * that restores it (scripts/restore-firestore.mjs). Firestore exports are a set of files, not one
 * .dump, so there is no single file to download any more.
 */
export async function openBackup(env: Env, admin: Db, id: string): Promise<{ name: string; bytes: number; body: ReadableStream<Uint8Array> }> {
  const instance = instanceOf(env);
  if (typeof instance === "string") throw new HttpError(409, instance);
  const { data: row, error } = await admin.from("backups").select("id, status, started_at, bytes, parts").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!row || row.status !== "ok" || !row.parts || !row.bytes) throw new HttpError(404, "That backup isn't there any more. Refresh the list.");
  const bucket = env.FIREBASE_STORAGE_BUCKET ?? `${env.FIREBASE_PROJECT_ID}.appspot.com`;
  const manifest = {
    crewtavo_backup: 1,
    id: row.id,
    started_at: row.started_at,
    bytes: Number(row.bytes),
    files: row.parts,
    project: env.FIREBASE_PROJECT_ID,
    bucket,
    prefix: `backups/${row.id}/`,
    restore: `node scripts/restore-firestore.mjs --project ${env.FIREBASE_PROJECT_ID} --prefix backups/${row.id}/`,
    note: "Restore this backup on the server with the command above (or gcloud firestore import). Auth users are not in a Firestore export; export them separately if the project is being rebuilt.",
  };
  const text = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
  const stamp = new Date(row.started_at).toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
  return {
    name: `crewtavo-backup-${stamp}.json`,
    bytes: text.byteLength,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(text);
        controller.close();
      },
    }),
  };
}
