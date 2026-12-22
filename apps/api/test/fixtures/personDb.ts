/**
 * The small database as a signed-in person's own client sees it, in the one way that's easy to get
 * wrong: some tables give people only some of their columns (a visit's price and an hour's pay rate
 * are read through functions that check who's asking), and asking for another is refused outright.
 * memoryDb hands over anything, so a tool that only ever ran on it could fail on a real one.
 */
import { existsSync, readFileSync } from "node:fs";
import { cappedClient } from "./cappedDb";
import type { MemoryDb, Row } from "./memoryDb";

const given = new Map<string, Set<string> | null>();

/** The columns of a table people may read, as the schema grants them; null for all of them (or for a view, which has no grants of its own here). */
function columnsOf(table: string): Set<string> | null {
  if (!given.has(table)) {
    const file = new URL(`../../../../supabase/schema/public/tables/${table}.sql`, import.meta.url);
    const columns = existsSync(file) ? [...readFileSync(file, "utf8").matchAll(/GRANT SELECT\(([a-z_]+)\) ON TABLE public\.[a-z_]+ TO authenticated/g)].map((m) => m[1]!) : [];
    given.set(table, columns.length ? new Set(columns) : null);
  }
  return given.get(table)!;
}

/** What a select asks for that people aren't given, as "visits.price": its own columns, and those of what it embeds. */
export function refusedColumns(table: string, select: string): string[] {
  const parts: string[] = [];
  let [depth, start] = [0, 0];
  for (let i = 0; i <= select.length; i++) {
    if (select[i] === "(") depth++;
    if (select[i] === ")") depth--;
    if (i === select.length || (select[i] === "," && depth === 0)) (parts.push(select.slice(start, i).trim()), (start = i + 1));
  }
  const allowed = columnsOf(table);
  return parts.flatMap((part) => {
    const embedded = /^(?:[a-z_]+:)?([a-z_]+)(?:![a-z_]+)*\(([\s\S]*)\)$/.exec(part);
    if (embedded) return refusedColumns(embedded[1]!, embedded[2]!);
    return allowed && !allowed.has(part) ? [`${table}.${part}`] : [];
  });
}

/** cappedClient for a signed-in person. `asked` hears every table and function they read. */
export function personClient(db: () => MemoryDb, asked: (name: string) => void = () => {}) {
  const real = cappedClient(db);
  return {
    ...real,
    from: (table: string) => {
      asked(table);
      const query = real.from(table);
      const select = query.select as (columns: string, options?: Row) => Row;
      query.select = (columns: string, options?: Row) => {
        const refused = refusedColumns(table, columns);
        if (refused.length) throw new Error(`permission denied: ${refused.join(", ")}`);
        return select(columns, options);
      };
      return query;
    },
    // A function that returns rows can be narrowed like a table.
    rpc: (fn: string, args: Row) => {
      asked(fn);
      const answer = real.rpc(fn, args);
      answer.select = answer.order = () => answer;
      return answer;
    },
  };
}
