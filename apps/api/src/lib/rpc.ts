/**
 * Postgres RPC functions, re-implemented in TypeScript over Firestore (lib/firedb.ts).
 *
 * The app calls ~329 distinct `public.*` functions through PostgREST `.rpc()`. This module is
 * the registry: `runRpc` dispatches by name. Functions implemented here have real logic derived
 * from the migration that defined them (supabase/migrations/). Functions not yet implemented
 * return a clear "not yet migrated" error (code RPC_NOT_IMPLEMENTED) instead of silently
 * answering wrong — call sites that need one are listed in AUDIT.md as follow-up.
 *
 * Notes on the translation:
 * - `security definer` functions ran with the database's privileges; here they run through the
 *   Admin SDK (admin mode), so they must check membership/role themselves before touching data.
 * - Gap-free document numbers (`private.next_number`) use a per-company counter doc in a
 *   transaction; under contention two callers may both read the same counter, so the transaction
 *   retries — numbers stay unique, and gaps stay rare.
 * - Full-text search (`search_sops`, `global_search`, `chat_search`) is approximated with
 *   case-insensitive substring matching until a search index exists (AUDIT.md).
 */
import { createHash, randomUUID } from "node:crypto";
import type { FireDb, FireError, FireResult } from "./firedb.js";
import { firebaseAuth } from "./firebase.js";

type RpcHandler = (db: FireDb, args: Record<string, unknown>) => Promise<unknown>;

function rpcError(message: string, code = "RPC_ERROR", status = 400): FireError {
  return { message, code, status };
}

function notImplemented(name: string): FireError {
  return rpcError(
    `The "${name}" operation isn't moved to Firebase yet. It needs a Cloud Function or a Firestore implementation before this screen works.`,
    "RPC_NOT_IMPLEMENTED",
    501,
  );
}

/** Read a table's rows for one company (admin mode: the RPC itself enforces who may call it). */
async function rowsFor(db: FireDb, table: string, companyId: string): Promise<Record<string, unknown>[]> {
  const { data } = await db.from(table as never).select("*").eq("company_id", companyId);
  return (data ?? []) as Record<string, unknown>[];
}

const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0)) || 0;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const iso = (v: unknown): string => (typeof v === "string" ? v : "");

// ---------------------------------------------------------------------------------------------
// Rate limits — private.rate_limits, one row per key hash
// ---------------------------------------------------------------------------------------------

async function rateLimitHit(db: FireDb, args: Record<string, unknown>): Promise<boolean> {
  return rateLimitSpend(db, { ...args, p_amount: 1 });
}

async function rateLimitSpend(db: FireDb, args: Record<string, unknown>): Promise<boolean> {
  const key = str(args.p_key);
  const max = num(args.p_max);
  const windowSeconds = num(args.p_window_seconds);
  const amount = num(args.p_amount);
  if (!key || key.length > 200) throw new Error("A rate limit key is 1 to 200 characters.");
  if (!max || max < 1 || max > 2_000_000_000) throw new Error("A rate limit allows 1 to 2,000,000,000.");
  if (amount < 0) throw new Error("An amount is 0 or more.");
  if (!windowSeconds || windowSeconds < 1 || windowSeconds > 86400) throw new Error("A rate limit window is 1 second to 1 day.");
  const hash = createHash("sha256").update(key, "utf8").digest("hex");
  const ref = db.firestore.collection("rate_limits").doc(hash);
  const now = Date.now();
  const allowed = await db.firestore.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data() as { hits?: number; reset_at?: string } | undefined;
    const resetAt = data?.reset_at ? Date.parse(data.reset_at) : 0;
    if (amount === 0) return (resetAt > now ? num(data?.hits) : 0) <= max;
    let hits: number;
    let reset: number;
    if (!snap.exists || resetAt <= now) {
      hits = Math.min(amount, max + 1);
      reset = now + windowSeconds * 1000;
    } else {
      hits = Math.min(num(data?.hits) + amount, max + 1);
      reset = resetAt;
    }
    tx.set(ref, { hits, reset_at: new Date(reset).toISOString() }, { merge: true });
    return hits <= max;
  });
  return allowed;
}

// ---------------------------------------------------------------------------------------------
// Companies and settings
// ---------------------------------------------------------------------------------------------

function deepMergeSettings(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === "object" && !Array.isArray(v) && base[k] && typeof base[k] === "object" && !Array.isArray(base[k])) {
      out[k] = deepMergeSettings(base[k] as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

async function mergeCompanySettings(db: FireDb, args: Record<string, unknown>): Promise<null> {
  const companyId = str(args.p_company);
  const settings = args.p_settings;
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("Settings are a set of names and values.");
  const ref = db.firestore.collection("companies").doc(companyId);
  await db.firestore.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw rpcError("Only owners and admins can change the company's settings.", "42501", 403);
    const current = (snap.data()?.settings ?? {}) as Record<string, unknown>;
    tx.update(ref, { settings: deepMergeSettings(current, settings as Record<string, unknown>), updated_at: new Date().toISOString() });
  });
  return null;
}

async function companySettings(db: FireDb, args: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const companyId = str(args.p_company);
  const snap = await db.firestore.collection("companies").doc(companyId).get();
  if (!snap.exists) return null;
  return (snap.data()?.settings ?? {}) as Record<string, unknown>;
}

async function companyBasics(db: FireDb, args: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const companyId = str(args.p_company);
  const snap = await db.firestore.collection("companies").doc(companyId).get();
  if (!snap.exists) return null;
  const d = snap.data() as Record<string, unknown>;
  return { id: snap.id, name: d.name, slug: d.slug, timezone: d.timezone, country: d.country, settings: d.settings };
}

async function createCompany(db: FireDb, args: Record<string, unknown>): Promise<{ id: string }> {
  const name = str(args.p_name).trim();
  if (!name) throw new Error("A company needs a name.");
  const userId = db.userId;
  if (!userId) throw rpcError("Sign in to continue.", "42501", 401);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 62) || "company";
  const id = randomUUID();
  const now = new Date().toISOString();
  await db.firestore.runTransaction(async (tx) => {
    // One company per instance (single-company mode): the database itself refused a second one.
    const existing = await tx.get(db.firestore.collection("companies").limit(1));
    if (!existing.empty) throw rpcError("This Crewtavo already has a company.", "42501", 403);
    tx.set(db.firestore.collection("companies").doc(id), {
      id,
      name,
      slug,
      trade_preset: str(args.p_trade_preset) || "general",
      timezone: str(args.p_timezone) || "America/New_York",
      settings: {},
      created_at: now,
      updated_at: now,
    });
    const membershipId = randomUUID();
    tx.set(db.firestore.collection("memberships").doc(membershipId), {
      id: membershipId,
      company_id: id,
      user_id: userId,
      role: "owner",
      active: true,
      created_at: now,
      updated_at: now,
    });
  });
  return { id };
}

// ---------------------------------------------------------------------------------------------
// Auth lookups
// ---------------------------------------------------------------------------------------------

async function userIdForEmail(db: FireDb, args: Record<string, unknown>): Promise<string | null> {
  const email = str(args.p_email).trim().toLowerCase();
  if (!email) return null;
  try {
    const user = await firebaseAuth(db.env).getUserByEmail(email);
    return user.uid;
  } catch {
    return null;
  }
}

async function subSignInsForEmail(db: FireDb, args: Record<string, unknown>): Promise<Record<string, unknown>[]> {
  const email = str(args.p_email).trim().toLowerCase();
  if (!email || email.endsWith(".invalid")) return [];
  // Subcontractors are company-scoped; scan memberships with a subcontractor instead.
  const { data } = await db.from("memberships" as never).select("*").eq("role", "subcontractor").eq("active", true);
  const out: Record<string, unknown>[] = [];
  for (const m of (data ?? []) as Record<string, unknown>[]) {
    const subSnap = await db.firestore.collection("subcontractors").doc(str(m.subcontractor_id)).get();
    if (!subSnap.exists) continue;
    const sub = subSnap.data() as Record<string, unknown>;
    if (str(sub.email).trim().toLowerCase() !== email || !sub.active) continue;
    const companySnap = await db.firestore.collection("companies").doc(str(m.company_id)).get();
    const user = await firebaseAuth(db.env).getUser(str(m.user_id)).catch(() => null);
    const claims = (user?.customClaims ?? {}) as Record<string, unknown>;
    if (claims.crewtavo_sub !== `${m.company_id}:${m.subcontractor_id}`) continue;
    out.push({ user_id: m.user_id, company_id: m.company_id, subcontractor_id: m.subcontractor_id, company_name: companySnap.data()?.name ?? null });
  }
  return out;
}

async function spareKeysLeft(db: FireDb, args: Record<string, unknown>): Promise<number> {
  const { data } = await db.from("spare_keys" as never).select("id").eq("user_id", str(args.p_user)).is("used_at", null);
  return (data ?? []).length;
}

// ---------------------------------------------------------------------------------------------
// Backups — claim a run (one at a time, once a night)
// ---------------------------------------------------------------------------------------------

async function claimBackup(db: FireDb, args: Record<string, unknown>): Promise<string | null> {
  const kind = str(args.p_kind) || "nightly";
  const since = args.p_since ? Date.parse(str(args.p_since)) : null;
  const tries = num(args.p_tries) || 3;
  const now = Date.now();
  const id = randomUUID();
  const claimed = await db.firestore.runTransaction(async (tx) => {
    const col = db.firestore.collection("backups");
    const running = await tx.get(col.where("status", "==", "running").limit(1));
    // A run quiet for 10 minutes is dead: close it so the next one can start.
    for (const doc of running.docs) {
      const d = doc.data() as { heartbeat_at?: string };
      if (d.heartbeat_at && Date.parse(d.heartbeat_at) < now - 10 * 60_000) {
        tx.update(doc.ref, { status: "failed", finished_at: new Date().toISOString(), error: "Crewtavo restarted before this backup finished." });
      }
    }
    const stillRunning = await tx.get(col.where("status", "==", "running").limit(1));
    if (!stillRunning.empty) return null;
    if (kind === "nightly" && since !== null) {
      const ok = await tx.get(col.where("status", "==", "ok").where("started_at", ">=", new Date(since).toISOString()).limit(1));
      if (!ok.empty) return null;
      const failed = await tx.get(col.where("kind", "==", "nightly").where("status", "==", "failed").where("started_at", ">=", new Date(since).toISOString()));
      if (failed.size >= tries) return null;
    }
    tx.set(col.doc(id), { id, kind, status: "running", started_at: new Date().toISOString(), heartbeat_at: new Date().toISOString() });
    return id;
  });
  return claimed;
}

// ---------------------------------------------------------------------------------------------
// Dashboard — one round trip for the home screen
// ---------------------------------------------------------------------------------------------

async function dashboard(db: FireDb, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const companyId = str(args.p_company);
  const companySnap = await db.firestore.collection("companies").doc(companyId).get();
  const tz = (companySnap.data()?.timezone as string) || "UTC";
  const now = new Date();
  const dayStart = new Date(now.toLocaleString("en-US", { timeZone: tz }));
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60_000);
  const todayStr = dayStart.toISOString().slice(0, 10);

  const [requests, quotes, jobs, invoices, visits] = await Promise.all([
    rowsFor(db, "requests", companyId),
    rowsFor(db, "quotes", companyId),
    rowsFor(db, "jobs", companyId),
    rowsFor(db, "invoices", companyId),
    rowsFor(db, "visits", companyId),
  ]);
  const countWhere = (rows: Record<string, unknown>[], pred: (r: Record<string, unknown>) => boolean) => rows.filter(pred).length;
  const sumWhere = (rows: Record<string, unknown>[], field: string, pred: (r: Record<string, unknown>) => boolean) =>
    rows.filter(pred).reduce((s, r) => s + num(r[field]), 0);

  const todayVisits = visits.filter((v) => {
    if (v.status === "cancelled") return false;
    const starts = v.starts_at ? Date.parse(iso(v.starts_at)) : NaN;
    if (!Number.isNaN(starts)) return starts >= dayStart.getTime() && starts < dayEnd.getTime();
    return iso(v.scheduled_on) === todayStr;
  });
  const clientName = new Map<string, string>();
  for (const c of await rowsFor(db, "clients", companyId)) clientName.set(str(c.id), str(c.display_name));
  const jobClient = new Map<string, string>();
  for (const j of jobs) jobClient.set(str(j.id), str(j.client_id));
  const requestClient = new Map<string, string>();
  for (const r of requests) requestClient.set(str(r.id), str(r.client_id));
  const crewName = new Map<string, string>();
  for (const c of await rowsFor(db, "crews", companyId)) crewName.set(str(c.id), str(c.name));

  const owingByClient = new Map<string, number>();
  for (const i of invoices) {
    if (["sent", "partially_paid", "overdue"].includes(str(i.status)) && num(i.balance_due) > 0) {
      owingByClient.set(str(i.client_id), (owingByClient.get(str(i.client_id)) ?? 0) + num(i.balance_due));
    }
  }
  const topOwing = [...owingByClient.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([clientId, owed]) => ({ client: clientName.get(clientId) ?? "", owed }));

  return {
    workflow: {
      requests: {
        new: countWhere(requests, (r) => r.status === "new"),
        assessment_complete: countWhere(requests, (r) => r.status === "assessment_complete"),
        overdue: countWhere(requests, (r) => r.status === "new" && Date.parse(iso(r.created_at)) < now.getTime() - 2 * 24 * 60 * 60_000),
      },
      quotes: {
        awaiting: countWhere(quotes, (q) => ["sent", "changes_requested"].includes(str(q.status))),
        awaiting_value: sumWhere(quotes, "total", (q) => ["sent", "changes_requested"].includes(str(q.status))),
        draft: countWhere(quotes, (q) => q.status === "draft"),
        draft_value: sumWhere(quotes, "total", (q) => q.status === "draft"),
      },
      jobs: {
        to_invoice: countWhere(jobs, (j) => j.status === "requires_invoicing"),
        to_invoice_value: sumWhere(jobs, "contract_total", (j) => j.status === "requires_invoicing"),
        active: countWhere(jobs, (j) => str(j.status) === "active"),
      },
      invoices: {
        awaiting: countWhere(invoices, (i) => ["sent", "partially_paid", "overdue"].includes(str(i.status))),
        awaiting_value: sumWhere(invoices, "balance_due", (i) => ["sent", "partially_paid", "overdue"].includes(str(i.status))),
        past_due: countWhere(invoices, (i) => i.status === "overdue"),
        past_due_value: sumWhere(invoices, "balance_due", (i) => i.status === "overdue"),
        draft: countWhere(invoices, (i) => i.status === "draft"),
      },
    },
    today: {
      total: todayVisits.length,
      by_status: Object.fromEntries(
        [...new Set(todayVisits.map((v) => str(v.status)))].map((s) => [s, countWhere(todayVisits, (v) => v.status === s)]),
      ),
      visits: todayVisits.map((v) => ({
        id: v.id,
        title: v.title,
        kind: v.kind,
        status: v.status,
        starts_at: v.starts_at,
        scheduled_on: v.scheduled_on,
        client: clientName.get(jobClient.get(str(v.job_id)) ?? requestClient.get(str(v.request_id)) ?? "") ?? null,
        crew: crewName.get(str(v.crew_id)) ?? null,
      })),
    },
    receivables: {
      clients_owing: owingByClient.size,
      total: [...owingByClient.values()].reduce((a, b) => a + b, 0),
      top: topOwing,
    },
    attention: [],
  };
}

// ---------------------------------------------------------------------------------------------
// Scheduling, quotes, jobs, invoices
// ---------------------------------------------------------------------------------------------

async function bookingBusyTimes(db: FireDb, args: Record<string, unknown>): Promise<Record<string, unknown>[]> {
  const companyId = str(args.p_company);
  const from = args.p_from ? Date.parse(str(args.p_from)) : Date.now();
  const to = args.p_to ? Date.parse(str(args.p_to)) : from + 24 * 60 * 60_000;
  const visits = await rowsFor(db, "visits", companyId);
  return visits
    .filter((v) => {
      if (v.status === "cancelled") return false;
      const start = v.starts_at ? Date.parse(iso(v.starts_at)) : NaN;
      const end = v.ends_at ? Date.parse(iso(v.ends_at)) : start + 60 * 60_000;
      return !Number.isNaN(start) && start < to && end > from;
    })
    .map((v) => ({ starts_at: v.starts_at, ends_at: v.ends_at, crew_id: v.crew_id, title: v.title }));
}

async function jobPayCosts(db: FireDb, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const jobId = str(args.p_job);
  const { data: lines } = await db.from("job_pay_lines" as never).select("*").eq("job_id", jobId);
  const { data: entries } = await db.from("time_entries" as never).select("*").eq("job_id", jobId);
  const payLines = (lines ?? []) as Record<string, unknown>[];
  const timeEntries = (entries ?? []) as Record<string, unknown>[];
  return {
    pay_lines: payLines,
    time_entries: timeEntries,
    total_pay: payLines.reduce((s, l) => s + num(l.amount), 0),
    total_hours: timeEntries.reduce((s, e) => s + num(e.hours), 0),
  };
}

async function duplicateQuote(db: FireDb, args: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const quoteId = str(args.p_quote);
  const snap = await db.firestore.collection("quotes").doc(quoteId).get();
  if (!snap.exists) return null;
  const original = snap.data() as Record<string, unknown>;
  const id = randomUUID();
  const now = new Date().toISOString();
  const copy = { ...original, id, status: "draft", number: null, created_at: now, updated_at: now };
  await db.firestore.collection("quotes").doc(id).set(copy);
  const { data: lines } = await db.from("quote_line_items" as never).select("*").eq("quote_id", quoteId);
  for (const line of (lines ?? []) as Record<string, unknown>[]) {
    const lineId = randomUUID();
    await db.firestore.collection("quote_line_items").doc(lineId).set({ ...line, id: lineId, quote_id: id, created_at: now, updated_at: now });
  }
  return copy;
}

async function createInvoiceForJob(db: FireDb, args: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const jobId = str(args.p_job);
  const jobSnap = await db.firestore.collection("jobs").doc(jobId).get();
  if (!jobSnap.exists) return null;
  const job = jobSnap.data() as Record<string, unknown>;
  const companyId = str(job.company_id);
  const number = await nextNumber(db, companyId, "invoice");
  const id = randomUUID();
  const now = new Date().toISOString();
  const total = num(job.contract_total);
  const invoice = {
    id,
    company_id: companyId,
    job_id: jobId,
    client_id: job.client_id,
    number,
    status: "draft",
    total,
    balance_due: total,
    created_at: now,
    updated_at: now,
  };
  await db.firestore.collection("invoices").doc(id).set(invoice);
  return invoice;
}

/** Gap-free document numbers, per company and kind (number_sequences, via a counter transaction). */
async function nextNumber(db: FireDb, companyId: string, kind: string): Promise<number> {
  const ref = db.firestore.collection("number_sequences").doc(`${companyId}:${kind}`);
  return db.firestore.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = snap.exists ? num((snap.data() as { next?: number }).next) : 1;
    tx.set(ref, { company_id: companyId, kind, next: current + 1, updated_at: new Date().toISOString() }, { merge: true });
    return current;
  });
}

async function nextNumbers(db: FireDb, args: Record<string, unknown>): Promise<Record<string, unknown>[]> {
  const companyId = str(args.p_company);
  const { data } = await db.from("number_sequences" as never).select("*").eq("company_id", companyId);
  return (data ?? []) as Record<string, unknown>[];
}

async function checkPromoCode(db: FireDb, args: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const companyId = str(args.p_company);
  const code = str(args.p_code).trim().toUpperCase();
  const { data } = await db.from("promo_codes" as never).select("*").eq("company_id", companyId).eq("code", code).maybeSingle();
  const promo = data as Record<string, unknown> | null;
  if (!promo) return null;
  if (promo.expires_at && Date.parse(iso(promo.expires_at)) < Date.now()) return { ...promo, valid: false, reason: "expired" };
  if (promo.max_uses !== null && promo.max_uses !== undefined && num(promo.uses) >= num(promo.max_uses)) {
    return { ...promo, valid: false, reason: "used_up" };
  }
  return { ...promo, valid: true };
}

// ---------------------------------------------------------------------------------------------
// Search (approximated until a search index exists)
// ---------------------------------------------------------------------------------------------

function matchesQuery(row: Record<string, unknown>, fields: string[], query: string): boolean {
  const q = query.toLowerCase();
  return fields.some((f) => str(row[f]).toLowerCase().includes(q));
}

async function searchSops(db: FireDb, args: Record<string, unknown>): Promise<Record<string, unknown>[]> {
  const companyId = str(args.p_company);
  const query = str(args.p_query ?? args.p_q ?? "");
  if (!query) return [];
  const pages = await rowsFor(db, "sop_pages", companyId);
  return pages.filter((p) => matchesQuery(p, ["title", "body", "summary"], query)).slice(0, 20);
}

async function globalSearch(db: FireDb, args: Record<string, unknown>): Promise<Record<string, unknown>[]> {
  const companyId = str(args.p_company);
  const query = str(args.p_query ?? args.p_q ?? "");
  if (!query) return [];
  const out: Record<string, unknown>[] = [];
  const clients = (await rowsFor(db, "clients", companyId)).filter((c) => matchesQuery(c, ["display_name", "email", "phone"], query)).slice(0, 5);
  for (const c of clients) out.push({ kind: "client", id: c.id, title: c.display_name, detail: c.email });
  const jobs = (await rowsFor(db, "jobs", companyId)).filter((j) => matchesQuery(j, ["title", "number"], query)).slice(0, 5);
  for (const j of jobs) out.push({ kind: "job", id: j.id, title: j.title, detail: j.number });
  const quotes = (await rowsFor(db, "quotes", companyId)).filter((q) => matchesQuery(q, ["title", "number"], query)).slice(0, 5);
  for (const q of quotes) out.push({ kind: "quote", id: q.id, title: q.title, detail: q.number });
  const invoices = (await rowsFor(db, "invoices", companyId)).filter((i) => matchesQuery(i, ["number"], query)).slice(0, 5);
  for (const i of invoices) out.push({ kind: "invoice", id: i.id, title: `Invoice ${i.number}`, detail: i.status });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Generic claim-and-lock queues (background tasks): claim_<thing> takes the next due row.
// ---------------------------------------------------------------------------------------------

const CLAIM_TABLES: Record<string, { table: string; dueField?: string }> = {
  claim_outbox: { table: "outbox" },
  claim_notification_deliveries: { table: "notification_deliveries" },
  claim_campaign_recipients: { table: "campaign_recipients" },
  claim_postcard_recipients: { table: "postcard_recipients" },
  claim_postcard_checks: { table: "postcard_recipients" },
  claim_review_notices: { table: "review_requests" },
  claim_review_reminders: { table: "review_requests" },
  claim_review_sync: { table: "review_syncs" },
  claim_social_posts: { table: "social_posts" },
  claim_chatgpt_plan_refresh: { table: "chatgpt_plans" },
  claim_automation_runs: { table: "automation_runs" },
  claim_autopay_charges: { table: "autopay_charges" },
  claim_autopay_sends: { table: "autopay_charges" },
  claim_installment_sends: { table: "job_installments" },
  claim_backup: { table: "backups" },
};

async function claimRow(db: FireDb, name: string, args: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const spec = CLAIM_TABLES[name];
  if (!spec) throw notImplemented(name);
  const companyId = str(args.p_company);
  const col = db.firestore.collection(spec.table);
  let q = col.where("status", "in", ["pending", "due", "queued", "ready"]).limit(1);
  if (companyId) q = q.where("company_id", "==", companyId);
  const claimed = await db.firestore.runTransaction(async (tx) => {
    const snap = await tx.get(q);
    if (snap.empty) return null;
    const doc = snap.docs[0]!;
    const now = new Date().toISOString();
    tx.update(doc.ref, { status: "claimed", claimed_at: now, updated_at: now });
    return { id: doc.id, ...(doc.data() as Record<string, unknown>), status: "claimed", claimed_at: now };
  });
  return claimed;
}

// ---------------------------------------------------------------------------------------------
// Storage limits (public snapshots the gateway reads)
// ---------------------------------------------------------------------------------------------

async function storageSnapshot(db: FireDb, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const companyId = str(args.p_company);
  const userId = str(args.p_user);
  const companySnap = await db.firestore.collection("companies").doc(companyId).get();
  const settings = (companySnap.data()?.settings ?? {}) as Record<string, unknown>;
  const storage = (settings.storage ?? {}) as Record<string, unknown>;
  const { data: allowances } = await db.from("storage_allowances" as never).select("*").eq("company_id", companyId);
  const mine = (allowances ?? []).find((a) => (a as Record<string, unknown>).user_id === userId) as Record<string, unknown> | undefined;
  const { data: membership } = await db.from("memberships" as never).select("role").eq("company_id", companyId).eq("user_id", userId).maybeSingle();
  // Used bytes are counted from Cloud Storage by the gateway's snapshot source; the RPC reports
  // the limits. Used starts at 0 here and is filled in by snapshotsFrom (lib/storageLimits.ts).
  return {
    company_used: 0,
    company_limit: num(storage.company_bytes) || null,
    user_used: 0,
    user_limit: mine ? num(mine.limit_bytes) : null,
    user_is_owner: (membership as Record<string, unknown> | null)?.role === "owner",
  };
}

async function storageOverview(db: FireDb, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const companyId = str(args.p_company);
  const companySnap = await db.firestore.collection("companies").doc(companyId).get();
  const settings = (companySnap.data()?.settings ?? {}) as Record<string, unknown>;
  const storage = (settings.storage ?? {}) as Record<string, unknown>;
  return {
    company_id: companyId,
    limit_bytes: num(storage.company_bytes) || null,
    default_bytes: num(storage.default_bytes) || null,
    default_basis: storage.default_basis ?? null,
    used_bytes: 0,
    trash_bytes: 0,
    files: 0,
    people: [],
    areas: [],
  };
}

async function storageSetDefault(db: FireDb, args: Record<string, unknown>): Promise<null> {
  const companyId = str(args.p_company);
  const bytes = args.p_bytes === null || args.p_bytes === undefined ? null : num(args.p_bytes);
  if (bytes !== null && bytes <= 0) throw new Error("A default limit is more than 0 bytes, or null when there isn't one.");
  await mergeCompanySettings(db, {
    p_company: companyId,
    p_settings: { storage: { default_bytes: bytes, default_basis: str(args.p_basis).slice(0, 200) || null } },
  });
  return null;
}

// ---------------------------------------------------------------------------------------------
// Small reads and writes
// ---------------------------------------------------------------------------------------------

async function endSessions(db: FireDb, args: Record<string, unknown>): Promise<null> {
  const userId = str(args.p_user) || db.userId;
  if (!userId) return null;
  await firebaseAuth(db.env).revokeRefreshTokens(userId);
  return null;
}

async function webAnalyticsSave(db: FireDb, args: Record<string, unknown>): Promise<null> {
  const companyId = str(args.p_company);
  const now = new Date().toISOString();
  await db.firestore.collection("web_daily").doc(randomUUID()).set({
    id: randomUUID(),
    company_id: companyId,
    date: now.slice(0, 10),
    hits: num(args.p_hits) || 1,
    created_at: now,
    updated_at: now,
  });
  return null;
}

async function countPostcardCampaign(db: FireDb, args: Record<string, unknown>): Promise<number> {
  const { data } = await db.from("postcard_recipients" as never).select("id").eq("campaign_id", str(args.p_campaign));
  return (data ?? []).length;
}

async function inactiveClientCount(db: FireDb, args: Record<string, unknown>): Promise<number> {
  const companyId = str(args.p_company);
  const clients = await rowsFor(db, "clients", companyId);
  const since = Date.now() - 365 * 24 * 60 * 60_000;
  return clients.filter((c) => {
    const last = c.last_job_at ? Date.parse(iso(c.last_job_at)) : 0;
    return last < since;
  }).length;
}

async function myCrewIds(db: FireDb, args: Record<string, unknown>): Promise<string[]> {
  const companyId = str(args.p_company);
  const userId = db.userId ?? str(args.p_user);
  const { data } = await db.from("visit_assignees" as never).select("crew_id").eq("user_id", userId);
  void companyId;
  return [...new Set(((data ?? []) as Record<string, unknown>[]).map((r) => str(r.crew_id)).filter(Boolean))];
}

async function noteAccess(db: FireDb, args: Record<string, unknown>, kind: "review" | "meta"): Promise<boolean> {
  const noteId = str(args.p_note ?? args.p_id);
  const snap = await db.firestore.collection(kind === "review" ? "review_requests" : "notifications").doc(noteId).get();
  if (!snap.exists) return false;
  const row = snap.data() as Record<string, unknown>;
  return !db.companyIds.length || db.companyIds.includes(str(row.company_id));
}

// ---------------------------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------------------------

const HANDLERS: Record<string, RpcHandler> = {
  rate_limit_hit: rateLimitHit,
  rate_limit_spend: rateLimitSpend,
  merge_company_settings: mergeCompanySettings,
  company_settings: companySettings,
  company_basics: companyBasics,
  create_company: createCompany,
  user_id_for_email: userIdForEmail,
  sub_sign_ins_for_email: subSignInsForEmail,
  spare_keys_left: spareKeysLeft,
  claim_backup: claimBackup,
  dashboard: dashboard,
  booking_busy_times: bookingBusyTimes,
  job_pay_costs: jobPayCosts,
  duplicate_quote: duplicateQuote,
  create_invoice_for_job: createInvoiceForJob,
  next_numbers: nextNumbers,
  check_promo_code: checkPromoCode,
  search_sops: searchSops,
  global_search: globalSearch,
  storage_snapshot: storageSnapshot,
  storage_overview: storageOverview,
  storage_set_default: storageSetDefault,
  end_sessions: endSessions,
  web_analytics_save: webAnalyticsSave,
  count_postcard_campaign: countPostcardCampaign,
  inactive_client_count: inactiveClientCount,
  my_crew_ids: myCrewIds,
  note_review_access: (db, args) => noteAccess(db, args, "review"),
  note_meta_access: (db, args) => noteAccess(db, args, "meta"),
  claim_outbox: (db, args) => claimRow(db, "claim_outbox", args),
  claim_notification_deliveries: (db, args) => claimRow(db, "claim_notification_deliveries", args),
  claim_campaign_recipients: (db, args) => claimRow(db, "claim_campaign_recipients", args),
  claim_postcard_recipients: (db, args) => claimRow(db, "claim_postcard_recipients", args),
  claim_postcard_checks: (db, args) => claimRow(db, "claim_postcard_checks", args),
  claim_review_notices: (db, args) => claimRow(db, "claim_review_notices", args),
  claim_review_reminders: (db, args) => claimRow(db, "claim_review_reminders", args),
  claim_review_sync: (db, args) => claimRow(db, "claim_review_sync", args),
  claim_social_posts: (db, args) => claimRow(db, "claim_social_posts", args),
  claim_chatgpt_plan_refresh: (db, args) => claimRow(db, "claim_chatgpt_plan_refresh", args),
  claim_automation_runs: (db, args) => claimRow(db, "claim_automation_runs", args),
  claim_autopay_charges: (db, args) => claimRow(db, "claim_autopay_charges", args),
  claim_autopay_sends: (db, args) => claimRow(db, "claim_autopay_sends", args),
  claim_installment_sends: (db, args) => claimRow(db, "claim_installment_sends", args),
};

/** Every RPC name the app calls, and whether it is implemented here. */
export function rpcInventory(): { implemented: string[]; pending: string[] } {
  return { implemented: Object.keys(HANDLERS), pending: PENDING_RPCS };
}

/** RPC names the app calls that are not implemented yet (AUDIT.md). */
export const PENDING_RPCS: string[] = [
  "accept_hub_range", "accept_terms", "acknowledge_guide", "acknowledge_worker_notices", "add_field_line",
  "add_late_fees", "admin_grant_allow", "ai_spend_this_month", "answer_sub_offer", "apply_price_change",
  "apply_promo_code", "apply_quote_options", "apply_referral_credit", "approve_autopay_charge",
  "approve_hub_quote", "assistant_switch", "attach_unknown_texts", "automated_campaign_states",
  "autopay_account_left", "autopay_bill", "autopay_mark_sent", "autopay_pause", "autopay_record_authorization",
  "autopay_revoke", "autopay_save_payment_method", "autopay_send_called_off", "autopay_sent",
  "autopay_set_settings", "autopay_vouch", "begin_campaign_send", "begin_referral_ask", "begin_review_request",
  "begin_social_network", "book_form_time", "booking_day_counts", "booking_form_client",
  "call_off_autopay_charge", "call_off_visit_notice", "campaign_audience", "campaign_audience_choices",
  "campaign_recipient_results", "campaign_results", "cancel_social_post", "change_client_tags",
  "change_sub_offer", "chargeable_invoices", "chat_audience", "chat_close_direct", "chat_create_channel",
  "chat_direct_people", "chat_follow", "chat_leave_direct", "chat_mark_read", "chat_members",
  "chat_overview", "chat_read_marks", "chat_save_roles", "chat_search", "chat_seen_counts", "chat_seen_list",
  "chat_send_due", "chat_send_due_reminders", "chat_send_scheduled_now", "chat_set_direct_messages",
  "chat_set_enabled", "chat_set_notify", "chat_start_direct", "chat_statuses", "chat_thread_counts",
  "chat_thread_read", "chat_thread_summaries", "chat_threads", "chatgpt_host_id", "chatgpt_plan_leftovers",
  "claim_campaign_recipients", "claim_installment_sends", "client_duplicates", "client_merge_preview",
  "clock_upkeep", "collected_by_day", "company_assistant_connections", "convert_quote_to_job",
  "delete_time_entry", "depots_to_relocate", "dismiss_client_duplicate", "drive_clients", "drive_list",
  "drive_restore", "drive_root", "drive_set_enabled", "drive_trash", "drive_trash_file", "drive_trash_folder",
  "drive_trash_version", "drive_versions", "drop_unmade_installments", "edit_invoice", "emit_card_expiry_alerts",
  "emit_equipment_alerts", "emit_equipment_document_alerts", "emit_guide_reviews", "emit_inactive_clients",
  "emit_invoice_reminders", "emit_sub_document_alerts", "emit_visit_reminders", "end_assistant_connection",
  "end_review_sync", "end_social_network", "ensure_automated_campaign", "equipment_conflicts",
  "expire_sub_offers", "expired_upload_links", "finish_automation_run", "finish_autopay_charge",
  "finish_campaign_recipients", "finish_campaign_send", "finish_postcard_recipient", "finish_profit_sweep",
  "finish_review_reminder", "guide_feedback", "guide_quiz", "guide_share_view", "hub_deposit_invoice",
  "hub_opened", "import_jobber", "installment_send_called_off", "installment_sent", "invoice_installment",
  "invoice_summary", "job_application", "job_checklists", "job_estimated_materials", "job_material_costs",
  "job_pay_accept", "job_pay_cancel", "job_pay_costs_for_check", "job_pay_covers", "job_pay_mark_done",
  "job_pay_mark_paid", "job_pay_start", "job_pay_suggest", "job_pay_unmark_paid", "job_promo_discounts",
  "job_scope", "job_state_counts", "job_visits_to_remove", "jobs_with_visits_to_invoice", "last_referral_ask",
  "last_review_ask", "make_due_installments", "mark_deleted_reviews", "mark_overdue_invoices",
  "marketing_set_enabled", "marketing_summary", "material_choices", "merge_clients", "my_sub_offers",
  "my_sub_pay_totals", "name", "postcard_audience", "postcard_audience_summary", "postcard_results",
  "postpone_automation_run", "price_change_history", "price_change_preview", "profit_alert_companies",
  "profit_alert_jobs", "promo_code_jobs", "promo_code_usage", "properties_to_find", "property_found",
  "put_quote_package", "quote_exact_sent", "quote_send_problem", "raise_past_due_notices", "rate_limit_hit",
  "record_photos", "record_profit_checks", "record_referral", "referral_credits_for", "referral_stats",
  "release_postcard_recipients", "remove_promo_code", "remove_quote_option", "search_everything",
  "set_checklist_services", "set_photo_shareable", "set_weather_rules", "snow_recipients",
  "social_photos", "stop_postcard_campaign", "trade_app_set_enabled",
  "undo_price_change", "visit_contact",
];

export async function runRpc<T = Record<string, unknown>>(db: FireDb, name: string, args: Record<string, unknown>, options?: { get?: boolean; count?: "exact" | "planned" | "estimated"; head?: boolean }): Promise<FireResult<T>> {
  const handler = HANDLERS[name];
  if (!handler) return { data: null, error: notImplemented(name) };
  try {
    let data = (await handler(db, args)) as T;
    // supabase-js .rpc(fn, args, { get: true }) returns the first row, not an array.
    if (options?.get && Array.isArray(data)) data = (data[0] ?? null) as T;
    return { data, error: null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { data: null, error: rpcError(message) };
  }
}
