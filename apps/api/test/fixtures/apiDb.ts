/**
 * A small stand-in for the database for the API key and webhook tests (apiV1.test.ts,
 * webhooks.test.ts): the filters, the ordering, the API's cursor filter (or()), inserts that get an
 * id, counts, and the functions the routes call (`rpc`, the test's own). rate_limit_hit allows
 * unless `limited`. A token's person is `people[token]`; any other token isn't a sign-in.
 */
type Row = Record<string, any>;
type RpcResult = { data?: unknown; error?: Row | null };

/** What the database fills in on an insert (20261211120000_api_keys_and_webhooks.sql). */
const DEFAULTS: Record<string, Row> = {
  api_keys: { level: "read", areas: [], last_used_at: null, revoked_at: null, revoked_by: null },
  webhook_endpoints: { description: null, enabled: true, disabled_at: null, disabled_reason: null, failing_since: null, consecutive_failures: 0, last_success_at: null },
  webhook_events: { object_id: null, data: null },
  webhook_deliveries: { manual: false, status: "pending", attempts: 0, last_attempt_at: null, delivered_at: null, response_status: null, response_body: null, error: null, duration_ms: null },
};

let made = 0;
const newId = () => `00000000-0000-4000-a000-${String(++made).padStart(12, "0")}`;

export function apiDb(tables: Record<string, Row[]>, rpc: Record<string, (args: Row) => RpcResult> = {}, people: Record<string, string> = {}) {
  const calls: Array<{ fn: string; args: Row }> = [];
  // Times compare as times, whatever their format (Postgres's +00:00 or toISOString's Z), as in the database.
  const time = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) ? Date.parse(v) : null);
  const compare = (a: unknown, b: unknown) => {
    const [x, y] = [time(a), time(b)];
    if (x !== null && y !== null) return x < y ? -1 : x > y ? 1 : 0;
    return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
  };

  // The cursor's filter, as listObjects writes it: col.op."t",and(col.eq."t",id.op.x)
  const orFilter = (text: string) => {
    const m = /^(\w+)\.(gt|lt)\."([^"]+)",and\(\w+\.eq\."[^"]+",id\.(?:gt|lt)\.([0-9a-f-]+)\)$/.exec(text);
    if (!m) throw new Error(`unexpected or(): ${text}`);
    const [, column, opName, t, after] = m as unknown as [string, string, string, string, string];
    const sign = opName === "gt" ? 1 : -1;
    return (r: Row) => compare(r[column], t) * sign > 0 || (r[column] === t && compare(r.id, after) * sign > 0);
  };

  const from = (table: string) => {
    const rows = (tables[table] ??= []);
    const filters: Array<(r: Row) => boolean> = [];
    const sorts: Array<{ column: string; ascending: boolean }> = [];
    let max = Infinity;
    let op: "select" | "update" | "insert" | "delete" = "select";
    let patch: Row = {};
    let added: Row[] = [];
    let counting = false;
    let head = false;
    const run = (): { data: unknown; error: null; count?: number } => {
      if (op === "insert") return { data: added.map((r) => ({ ...r })), error: null };
      let found = rows.filter((r) => filters.every((f) => f(r)));
      if (counting && head) return { data: null, error: null, count: found.length };
      for (const s of [...sorts].reverse()) found = [...found].sort((a, b) => compare(a[s.column], b[s.column]) * (s.ascending ? 1 : -1));
      found = found.slice(0, max);
      if (op === "update") found.forEach((r) => Object.assign(r, patch));
      if (op === "delete") found.forEach((r) => rows.splice(rows.indexOf(r), 1));
      return { data: found.map((r) => ({ ...r })), error: null, ...(counting ? { count: found.length } : {}) };
    };
    const first = () => {
      const out = run();
      return { data: (out.data as Row[] | null)?.[0] ?? null, error: null };
    };
    const q: Row = {
      select: (_columns?: string, options?: { count?: string; head?: boolean }) => {
        counting = Boolean(options?.count);
        head = Boolean(options?.head);
        return q;
      },
      eq: (column: string, value: unknown) => (filters.push((r) => r[column] === value), q),
      is: (column: string, value: unknown) => (filters.push((r) => (r[column] ?? null) === value), q),
      in: (column: string, values: unknown[]) => (filters.push((r) => values.includes(r[column])), q),
      ilike: (column: string, pattern: string) => (filters.push((r) => String(r[column] ?? "").toLowerCase() === pattern.replace(/\\(.)/g, "$1").toLowerCase()), q),
      gte: (column: string, value: string) => (filters.push((r) => compare(r[column], value) >= 0), q),
      or: (text: string) => (filters.push(orFilter(text)), q),
      order: (column: string, o?: { ascending?: boolean }) => (sorts.push({ column, ascending: o?.ascending ?? true }), q),
      limit: (n: number) => ((max = n), q),
      update: (next: Row) => ((op = "update"), (patch = next), q),
      delete: () => ((op = "delete"), q),
      insert: (row: Row | Row[]) => {
        op = "insert";
        const now = new Date().toISOString();
        added = [row].flat().map((r) => ({ id: newId(), created_at: now, ...(table === "webhook_deliveries" ? { run_after: now } : {}), ...DEFAULTS[table], ...r }));
        rows.push(...added);
        return q;
      },
      maybeSingle: async () => first(),
      single: async () => first(),
      then: (resolve: (r: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
    };
    return q;
  };

  const db = {
    tables,
    calls,
    limited: false,
    from,
    auth: {
      getClaims: async (token: string) =>
        people[token]
          ? { data: { claims: { sub: people[token], session_id: "s1" } }, error: null }
          : { data: null, error: { message: "invalid JWT: unable to parse or verify signature, token is malformed" } },
    },
    rpc: async (fn: string, args: Row = {}) => {
      calls.push({ fn, args });
      if (fn === "rate_limit_hit") return { data: !db.limited, error: null };
      const handler = rpc[fn];
      if (!handler) return { data: null, error: { message: `no function ${fn}` } };
      const out = handler(args);
      return { data: out.data ?? null, error: out.error ?? null };
    },
  };
  return db;
}

export type ApiDb = ReturnType<typeof apiDb>;
