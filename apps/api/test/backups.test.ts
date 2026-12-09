/**
 * Backups on Firebase (services/backups.ts, routes/backups.ts): the nightly task (claiming one
 * run, exporting Firestore, marking it good only when the files are stored, tidying up, telling
 * the owners), and the owner's routes. The Firestore export is stood in for (backupTools), the
 * bucket is a small stand-in (lib/firebase mocked), and the database is a small stand-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import type { Env } from "../src/env";
import type { Db } from "../src/lib/supabase";
import { backupStatus, backupTools, listBackups, openBackup, runBackups, startBackup, tidyBackups } from "../src/services/backups";

const current = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("../src/lib/supabase", async (original) => ({
  ...(await original<typeof import("../src/lib/supabase")>()),
  adminClient: () => current.db,
  userClient: () => current.db,
}));

// The bucket, as BackupStore reads it: files under a prefix, each deletable.
const bucketFiles = vi.hoisted(() => ({ files: [] as Array<{ name: string; size: number }> }));
vi.mock("../src/lib/firebase", async (original) => ({
  ...(await original<typeof import("../src/lib/firebase")>()),
  firebaseBucket: () => ({
    getFiles: async ({ prefix }: { prefix: string }) => [
      bucketFiles.files
        .filter((f) => f.name.startsWith(prefix))
        .map((f) => ({ name: f.name, metadata: { size: String(f.size) }, delete: async () => {
          bucketFiles.files = bucketFiles.files.filter((x) => x.name !== f.name);
        } })),
    ],
  }),
}));

const env = {
  FIREBASE_PROJECT_ID: "crewtavo-test",
  FIREBASE_CLIENT_EMAIL: "firebase-adminsdk@test.iam.gserviceaccount.com",
  FIREBASE_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----\n",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  CREWTAVO_SINGLE_COMPANY: "1",
} as unknown as Env;

const CO = "0b0a0000-0000-4000-8000-000000000001";
const OWNER = "00000000-0000-4000-8000-0000000000aa";
const ADMIN = "00000000-0000-4000-8000-0000000000bb";
const NOW = new Date("2026-11-12T09:25:00Z"); // 3:25 in the morning in Chicago

type Row = Record<string, any>;

/** A stand-in for the database: the few tables and filters the backups use, and claim_backup. */
function fakeDb(tables: Record<string, Row[]>) {
  let n = 0;
  const from = (table: string) => {
    const rows = (tables[table] ??= []);
    const filters: Array<(r: Row) => boolean> = [];
    let action: "select" | "update" | "delete" | "insert" = "select";
    let patch: Row = {};
    let sort: { column: string; ascending: boolean } | null = null;
    let max = Infinity;
    const run = () => {
      if (action === "insert") return { data: null, error: null };
      let found = rows.filter((r) => filters.every((f) => f(r)));
      if (sort) found = [...found].sort((a, b) => (a[sort!.column] < b[sort!.column] ? -1 : a[sort!.column] > b[sort!.column] ? 1 : 0) * (sort!.ascending ? 1 : -1));
      found = found.slice(0, max);
      if (action === "update") found.forEach((r) => Object.assign(r, patch));
      if (action === "delete") found.forEach((r) => rows.splice(rows.indexOf(r), 1));
      return { data: found.map((r) => ({ ...r })), error: null };
    };
    const q: Row = {
      select: () => q,
      insert: (added: Row | Row[]) => {
        action = "insert";
        rows.push(...[added].flat());
        return q;
      },
      update: (next: Row) => ((action = "update"), (patch = next), q),
      delete: () => ((action = "delete"), q),
      eq: (column: string, value: unknown) => (filters.push((r) => r[column] === value), q),
      match: (want: Row) => (filters.push((r) => Object.entries(want).every(([k, v]) => r[k] === v)), q),
      in: (column: string, values: unknown[]) => (filters.push((r) => values.includes(r[column])), q),
      is: (column: string, value: unknown) => (filters.push((r) => (r[column] ?? null) === value), q),
      lt: (column: string, value: string) => (filters.push((r) => r[column] < value), q),
      order: (column: string, options?: { ascending?: boolean }) => ((sort = { column, ascending: options?.ascending ?? true }), q),
      limit: (count: number) => ((max = count), q),
      maybeSingle: async () => ({ data: run().data?.[0] ?? null, error: null }),
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
    };
    return q;
  };
  const db = {
    from,
    auth: { getClaims: async (token: string) => ({ data: { claims: { sub: token === "admin" ? ADMIN : OWNER, session_id: "s1" } }, error: null }) },
    rpc: async (name: string, args: Row) => {
      if (name !== "claim_backup") return { data: null, error: { message: `unexpected ${name}` } };
      const backups = (tables.backups ??= []);
      // As the RPC: one at a time, tonight's once, and three tries a night.
      if (backups.some((b) => b.status === "running")) return { data: null, error: null };
      if (args.p_kind === "nightly") {
        if (backups.some((b) => b.status === "ok" && b.started_at >= args.p_since)) return { data: null, error: null };
        if (backups.filter((b) => b.kind === "nightly" && b.status === "failed" && b.started_at >= args.p_since).length >= (args.p_tries ?? 3)) return { data: null, error: null };
      }
      const id = `00000000-0000-4000-9000-${String(++n).padStart(12, "0")}`;
      backups.push({ id, kind: args.p_kind, status: "running", started_at: new Date(NOW.getTime() + n).toISOString(), finished_at: null, bytes: null, parts: null, error: null, warned_at: null });
      return { data: id, error: null };
    },
  };
  return { db: db as unknown as Db, tables };
}

const company = { id: CO, name: "Green Lawn", timezone: "America/Chicago", created_at: "2026-10-01T00:00:00Z" };
const people = () => ({
  companies: [company],
  memberships: [
    { company_id: CO, user_id: OWNER, role: "owner", role_id: null, active: true, subcontractor_id: null },
    { company_id: CO, user_id: ADMIN, role: "admin", role_id: null, active: true, subcontractor_id: null },
  ],
  profiles: [{ user_id: OWNER, email: "pat@greenlawn.example", full_name: "Pat Owner" }],
});
const good = (id: string, startedAt: string, extra: Row = {}): Row => ({ id, kind: "nightly", status: "ok", started_at: startedAt, finished_at: startedAt, bytes: 10, parts: 1, error: null, warned_at: null, ...extra });

const tools = { ...backupTools };
beforeEach(() => {
  bucketFiles.files = [];
  backupTools.wait = async () => undefined;
  backupTools.startExport = async (_env: Env, id: string) => {
    bucketFiles.files.push({ name: `backups/${id}/all_namespaces_all_kinds.export_metadata`, size: 100 });
    bucketFiles.files.push({ name: `backups/${id}/all_namespaces_all_kinds_0.export_metadata`, size: 50 });
    return { operation: `projects/crewtavo-test/databases/(default)/operations/${id}` };
  };
  backupTools.exportStatus = async () => ({ done: true });
});
afterEach(() => {
  Object.assign(backupTools, tools);
});

describe("runBackups", () => {
  it("exports Firestore and marks the run good when the files are stored", async () => {
    const { db, tables } = fakeDb(people());
    const result = await runBackups(env, db, NOW);
    expect(result.made).toBe(1);
    const row = tables.backups![0]!;
    expect(row.status).toBe("ok");
    expect(row.bytes).toBe(150);
    expect(row.parts).toBe(2);
  });

  it("marks the run failed and takes its files out when the export fails", async () => {
    backupTools.exportStatus = async () => ({ done: true, error: "The export failed." });
    const { db, tables } = fakeDb(people());
    const result = await runBackups(env, db, NOW);
    expect(result.failed).toBe(1);
    expect(tables.backups![0]!.status).toBe("failed");
    expect(bucketFiles.files).toEqual([]);
  });

  it("makes nothing when there's no business yet", async () => {
    const { db } = fakeDb({ companies: [], memberships: [], profiles: [] });
    expect(await runBackups(env, db, NOW)).toEqual({ skipped: "no business yet" });
  });

  it("makes nothing where Firebase isn't configured", async () => {
    const { db } = fakeDb(people());
    const bare = { ENCRYPTION_KEY: env.ENCRYPTION_KEY } as unknown as Env;
    expect(await runBackups(bare, db, NOW)).toEqual({ skipped: "not an instance" });
  });
});

describe("tidyBackups", () => {
  it("keeps the newest of each day and week, and takes out folders no backup owns", async () => {
    const { db, tables } = fakeDb({
      ...people(),
      backups: [
        good("keep-new", "2026-11-11T08:00:00Z"),
        // Seven newer days than drop-old, so it falls out of the 7 daily keeps; four
        // newer weeks, so its week falls out of the 4 weekly keeps too.
        good("day-2", "2026-11-02T08:00:00Z"),
        good("day-3", "2026-11-03T08:00:00Z"),
        good("day-4", "2026-11-04T08:00:00Z"),
        good("day-5", "2026-11-05T08:00:00Z"),
        good("day-6", "2026-11-06T08:00:00Z"),
        good("day-7", "2026-11-07T08:00:00Z"),
        good("day-8", "2026-11-08T08:00:00Z"),
        good("week-1", "2026-09-13T08:00:00Z"),
        good("week-2", "2026-09-20T08:00:00Z"),
        good("week-3", "2026-09-27T08:00:00Z"),
        good("week-4", "2026-10-04T08:00:00Z"),
        good("drop-old", "2026-09-06T08:00:00Z"),
        { id: "failed-old", kind: "nightly", status: "failed", started_at: "2026-10-01T08:00:00Z", finished_at: "2026-10-01T08:05:00Z", bytes: null, parts: null, error: "boom", warned_at: null },
      ],
    });
    bucketFiles.files = [
      { name: "backups/keep-new/all_namespaces_all_kinds.export_metadata", size: 10 },
      { name: "backups/orphan/all_namespaces_all_kinds.export_metadata", size: 10 },
    ];
    const store = {
      list: async (id: string) =>
        id
          ? bucketFiles.files.filter((f) => f.name.startsWith(`backups/${id}/`)).map((f) => ({ name: f.name.slice(`backups/${id}/`.length), size: f.size }))
          : [...new Set(bucketFiles.files.map((f) => f.name.split("/")[1]!))].map((name) => ({ name, size: null })),
      removeAll: async (id: string) => {
        bucketFiles.files = bucketFiles.files.filter((f) => !f.name.startsWith(`backups/${id}/`));
      },
    };
    const removed = await tidyBackups(db, store, "America/Chicago", NOW);
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(tables.backups!.map((b) => b.id)).not.toContain("drop-old");
    expect(tables.backups!.map((b) => b.id)).not.toContain("failed-old");
    expect(bucketFiles.files.map((f) => f.name)).not.toContain("backups/orphan/all_namespaces_all_kinds.export_metadata");
  });
});

describe("what the owner sees", () => {
  it("lists backups newest first and reports the last good one", async () => {
    const { db } = fakeDb({ ...people(), backups: [good("a", "2026-11-11T08:00:00Z"), good("b", "2026-11-10T08:00:00Z")] });
    const list = await listBackups(db);
    expect(list.map((b) => b.id)).toEqual(["a", "b"]);
    const status = await backupStatus(env, db, NOW);
    expect(status.available).toBe(true);
    expect(status.lastGoodAt).toBe("2026-11-11T08:00:00Z");
  });

  it("says backups aren't available where Firebase isn't configured", async () => {
    const { db } = fakeDb(people());
    const bare = { ENCRYPTION_KEY: env.ENCRYPTION_KEY } as unknown as Env;
    const status = await backupStatus(bare, db, NOW);
    expect(status.available).toBe(false);
    expect(status.unavailable).toMatch(/Firebase/);
  });

  it("downloads a good backup as a restore manifest", async () => {
    const { db } = fakeDb({ ...people(), backups: [good("a", "2026-11-11T08:00:00Z", { bytes: 150, parts: 2 })] });
    const file = await openBackup(env, db, "a");
    expect(file.name).toMatch(/^crewtavo-backup-.*\.json$/);
    const text = await new Response(file.body).text();
    const manifest = JSON.parse(text) as Record<string, unknown>;
    expect(manifest.prefix).toBe("backups/a/");
    expect(String(manifest.restore)).toContain("restore-firestore");
  });
});

describe("routes", () => {
  it("GET /api/backups answers the owner", async () => {
    const { db } = fakeDb({ ...people(), backups: [good("a", "2026-11-11T08:00:00Z")] });
    current.db = db;
    const res = await app.fetch(new Request("http://127.0.0.1:8080/api/backups", { headers: { Authorization: "Bearer owner", "X-Company-Id": CO } }), env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.available).toBe(true);
  });
});
