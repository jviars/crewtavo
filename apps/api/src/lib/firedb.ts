/**
 * Firestore-backed replacement for the Supabase/PostgREST query builder.
 *
 * The codebase talks to the database through a PostgREST-shaped client (see the old
 * lib/supabase.ts): `db.from("jobs").select("id, title").eq("company_id", id)` and
 * `.rpc("name", args)`. This module implements that same surface on Firestore so the
 * ~2,500 query sites in apps/api and apps/web keep working unchanged:
 *
 *   - one Firestore collection per Postgres table (see lib/fireSchema.ts), document id
 *     = the row's `id` (string uuids as-is; numeric serial ids as their decimal string;
 *     tables without an `id` column get a random doc id)
 *   - column names = Postgres column names; JSONB columns are Firestore maps
 *   - embedded selects (`client:clients(display_name)`, `pay:job_pay!inner(status)`)
 *     are resolved with secondary reads through the FK map in lib/fireSchema.ts
 *   - `userClient` scoping replaces Postgres RLS: user-mode queries are automatically
 *     restricted to the caller's companies (see FireDb scoping below); admin mode has
 *     no scoping, exactly like the old service-role client
 *   - errors use the same codes the old code maps in lib/http.ts `dbError()`:
 *     PGRST116 (single/maybeSingle), 23505 (duplicate), 42501 (not allowed),
 *     23503 (missing reference), 23514 (value not allowed), 22P02 (bad input)
 *
 * Firestore limits this works around (documented in AUDIT.md): no joins (emulated),
 * no LIKE (in-memory), one inequality field per query (extra filters in memory),
 * `in` takes at most 10 values (chunked), composite indexes are needed for
 * order-by-plus-filter combos (firestore.indexes.json lists the common ones).
 */
import { randomUUID } from "node:crypto";
import type { Firestore, Query, DocumentData, CollectionReference } from "firebase-admin/firestore";
import { FieldValue } from "firebase-admin/firestore";
import type { Database } from "@crewtavo/core";
import type { Env } from "../env";
import { FIRE_TABLES, type TableMeta } from "./fireSchema";
import { FireStorage } from "./firestorage.js";
import { FireAuth } from "./fireauth.js";

/** Tables and views, by name. Views (due_invoices, equipment_due, …) read from a Firestore
 * collection of the same name; nothing materialises them yet, so they read empty until a
 * materialisation step is added (see AUDIT.md) — but the query no longer crashes. */
type Tables = Database["public"]["Tables"];
type Views = Database["public"]["Views"];
export type TableName = keyof (Tables & Views) & string;
export type RowOf<T extends TableName> = T extends keyof Tables ? Tables[T]["Row"] : T extends keyof Views ? Views[T]["Row"] : Record<string, unknown>;
export type InsertOf<T extends TableName> = T extends keyof Tables ? Tables[T]["Insert"] : Record<string, unknown>;
export type UpdateOf<T extends TableName> = T extends keyof Tables ? Tables[T]["Update"] : Record<string, unknown>;

/** PostgREST-shaped error, so lib/http.ts dbError() keeps mapping it the same way. */
export interface FireError {
  message: string;
  code?: string;
  details?: string;
  hint?: string;
  /** HTTP status for the error, mirroring supabase-js's PostgrestError.status. */
  status?: number;
}

/**
 * PostgREST-shaped result, as a discriminated union exactly like supabase-js's
 * PostgrestResponse: checking `error` narrows `data` to non-null, so call sites that
 * throw on error can use `data` directly afterwards.
 */
export type FireResult<T> =
  | { data: T; error: null; count?: number | null; status?: number }
  | { data: null; error: FireError; count?: number | null; status?: number };

/** HTTP status for a Postgres-style error code. */
const statusForCode = (code?: string): number | undefined => {
  switch (code) {
    case "42501":
    case "PGRST301":
      return 403;
    case "23505":
      return 409;
    case "PGRST116":
      return 406;
    case "23503":
    case "23514":
    case "22P02":
    case "22023":
      return 400;
    default:
      return undefined;
  }
};

const err = (message: string, code?: string): FireError => ({ message, code, status: statusForCode(code) });
const notFound = (what = "Not found"): FireError => ({ message: what, code: "PGRST116" });

/** A doc id for a row: the row's `id` when it has one, else a random uuid. */
export function docIdFor<T extends TableName>(table: T, row: Record<string, unknown>): string {
  const meta = FIRE_TABLES[table];
  if (meta?.hasId && row.id !== undefined && row.id !== null) return String(row.id);
  return randomUUID();
}

/** The Firestore collection for a table. */
export function collectionFor(db: Firestore, table: string): CollectionReference<DocumentData> {
  return db.collection(table);
}

// ---------------------------------------------------------------------------
// PostgREST `select` parsing
// ---------------------------------------------------------------------------

export interface SelectColumn {
  /** Output key: the column name, or the alias before the colon. */
  key: string;
  /** Raw column/field path, e.g. "display_name" or "settings->weather_rules". */
  column: string;
  /** Relation target table, when this selects an embedded resource. */
  relation?: string;
  /** Explicit FK name for `table!fk_name(...)`. */
  fkName?: string;
  /** `!inner` — drop rows whose relation is empty. */
  inner?: boolean;
  /** Nested select for the relation, or "*" / undefined (all columns). */
  children?: SelectColumn[] | "*";
}

function splitTopLevel(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of input) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function findTopLevelParen(input: string): number {
  let depth = 0;
  for (let i = 0; i < input.length; i++) {
    if (input[i] === "(") {
      if (depth === 0) return i;
      depth++;
    } else if (input[i] === ")") depth--;
  }
  return -1;
}

/** Parse one `select("...")` string into a column tree. */
export function parseSelect(spec: string): SelectColumn[] {
  const out: SelectColumn[] = [];
  for (const part of splitTopLevel(spec)) {
    // alias:table!inner(cols) | alias:table!fk(cols) | table(cols) | table!inner(cols) | column | *
    const parenAt = findTopLevelParen(part);
    if (parenAt === -1) {
      if (part === "*") {
        out.push({ key: "*", column: "*" });
        continue;
      }
      const aliasSplit = part.split(":");
      const key = aliasSplit.length > 1 ? aliasSplit[0] : part;
      out.push({ key, column: aliasSplit.length > 1 ? aliasSplit[1] : part });
      continue;
    }
    const head = part.slice(0, parenAt).trim();
    const innerText = part.slice(parenAt + 1, part.lastIndexOf(")")).trim();
    const children: SelectColumn[] | "*" = innerText === "*" || innerText === "" ? "*" : parseSelect(innerText);
    const aliasSplit = head.split(":");
    const target = aliasSplit.length > 1 ? aliasSplit[1] : aliasSplit[0];
    const key = aliasSplit.length > 1 ? aliasSplit[0] : target.replace(/!.*$/, "");
    // target may be "table", "table!inner" or "table!fk_name".
    const bangAt = target.indexOf("!");
    let relation = target;
    let inner = false;
    let fkName: string | undefined;
    if (bangAt !== -1) {
      relation = target.slice(0, bangAt);
      const bang = target.slice(bangAt + 1);
      if (bang === "inner") inner = true;
      else fkName = bang;
    }
    out.push({ key, column: relation, relation, fkName, inner, children });
  }
  return out;
}

/** A JSON path in a select/filter column: "settings->weather_rules" or "settings->>enabled". */
export function jsonPath(column: string): string {
  return column.replace(/->>?/g, ".");
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

export type FilterOp =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "like"
  | "ilike"
  | "is"
  | "in"
  | "contains"
  | "containedby"
  | "overlaps"
  | "match";

export interface Filter {
  column: string;
  op: FilterOp;
  value: unknown;
  negate?: boolean;
}

export interface OrGroup {
  or: Filter[][];
}

/** One PostgREST `or("a.eq.1,b.is.null")` group: a list of AND-groups, any of which may match. */
export function parseOrGroup(spec: string): Filter[][] {
  // Top-level commas separate alternatives; `and(a.eq.1,b.eq.2)` groups ANDs.
  const groups: Filter[][] = [];
  for (const part of splitTopLevel(spec)) {
    const trimmed = part.trim();
    const andMatch = /^and\((.*)\)$/.exec(trimmed);
    const inner = andMatch ? andMatch[1] : trimmed;
    const filters: Filter[] = [];
    for (const item of splitTopLevel(inner)) {
      const parsed = parseFilterItem(item.trim());
      if (parsed) filters.push(parsed);
    }
    groups.push(filters);
  }
  return groups;
}

function parseFilterItem(item: string): Filter | null {
  // Forms: col.op.value | col.is.null | col.in.(a,b) | col.op.(a,b)
  const dotAt = item.indexOf(".");
  if (dotAt === -1) return null;
  const column = item.slice(0, dotAt);
  const rest = item.slice(dotAt + 1);
  const opAt = rest.indexOf(".");
  const op = (opAt === -1 ? rest : rest.slice(0, opAt)) as FilterOp;
  let raw = opAt === -1 ? "" : rest.slice(opAt + 1);
  let value: unknown = raw;
  if (raw.startsWith("(") && raw.endsWith(")")) {
    value = raw.slice(1, -1).split(",").map((v) => v.trim());
  } else if (raw === "null") value = null;
  else if (raw === "true") value = true;
  else if (raw === "false") value = false;
  else if (raw !== "" && !Number.isNaN(Number(raw))) value = Number(raw);
  return { column, op, value };
}

/** Postgres LIKE pattern (%, _) → RegExp, for in-memory like/ilike. */
export function likeToRegExp(pattern: string, caseInsensitive: boolean): RegExp {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".");
  return new RegExp(`^${escaped}$`, caseInsensitive ? "i" : "");
}

export function getField(row: Record<string, unknown>, path: string): unknown {
  const dotted = jsonPath(path);
  let current: unknown = row;
  for (const seg of dotted.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[seg];
  }
  return current;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return a === b;
}

/** Apply one filter to a row in memory (used for ops Firestore can't do, and as a safety net). */
export function matchFilter(row: Record<string, unknown>, f: Filter): boolean {
  const actual = getField(row, f.column);
  let ok: boolean;
  switch (f.op) {
    case "eq":
      ok = valuesEqual(actual, f.value);
      break;
    case "neq":
      ok = !valuesEqual(actual, f.value);
      break;
    case "gt":
      ok = compareValues(actual, f.value) > 0;
      break;
    case "gte":
      ok = compareValues(actual, f.value) >= 0;
      break;
    case "lt":
      ok = compareValues(actual, f.value) < 0;
      break;
    case "lte":
      ok = compareValues(actual, f.value) <= 0;
      break;
    case "like":
      ok = typeof actual === "string" && typeof f.value === "string" && likeToRegExp(f.value, false).test(actual);
      break;
    case "ilike":
      ok = typeof actual === "string" && typeof f.value === "string" && likeToRegExp(f.value, true).test(actual);
      break;
    case "is":
      ok = f.value === null ? actual === null || actual === undefined : valuesEqual(actual, f.value);
      break;
    case "in":
      ok = Array.isArray(f.value) && f.value.some((v) => valuesEqual(actual, v));
      break;
    case "contains":
      ok =
        Array.isArray(actual) && Array.isArray(f.value)
          ? (f.value as unknown[]).every((v) => actual.some((a) => valuesEqual(a, v)))
          : false;
      break;
    case "containedby":
      ok =
        Array.isArray(actual) && Array.isArray(f.value)
          ? actual.every((a) => (f.value as unknown[]).some((v) => valuesEqual(a, v)))
          : false;
      break;
    case "overlaps":
      ok =
        Array.isArray(actual) && Array.isArray(f.value)
          ? actual.some((a) => (f.value as unknown[]).some((v) => valuesEqual(a, v)))
          : false;
      break;
    case "match":
      ok =
        typeof f.value === "object" && f.value !== null
          ? Object.entries(f.value as Record<string, unknown>).every(([k, v]) => valuesEqual(getField(row, k), v))
          : false;
      break;
    default:
      ok = false;
  }
  return f.negate ? !ok : ok;
}

/** Postgres-flavoured ordering comparison: numbers, ISO dates and strings; nulls last on ASC. */
export function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  const aDate = typeof a === "string" ? Date.parse(a) : NaN;
  const bDate = typeof b === "string" ? Date.parse(b) : NaN;
  if (!Number.isNaN(aDate) && !Number.isNaN(bDate)) return aDate - bDate;
  return String(a) < String(b) ? -1 : 1;
}

export { FieldValue };
export type { TableMeta };

// ---------------------------------------------------------------------------
// Query builder
// ---------------------------------------------------------------------------

export interface OrderBy {
  column: string;
  ascending: boolean;
  nullsFirst?: boolean;
  foreignTable?: string;
}

export interface SelectOptions {
  count?: "exact" | "planned" | "estimated";
  head?: boolean;
}

type Op = "select" | "insert" | "update" | "delete" | "upsert";

/** Max docs pulled from Firestore for one query before in-memory filtering. */
const FETCH_CAP = 5000;

export class FireQuery<Row extends Record<string, unknown>> implements PromiseLike<FireResult<Row[]>> {
  private db: FireDb;
  private table: string;
  private op: Op = "select";
  private selectSpec: SelectColumn[] | null = null;
  private selectCount: SelectOptions["count"];
  private head = false;
  private filters: Filter[] = [];
  private orGroups: Filter[][] = [];
  private orders: OrderBy[] = [];
  private rangeFrom: number | null = null;
  private rangeTo: number | null = null;
  private signal?: AbortSignal;
  private limitN: number | null = null;
  private singleFlag = false;
  private maybeSingleFlag = false;
  private insertRows: Record<string, unknown>[] | null = null;
  private updatePatch: Record<string, unknown> | null = null;
  private upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
  private returningMinimal = false;

  constructor(db: FireDb, table: string) {
    this.db = db;
    this.table = table;
  }

  // -- operation ------------------------------------------------------------
  select(columns = "*", options?: SelectOptions): this {
    // NOTE: select() after insert/update/delete/upsert only sets the RETURN projection;
    // it must not change the operation (PostgREST semantics).
    this.selectSpec = parseSelect(columns);
    this.selectCount = options?.count;
    this.head = options?.head ?? false;
    return this;
  }
  insert(values: Record<string, unknown> | Record<string, unknown>[], options?: { count?: SelectOptions["count"] }): this {
    this.op = "insert";
    this.insertRows = Array.isArray(values) ? values : [values];
    this.selectCount = options?.count;
    return this;
  }
  update(values: Record<string, unknown>): this {
    this.op = "update";
    this.updatePatch = values;
    return this;
  }
  delete(): this {
    this.op = "delete";
    return this;
  }
  upsert(
    values: Record<string, unknown> | Record<string, unknown>[],
    options?: { onConflict?: string; ignoreDuplicates?: boolean; count?: SelectOptions["count"] },
  ): this {
    this.op = "upsert";
    this.insertRows = Array.isArray(values) ? values : [values];
    this.upsertOpts = { onConflict: options?.onConflict, ignoreDuplicates: options?.ignoreDuplicates };
    this.selectCount = options?.count;
    return this;
  }

  // -- filters ---------------------------------------------------------------
  eq(column: string, value: unknown): this {
    this.filters.push({ column, op: "eq", value });
    return this;
  }
  neq(column: string, value: unknown): this {
    this.filters.push({ column, op: "neq", value });
    return this;
  }
  gt(column: string, value: unknown): this {
    this.filters.push({ column, op: "gt", value });
    return this;
  }
  gte(column: string, value: unknown): this {
    this.filters.push({ column, op: "gte", value });
    return this;
  }
  lt(column: string, value: unknown): this {
    this.filters.push({ column, op: "lt", value });
    return this;
  }
  lte(column: string, value: unknown): this {
    this.filters.push({ column, op: "lte", value });
    return this;
  }
  like(column: string, pattern: string): this {
    this.filters.push({ column, op: "like", value: pattern });
    return this;
  }
  ilike(column: string, pattern: string): this {
    this.filters.push({ column, op: "ilike", value: pattern });
    return this;
  }
  is(column: string, value: unknown): this {
    this.filters.push({ column, op: "is", value });
    return this;
  }
  in(column: string, values: unknown[]): this {
    this.filters.push({ column, op: "in", value: values });
    return this;
  }
  contains(column: string, value: unknown): this {
    this.filters.push({ column, op: "contains", value });
    return this;
  }
  containedBy(column: string, value: unknown): this {
    this.filters.push({ column, op: "containedby", value });
    return this;
  }
  overlaps(column: string, value: unknown): this {
    this.filters.push({ column, op: "overlaps", value });
    return this;
  }
  match(values: Record<string, unknown>): this {
    for (const [column, value] of Object.entries(values)) this.filters.push({ column, op: "eq", value });
    return this;
  }
  filter(column: string, op: string, value: unknown): this {
    this.filters.push({ column, op: op as FilterOp, value });
    return this;
  }
  or(spec: string): this {
    this.orGroups.push(...parseOrGroup(spec));
    return this;
  }
  not(column: string, op: string, value: unknown): this {
    this.filters.push({ column, op: op as FilterOp, value, negate: true });
    return this;
  }
  textSearch(): this {
    throw new Error("textSearch is not supported on the Firestore backend yet (full-text search needs a search index).");
  }

  // -- ordering / paging ------------------------------------------------------
  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean; foreignTable?: string; referencedTable?: string }): this {
    // referencedTable orders by a joined table's column in Postgres; Firestore has no joins,
    // so it is accepted and ignored (the rows are ordered by their own columns only).
    this.orders.push({ column, ascending: options?.ascending ?? true, nullsFirst: options?.nullsFirst, foreignTable: options?.foreignTable });
    return this;
  }
  range(from: number, to: number): this {
    this.rangeFrom = from;
    this.rangeTo = to;
    return this;
  }
  limit(n: number): this {
    this.limitN = n;
    return this;
  }
  /** Cancel the query with an AbortSignal, as supabase-js's .abortSignal() does. */
  abortSignal(signal: AbortSignal): this {
    this.signal = signal;
    return this;
  }
  single(): FireSingle<Row> {
    this.singleFlag = true;
    return new FireSingle(this, "single");
  }
  maybeSingle(): FireSingle<Row | null> {
    this.maybeSingleFlag = true;
    return new FireSingle(this, "maybe");
  }

  // -- execution ---------------------------------------------------------------
  then<TResult1 = FireResult<Row[]>, TResult2 = never>(
    onfulfilled?: ((value: FireResult<Row[]>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
  catch<TResult = never>(onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null): Promise<FireResult<Row[]> | TResult> {
    return this.execute().catch(onrejected);
  }
  finally(onfinally?: (() => void) | null): Promise<FireResult<Row[]>> {
    return this.execute().finally(onfinally);
  }

  async execute(): Promise<FireResult<Row[]>> {
    try {
      const result = await this.run();
      return { ...result, status: result.error ? (result.error.status ?? 500) : 200 };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return { data: null, error: { message, status: 500 }, status: 500 };
    }
  }

  private async run(): Promise<FireResult<Row[]>> {
    switch (this.op) {
      case "select":
        return this.runSelect();
      case "insert":
        return this.runInsert();
      case "update":
        return this.runUpdate();
      case "delete":
        return this.runDelete();
      case "upsert":
        return this.runUpsert();
    }
  }

  // -- candidate fetching -------------------------------------------------------
  /** Fetch candidate docs from Firestore, applying the Firestore-safe filters there. */
  private async fetchCandidates(): Promise<{ id: string; row: Record<string, unknown> }[]> {
    this.signal?.throwIfAborted();
    const fs = this.db.firestore;
    let q: Query<DocumentData> = collectionFor(fs, this.table);
    // User-mode scoping is injected as filters before execution (see FireDb.from).
    const firestoreSafe = this.filters.filter((f) => {
      if (f.negate) return false;
      if (f.op === "eq" && !f.column.includes("->")) return true;
      if (f.op === "is" && (f.value === null || typeof f.value === "boolean")) return true;
      if (f.op === "in" && Array.isArray(f.value) && f.value.length <= 10) return true;
      return false;
    });
    const rangeFilters = this.filters.filter((f) => !f.negate && ["gt", "gte", "lt", "lte"].includes(f.op) && !f.column.includes("->"));
    // Firestore allows only one inequality field per query: use the first range filter's field.
    const rangeField = rangeFilters.length ? rangeFilters[0].column : null;
    const used = new Set<string>();
    const eqColumns = new Set(this.filters.filter((f) => !f.negate && f.op === "eq").map((f) => jsonPath(f.column)));
    for (const f of firestoreSafe) {
      const col = jsonPath(f.column);
      if (f.op === "eq") {
        q = q.where(col, "==", f.value ?? null);
        used.add(`eq:${col}`);
      } else if (f.op === "is") {
        // Skip when an eq on the same column already narrows it (Firestore rejects
        // combining == and in/is on one field in some cases; in-memory check still applies).
        if (eqColumns.has(col)) continue;
        q = q.where(col, "==", f.value ?? null);
        used.add(`is:${col}`);
      } else if (f.op === "in") {
        if (eqColumns.has(col)) continue;
        q = q.where(col, "in", f.value as unknown[]);
        used.add(`in:${col}`);
      }
    }
    for (const f of rangeFilters) {
      if (f.column !== rangeField) continue;
      const op = f.op === "gt" ? ">" : f.op === "gte" ? ">=" : f.op === "lt" ? "<" : "<=";
      q = q.where(jsonPath(f.column), op, f.value);
      used.add(`range:${f.column}`);
    }
    void used;
    q = q.limit(FETCH_CAP);
    const snap = await q.get();
    const docs = snap.docs.map((d) => ({ id: d.id, row: { ...d.data() } as Record<string, unknown> }));
    // In-memory: every filter (Firestore-applied ones re-checked for safety, e.g. null semantics).
    return docs.filter(({ row }) => {
      if (!this.filters.every((f) => matchFilter(row, f))) return false;
      if (!this.orGroups.every((group) => group.some((f) => matchFilter(row, f)))) return false;
      return true;
    });
  }

  private sortRows(rows: { id: string; row: Record<string, unknown> }[]): { id: string; row: Record<string, unknown> }[] {
    const orders = this.orders.filter((o) => !o.foreignTable);
    if (!orders.length) return rows;
    return [...rows].sort((a, b) => {
      for (const o of orders) {
        const av = getField(a.row, o.column);
        const bv = getField(b.row, o.column);
        let cmp = compareValues(av, bv);
        if (o.nullsFirst !== undefined) {
          const aNull = av === null || av === undefined;
          const bNull = bv === null || bv === undefined;
          if (aNull && !bNull) cmp = o.nullsFirst ? -1 : 1;
          else if (!aNull && bNull) cmp = o.nullsFirst ? 1 : -1;
          else cmp = compareValues(av, bv);
        }
        if (cmp !== 0) return o.ascending ? cmp : -cmp;
      }
      return 0;
    });
  }

  private pageRows<T>(rows: T[]): T[] {
    let out = rows;
    if (this.rangeFrom !== null && this.rangeTo !== null) out = out.slice(this.rangeFrom, this.rangeTo + 1);
    else if (this.rangeFrom !== null) out = out.slice(this.rangeFrom);
    if (this.limitN !== null) out = out.slice(0, this.limitN);
    return out;
  }

  /** Project rows through the select spec, resolving embedded relations. */
  private async project(docs: { id: string; row: Record<string, unknown> }[]): Promise<Row[]> {
    const spec = this.selectSpec ?? [{ key: "*", column: "*" }];
    const out: Row[] = [];
    for (const { row } of docs) {
      const projected = await this.projectRow(row, spec, 0);
      if (projected === null) continue; // dropped by !inner
      out.push(projected as Row);
    }
    return out;
  }

  /** Returns null when an !inner relation is empty (row must be dropped). */
  private async projectRow(
    row: Record<string, unknown>,
    spec: SelectColumn[],
    depth: number,
  ): Promise<Record<string, unknown> | null> {
    const out: Record<string, unknown> = {};
    const star = spec.some((c) => c.key === "*");
    if (star) {
      for (const [k, v] of Object.entries(row)) out[k] = v;
    }
    for (const col of spec) {
      if (col.key === "*") continue;
      if (!col.relation) {
        out[col.key] = getField(row, col.column);
        continue;
      }
      if (depth > 4) {
        out[col.key] = null;
        continue;
      }
      const related = await this.resolveRelation(row, col, depth);
      if (col.inner) {
        const empty = related === null || (Array.isArray(related) && related.length === 0);
        if (empty) return null;
      }
      out[col.key] = related;
    }
    return out;
  }

  /** Resolve one embedded relation for a row, via the FK map. */
  private async resolveRelation(
    row: Record<string, unknown>,
    col: SelectColumn,
    depth: number,
  ): Promise<Record<string, unknown> | Record<string, unknown>[] | null> {
    const meta = FIRE_TABLES[this.table];
    const target = col.relation!;
    const targetMeta = FIRE_TABLES[target];
    if (!targetMeta) return null;
    const children = col.children ?? "*";
    // Forward (many-to-one): this table has an FK to the target table.
    const forward = (meta?.relationships ?? []).find(
      (r) => r.referencedRelation === target && (!col.fkName || r.foreignKeyName === col.fkName),
    );
    if (forward) {
      const localValue = getField(row, forward.columns[0]);
      if (localValue === null || localValue === undefined) return null;
      const refCol = forward.referencedColumns[0] ?? "id";
      const docs = await this.fetchByColumn(target, refCol, localValue);
      if (!docs.length) return null;
      const projected = await this.projectRow(docs[0].row, children === "*" ? [{ key: "*", column: "*" }] : children, depth + 1);
      return projected;
    }
    // Reverse (one-to-many): the target table has an FK back to this table.
    const reverse = (targetMeta.relationships ?? []).find(
      (r) => r.referencedRelation === this.table && (!col.fkName || r.foreignKeyName === col.fkName),
    );
    if (reverse) {
      const localValue = getField(row, reverse.referencedColumns[0] ?? "id");
      if (localValue === null || localValue === undefined) return [];
      const docs = await this.fetchByColumn(target, reverse.columns[0], localValue);
      const out: Record<string, unknown>[] = [];
      for (const d of docs) {
        const projected = await this.projectRow(d.row, children === "*" ? [{ key: "*", column: "*" }] : children, depth + 1);
        if (projected !== null) out.push(projected);
      }
      return out;
    }
    // Fallback: conventional `<relation>_id` column on this row.
    const conventional = getField(row, `${target.replace(/s$/, "")}_id`) ?? getField(row, `${target}_id`);
    if (conventional !== null && conventional !== undefined) {
      const docs = await this.fetchByColumn(target, "id", conventional);
      if (!docs.length) return null;
      return this.projectRow(docs[0].row, children === "*" ? [{ key: "*", column: "*" }] : children, depth + 1);
    }
    return null;
  }

  private async fetchByColumn(
    table: string,
    column: string,
    value: unknown,
  ): Promise<{ id: string; row: Record<string, unknown> }[]> {
    const snap = await collectionFor(this.db.firestore, table).where(jsonPath(column), "==", value ?? null).limit(FETCH_CAP).get();
    return snap.docs.map((d) => ({ id: d.id, row: { ...d.data() } as Record<string, unknown> }));
  }

  // -- operations ---------------------------------------------------------------
  private async runSelect(): Promise<FireResult<Row[]>> {
    if (this.db.denied(this.table)) return { data: null, error: err("You don't have permission to do that.", "42501") };
    const docs = await this.fetchCandidates();
    const sorted = this.sortRows(docs);
    const total = sorted.length;
    const paged = this.pageRows(sorted);
    // Head queries return no rows (callers read count); return [] so the success branch stays typed.
    if (this.head) return { data: [] as Row[], error: null, count: this.selectCount === "exact" ? total : null };
    const projected = await this.project(paged);
    return { data: projected, error: null, count: this.selectCount === "exact" ? total : undefined };
  }

  private stampInsert(row: Record<string, unknown>): Record<string, unknown> {
    const meta = FIRE_TABLES[this.table];
    const now = new Date().toISOString();
    const out = { ...row };
    if (meta?.columns.includes("created_at") && out.created_at === undefined) out.created_at = now;
    if (meta?.columns.includes("updated_at") && out.updated_at === undefined) out.updated_at = now;
    return out;
  }

  private async allocateIds(rows: Record<string, unknown>[]): Promise<string[]> {
    const meta = FIRE_TABLES[this.table];
    if (!meta?.pkNumeric) return rows.map((r) => docIdFor(this.table as TableName, r));
    // Numeric serial PK: allocate from a per-table counter in a transaction.
    const counterRef = this.db.firestore.collection("_counters").doc(this.table);
    return this.db.firestore.runTransaction(async (tx) => {
      const snap = await tx.get(counterRef);
      let next = (snap.exists ? (snap.data()?.next as number) ?? 1 : 1) as number;
      // Start above any existing max, in case the counter is fresh on a migrated dataset.
      const existing = await collectionFor(this.db.firestore, this.table).orderBy("id", "desc").limit(1).get();
      if (!existing.empty) {
        const maxId = existing.docs[0].data().id;
        if (typeof maxId === "number" && maxId >= next) next = maxId + 1;
      }
      const ids: string[] = [];
      for (const row of rows) {
        if (row.id !== undefined && row.id !== null) ids.push(String(row.id));
        else ids.push(String(next++));
      }
      tx.set(counterRef, { next }, { merge: true });
      return ids;
    });
  }

  private async runInsert(): Promise<FireResult<Row[]>> {
    if (this.db.denied(this.table)) return { data: null, error: err("You don't have permission to do that.", "42501") };
    const rows = (this.insertRows ?? []).map((r) => this.stampInsert(r));
    const ids = await this.allocateIds(rows);
    const batch = this.db.firestore.batch();
    const col = collectionFor(this.db.firestore, this.table);
    rows.forEach((row, i) => {
      const id = ids[i];
      const doc = { ...row };
      const meta = FIRE_TABLES[this.table];
      if (meta?.hasId) doc.id = meta.pkNumeric ? Number(id) : id;
      batch.set(col.doc(id), doc);
    });
    await batch.commit();
    const docs = rows.map((row, i) => {
      const meta = FIRE_TABLES[this.table];
      const doc = { ...row };
      if (meta?.hasId) doc.id = meta.pkNumeric ? Number(ids[i]) : ids[i];
      return { id: ids[i], row: doc };
    });
    const projected = await this.project(docs);
    return { data: projected, error: null, count: this.selectCount === "exact" ? projected.length : undefined };
  }

  private async runUpdate(): Promise<FireResult<Row[]>> {
    if (this.db.denied(this.table)) return { data: null, error: err("You don't have permission to do that.", "42501") };
    const docs = await this.fetchCandidates();
    const patch = { ...(this.updatePatch ?? {}) };
    const meta = FIRE_TABLES[this.table];
    if (meta?.columns.includes("updated_at")) patch.updated_at = new Date().toISOString();
    const batch = this.db.firestore.batch();
    const col = collectionFor(this.db.firestore, this.table);
    for (const d of docs) batch.update(col.doc(d.id), { ...patch } as Record<string, any>);
    if (docs.length) await batch.commit();
    const updated = docs.map((d) => ({ id: d.id, row: { ...d.row, ...patch } }));
    const projected = await this.project(updated);
    return { data: projected, error: null };
  }

  private async runDelete(): Promise<FireResult<Row[]>> {
    if (this.db.denied(this.table)) return { data: null, error: err("You don't have permission to do that.", "42501") };
    const docs = await this.fetchCandidates();
    const batch = this.db.firestore.batch();
    const col = collectionFor(this.db.firestore, this.table);
    for (const d of docs) batch.delete(col.doc(d.id));
    if (docs.length) await batch.commit();
    const projected = await this.project(docs);
    return { data: projected, error: null };
  }

  private async runUpsert(): Promise<FireResult<Row[]>> {
    if (this.db.denied(this.table)) return { data: null, error: err("You don't have permission to do that.", "42501") };
    const conflictCols = (this.upsertOpts.onConflict ?? "id").split(",").map((s) => s.trim()).filter(Boolean);
    const out: { id: string; row: Record<string, unknown> }[] = [];
    for (const rawRow of this.insertRows ?? []) {
      const row = this.stampInsert(rawRow);
      // Find an existing row matching the conflict columns.
      let existing: { id: string; row: Record<string, unknown> }[] = [];
      if (conflictCols.length) {
        let q: Query<DocumentData> = collectionFor(this.db.firestore, this.table);
        for (const c of conflictCols) q = q.where(jsonPath(c), "==", row[c] ?? null);
        const snap = await q.limit(1).get();
        existing = snap.docs.map((d) => ({ id: d.id, row: { ...d.data() } as Record<string, unknown> }));
      }
      if (existing.length) {
        if (this.upsertOpts.ignoreDuplicates) continue;
        const patch = { ...row };
        const meta = FIRE_TABLES[this.table];
        if (meta?.columns.includes("updated_at")) patch.updated_at = new Date().toISOString();
        await collectionFor(this.db.firestore, this.table).doc(existing[0].id).set(patch, { merge: true });
        out.push({ id: existing[0].id, row: { ...existing[0].row, ...patch } });
      } else {
        const [id] = await this.allocateIds([row]);
        const meta = FIRE_TABLES[this.table];
        const doc = { ...row };
        if (meta?.hasId) doc.id = meta.pkNumeric ? Number(id) : id;
        await collectionFor(this.db.firestore, this.table).doc(id).set(doc);
        out.push({ id, row: doc });
      }
    }
    const projected = await this.project(out);
    return { data: projected, error: null };
  }
}

/** Awaiting `.single()` / `.maybeSingle()` resolves to one row (or an error), like PostgREST. */
export class FireSingle<Row> implements PromiseLike<FireResult<Row>> {
  constructor(
    private query: FireQuery<Record<string, unknown>>,
    private kind: "single" | "maybe",
  ) {}
  then<TResult1 = FireResult<Row>, TResult2 = never>(
    onfulfilled?: ((value: FireResult<Row>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
  catch<TResult = never>(onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null): Promise<FireResult<Row> | TResult> {
    return this.execute().catch(onrejected);
  }
  finally(onfinally?: (() => void) | null): Promise<FireResult<Row>> {
    return this.execute().finally(onfinally);
  }
  private async execute(): Promise<FireResult<Row>> {
    const result = await this.query.execute();
    if (result.error) return { data: null, error: result.error, count: result.count, status: result.status };
    const rows = (result.data ?? []) as Row[];
    if (rows.length === 0) {
      if (this.kind === "maybe") return { data: null, error: null, count: result.count, status: 200 } as unknown as FireResult<Row>;
      return { data: null, error: err("JSON object requested, multiple (or no) rows returned", "PGRST116"), count: result.count, status: 406 };
    }
    if (rows.length > 1) return { data: null, error: err("JSON object requested, multiple (or no) rows returned", "PGRST116"), count: result.count, status: 406 };
    return { data: rows[0], error: null, count: result.count, status: 200 };
  }
}

// ---------------------------------------------------------------------------
// Database client (user-scoped and admin), mirroring supabase-js's surface
// ---------------------------------------------------------------------------

/** Tables the signed-in user may never touch directly (admin client only). */
const ADMIN_ONLY_TABLES = new Set(["app_secrets", "integration_secrets"]);

export interface FireDbOptions {
  /** The Firebase uid of the signed-in user (user mode only). */
  userId?: string;
  /** Company ids the user belongs to (user mode only). */
  companyIds?: string[];
  /** AI-chat client: extra server-side guards apply (see lib/assistants.ts). */
  aiChat?: boolean;
}

export class FireDb {
  readonly firestore: Firestore;
  readonly env: Env;
  readonly mode: "user" | "admin";
  readonly userId?: string;
  readonly companyIds: string[];
  aiChat: boolean;

  constructor(firestore: Firestore, env: Env, mode: "user" | "admin", opts: FireDbOptions = {}) {
    this.firestore = firestore;
    this.env = env;
    this.mode = mode;
    this.userId = opts.userId;
    this.companyIds = opts.companyIds ?? [];
    this.aiChat = opts.aiChat ?? false;
  }

  /** True when the user-mode client must not touch this table at all. */
  denied(table: string): boolean {
    return this.mode === "user" && ADMIN_ONLY_TABLES.has(table);
  }

  from<T extends TableName>(table: T): FireQuery<RowOf<T> & Record<string, any>> {
    const query = new FireQuery<RowOf<T> & Record<string, any>>(this, table);
    if (this.mode === "user") this.applyScoping(query, table);
    return query;
  }

  /** RLS-equivalent scoping for the user client, injected as filters. */
  private applyScoping(query: FireQuery<Record<string, unknown>>, table: string): void {
    const meta = FIRE_TABLES[table];
    if (!meta) return;
    if (table === "profiles" || table === "memberships") {
      if (this.userId) query.eq("user_id", this.userId);
      return;
    }
    if (table === "companies") {
      if (this.companyIds.length) query.in("id", [...this.companyIds]);
      else query.eq("id", "__no_company__");
      return;
    }
    if (meta.columns.includes("company_id")) {
      if (this.companyIds.length) query.in("company_id", [...this.companyIds]);
      else query.eq("company_id", "__no_company__");
    }
    // Tables without company_id and without a special rule above keep the old RLS
    // behaviour only approximately — see AUDIT.md (RLS inventory) for the follow-ups.
  }

  /** Call a server function (the old Postgres RPCs, re-implemented in lib/rpc.ts). */
  async rpc<T = Record<string, any>[]>(name: string, args?: Record<string, unknown>, options?: { get?: boolean; count?: "exact" | "planned" | "estimated"; head?: boolean }): Promise<FireResult<T>> {
    const { runRpc } = await import("./rpc.js");
    return runRpc(this, name, args ?? {}, options);
  }

  /** Cloud Storage, mirroring supabase-js `db.storage`. */
  get storage(): FireStorage {
    return new FireStorage(this);
  }

  /** Firebase Auth, mirroring the supabase-js `db.auth` surface used by the codebase. */
  get auth(): FireAuth {
    return new FireAuth(this);
  }
}

// Re-exported for callers that import the types from here.
export { FireStorage } from "./firestorage.js";
export { FireAuth } from "./fireauth.js";
